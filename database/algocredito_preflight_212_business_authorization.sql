-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations),0)<211
     OR to_regclass('public.business_savings_authorizations') IS NULL
     OR to_regprocedure('public.business_savings_movement_211()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute
          WHERE attrelid='public.auth_sessions'::regclass AND attname='client_type' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'BUSINESS_AUTHORIZATION212_REQUIRES211';
  END IF;
END $$;
