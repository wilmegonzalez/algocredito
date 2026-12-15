-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM public.schema_migrations WHERE version=235
      AND name IN ('canonical_role_memberships','baseline_v235'))
    OR NOT EXISTS (SELECT FROM pg_class WHERE oid='public.membership_roles'::regclass AND relrowsecurity AND relforcerowsecurity)
    OR position('memberships AS' IN pg_get_functiondef('public.membership_effective_permissions_058(uuid,uuid)'::regprocedure))>0
  THEN RAISE EXCEPTION 'ROLE_MEMBERSHIPS_VERIFY_235'; END IF;
END $$;
