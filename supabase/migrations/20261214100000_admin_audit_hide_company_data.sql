/*
  Auditoria do Back Office: a LTS deixa de ver os dados internos/financeiros
  das empresas.

  Estado anterior: a política "Super Admins can view all audit logs" dava aos
  administradores da plataforma a linha completa de qualquer empresa, incluindo
  'details' e 'entity_name' (nomes de clientes, números e valores de facturas,
  pagamentos, preços de produtos, declarações fiscais, vendas do POS, ...).

  Agora:
    * Leitura directa da tabela por administradores: só as categorias da
      própria plataforma (acessos, back office, subscrições, vouchers, ...).
    * O Back Office lê a vista admin_audit_logs, que mostra todas as linhas
      (quem, quando, em que empresa, que acção e categoria) mas devolve
      'details' e 'entity_name' a NULL nas categorias da actividade da empresa.

  Os proprietários/administradores de cada empresa continuam a ver o registo
  completo da sua empresa (políticas "Company admins ...", inalteradas).
*/

-- Categorias cujo conteúdo pertence à plataforma (LTS) e não a uma empresa.
-- Lista de permissões: uma categoria nova fica oculta até ser aqui incluída.
CREATE OR REPLACE FUNCTION public.audit_category_is_platform(p_category text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT p_category IN (
    'auth',
    'security',
    'admin_companies',
    'admin_subscribers',
    'admin_activities',
    'subscription_plans',
    'subscriptions',
    'subscription_payments',
    'subscription_periods',
    'vouchers',
    'landing_content',
    'ai_knowledge',
    'platform_settings'
  );
$$;

REVOKE ALL ON FUNCTION public.audit_category_is_platform(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.audit_category_is_platform(text) TO authenticated;

-- Leitura directa: administradores só lêem as categorias da plataforma.
DROP POLICY IF EXISTS "Super Admins can view all audit logs" ON public.audit_logs;
DROP POLICY IF EXISTS "Super Admins can view platform audit logs" ON public.audit_logs;
CREATE POLICY "Super Admins can view platform audit logs" ON public.audit_logs
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin())
    AND public.audit_category_is_platform(category)
  );

-- Vista do Back Office. Corre com os privilégios do dono (ignora a RLS da
-- tabela), por isso é ela que restringe a administradores e omite o conteúdo.
DROP VIEW IF EXISTS public.admin_audit_logs;
CREATE VIEW public.admin_audit_logs
WITH (security_invoker = false) AS
SELECT
  a.id,
  a.created_at,
  a.user_id,
  a.user_email,
  a.ip_address,
  a.company_id,
  c.name AS company_name,
  c.nuit AS company_nuit,
  a.action,
  a.category,
  a.entity_id,
  CASE WHEN public.audit_category_is_platform(a.category) THEN a.entity_name END AS entity_name,
  CASE WHEN public.audit_category_is_platform(a.category) THEN a.details END AS details,
  NOT public.audit_category_is_platform(a.category) AS content_hidden
FROM public.audit_logs a
LEFT JOIN public.companies c ON c.id = a.company_id
WHERE (SELECT public.is_admin());

REVOKE ALL ON public.admin_audit_logs FROM PUBLIC, anon;
GRANT SELECT ON public.admin_audit_logs TO authenticated;
