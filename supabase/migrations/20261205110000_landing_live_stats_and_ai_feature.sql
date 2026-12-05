-- 1. Métricas dinâmicas da landing: contagens reais da plataforma, só totais
--    (nenhum dado de cliente), disponíveis para visitantes anónimos.
--    Não entram dados de demonstração, rascunhos, facturas anuladas nem
--    contribuintes suspensos.
CREATE OR REPLACE FUNCTION public.landing_public_stats()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'companies', (SELECT count(*) FROM public.companies c
                   WHERE COALESCE(c.status, 'active') <> 'suspended'),
    'invoices',  (SELECT count(*) FROM public.invoices i
                   WHERE NOT i.is_demo AND i.status NOT IN ('rascunho', 'anulada')),
    'clients',   (SELECT count(*) FROM public.clients cl WHERE NOT cl.is_demo),
    'users',     (SELECT count(*) FROM public.profiles)
  );
$$;

REVOKE ALL ON FUNCTION public.landing_public_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.landing_public_stats() TO anon, authenticated, service_role;

-- 2. As métricas já guardadas no CMS passam a ler o valor real quando o rótulo
--    é o de origem ("Empresas activas", "Facturas emitidas"). As restantes
--    continuam manuais; a origem de cada uma escolhe-se em Gestão do Site.
UPDATE public.landing_content lc
   SET content = (
         SELECT jsonb_agg(
                  CASE
                    WHEN e.item ? 'source' THEN e.item
                    WHEN lower(e.item->>'label') LIKE '%empresas%' THEN e.item || '{"source":"companies"}'::jsonb
                    WHEN lower(e.item->>'label') LIKE '%facturas emitidas%' THEN e.item || '{"source":"invoices"}'::jsonb
                    ELSE e.item
                  END
                  ORDER BY e.ord)
           FROM jsonb_array_elements(lc.content) WITH ORDINALITY AS e(item, ord)
       ),
       updated_at = now()
 WHERE lc.section = 'stats'
   AND jsonb_typeof(lc.content) = 'array'
   AND jsonb_array_length(lc.content) > 0;

-- 3. Funcionalidades da landing: acrescenta o Assistente de IA (se ainda não existir).
UPDATE public.landing_content lc
   SET content = lc.content || '[{
         "faIcon": "fa-robot",
         "title": "Assistente de IA",
         "description": "Pergunte por palavras suas como vão as vendas, quem lhe deve ou quanto ISPC tem a pagar. O assistente responde com os dados da sua empresa, gera relatórios e avisa-o dos prazos fiscais.",
         "color": "#6366f1",
         "bgColor": "rgba(99, 102, 241, 0.1)"
       }]'::jsonb,
       updated_at = now()
 WHERE lc.section = 'features'
   AND jsonb_typeof(lc.content) = 'array'
   AND NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(lc.content) f
          WHERE f->>'faIcon' = 'fa-robot' OR f->>'title' ILIKE '%assistente%'
       );
