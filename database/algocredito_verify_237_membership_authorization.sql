-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF to_regprocedure('public.membership_is_owner_237(uuid,uuid)') IS NULL
    OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.memberships'::regclass
                   AND attname='owner_managed_schedule' AND attnotnull AND NOT attisdropped)
    OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.memberships'::regclass
                   AND attname='assigned_portfolio_scope' AND attnotnull AND NOT attisdropped)
    OR NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.memberships'::regclass
                   AND conname='memberships_bypass_admin_only'
                   AND pg_get_constraintdef(oid) LIKE '%owner_managed_schedule%')
    OR NOT EXISTS (SELECT FROM pg_class WHERE oid='public.membership_roles'::regclass
                   AND relrowsecurity AND relforcerowsecurity)
  THEN RAISE EXCEPTION 'MIGRATION_237_AUTHORIZATION_MISMATCH';
  END IF;
END $$;
