\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations),0) NOT IN (228,229)
    OR to_regclass('public.report_collection_action_receipts') IS NULL THEN
    RAISE EXCEPTION 'REPORT_EVIDENCE_PREDECESSOR_228';
  END IF;
END $$;
