\set ON_ERROR_STOP on
BEGIN;

-- The API resolves the commercial entitlement before admitting new activity.
-- This database predicate enforces the institutional stops under tenant RLS.
CREATE FUNCTION public.account_operational_class_authorized_234(p_tenant uuid, p_class varchar)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE
    WHEN p_tenant IS NULL OR p_tenant IS DISTINCT FROM nullif(current_setting('app.tenant_id', true), '')::uuid THEN false
    WHEN p_class = 'DEPOSIT_TAKING' THEN
      EXISTS (SELECT 1 FROM public.organizations WHERE id = p_tenant)
      AND public.financial_operator_accounts_ready_177(p_tenant)
      AND NOT public.account_platform_prohibited_174(p_tenant, p_class)
      AND NOT coalesce((
        SELECT d.action IN ('SUSPENDED', 'REVOKED')
        FROM public.account_platform_eligibility_decisions d
        WHERE d.tenant_id = p_tenant AND d.regulatory_class = p_class
        ORDER BY d.sequence DESC LIMIT 1
      ), false)
      AND NOT EXISTS (
        SELECT 1 FROM public.account_current_declaration_174(p_tenant, p_class) d
        WHERE d.action = 'SUSPENDED'
      )
    ELSE coalesce(public.account_class_authorized_161(p_tenant, p_class), false)
  END
$$;
REVOKE ALL ON FUNCTION public.account_operational_class_authorized_234(uuid,varchar) FROM PUBLIC;

-- Only product versions and account opening/activation currently use this alias.
CREATE OR REPLACE FUNCTION public.account_class_authorized_160(p_tenant uuid, p_class varchar)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.account_operational_class_authorized_234(p_tenant, p_class)
$$;

-- Reuse the current operation guards, including adjustments from later upgrades.
-- The interest, fiscal, and Admin contracts continue to call the legacy predicate.
DO $$
DECLARE
  guard regprocedure;
  definition text;
  old_call constant text := 'public.account_class_authorized_161(';
  new_call constant text := 'public.account_operational_class_authorized_234(';
BEGIN
  FOREACH guard IN ARRAY ARRAY[
    'public.customer_account_deposit_guard_163()'::regprocedure,
    'public.account_operation_actor_check_165(uuid,uuid,uuid,uuid,boolean)'::regprocedure,
    'public.customer_account_transfer_actor_check_169(uuid,uuid,uuid,uuid,boolean)'::regprocedure,
    'public.customer_account_loan_payment_actor_check_170(uuid,uuid,uuid,boolean)'::regprocedure,
    'public.customer_account_autodebit_account_operable_171(uuid,uuid)'::regprocedure,
    'public.customer_account_bank_deposit_guard_189()'::regprocedure
  ] LOOP
    definition := pg_get_functiondef(guard);
    IF strpos(definition, old_call) = 0 THEN
      RAISE EXCEPTION '234: no se encontró la guarda de admisión en %', guard;
    END IF;
    EXECUTE replace(definition, old_call, new_call);
  END LOOP;
END $$;

-- Existing activated savings accounts can return principal even if their plan
-- later expires or the institution pauses new activity. Signed holds still apply.
CREATE OR REPLACE FUNCTION public.account_return_allowed_174(p_tenant uuid,p_account uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT NOT public.account_platform_prohibited_174(p_tenant,t.regulatory_class) AND (
    a.product_type = 'SAVINGS_DEMAND'
    OR public.account_class_authorized_161(p_tenant,t.regulatory_class)
    OR EXISTS (
      SELECT 1 FROM public.account_type_declarations d
      WHERE d.tenant_id=p_tenant AND d.product_type=a.product_type AND d.action='ENABLED' AND d.created_at<=a.activated_at
    )
    OR EXISTS (
      SELECT 1 FROM public.account_signed_authorizations s
      WHERE s.tenant_id=p_tenant AND s.regulatory_class=t.regulatory_class AND s.action IN ('GRANTED','REINSTATED')
        AND s.imported_at<=a.activated_at AND s.valid_from<=(a.activated_at AT TIME ZONE o.timezone)::date
        AND least(s.valid_until,coalesce(s.legal_valid_until,s.valid_until))>=(a.activated_at AT TIME ZONE o.timezone)::date
    )
  )
  FROM public.customer_accounts a JOIN public.account_product_types t ON t.code=a.product_type
  JOIN public.organizations o ON o.id=a.tenant_id
  WHERE a.tenant_id=p_tenant AND a.id=p_account AND a.activated_at IS NOT NULL
    AND p_tenant=nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

INSERT INTO public.schema_migrations (version, name) VALUES (234, 'savings_subscription_access');
COMMIT;
