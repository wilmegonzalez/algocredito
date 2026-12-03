\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations),0)<>230
    OR to_regclass('public.report_governance_230') IS NULL THEN
    RAISE EXCEPTION 'REPORTING_RLS_PREDECESSOR_230';
  END IF;
END $$;
