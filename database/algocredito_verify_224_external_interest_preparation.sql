-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=224 AND name='External interest preparation')
    OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid=to_regclass('public.external_interest_preparations_224')
      AND relrowsecurity AND relforcerowsecurity)
    OR (SELECT count(*) FROM pg_trigger WHERE tgrelid=to_regclass('public.external_interest_preparations_224')
      AND tgname IN ('external_interest_preparations_guard_224','external_interest_preparations_no_truncate_224') AND tgenabled='O')<>2
    OR EXISTS (SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.oid=to_regclass('public.external_interest_preparations_224') AND a.grantee=0)
  THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_PREPARATION_VERIFY_FAILED'; END IF;
END $$;
