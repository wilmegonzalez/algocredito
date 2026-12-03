-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations),0) NOT IN (227,228)
    OR to_regclass('public.collection_actions') IS NULL
    OR to_regclass('public.client_branch_transfers') IS NULL THEN
    RAISE EXCEPTION 'REPORT_ATTRIBUTION_PREDECESSOR_227';
  END IF;
END $$;
