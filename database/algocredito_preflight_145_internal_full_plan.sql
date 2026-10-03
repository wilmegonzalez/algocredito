-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM plans WHERE code='INTERNAL_FULL'
    AND (is_listed OR price_monthly<>0 OR price_yearly IS NOT NULL OR currency<>'USD'
      OR max_users IS NOT NULL OR max_clients IS NOT NULL OR max_active_loans IS NOT NULL
      OR max_branches IS NOT NULL OR max_loan_products IS NOT NULL
      OR NOT included_modules @> ARRAY['collections','portfolio','cash','accounting','employees','payroll']::text[])) THEN
    RAISE EXCEPTION '145: INTERNAL_FULL existente incompatible; revisar su origen';
  END IF;
  IF EXISTS (SELECT 1 FROM subscriptions s JOIN plans p ON p.id=s.plan_id
      WHERE p.code='INTERNAL_FULL' AND s.billing_authority<>'ALGOBACK')
    OR EXISTS (SELECT 1 FROM plan_store_products s JOIN plans p ON p.id=s.plan_id WHERE p.code='INTERNAL_FULL') THEN
    RAISE EXCEPTION '145: plan interno asignado localmente o publicado en tienda';
  END IF;
END $$;
