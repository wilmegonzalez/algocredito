-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM public.schema_migrations WHERE version=236 AND name IN ('ownership_membership_revocation','baseline_v236'))
    OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.memberships'::regclass AND tgname='retire_ownership_role_236' AND tgenabled='O')
  THEN RAISE EXCEPTION 'OWNERSHIP_MEMBERSHIP_VERIFY_236'; END IF;
END $$;
