/*
  Endurecimento de segurança da base de dados (auditoria de 2026-11-30).

   1. Procura de utilizadores por e-mail: get_user_id_by_email deixa de ser
      chamável pelo cliente; company_member_user_id só responde ao dono/admin
      da empresa e só sobre membros dessa empresa.
   2. is_company_member respeita company_users.is_active (membro desactivado
      perde o acesso aos dados) e passa a ter search_path fixo.
   3. companies: status, closed_at e pos_trial só mudam no back office.
   4. Facturas emitidas: não se alteram nem se apagam directamente pela API.
   5. Linhas de factura: só em rascunhos, e só com produtos da própria empresa.
   6. Dados de demonstração: não se carregam nem se removem numa empresa que já
      tem documentos fiscais reais.
   7. Alertas do assistente: só para empresas a que quem chama tem acesso.
   8. Auditoria: o IP deixa de vir de um cabeçalho que o cliente controla.
   9. make_user_admin: só promove contas que existem.
  10. POS: limite de tentativas do PIN de autorização do gerente.
  11. Documentos da empresa: bucket privado, com políticas por empresa.

  Nos pontos 3 a 5, "directamente pela API" = pedido do cliente (papel
  authenticated/anon, fora de qualquer outro trigger). As funções SECURITY
  DEFINER (POS, anulação, recibos, demonstração), o service role e as
  eliminações em cascata continuam a funcionar como antes.
*/

-- ---------------------------------------------------------------------------
-- 1. Procura de utilizadores por e-mail
-- ---------------------------------------------------------------------------
-- Qualquer pessoa (até sem sessão) obtinha o id de uma conta a partir do e-mail.
REVOKE ALL ON FUNCTION public.get_user_id_by_email(text) FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.get_user_id_by_email(text) SET search_path = public;

CREATE OR REPLACE FUNCTION public.company_member_user_id(p_company_id uuid, p_email text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid;
BEGIN
  IF NOT (
    public.is_admin()
    OR EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company_id AND c.user_id = auth.uid())
    OR public.has_company_role(p_company_id, ARRAY['owner', 'admin'])
  ) THEN
    RETURN NULL;
  END IF;

  SELECT cu.user_id INTO v_user
    FROM public.company_users cu
    JOIN auth.users u ON u.id = cu.user_id
   WHERE cu.company_id = p_company_id
     AND lower(u.email) = lower(trim(COALESCE(p_email, '')))
   LIMIT 1;
  RETURN v_user;
END;
$$;

REVOKE ALL ON FUNCTION public.company_member_user_id(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_member_user_id(uuid, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. is_company_member: só membros activos
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_company_member(check_company_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.company_users cu
     WHERE cu.company_id = check_company_id
       AND cu.user_id = auth.uid()
       AND COALESCE(cu.is_active, true)
  ) OR EXISTS (
    -- O dono nunca perde o acesso à sua empresa.
    SELECT 1 FROM public.companies c
     WHERE c.id = check_company_id
       AND c.user_id = auth.uid()
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. companies: colunas reservadas ao back office
-- ---------------------------------------------------------------------------
-- O dono pode editar a empresa, mas não reactivar uma empresa suspensa/encerrada
-- nem ligar o POS do período de teste. O valor enviado é ignorado (não dá erro:
-- os formulários enviam a linha inteira).
CREATE OR REPLACE FUNCTION public.guard_company_reserved_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR pg_trigger_depth() > 1 OR public.is_admin() THEN
    RETURN NEW;
  END IF;
  NEW.status    := OLD.status;
  NEW.closed_at := OLD.closed_at;
  NEW.pos_trial := OLD.pos_trial;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS a_guard_company_reserved_columns ON public.companies;
CREATE TRIGGER a_guard_company_reserved_columns
  BEFORE UPDATE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.guard_company_reserved_columns();

-- ---------------------------------------------------------------------------
-- 4. Facturas emitidas são imutáveis
-- ---------------------------------------------------------------------------
-- Depois de sair de rascunho, o cliente só pode:
--   * mudar o estado entre pendente / vencida / paga, ou anular (as regras da
--     anulação estão em prevent_invalid_invoice_annulment);
--   * pôr os valores pagos/pendentes a zero ao anular;
--   * contar impressões (print_count).
-- Tudo o resto (cliente, datas, totais, numeração) fica como foi emitido.
-- O nome começa por "a00_" para correr antes dos outros triggers BEFORE, e
-- comparar exactamente o que o cliente enviou.
CREATE OR REPLACE FUNCTION public.guard_issued_invoice()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c_free CONSTANT text[] := ARRAY['status', 'amount_paid', 'amount_pending', 'print_count', 'updated_at'];
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR pg_trigger_depth() > 1 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF OLD.status = 'rascunho' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Uma factura emitida não pode ser eliminada. Utilize a anulação.'
      USING ERRCODE = 'P0001', DETAIL = 'INVOICE_LOCKED';
  END IF;

  IF NEW.status = 'rascunho' THEN
    RAISE EXCEPTION 'Uma factura emitida não pode voltar a rascunho.'
      USING ERRCODE = 'P0001', DETAIL = 'INVOICE_LOCKED';
  END IF;
  IF OLD.status = 'anulada' AND NEW.status <> 'anulada' THEN
    RAISE EXCEPTION 'Uma factura anulada não pode ser reactivada.'
      USING ERRCODE = 'P0001', DETAIL = 'INVOICE_LOCKED';
  END IF;

  -- Valores pagos/pendentes: são calculados pelos recibos; aqui só a anulação os zera.
  IF (NEW.amount_paid IS DISTINCT FROM OLD.amount_paid OR NEW.amount_pending IS DISTINCT FROM OLD.amount_pending)
     AND NOT (NEW.status = 'anulada' AND COALESCE(NEW.amount_paid, 0) = 0 AND COALESCE(NEW.amount_pending, 0) = 0) THEN
    RAISE EXCEPTION 'Os valores pagos de uma factura emitida não podem ser alterados directamente.'
      USING ERRCODE = 'P0001', DETAIL = 'INVOICE_LOCKED';
  END IF;

  IF (to_jsonb(NEW) - c_free) IS DISTINCT FROM (to_jsonb(OLD) - c_free) THEN
    RAISE EXCEPTION 'Uma factura emitida não pode ser alterada.'
      USING ERRCODE = 'P0001', DETAIL = 'INVOICE_LOCKED';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS a00_guard_issued_invoice ON public.invoices;
CREATE TRIGGER a00_guard_issued_invoice
  BEFORE UPDATE OR DELETE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.guard_issued_invoice();

-- ---------------------------------------------------------------------------
-- 5. Linhas de factura
-- ---------------------------------------------------------------------------
-- A aplicação cria a factura (já emitida) e só depois insere as linhas. Por
-- isso a inserção numa factura emitida é aceite nos primeiros 10 minutos e
-- enquanto a soma das linhas não ultrapassar o subtotal com que foi emitida.
CREATE OR REPLACE FUNCTION public.guard_invoice_items()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_inv   record;
  v_lines numeric;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR pg_trigger_depth() > 1 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.invoice_id IS DISTINCT FROM OLD.invoice_id THEN
    RAISE EXCEPTION 'Uma linha não pode mudar de factura.'
      USING ERRCODE = 'P0001', DETAIL = 'INVOICE_LOCKED';
  END IF;

  SELECT i.status, i.company_id, i.subtotal, i.created_at INTO v_inv
    FROM public.invoices i
   WHERE i.id = COALESCE(NEW.invoice_id, OLD.invoice_id);
  IF NOT FOUND THEN
    -- Sem acesso à factura: a política de RLS recusa a escrita.
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- O produto tem de ser da empresa da factura.
  IF TG_OP <> 'DELETE' AND NEW.product_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id)
     AND NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = NEW.product_id AND p.company_id = v_inv.company_id) THEN
    RAISE EXCEPTION 'O produto não pertence a esta empresa.'
      USING ERRCODE = '42501', DETAIL = 'PRODUCT_NOT_IN_COMPANY';
  END IF;

  IF v_inv.status = 'rascunho' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' AND v_inv.created_at > now() - interval '10 minutes' THEN
    SELECT COALESCE(sum(ii.subtotal), 0) INTO v_lines
      FROM public.invoice_items ii
     WHERE ii.invoice_id = NEW.invoice_id;
    IF v_lines + COALESCE(NEW.subtotal, 0) <= COALESCE(v_inv.subtotal, 0) + 0.05 THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'As linhas de uma factura emitida não podem ser alteradas.'
    USING ERRCODE = 'P0001', DETAIL = 'INVOICE_LOCKED';
END;
$$;

DROP TRIGGER IF EXISTS a00_guard_invoice_items ON public.invoice_items;
CREATE TRIGGER a00_guard_invoice_items
  BEFORE INSERT OR UPDATE OR DELETE ON public.invoice_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_invoice_items();

-- ---------------------------------------------------------------------------
-- 6. Dados de demonstração e documentos fiscais reais
-- ---------------------------------------------------------------------------
-- remove_demo_data apaga TUDO o que a empresa tem. Uma empresa que já esteve num
-- plano pago e emitiu facturas fora do período de teste tem documentos fiscais
-- reais: não se lhe carrega a demonstração nem se lhe apaga o que tem.
CREATE OR REPLACE FUNCTION public.company_has_real_fiscal_documents(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
           SELECT 1 FROM public.subscription_periods sp
            WHERE sp.company_id = p_company_id AND sp.cancelled_at IS NULL)
     AND EXISTS (
           SELECT 1 FROM public.invoices i
            WHERE i.company_id = p_company_id
              AND NOT i.is_demo AND NOT i.is_trial
              AND i.status <> 'rascunho');
$$;

REVOKE ALL ON FUNCTION public.company_has_real_fiscal_documents(uuid) FROM PUBLIC, anon, authenticated;

-- As funções actuais passam a internas (…_unchecked) e as públicas validam primeiro.
-- NOTA: uma migração futura que altere a lógica deve recriar as …_unchecked.
DO $$
BEGIN
  IF to_regprocedure('public.seed_demo_data_unchecked(uuid, text)') IS NULL THEN
    ALTER FUNCTION public.seed_demo_data(uuid, text) RENAME TO seed_demo_data_unchecked;
  END IF;
  IF to_regprocedure('public.remove_demo_data_unchecked(uuid)') IS NULL THEN
    ALTER FUNCTION public.remove_demo_data(uuid) RENAME TO remove_demo_data_unchecked;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.seed_demo_data_unchecked(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.remove_demo_data_unchecked(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.seed_demo_data(p_company_id uuid, p_business_type text DEFAULT 'services')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF public.company_has_real_fiscal_documents(p_company_id) THEN
    RAISE EXCEPTION 'Esta empresa já tem documentos fiscais emitidos: não é possível carregar dados de demonstração.'
      USING ERRCODE = 'P0001', DETAIL = 'HAS_REAL_DOCUMENTS';
  END IF;
  RETURN public.seed_demo_data_unchecked(p_company_id, p_business_type);
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_demo_data(p_company_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.company_has_real_fiscal_documents(p_company_id) THEN
    RAISE EXCEPTION 'Esta empresa já tem documentos fiscais emitidos: a limpeza apagaria facturas reais. Contacte o suporte.'
      USING ERRCODE = 'P0001', DETAIL = 'HAS_REAL_DOCUMENTS';
  END IF;
  RETURN public.remove_demo_data_unchecked(p_company_id);
END;
$$;

REVOKE ALL ON FUNCTION public.seed_demo_data(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_demo_data(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seed_demo_data(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_demo_data(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Alertas do assistente
-- ---------------------------------------------------------------------------
-- generate_ai_alerts e ai_resolve_stale_alerts aceitavam qualquer empresa.
DO $$
BEGIN
  IF to_regprocedure('public.generate_ai_alerts_unchecked(uuid)') IS NULL THEN
    ALTER FUNCTION public.generate_ai_alerts(uuid) RENAME TO generate_ai_alerts_unchecked;
  END IF;
  IF to_regprocedure('public.ai_resolve_stale_alerts_unchecked(uuid)') IS NULL THEN
    ALTER FUNCTION public.ai_resolve_stale_alerts(uuid) RENAME TO ai_resolve_stale_alerts_unchecked;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.generate_ai_alerts_unchecked(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_resolve_stale_alerts_unchecked(uuid) FROM PUBLIC, anon, authenticated;

-- Sem sessão (pg_cron, service role) corre para qualquer empresa; com sessão,
-- só para as empresas do utilizador.
CREATE OR REPLACE FUNCTION public.generate_ai_alerts(p_company_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.ai_guard(p_company_id);
  END IF;
  RETURN public.generate_ai_alerts_unchecked(p_company_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.ai_resolve_stale_alerts(p_company_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND COALESCE(auth.role(), '') <> 'service_role' THEN
    PERFORM public.ai_guard(p_company_id);
  END IF;
  RETURN public.ai_resolve_stale_alerts_unchecked(p_company_id);
END;
$$;

REVOKE ALL ON FUNCTION public.generate_ai_alerts(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ai_resolve_stale_alerts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_ai_alerts(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ai_resolve_stale_alerts(uuid) TO authenticated, service_role;

-- Funções internas que só tinham REVOKE … FROM public.
REVOKE ALL ON FUNCTION public.generate_ai_alerts_all() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_upsert_alert(uuid, text, text, text, text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_assert_quota(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_ai_alerts_all() TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_assert_quota(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 8. Auditoria: IP do pedido
-- ---------------------------------------------------------------------------
-- x-forwarded-for começa pelo que o cliente enviar; cf-connecting-ip é escrito
-- pela Cloudflare (à frente do Supabase) e não pode ser forjado pelo cliente.
CREATE OR REPLACE FUNCTION public.audit_request_ip()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_headers json;
  v_ip text;
BEGIN
  BEGIN
    v_headers := NULLIF(current_setting('request.headers', true), '')::json;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;
  IF v_headers IS NULL THEN
    RETURN NULL;
  END IF;

  v_ip := COALESCE(
    NULLIF(trim(v_headers->>'cf-connecting-ip'), ''),
    NULLIF(trim(v_headers->>'x-real-ip'), ''),
    NULLIF(trim(split_part(v_headers->>'x-forwarded-for', ',', 1)), '')
  );
  RETURN left(v_ip, 64);
END;
$$;

-- ---------------------------------------------------------------------------
-- 9. make_user_admin: só contas existentes
-- ---------------------------------------------------------------------------
-- Antes, sem conta com esse e-mail, promovia qualquer perfil cujo campo e-mail
-- (editável pelo próprio) coincidisse.
CREATE OR REPLACE FUNCTION public.make_user_admin(target_email text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_actor uuid := (SELECT auth.uid());
BEGIN
  IF v_actor IS NOT NULL AND NOT COALESCE(
       (SELECT role = 'admin' FROM public.profiles WHERE id = v_actor),
       false
     ) THEN
    RAISE EXCEPTION 'Apenas administradores da plataforma podem conceder acesso ao back office.'
      USING ERRCODE = 'P0001', DETAIL = 'FORBIDDEN_ADMIN_PROMOTION';
  END IF;

  SELECT id INTO v_user_id
    FROM auth.users
   WHERE lower(email) = lower(trim(target_email))
   LIMIT 1;

  IF v_user_id IS NULL THEN
    RETURN false;
  END IF;

  INSERT INTO public.profiles (id, email, role, full_name)
  VALUES (
    v_user_id,
    lower(trim(target_email)),
    'admin',
    COALESCE(
      (SELECT raw_user_meta_data->>'full_name' FROM auth.users WHERE id = v_user_id),
      split_part(target_email, '@', 1)
    )
  )
  ON CONFLICT (id) DO UPDATE
  SET role = 'admin',
      email = EXCLUDED.email,
      updated_at = now();

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.make_user_admin(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.make_user_admin(text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 10. POS: tentativas do PIN de autorização
-- ---------------------------------------------------------------------------
-- O PIN do operador já bloqueava ao fim de 5 erros; o PIN de autorização do
-- gerente (anular venda, nota de crédito, movimento de caixa…) não tinha
-- limite. Passa a contar por operador que pede a autorização: 5 erros
-- bloqueiam os pedidos de autorização desse operador durante 15 minutos.
ALTER TABLE public.pos_staff
  ADD COLUMN IF NOT EXISTS auth_failures integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS auth_locked_until timestamptz;

CREATE OR REPLACE FUNCTION public._pos_require(
  p_company_id uuid,
  p_terminal_id uuid,
  p_staff_id uuid,
  p_role text,
  p_permissions jsonb,
  p_action text,
  p_auth_pin text,
  p_details jsonb DEFAULT NULL,
  p_invoice_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_manager uuid;
  v_session uuid;
BEGIN
  IF public._pos_role_allows(p_role, p_permissions, p_action) THEN
    RETURN p_staff_id;
  END IF;

  IF p_auth_pin IS NULL OR btrim(p_auth_pin) = '' THEN
    RAISE EXCEPTION 'Esta operação precisa da autorização de um gerente.'
      USING ERRCODE = 'P0001', DETAIL = 'POS_AUTH_REQUIRED', HINT = p_action;
  END IF;

  IF EXISTS (SELECT 1 FROM pos_staff s WHERE s.id = p_staff_id AND s.auth_locked_until > now()) THEN
    RAISE EXCEPTION 'Demasiadas tentativas de autorização. Aguarde 15 minutos ou peça ao gerente para entrar com o seu PIN.'
      USING ERRCODE = 'P0001', DETAIL = 'POS_AUTH_LOCKED', HINT = p_action;
  END IF;

  SELECT s.id INTO v_manager
    FROM pos_staff s
   WHERE s.company_id = p_company_id
     AND s.is_active
     AND s.pin_hash IS NOT NULL
     AND (s.locked_until IS NULL OR s.locked_until < now())
     AND public._pos_role_allows(s.role, s.permissions, p_action)
     AND s.pin_hash = crypt(p_auth_pin, s.pin_hash)
   LIMIT 1;

  IF v_manager IS NULL THEN
    -- A contagem do erro é feita em _pos_auth_failure (ver os wrappers abaixo):
    -- esta excepção desfaz tudo o que a operação já tinha escrito.
    RAISE EXCEPTION 'PIN de autorização inválido.'
      USING ERRCODE = 'P0001', DETAIL = 'POS_AUTH_INVALID', HINT = p_action;
  END IF;

  UPDATE pos_staff
     SET auth_failures = 0, auth_locked_until = NULL
   WHERE id = p_staff_id AND (auth_failures <> 0 OR auth_locked_until IS NOT NULL);

  SELECT id INTO v_session FROM pos_sessions WHERE terminal_id = p_terminal_id AND status = 'open';

  INSERT INTO pos_authorizations (company_id, terminal_id, session_id, action, requested_by, authorized_by, invoice_id, details)
  VALUES (p_company_id, p_terminal_id, v_session, p_action, p_staff_id, v_manager, p_invoice_id, p_details);

  RETURN v_manager;
END;
$$;

REVOKE ALL ON FUNCTION public._pos_require(uuid, uuid, uuid, text, jsonb, text, text, jsonb, uuid) FROM PUBLIC, anon, authenticated;

-- Regista um PIN de autorização errado e devolve o erro SEM lançar excepção,
-- para que a contagem fique gravada. O PostgREST responde 400 com este corpo,
-- que tem a forma de um erro do Postgres (message / details / hint / code).
CREATE OR REPLACE FUNCTION public._pos_auth_failure(p_token text, p_message text, p_hint text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_staff uuid;
BEGIN
  BEGIN
    SELECT c.staff_id INTO v_staff FROM public._pos_ctx(p_token) c;
  EXCEPTION WHEN OTHERS THEN
    v_staff := NULL;
  END;

  IF v_staff IS NOT NULL THEN
    UPDATE pos_staff
       SET auth_locked_until = CASE WHEN auth_failures + 1 >= 5 THEN now() + interval '15 minutes' ELSE auth_locked_until END,
           auth_failures     = CASE WHEN auth_failures + 1 >= 5 THEN 0 ELSE auth_failures + 1 END
     WHERE id = v_staff;
  END IF;

  PERFORM set_config('response.status', '400', true);
  RETURN jsonb_build_object(
    'code', 'P0001',
    'message', COALESCE(p_message, 'PIN de autorização inválido.'),
    'details', 'POS_AUTH_INVALID',
    'hint', p_hint
  );
END;
$$;

REVOKE ALL ON FUNCTION public._pos_auth_failure(text, text, text) FROM PUBLIC, anon, authenticated;

-- As 8 funções que aceitam p_auth_pin passam a internas (_…_core) e ganham um
-- wrapper com o mesmo nome e argumentos, que apanha o erro do PIN.
-- NOTA: uma migração futura que altere uma destas funções deve recriar a _…_core.
DO $$
DECLARE
  f record;
  v_core text;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('pos_cash_movement',
       'text, text, numeric, text, text, text',
       'p_token text, p_type text, p_amount numeric, p_reason text, p_notes text DEFAULT NULL, p_auth_pin text DEFAULT NULL',
       'p_token, p_type, p_amount, p_reason, p_notes, p_auth_pin', false),
      ('pos_close_session',
       'text, numeric, jsonb, text, text',
       'p_token text, p_counted_cash numeric, p_denominations jsonb DEFAULT NULL, p_notes text DEFAULT NULL, p_auth_pin text DEFAULT NULL',
       'p_token, p_counted_cash, p_denominations, p_notes, p_auth_pin', false),
      ('pos_issue_fr',
       'text, jsonb, text',
       'p_token text, p_payload jsonb, p_auth_pin text DEFAULT NULL',
       'p_token, p_payload, p_auth_pin', false),
      ('pos_void_fr',
       'text, uuid, text, text',
       'p_token text, p_invoice_id uuid, p_reason text, p_auth_pin text DEFAULT NULL',
       'p_token, p_invoice_id, p_reason, p_auth_pin', false),
      ('pos_issue_nc',
       'text, uuid, jsonb, text, text, text',
       'p_token text, p_invoice_id uuid, p_lines jsonb, p_reason text, p_refund_method text DEFAULT NULL, p_auth_pin text DEFAULT NULL',
       'p_token, p_invoice_id, p_lines, p_reason, p_refund_method, p_auth_pin', false),
      ('pos_order_update_line',
       'text, uuid, numeric, text, text, text',
       'p_token text, p_line_id uuid, p_quantity numeric, p_notes text DEFAULT NULL, p_reason text DEFAULT NULL, p_auth_pin text DEFAULT NULL',
       'p_token, p_line_id, p_quantity, p_notes, p_reason, p_auth_pin', false),
      ('pos_order_cancel',
       'text, uuid, text, text',
       'p_token text, p_order_id uuid, p_reason text DEFAULT NULL, p_auth_pin text DEFAULT NULL',
       'p_token, p_order_id, p_reason, p_auth_pin', true),
      ('pos_checkout_order',
       'text, uuid, jsonb, text',
       'p_token text, p_order_id uuid, p_payload jsonb, p_auth_pin text DEFAULT NULL',
       'p_token, p_order_id, p_payload, p_auth_pin', false)
    ) AS t(fname, argtypes, argdecl, argcall, returns_void)
  LOOP
    v_core := '_' || f.fname || '_core';

    IF to_regprocedure(format('public.%I(%s)', v_core, f.argtypes)) IS NULL THEN
      EXECUTE format('ALTER FUNCTION public.%I(%s) RENAME TO %I', f.fname, f.argtypes, v_core);
    END IF;
    EXECUTE format('REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC, anon, authenticated', v_core, f.argtypes);

    -- pos_order_cancel devolvia void; o wrapper devolve jsonb (null em caso de
    -- sucesso) para poder devolver o erro do PIN.
    EXECUTE format($f$
      CREATE OR REPLACE FUNCTION public.%1$I(%2$s)
      RETURNS jsonb
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = public, extensions
      AS $body$
      DECLARE
        v_detail  text;
        v_message text;
        v_hint    text;
      BEGIN
        %3$s
      EXCEPTION WHEN raise_exception THEN
        GET STACKED DIAGNOSTICS
          v_detail  = PG_EXCEPTION_DETAIL,
          v_message = MESSAGE_TEXT,
          v_hint    = PG_EXCEPTION_HINT;
        IF v_detail = 'POS_AUTH_INVALID' THEN
          RETURN public._pos_auth_failure(p_token, v_message, v_hint);
        END IF;
        RAISE;
      END;
      $body$
    $f$,
      f.fname,
      f.argdecl,
      CASE WHEN f.returns_void
           THEN format('PERFORM public.%I(%s); RETURN NULL;', v_core, f.argcall)
           ELSE format('RETURN public.%I(%s);', v_core, f.argcall)
      END
    );

    EXECUTE format('REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC, anon', f.fname, f.argtypes);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO authenticated', f.fname, f.argtypes);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 11. Documentos da empresa (bucket company-documents)
-- ---------------------------------------------------------------------------
-- Os documentos (NUIT, início de actividade, certidões) ficam em
-- <company_id>/<tipo>_<timestamp>.<ext>. O bucket passa a privado: a aplicação
-- já os abre com URLs assinadas. Leitura: membros da empresa e back office.
-- Escrita: dono da empresa ou membro com papel owner/admin/manager.
DO $$
DECLARE
  p record;
BEGIN
  INSERT INTO storage.buckets (id, name, public)
  VALUES ('company-documents', 'company-documents', false)
  ON CONFLICT (id) DO UPDATE SET public = false;

  DROP POLICY IF EXISTS "Company members can read company documents" ON storage.objects;
  CREATE POLICY "Company members can read company documents"
    ON storage.objects FOR SELECT
    TO authenticated
    USING (
      bucket_id = 'company-documents'
      AND (
        public.is_admin()
        OR EXISTS (
          SELECT 1 FROM public.company_users cu
          WHERE cu.company_id::text = (storage.foldername(name))[1]
            AND cu.user_id = auth.uid()
            AND COALESCE(cu.is_active, true)
        )
        OR EXISTS (
          SELECT 1 FROM public.companies c
          WHERE c.id::text = (storage.foldername(name))[1]
            AND c.user_id = auth.uid()
        )
      )
    );

  DROP POLICY IF EXISTS "Company managers can upload company documents" ON storage.objects;
  CREATE POLICY "Company managers can upload company documents"
    ON storage.objects FOR INSERT
    TO authenticated
    WITH CHECK (
      bucket_id = 'company-documents'
      AND (
        EXISTS (
          SELECT 1 FROM public.company_users cu
          WHERE cu.company_id::text = (storage.foldername(name))[1]
            AND cu.user_id = auth.uid()
            AND COALESCE(cu.is_active, true)
            AND cu.role IN ('owner', 'admin', 'manager')
        )
        OR EXISTS (
          SELECT 1 FROM public.companies c
          WHERE c.id::text = (storage.foldername(name))[1]
            AND c.user_id = auth.uid()
        )
      )
    );

  DROP POLICY IF EXISTS "Company managers can update company documents" ON storage.objects;
  CREATE POLICY "Company managers can update company documents"
    ON storage.objects FOR UPDATE
    TO authenticated
    USING (
      bucket_id = 'company-documents'
      AND (
        EXISTS (
          SELECT 1 FROM public.company_users cu
          WHERE cu.company_id::text = (storage.foldername(name))[1]
            AND cu.user_id = auth.uid()
            AND COALESCE(cu.is_active, true)
            AND cu.role IN ('owner', 'admin', 'manager')
        )
        OR EXISTS (
          SELECT 1 FROM public.companies c
          WHERE c.id::text = (storage.foldername(name))[1]
            AND c.user_id = auth.uid()
        )
      )
    );

  DROP POLICY IF EXISTS "Company managers can delete company documents" ON storage.objects;
  CREATE POLICY "Company managers can delete company documents"
    ON storage.objects FOR DELETE
    TO authenticated
    USING (
      bucket_id = 'company-documents'
      AND (
        EXISTS (
          SELECT 1 FROM public.company_users cu
          WHERE cu.company_id::text = (storage.foldername(name))[1]
            AND cu.user_id = auth.uid()
            AND COALESCE(cu.is_active, true)
            AND cu.role IN ('owner', 'admin', 'manager')
        )
        OR EXISTS (
          SELECT 1 FROM public.companies c
          WHERE c.id::text = (storage.foldername(name))[1]
            AND c.user_id = auth.uid()
        )
      )
    );

  -- As políticas deste bucket criadas no painel não estão nas migrações. Se
  -- alguma for mais larga do que as de cima (ex.: qualquer utilizador
  -- autenticado), continua a valer: são listadas aqui para revisão manual.
  FOR p IN
    SELECT policyname
      FROM pg_policies
     WHERE schemaname = 'storage' AND tablename = 'objects'
       AND (COALESCE(qual, '') ILIKE '%company-documents%' OR COALESCE(with_check, '') ILIKE '%company-documents%')
       AND policyname NOT IN (
         'Company members can read company documents',
         'Company managers can upload company documents',
         'Company managers can update company documents',
         'Company managers can delete company documents',
         'Company members can read bank documents',
         'Company managers can upload bank documents',
         'Company managers can update bank documents',
         'Company managers can delete bank documents',
         'Company members can read tax payment proofs',
         'Company managers can upload tax payment proofs',
         'Company managers can delete tax payment proofs'
       )
  LOOP
    RAISE NOTICE 'Rever a política de storage "%" (bucket company-documents): não vem das migrações.', p.policyname;
  END LOOP;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Sem permissão para gerir o storage: torne o bucket company-documents privado e crie as políticas no painel.';
END $$;
