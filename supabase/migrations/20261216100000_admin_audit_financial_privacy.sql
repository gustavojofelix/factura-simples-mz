/*
  Auditoria do Back Office: fecha as fugas de dados das empresas que restavam.

  Depois de 20261214100000, a LTS já não via 'details' nem 'entity_name' das
  categorias internas das empresas. Continuava a ver:
    1. A ficha completa da empresa (contas bancárias, NIB, M-Pesa/e-Mola,
       numeração das facturas, volume de negócios) nos registos
       'Contribuinte Atualizado', que guardavam o objecto inteiro.
    2. Esses mesmos registos lidos directamente da tabela audit_logs, sem
       passar pela vista.
    3. O identificador das facturas, clientes e pagamentos (entity_id).
    4. O total de vendas do POS dos últimos 30 dias de cada empresa, devolvido
       por admin_pos_overview() (o Back Office nem sequer o mostrava).

  A empresa continua a ver o registo completo na sua própria auditoria.
  Pode ser aplicada mais do que uma vez. Requer 20261214100000.
*/

-- ---------------------------------------------------------------------------
-- 1. Campos de uma empresa que a LTS pode ver (lista de permissões)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audit_admin_company_fields(p_fields jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE WHEN jsonb_typeof(p_fields) = 'object' THEN (
    SELECT COALESCE(jsonb_object_agg(f.key, f.value), '{}'::jsonb)
      FROM jsonb_each(p_fields) AS f
     WHERE f.key IN (
       'name', 'nuit', 'status', 'new_status', 'country', 'province', 'district',
       'postal_code', 'address', 'email', 'phone', 'entity_type',
       'category1', 'category2', 'category3', 'company_id', 'records_count'
     )
  ) END;
$$;

REVOKE ALL ON FUNCTION public.audit_admin_company_fields(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.audit_admin_company_fields(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.audit_admin_details(p_category text, p_details jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN NOT COALESCE(public.audit_category_is_platform(p_category), false) THEN NULL
    WHEN p_category = 'admin_companies' THEN
      public.audit_admin_company_fields(p_details)
      -- Sem jsonb_strip_nulls: um valor vazio é informação ("X → vazio").
      || CASE WHEN jsonb_typeof(p_details -> 'changes') = 'object'
              THEN jsonb_build_object('changes', public.audit_admin_company_fields(p_details -> 'changes'))
              ELSE '{}'::jsonb END
      || CASE WHEN jsonb_typeof(p_details -> 'updates') = 'object'
              THEN jsonb_build_object('updates', public.audit_admin_company_fields(p_details -> 'updates'))
              ELSE '{}'::jsonb END
      || CASE WHEN jsonb_typeof(p_details -> 'old') = 'object'
              THEN jsonb_build_object('old', public.audit_admin_company_fields(p_details -> 'old'))
              ELSE '{}'::jsonb END
    ELSE p_details
  END;
$$;

REVOKE ALL ON FUNCTION public.audit_admin_details(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.audit_admin_details(text, jsonb) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. A LTS só lê a auditoria através da vista
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Super Admins can view all audit logs" ON public.audit_logs;
DROP POLICY IF EXISTS "Super Admins can view platform audit logs" ON public.audit_logs;

DROP VIEW IF EXISTS public.admin_audit_logs;
CREATE VIEW public.admin_audit_logs
WITH (security_invoker = false, security_barrier = true) AS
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
  CASE WHEN public.audit_category_is_platform(a.category) THEN a.entity_id END AS entity_id,
  CASE WHEN public.audit_category_is_platform(a.category) THEN a.entity_name END AS entity_name,
  public.audit_admin_details(a.category, a.details) AS details,
  NOT COALESCE(public.audit_category_is_platform(a.category), false) AS content_hidden
FROM public.audit_logs a
LEFT JOIN public.companies c ON c.id = a.company_id
WHERE (SELECT public.is_admin());

REVOKE ALL ON public.admin_audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_audit_logs TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Resumo do POS no Back Office sem o valor das vendas
-- ---------------------------------------------------------------------------
-- A coluna sales_30d mantém-se (mudar o tipo devolvido obrigava a recriar a
-- função), mas vem sempre a NULL.
CREATE OR REPLACE FUNCTION public.admin_pos_overview()
RETURNS TABLE (
  company_id uuid,
  enabled boolean,
  source text,
  allowed boolean,
  in_grace boolean,
  business_type text,
  terminals integer,
  staff integer,
  last_sale_at timestamptz,
  sales_30d numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Apenas administradores da plataforma.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT c.id,
         COALESCE((a.access ->> 'enabled')::boolean, false),
         CASE
           WHEN o.enabled IS TRUE THEN 'override'
           WHEN COALESCE((a.access ->> 'enabled')::boolean, false) THEN 'plan'
           ELSE NULL
         END,
         COALESCE((a.access ->> 'allowed')::boolean, false),
         COALESCE((a.access ->> 'in_grace')::boolean, false),
         c.pos_business_type,
         (SELECT count(*)::integer FROM pos_terminals t WHERE t.company_id = c.id AND t.revoked_at IS NULL),
         (SELECT count(*)::integer FROM pos_staff s WHERE s.company_id = c.id AND s.is_active),
         (SELECT max(i.created_at) FROM invoices i WHERE i.company_id = c.id AND i.origin = 'pos'),
         NULL::numeric
    FROM companies c
    CROSS JOIN LATERAL (SELECT public.company_pos_access(c.id) AS access) a
    LEFT JOIN company_feature_overrides o ON o.company_id = c.id AND o.feature_code = 'pos';
END;
$$;

REVOKE ALL ON FUNCTION public.admin_pos_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_pos_overview() TO authenticated;
