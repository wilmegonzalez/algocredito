-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 212
     OR to_regprocedure('public.compliance_designation_guard_197()') IS NULL THEN
    RAISE EXCEPTION 'COMPLIANCE_CONFIRM213_REQUIRES212';
  END IF;
END $$;
