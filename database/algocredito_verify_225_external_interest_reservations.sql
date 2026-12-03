-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=225 AND name='External interest reservation guard')
    OR (SELECT count(*) FROM pg_class WHERE oid IN (to_regclass('public.external_interest_fences_225'),
      to_regclass('public.external_interest_reservations_225')) AND relrowsecurity AND relforcerowsecurity)<>2
    OR (SELECT count(*) FROM pg_trigger WHERE (tgrelid,tgname) IN (
      ('public.customer_account_interest_postings'::regclass,'zz_external_interest_posting_guard_225'),
      ('public.customer_account_interest_accruals'::regclass,'zz_external_interest_credit_guard_225'),
      ('public.external_interest_reservations_225'::regclass,'external_interest_reservation_guard_225'),
      ('public.external_interest_reservations_225'::regclass,'external_interest_reservation_no_truncate_225'))
      AND tgenabled='O')<>4
    OR EXISTS (SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.oid IN (to_regclass('public.external_interest_fences_225'),
        to_regclass('public.external_interest_reservations_225')) AND a.grantee<>c.relowner
        AND (c.relname='external_interest_fences_225' OR a.grantee=0 OR a.privilege_type<>'SELECT' OR a.is_grantable))
    OR EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE p.pronamespace='public'::regnamespace AND p.proname IN
        ('external_interest_take_fence_225','external_interest_capitalization_guard_225','external_interest_reservation_guard_225')
        AND a.grantee<>p.proowner)
  THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_RESERVATION_VERIFY_FAILED_225'; END IF;
END $$;
