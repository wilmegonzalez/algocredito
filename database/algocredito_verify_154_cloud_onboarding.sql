-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=154 AND name='cloud_onboarding')
 OR NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
  AND table_name='organizations' AND column_name='onboarding_state' AND data_type='jsonb' AND is_nullable='YES')
 OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.organizations'::regclass
  AND conname='organizations_onboarding_state_154' AND contype='c' AND convalidated)
 THEN RAISE EXCEPTION 'Cloud onboarding schema154 is incomplete'; END IF;
END $$;
