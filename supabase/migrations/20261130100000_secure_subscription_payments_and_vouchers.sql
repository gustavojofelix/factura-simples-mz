-- Segurança dos pagamentos de subscrição e dos vouchers.
--
-- Antes:
--   * enqueue_subscription_period aceitava qualquer membro da empresa com
--     p_source = 'voucher' e p_amount = 0, sem validar voucher nenhum: plano
--     pago gratuito para quem chamasse a função directamente;
--   * o preço e o desconto eram calculados no browser e enviados à função
--     process-subscription-payment;
--   * redeem_voucher era chamável por anónimos e não validava nada;
--   * qualquer utilizador autenticado lia todos os vouchers activos;
--   * qualquer membro inseria linhas em subscription_payments (até 'completed').
--
-- Agora:
--   * subscription_quote() calcula no servidor o preço de tabela, valida o
--     voucher e devolve o valor a pagar. É usada pela interface (mostrar o
--     desconto) e pela função process-subscription-payment (valor cobrado);
--   * activate_plan_with_voucher() é o único caminho para activar um plano a
--     0 MZN: valida o voucher, regista o resgate e cria o período;
--   * enqueue_subscription_period fica só para o back office e o service role;
--   * vouchers e resgates deixam de ser legíveis/escritos pelo cliente.

-- ---------------------------------------------------------------------------
-- 1. Núcleo da fila de períodos (sem verificação de quem chama)
-- ---------------------------------------------------------------------------
-- Corpo igual ao de enqueue_subscription_period (20261127120000), com a
-- decisão "é privilegiado?" passada por parâmetro. Não é chamável pelo cliente.
CREATE OR REPLACE FUNCTION public.subscription_enqueue_period_core(
  p_company_id     uuid,
  p_plan_name      text,
  p_billing_cycle  text,
  p_amount         numeric,
  p_currency       text,
  p_payment_method text,
  p_payment_id     uuid,
  p_source         text,
  p_start_now      boolean,
  p_privileged     boolean
)
RETURNS public.subscription_periods
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_privileged boolean := COALESCE(p_privileged, false);
  v_plan       record;
  v_days       integer;
  v_today      date := public.subscription_today();
  v_last_end   date;
  v_start      date;
  v_end        date;
  v_row        public.subscription_periods;
  v_reason     text;
  -- upgrade
  v_cur        public.subscription_periods;
  v_upgrade    boolean := false;
  v_rem        integer;
  v_len        integer;
  v_list       numeric;
  v_credit     numeric := 0;
  v_extra      integer := 0;
  v_replaces   uuid;
  v_next       date;
  v_shift      integer;
BEGIN
  IF p_billing_cycle NOT IN ('monthly', 'quarterly', 'semiannual', 'yearly') THEN
    RAISE EXCEPTION 'Ciclo de facturação inválido: %', p_billing_cycle USING ERRCODE = '22023';
  END IF;
  IF p_source NOT IN ('payment', 'manual', 'voucher') THEN
    RAISE EXCEPTION 'Origem inválida: %', p_source USING ERRCODE = '22023';
  END IF;
  v_days := public.subscription_cycle_days(p_billing_cycle);

  SELECT * INTO v_plan FROM public.subscription_find_plan(p_plan_name);
  IF NOT FOUND AND NOT v_privileged THEN
    RAISE EXCEPTION 'Plano desconhecido: %', p_plan_name USING ERRCODE = '22023';
  END IF;

  -- Uma operação de cada vez por empresa: dois pagamentos confirmados ao mesmo
  -- tempo ficam um a seguir ao outro, nunca sobrepostos.
  PERFORM pg_advisory_xact_lock(hashtextextended('subscription_queue:' || p_company_id::text, 0));

  IF p_payment_id IS NOT NULL THEN
    SELECT * INTO v_row FROM public.subscription_periods WHERE payment_id = p_payment_id;
    IF FOUND THEN
      PERFORM public.sync_subscription_from_periods(p_company_id);
      RETURN v_row;
    END IF;
  END IF;

  -- Pago -> gratuito: sempre bloqueado.
  IF v_plan.id IS NOT NULL AND COALESCE(v_plan.monthly_price, 0) = 0 THEN
    RAISE EXCEPTION 'Não é possível voltar ao período de teste depois de subscrever um plano pago.'
      USING ERRCODE = 'P0001', DETAIL = 'SUBSCRIPTION_DOWNGRADE_BLOCKED';
  END IF;

  IF NOT v_privileged THEN
    v_reason := public.subscription_purchase_block_reason(p_company_id, p_plan_name, p_billing_cycle);
    IF v_reason = 'SUBSCRIPTION_QUEUE_LIMIT' THEN
      RAISE EXCEPTION 'Já tem mais de 360 dias de subscrição pagos à frente.'
        USING ERRCODE = 'P0001', DETAIL = 'SUBSCRIPTION_QUEUE_LIMIT';
    END IF;
  END IF;

  PERFORM public.subscription_ensure_legacy_period(p_company_id);

  IF v_plan.id IS NOT NULL THEN
    v_upgrade := public.subscription_purchase_is_upgrade(p_company_id, v_plan.name);
  END IF;

  -- Back office, "começa hoje": trata-se como um upgrade, seja qual for o nível
  -- do plano, desde que haja um período em vigor para substituir.
  IF NOT v_upgrade AND COALESCE(p_start_now, false) AND v_privileged AND v_plan.id IS NOT NULL THEN
    SELECT * INTO v_cur FROM public.subscription_current_period(p_company_id);
    v_upgrade := v_cur.id IS NOT NULL;
  END IF;

  IF v_upgrade THEN
    -- Plano superior (ou atribuição imediata pelo back office): começa hoje.
    -- Os dias que restavam viram dias extra.
    SELECT * INTO v_cur FROM public.subscription_current_period(p_company_id);
    v_replaces := v_cur.id;
    v_rem := v_cur.end_date - v_today + 1;
    v_len := v_cur.end_date - v_cur.start_date + 1;
    v_credit := round((COALESCE(v_cur.amount, 0) + COALESCE(v_cur.credit_amount, 0)) * v_rem / v_len, 2);
    v_list := public.subscription_plan_cycle_price(v_plan.id, p_billing_cycle);
    IF COALESCE(v_list, 0) > 0 THEN
      v_extra := LEAST(floor(v_credit * v_days / v_list)::integer, v_rem);
    END IF;

    -- Fecha o período em vigor em ontem (ou cancela-o, se começou hoje).
    IF v_cur.start_date >= v_today THEN
      UPDATE public.subscription_periods
         SET cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = 'Substituído por um plano que começa hoje'
       WHERE id = v_cur.id;
    ELSE
      UPDATE public.subscription_periods SET end_date = v_today - 1 WHERE id = v_cur.id;
    END IF;

    v_start := v_today;
    v_end   := v_today + v_days + v_extra - 1;

    -- Os períodos que estavam em fila passam para depois do período novo.
    SELECT min(start_date) INTO v_next
      FROM public.subscription_periods
     WHERE company_id = p_company_id AND cancelled_at IS NULL AND start_date > v_today;
    IF v_next IS NOT NULL THEN
      v_shift := (v_end + 1) - v_next;
      UPDATE public.subscription_periods
         SET start_date = start_date + v_shift, end_date = end_date + v_shift
       WHERE company_id = p_company_id AND cancelled_at IS NULL AND start_date > v_today;
    END IF;
  ELSE
    -- Renovação, plano igual ou inferior: fim da fila.
    SELECT max(end_date) INTO v_last_end
      FROM public.subscription_periods
     WHERE company_id = p_company_id AND cancelled_at IS NULL;

    v_start := GREATEST(v_today, COALESCE(v_last_end + 1, v_today));
    v_end   := v_start + v_days - 1;
    v_credit := 0;
  END IF;

  INSERT INTO public.subscription_periods (
    company_id, plan_id, plan_name, billing_cycle, amount, currency, payment_method,
    start_date, end_date, payment_id, source, credit_days, credit_amount, replaces_period_id
  ) VALUES (
    p_company_id, v_plan.id, COALESCE(v_plan.name, p_plan_name), p_billing_cycle,
    COALESCE(p_amount, 0), COALESCE(p_currency, 'MZN'), p_payment_method,
    v_start, v_end, p_payment_id, p_source, v_extra, v_credit, v_replaces
  )
  RETURNING * INTO v_row;

  PERFORM public.sync_subscription_from_periods(p_company_id);
  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.subscription_enqueue_period_core(uuid, text, text, numeric, text, text, uuid, text, boolean, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.subscription_enqueue_period_core(uuid, text, text, numeric, text, text, uuid, text, boolean, boolean)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 2. enqueue_subscription_period: só back office e service role
-- ---------------------------------------------------------------------------
-- Mesma assinatura. Os clientes activam planos por pagamento (sislog-webhook,
-- service role) ou por voucher de 100% (activate_plan_with_voucher).
CREATE OR REPLACE FUNCTION public.enqueue_subscription_period(
  p_company_id     uuid,
  p_plan_name      text,
  p_billing_cycle  text,
  p_amount         numeric,
  p_currency       text DEFAULT 'MZN',
  p_payment_method text DEFAULT NULL,
  p_payment_id     uuid DEFAULT NULL,
  p_source         text DEFAULT 'payment',
  p_start_now      boolean DEFAULT false
)
RETURNS public.subscription_periods
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT (auth.uid() IS NULL OR COALESCE(auth.role(), '') = 'service_role' OR public.is_admin()) THEN
    RAISE EXCEPTION 'Só é possível activar um plano através de um pagamento.'
      USING ERRCODE = '42501', DETAIL = 'SUBSCRIPTION_CHANGE_BLOCKED';
  END IF;

  RETURN public.subscription_enqueue_period_core(
    p_company_id, p_plan_name, p_billing_cycle, p_amount, p_currency,
    p_payment_method, p_payment_id, p_source, p_start_now, true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_subscription_period(uuid, text, text, numeric, text, text, uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enqueue_subscription_period(uuid, text, text, numeric, text, text, uuid, text, boolean) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Preço e voucher calculados no servidor
-- ---------------------------------------------------------------------------
-- Devolve:
--   { plan_name, billing_cycle, list_price, discount_amount, final_price,
--     voucher: { id, code, discount_type, discount_value } | null,
--     voucher_error: código | null, min_amount }
-- voucher_error: NOT_FOUND, DISABLED, NOT_YET_ACTIVE, EXPIRED, USAGE_LIMIT,
--                OTHER_COMPANY, OTHER_USER, MIN_AMOUNT.
-- Com voucher_error, o desconto é 0 e final_price = list_price.
CREATE OR REPLACE FUNCTION public.subscription_quote(
  p_company_id    uuid,
  p_plan_name     text,
  p_billing_cycle text,
  p_voucher_code  text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan     record;
  v_list     numeric;
  v_code     text := upper(trim(COALESCE(p_voucher_code, '')));
  v          public.vouchers;
  v_error    text;
  v_discount numeric := 0;
  v_email    text := lower(COALESCE(auth.jwt() ->> 'email', ''));
BEGIN
  IF auth.uid() IS NOT NULL
     AND COALESCE(auth.role(), '') <> 'service_role'
     AND NOT public.is_admin()
     AND NOT public.is_company_member(p_company_id)
     AND NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company_id AND c.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Sem acesso a esta empresa.' USING ERRCODE = '42501';
  END IF;

  IF p_billing_cycle NOT IN ('monthly', 'quarterly', 'semiannual', 'yearly') THEN
    RAISE EXCEPTION 'Ciclo de facturação inválido: %', p_billing_cycle USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_plan FROM public.subscription_find_plan(p_plan_name);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Plano desconhecido: %', p_plan_name USING ERRCODE = '22023';
  END IF;
  v_list := COALESCE(public.subscription_plan_cycle_price(v_plan.id, p_billing_cycle), 0);

  IF v_code <> '' THEN
    SELECT * INTO v FROM public.vouchers WHERE upper(code) = v_code LIMIT 1;
    IF NOT FOUND THEN
      v_error := 'NOT_FOUND';
    ELSIF NOT v.is_active THEN
      v_error := 'DISABLED';
    ELSIF v.valid_from IS NOT NULL AND v.valid_from > now() THEN
      v_error := 'NOT_YET_ACTIVE';
    ELSIF v.valid_until IS NOT NULL AND v.valid_until < now() THEN
      v_error := 'EXPIRED';
    ELSIF v.max_uses IS NOT NULL AND COALESCE(v.uses_count, 0) >= v.max_uses THEN
      v_error := 'USAGE_LIMIT';
    ELSIF v.scope = 'specific_company' AND v.target_company_id IS DISTINCT FROM p_company_id THEN
      v_error := 'OTHER_COMPANY';
    ELSIF v.scope = 'specific_user' AND (v_email = '' OR v_email <> lower(COALESCE(v.target_user_email, ''))) THEN
      v_error := 'OTHER_USER';
    ELSIF COALESCE(v.min_amount, 0) > 0 AND v_list < v.min_amount THEN
      v_error := 'MIN_AMOUNT';
    ELSE
      v_discount := CASE v.discount_type
                      WHEN 'percentage'   THEN round(v_list * v.discount_value / 100, 2)
                      WHEN 'fixed_amount' THEN v.discount_value
                      ELSE 0
                    END;
      v_discount := LEAST(GREATEST(v_discount, 0), v_list);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'plan_name',       v_plan.name,
    'billing_cycle',   p_billing_cycle,
    'list_price',      v_list,
    'discount_amount', v_discount,
    'final_price',     GREATEST(v_list - v_discount, 0),
    'voucher',         CASE WHEN v.id IS NOT NULL AND v_error IS NULL THEN jsonb_build_object(
                         'id', v.id, 'code', v.code,
                         'discount_type', v.discount_type, 'discount_value', v.discount_value
                       ) END,
    'voucher_error',   v_error,
    'min_amount',      CASE WHEN v_error = 'MIN_AMOUNT' THEN v.min_amount END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.subscription_quote(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.subscription_quote(uuid, text, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Activar um plano a 0 MZN com um voucher de 100%
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activate_plan_with_voucher(
  p_company_id    uuid,
  p_plan_name     text,
  p_billing_cycle text,
  p_voucher_code  text
)
RETURNS public.subscription_periods
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code  text := upper(trim(COALESCE(p_voucher_code, '')));
  v_id    uuid;
  v_quote jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sessão não autenticada.' USING ERRCODE = '42501';
  END IF;
  IF v_code = '' THEN
    RAISE EXCEPTION 'Indique o código do voucher.' USING ERRCODE = '22023', DETAIL = 'VOUCHER_INVALID';
  END IF;

  -- Bloqueia o voucher: dois pedidos em simultâneo não passam ambos o limite de usos.
  SELECT id INTO v_id FROM public.vouchers WHERE upper(code) = v_code LIMIT 1 FOR UPDATE;

  -- Valida o acesso à empresa, o plano e o voucher.
  v_quote := public.subscription_quote(p_company_id, p_plan_name, p_billing_cycle, v_code);

  IF v_quote -> 'voucher' IS NULL OR jsonb_typeof(v_quote -> 'voucher') = 'null' THEN
    RAISE EXCEPTION 'Voucher inválido.'
      USING ERRCODE = 'P0001', DETAIL = 'VOUCHER_' || COALESCE(v_quote ->> 'voucher_error', 'INVALID');
  END IF;
  IF (v_quote ->> 'final_price')::numeric > 0 THEN
    RAISE EXCEPTION 'Este voucher não cobre o valor total do plano.'
      USING ERRCODE = 'P0001', DETAIL = 'VOUCHER_NOT_FULL';
  END IF;

  INSERT INTO public.voucher_redemptions (voucher_id, company_id, user_id, discount_applied, redeemed_at)
  VALUES (v_id, p_company_id, auth.uid(), (v_quote ->> 'discount_amount')::numeric, now());

  UPDATE public.vouchers
     SET uses_count = COALESCE(uses_count, 0) + 1, updated_at = now()
   WHERE id = v_id;

  RETURN public.subscription_enqueue_period_core(
    p_company_id, p_plan_name, p_billing_cycle, 0, 'MZN',
    'voucher', NULL, 'voucher', false, false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.activate_plan_with_voucher(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activate_plan_with_voucher(uuid, text, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. redeem_voucher: só o servidor (sislog-webhook, depois do pagamento)
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.redeem_voucher(uuid, uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_voucher(uuid, uuid, uuid, numeric) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Políticas
-- ---------------------------------------------------------------------------
-- Vouchers: só o back office os lê. A validação passa por subscription_quote.
DROP POLICY IF EXISTS "Authenticated users can view active vouchers" ON public.vouchers;

-- Resgates: só o servidor os cria.
DROP POLICY IF EXISTS "Users can insert redemptions" ON public.voucher_redemptions;

-- Pagamentos de subscrição: só o back office (atribuição manual de planos) e o
-- service role (process-subscription-payment) os criam.
DROP POLICY IF EXISTS "Users can insert subscription payments for their companies" ON public.subscription_payments;
DROP POLICY IF EXISTS "Admins can insert subscription payments" ON public.subscription_payments;
CREATE POLICY "Admins can insert subscription payments"
  ON public.subscription_payments FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());
