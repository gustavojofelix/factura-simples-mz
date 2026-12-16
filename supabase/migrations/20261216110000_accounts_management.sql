/*
  Gestão de contas (Subscritores) no back office.

  1. admin_accounts_overview: lista de contas com o dono, o estado e os
     contribuintes. Inclui "Sem conta" (subscritores antigos que nunca criaram a
     conta) e deixa de fora convidados e administradores da plataforma.
  2. admin_set_account_status: suspender/reactivar a conta inteira.
  3. Conta suspensa = ninguém entra: is_company_member e has_company_role (a base
     das políticas de acesso) e o contexto do POS passam a verificar a conta.
     Antes só o dono era bloqueado; os convidados continuavam a trabalhar.
  4. Uma conta tem pelo menos um contribuinte: o último não se elimina.

  Idempotente: pode voltar a correr.
*/

-- ---------------------------------------------------------------------------
-- 1. Conta suspensa
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.company_account_suspended(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.companies c
      JOIN public.accounts a ON a.id = c.account_id
     WHERE c.id = p_company_id
       AND a.status = 'suspended'
  );
$$;

REVOKE ALL ON FUNCTION public.company_account_suspended(uuid) FROM PUBLIC, anon, authenticated;

-- Igual à versão de 20261130110000, mais a verificação da conta.
CREATE OR REPLACE FUNCTION public.is_company_member(check_company_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN (
    EXISTS (
      SELECT 1 FROM public.company_users cu
       WHERE cu.company_id = check_company_id
         AND cu.user_id = auth.uid()
         AND COALESCE(cu.is_active, true)
    ) OR EXISTS (
      SELECT 1 FROM public.companies c
       WHERE c.id = check_company_id
         AND c.user_id = auth.uid()
    )
  ) AND NOT public.company_account_suspended(check_company_id);
END;
$$;

-- Igual à versão de 20260930105000, mais a verificação da conta.
CREATE OR REPLACE FUNCTION public.has_company_role(p_company_id uuid, p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    (
      'owner' = ANY (p_roles) AND EXISTS (
        SELECT 1 FROM public.companies c
         WHERE c.id = p_company_id AND c.user_id = auth.uid()
      )
    ) OR EXISTS (
      SELECT 1 FROM public.company_users cu
       WHERE cu.company_id = p_company_id
         AND cu.user_id = auth.uid()
         AND COALESCE(cu.is_active, true)
         AND cu.role = ANY (p_roles)
    )
  ) AND NOT public.company_account_suspended(p_company_id);
$$;

GRANT EXECUTE ON FUNCTION public.has_company_role(uuid, text[]) TO authenticated;

-- Igual à versão de 20261103120000, mais a verificação da conta.
CREATE OR REPLACE FUNCTION public._pos_ctx(p_token text)
RETURNS TABLE (
  terminal_id uuid,
  terminal_name text,
  company_id uuid,
  staff_id uuid,
  staff_name text,
  staff_role text,
  staff_permissions jsonb,
  staff_user_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_terminal pos_terminals%ROWTYPE;
  v_access jsonb;
BEGIN
  v_terminal := public.pos_current_terminal();
  IF v_terminal.id IS NULL THEN
    RAISE EXCEPTION 'Este dispositivo não está emparelhado ou foi revogado.'
      USING ERRCODE = '42501', DETAIL = 'POS_TERMINAL_REVOKED';
  END IF;

  IF public.company_account_suspended(v_terminal.company_id) THEN
    RAISE EXCEPTION 'A conta desta empresa está suspensa. Contacte o suporte.'
      USING ERRCODE = 'P0001', DETAIL = 'POS_NOT_ALLOWED';
  END IF;

  v_access := public.company_pos_access(v_terminal.company_id);
  IF NOT COALESCE((v_access ->> 'allowed')::boolean, false) THEN
    RAISE EXCEPTION 'O Ponto de Venda não está disponível: verifique o plano e a subscrição da empresa.'
      USING ERRCODE = 'P0001', DETAIL = 'POS_NOT_ALLOWED';
  END IF;

  RETURN QUERY
  SELECT v_terminal.id, v_terminal.name, v_terminal.company_id,
         s.id, s.name, s.role, s.permissions, s.user_id
    FROM pos_operator_sessions os
    JOIN pos_staff s ON s.id = os.staff_id
   WHERE os.token_hash = encode(digest(COALESCE(p_token, ''), 'sha256'), 'hex')
     AND os.terminal_id = v_terminal.id
     AND os.revoked_at IS NULL
     AND os.expires_at > now()
     AND s.is_active;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'A sessão do operador terminou. Introduza o PIN novamente.'
      USING ERRCODE = '42501', DETAIL = 'POS_OPERATOR_EXPIRED';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._pos_ctx(text) FROM PUBLIC, anon, authenticated;

-- Donos já suspensos: a conta passa a acompanhar.
UPDATE public.accounts a
   SET status = 'suspended'
  FROM public.profiles p
 WHERE p.id = a.owner_user_id
   AND p.status = 'suspended'
   AND a.status <> 'suspended';

-- ---------------------------------------------------------------------------
-- 2. Suspender / reactivar a conta (back office)
-- ---------------------------------------------------------------------------
-- Recebe o dono, e não a conta, para servir também quem está "Sem conta".
CREATE OR REPLACE FUNCTION public.admin_set_account_status(p_owner_id uuid, p_status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Apenas administradores da plataforma.' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('active', 'suspended') THEN
    RAISE EXCEPTION 'Estado inválido.' USING ERRCODE = '22023';
  END IF;
  IF p_owner_id = auth.uid() AND p_status = 'suspended' THEN
    RAISE EXCEPTION 'Não pode suspender o seu próprio acesso.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM accounts WHERE owner_user_id = p_owner_id AND slug LIKE 'eliminada-%') THEN
    RAISE EXCEPTION 'Esta conta foi eliminada pelo titular.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE accounts SET status = p_status WHERE owner_user_id = p_owner_id;
  UPDATE profiles SET status = p_status WHERE id = p_owner_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_account_status(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_account_status(uuid, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Lista de contas (back office)
-- ---------------------------------------------------------------------------
-- state: deleted | suspended | no_account | pending | active
-- pending = falta confirmar o e-mail ou definir a palavra-passe.
CREATE OR REPLACE FUNCTION public.admin_accounts_overview()
RETURNS TABLE (
  owner_id uuid,
  account_id uuid,
  account_name text,
  slug text,
  subscriber_code text,
  owner_name text,
  email text,
  phone text,
  state text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  user_count bigint,
  companies jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Apenas administradores da plataforma.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT p.id,
         a.id,
         a.name::text,
         a.slug::text,
         p.subscriber_code::text,
         p.full_name::text,
         p.email::text,
         p.phone::text,
         CASE
           WHEN a.slug LIKE 'eliminada-%' THEN 'deleted'
           WHEN a.status = 'suspended' OR p.status = 'suspended' THEN 'suspended'
           WHEN u.email_confirmed_at IS NULL
             OR u.raw_user_meta_data ->> 'needs_password' = 'true' THEN 'pending'
           WHEN a.id IS NULL THEN 'no_account'
           ELSE 'active'
         END,
         COALESCE(a.created_at, p.created_at)::timestamptz,
         u.last_sign_in_at,
         (SELECT count(DISTINCT cu.user_id)
            FROM company_users cu
            JOIN companies c ON c.id = cu.company_id
           WHERE c.user_id = p.id),
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
                    'id', c.id,
                    'name', c.name,
                    'nuit', c.nuit,
                    'company_code', c.company_code,
                    'province', c.province,
                    'status', c.status,
                    'plan', s.plan_name,
                    'plan_expiry', s.next_billing_date
                  ) ORDER BY c.created_at)
             FROM companies c
             LEFT JOIN LATERAL (
               SELECT sb.plan_name, sb.next_billing_date
                 FROM subscriptions sb
                WHERE sb.company_id = c.id
                ORDER BY (sb.status = 'active') DESC, sb.created_at DESC NULLS LAST
                LIMIT 1
             ) s ON true
            WHERE c.user_id = p.id
         ), '[]'::jsonb)
    FROM profiles p
    JOIN auth.users u ON u.id = p.id
    LEFT JOIN accounts a ON a.owner_user_id = p.id
   WHERE a.id IS NOT NULL
      OR (
        -- Sem conta: só quem não é administrador nem convidado de uma empresa.
        COALESCE(p.role, 'user') <> 'admin'
        AND NOT EXISTS (SELECT 1 FROM company_users cu WHERE cu.user_id = p.id)
      )
   ORDER BY 10 DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_accounts_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_accounts_overview() TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. Pelo menos um contribuinte por conta
-- ---------------------------------------------------------------------------
-- SECURITY INVOKER: só os pedidos directos do cliente são travados. A eliminação
-- da conta (service role) e as eliminações em cascata continuam a funcionar.
CREATE OR REPLACE FUNCTION public.prevent_last_company_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  -- Serializa eliminações simultâneas na mesma conta.
  PERFORM pg_advisory_xact_lock(hashtext('account_companies:' || OLD.account_id::text));
  IF NOT EXISTS (
    SELECT 1 FROM public.companies c
     WHERE c.account_id = OLD.account_id AND c.id <> OLD.id
  ) THEN
    RAISE EXCEPTION 'A conta tem de ter pelo menos uma empresa.'
      USING ERRCODE = 'P0001', DETAIL = 'LAST_COMPANY';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS prevent_last_company_delete ON public.companies;
CREATE TRIGGER prevent_last_company_delete
  BEFORE DELETE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.prevent_last_company_delete();

NOTIFY pgrst, 'reload schema';
