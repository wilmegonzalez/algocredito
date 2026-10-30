-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<177 THEN RAISE EXCEPTION 'Missing177';END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.tenant_operator_versions'::regclass AND relrowsecurity AND relforcerowsecurity)
 THEN RAISE EXCEPTION 'Missing operator FORCE RLS';END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE proname LIKE '%\_177' AND prosecdef)
 THEN RAISE EXCEPTION 'Operator functions must be invoker';END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='operator_version_guard_177' AND tgenabled='O')
 THEN RAISE EXCEPTION 'Missing immutable operator history';END IF;
END $$;

SELECT public.single_financial_operator_schema_contract_177();
