-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['compliance_regulatory_profiles','compliance_officer_designations','compliance_policies',
                           'compliance_policy_versions','compliance_evidence','compliance_audit_events'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('public.' || t) AND relrowsecurity AND relforcerowsecurity)
      OR NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = to_regclass('public.' || t) AND polname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'COMPLIANCE197_RLS_INVALID: %', t;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.' || t) AND NOT tgisinternal
         AND tgenabled = 'O' AND (tgtype & 32) = 32) THEN
      RAISE EXCEPTION 'COMPLIANCE197_RETENTION_GUARD_MISSING: %', t;
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['compliance_supervisors','compliance_institution_types','compliance_obligation_catalog','compliance_retention_rules'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.' || t) AND tgname = 'compliance_catalog_immutable_197' AND tgenabled = 'O') THEN
      RAISE EXCEPTION 'COMPLIANCE197_CATALOG_GUARD_MISSING: %', t;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.compliance_audit_events'::regclass
       AND polname = 'compliance_audit_confidential_197' AND NOT polpermissive)
    OR (SELECT count(*) FROM public.compliance_retention_rules WHERE minimum_years >= 10) < 3
    OR NOT EXISTS (SELECT 1 FROM public.compliance_institution_types WHERE jurisdiction = 'DO' AND code = 'PRIVATE_LENDER'
       AND statutory_status = 'NOT_LISTED' AND supervisor_code IS NULL)
    OR to_regprocedure('public.compliance_confidential_actor_197(uuid,uuid)') IS NULL
    OR to_regprocedure('public.compliance_protect_confidential_table_197(regclass)') IS NULL THEN
    RAISE EXCEPTION 'COMPLIANCE197_INVALID';
  END IF;
END $$;
