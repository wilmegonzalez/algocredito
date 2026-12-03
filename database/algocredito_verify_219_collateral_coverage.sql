-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname IN ('collateral_valuations','collateral_valuation_methods')
      AND c.relrowsecurity AND c.relforcerowsecurity)<>2
    OR (SELECT count(*) FROM pg_policies WHERE schemaname='public'
      AND tablename IN ('collateral_valuations','collateral_valuation_methods')
      AND policyname IN ('tenant_isolation','collateral_institutional_219'))<>4
    OR (SELECT count(*) FROM pg_trigger WHERE tgfoid=to_regprocedure('public.collateral_review_guard_219()')
      AND NOT tgisinternal AND tgenabled='O')<>4
    OR NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=219 AND name IN ('collateral_coverage','baseline_v219'))
  THEN RAISE EXCEPTION 'COLLATERAL_219_VERIFY'; END IF;
END $$;
