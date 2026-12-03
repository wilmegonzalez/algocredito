\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 217
     OR to_regclass('public.economic_group_versions') IS NOT NULL
     OR to_regclass('public.economic_group_evidence') IS NOT NULL THEN
    RAISE EXCEPTION 'ECONOMIC_GROUP_PREFLIGHT_218';
  END IF;
END $$;
