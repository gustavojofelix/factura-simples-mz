/*
  Plano pago com dados de demonstração: não se emitem facturas.

  A demonstração preenche a empresa com um NUIT fictício. Um cliente que pagava
  sem a remover podia emitir facturas reais com esse NUIT; a partir da primeira,
  remove_demo_data ficava bloqueada (HAS_REAL_DOCUMENTS) e as facturas de
  exemplo continuavam a contar para o ISPC.

  Passa a ser preciso remover a demonstração antes da primeira factura real.
  Durante o período de teste nada muda, e os rascunhos são sempre permitidos.

  Excepção: as empresas que já emitiram facturas reais com a demonstração
  carregada continuam a facturar. Não a podem remover sozinhas, por isso o
  bloqueio deixava-as sem saída. Para as encontrar (a tratar pelo suporte):

    SELECT c.id, c.name, c.nuit FROM companies c
     WHERE public.company_has_demo_data(c.id)
       AND public.company_has_real_fiscal_documents(c.id);

  Idempotente: pode voltar a correr. Requer 20261130110000.
*/

CREATE OR REPLACE FUNCTION public.company_has_demo_data(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.clients  WHERE company_id = p_company_id AND is_demo)
      OR EXISTS (SELECT 1 FROM public.invoices WHERE company_id = p_company_id AND is_demo);
$$;

REVOKE ALL ON FUNCTION public.company_has_demo_data(uuid) FROM PUBLIC, anon, authenticated;

-- Emissão: a factura entra já emitida ou sai de rascunho.
CREATE OR REPLACE FUNCTION public.block_invoice_with_demo_data()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'rascunho' OR NEW.is_demo OR NEW.is_trial THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'rascunho' THEN
    RETURN NEW;
  END IF;

  IF public.company_has_demo_data(NEW.company_id)
     AND NOT public.company_has_real_fiscal_documents(NEW.company_id) THEN
    RAISE EXCEPTION 'Esta empresa ainda tem dados de demonstração. Antes de emitir facturas, o titular da conta tem de os remover (aviso no topo da aplicação) e configurar a empresa com os dados reais.'
      USING ERRCODE = 'P0001', DETAIL = 'DEMO_DATA_ACTIVE';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.block_invoice_with_demo_data() FROM PUBLIC, anon, authenticated;

-- O prefixo "b_" faz com que corra depois de a_guard_demo_flag e de
-- a_mark_trial_invoice (que fixam is_demo e is_trial) e antes da numeração.
DROP TRIGGER IF EXISTS b_block_invoice_with_demo_data ON public.invoices;
CREATE TRIGGER b_block_invoice_with_demo_data
  BEFORE INSERT OR UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.block_invoice_with_demo_data();

-- O mesmo critério para o aviso da aplicação e o e-mail de activação.
CREATE OR REPLACE FUNCTION public.company_demo_blocks_invoicing(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (COALESCE(auth.role(), '') = 'service_role' OR public.is_company_member(p_company_id))
     AND public.company_has_demo_data(p_company_id)
     AND NOT public.company_has_real_fiscal_documents(p_company_id)
     -- A mesma linha de subscrição que mark_trial_invoice usa.
     AND COALESCE((
       SELECT s.status <> 'trialing'
         FROM public.subscriptions s
        WHERE s.company_id = p_company_id
        ORDER BY s.updated_at DESC NULLS LAST, s.created_at DESC NULLS LAST
        LIMIT 1
     ), true);
$$;

REVOKE ALL ON FUNCTION public.company_demo_blocks_invoicing(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_demo_blocks_invoicing(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
