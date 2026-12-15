\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 234
    OR to_regprocedure('public.membership_effective_permissions_058(uuid,uuid)') IS NULL
  THEN RAISE EXCEPTION 'ROLE_MEMBERSHIPS_REQUIRE_234'; END IF;
END $$;
