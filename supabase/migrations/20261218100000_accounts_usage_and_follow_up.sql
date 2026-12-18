/*
  Back office, Subscritores: planos expirados, última utilização e follow-up.

  admin_accounts_overview passa a devolver também:
    - last_activity_at: última utilização da conta. O último login não chega,
      porque a sessão fica guardada: quem usa a aplicação todos os dias pode
      ter entrado uma única vez há meses. Conta o login, a renovação da sessão,
      a auditoria (do dono e dos convidados) e as facturas emitidas (inclui POS).
    - last_follow_up_at: último e-mail de acompanhamento enviado com sucesso
      (função admin-follow-up, registado em email_log).
    - language: língua do dono, para sugerir o texto do e-mail.
    - companies[].plan_status: estado da subscrição.

  O resto é igual a 20261216110000. Mudar as colunas devolvidas obriga a
  recriar a função. Idempotente: pode voltar a correr.
*/

BEGIN;

DROP FUNCTION IF EXISTS public.admin_accounts_overview();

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
  last_activity_at timestamptz,
  last_follow_up_at timestamptz,
  language text,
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
         -- GREATEST ignora os valores NULL.
         GREATEST(
           u.last_sign_in_at,
           (SELECT max(COALESCE(se.refreshed_at AT TIME ZONE 'UTC', se.created_at))
              FROM auth.sessions se
             WHERE se.user_id = p.id),
           (SELECT max(al.created_at) FROM audit_logs al WHERE al.user_id = p.id),
           (SELECT max(al.created_at)
              FROM companies c
              JOIN company_users cu ON cu.company_id = c.id
              JOIN audit_logs al ON al.company_id = c.id AND al.user_id = cu.user_id
             WHERE c.user_id = p.id),
           (SELECT max(i.created_at)
              FROM companies c
              JOIN invoices i ON i.company_id = c.id
             WHERE c.user_id = p.id AND NOT i.is_demo)
         )::timestamptz,
         (SELECT max(el.created_at)
            FROM email_log el
           WHERE el.related_table = 'profiles'
             AND el.related_id = p.id::text
             AND el.kind = 'account_follow_up'
             AND el.status = 'sent'),
         p.language::text,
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
                    'plan_status', s.status,
                    'plan_expiry', s.next_billing_date
                  ) ORDER BY c.created_at)
             FROM companies c
             LEFT JOIN LATERAL (
               SELECT sb.plan_name, sb.status, sb.next_billing_date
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

COMMIT;

NOTIFY pgrst, 'reload schema';
