-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations),0) NOT IN (224,225)
    OR NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=224 AND name='External interest preparation')
    OR to_regclass('public.external_interest_preparations_224') IS NULL THEN
    RAISE EXCEPTION 'EXTERNAL_INTEREST_225_REQUIRES_224';
  END IF;
END $$;
