\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid=to_regclass('public.client_income_versions')
    AND relrowsecurity AND relforcerowsecurity)
     OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='client_income_versions')<>3
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.clients'::regclass
       AND tgname='erase_anonymized_client_income_215' AND tgenabled='O')
     OR NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=215) THEN
    RAISE EXCEPTION 'CLIENT_INCOME_215_INCOMPLETE';
  END IF;
END $$;
