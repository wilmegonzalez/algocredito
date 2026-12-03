\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations),0) NOT IN (215,216)
    OR NOT (
      EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=215 AND name='baseline_v215')
      OR (EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=215 AND name='Versioned client income')
          AND EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=214 AND name IN ('baseline_v214','report_methodology')))
    )
    OR to_regclass('public.report_profitability_methodologies') IS NULL
    OR to_regclass('public.client_income_versions') IS NULL THEN
    RAISE EXCEPTION 'REPORTING_STRUCTURE_216_REQUIRES_215';
  END IF;
END $$;
