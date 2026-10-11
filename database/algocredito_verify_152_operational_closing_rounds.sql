-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE tab text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version>=152) THEN
  RAISE EXCEPTION 'Operational closing rounds migration is not registered';
 END IF;
 FOREACH tab IN ARRAY ARRAY['operational_day_closing_rounds','operational_day_round_reopenings'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass(tab) AND relrowsecurity AND relforcerowsecurity)
   OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=tab AND policyname='tenant_isolation')
   OR (SELECT count(*) FROM pg_trigger WHERE tgrelid=to_regclass(tab) AND NOT tgisinternal AND tgenabled='O')<>2 THEN
   RAISE EXCEPTION 'Operational history requires tenant RLS and append-only guards: %',tab;
  END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='operational_day_closures'::regclass AND tgname='operational_round_capture_152' AND tgenabled='O')
  OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='operational_round_capture_152()'::regprocedure AND prosecdef
    AND proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp']) THEN
  RAISE EXCEPTION 'Operational closing capture must be atomic and scoped';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='operational_round_closure_152' AND contype='f')
  OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='operational_reopening_round_152' AND contype='f') THEN
  RAISE EXCEPTION 'Operational closing history requires tenant-qualified references';
 END IF;
END $$;
