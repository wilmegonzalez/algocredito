-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF coalesce((SELECT max(version) FROM public.schema_migrations),0) NOT IN (225,226)
  OR NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=225 AND name='External interest reservation guard')
  OR to_regclass('public.external_interest_reservations_225') IS NULL THEN
  RAISE EXCEPTION 'EXTERNAL_CASH_INTEREST_226_REQUIRES_225';
 END IF;
END $$;
