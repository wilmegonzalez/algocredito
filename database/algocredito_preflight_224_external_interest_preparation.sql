-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations),0) NOT IN (223,224)
    OR to_regclass('public.customer_account_interest_accruals') IS NULL
    OR to_regclass('public.report_schedules') IS NULL THEN
    RAISE EXCEPTION 'EXTERNAL_INTEREST_224_REQUIRES_223';
  END IF;
END $$;
