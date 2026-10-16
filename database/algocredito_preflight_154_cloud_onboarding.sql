-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations) IS DISTINCT FROM 153 THEN
  RAISE EXCEPTION 'Cloud onboarding requires schema153';
 END IF;
 IF to_regclass('public.organizations') IS NULL OR EXISTS (
  SELECT 1 FROM information_schema.columns WHERE table_schema='public'
  AND table_name='organizations' AND column_name='onboarding_state'
 ) THEN RAISE EXCEPTION 'Review organizations schema before onboarding migration'; END IF;
END $$;
