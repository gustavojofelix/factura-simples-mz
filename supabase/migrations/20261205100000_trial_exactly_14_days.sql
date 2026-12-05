-- O período experimental mostrava (e durava) 15 dias: end_date era hoje + 14
-- e a subscrição vale até ao fim do dia de end_date (inclusive), ou seja, 15
-- dias de calendário. Passa a hoje + 13: exactamente 14 dias, contando o dia
-- da criação. O corpo reproduz a versão de 20260929120000 com essa alteração.
-- As subscrições Trial já existentes não são alteradas.
CREATE OR REPLACE FUNCTION create_company_owner()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
BEGIN
  -- Criar owner na tabela company_users
  INSERT INTO company_users (company_id, user_id, role)
  VALUES (NEW.id, NEW.user_id, 'owner');

  -- Criar subscription com trial de 14 dias (o dia de hoje é o 1.º)
  INSERT INTO subscriptions (
    company_id,
    plan_name,
    status,
    billing_cycle,
    amount,
    start_date,
    end_date,
    next_billing_date,
    plan_id
  )
  VALUES (
    NEW.id,
    'Trial',
    'trialing',
    'monthly',
    0,
    CURRENT_DATE,
    CURRENT_DATE + INTERVAL '13 days',
    CURRENT_DATE + INTERVAL '13 days',
    (SELECT id FROM public.subscription_plans WHERE code = 'trial' LIMIT 1)
  );

  -- Criar configurações do sistema
  INSERT INTO system_settings (company_id)
  VALUES (NEW.id);

  -- Criar configurações de personalização de documentos
  INSERT INTO public.document_settings (company_id)
  VALUES (NEW.id)
  ON CONFLICT (company_id) DO NOTHING;

  RETURN NEW;
END;
$$;
