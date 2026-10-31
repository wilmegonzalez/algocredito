\set ON_ERROR_STOP on
DO $$ BEGIN
 IF current_database() !~ '^algocredito_admin($|_)' OR to_regclass('public.users') IS NOT NULL
 OR to_regclass('public.admin_schema_migrations') IS NULL THEN RAISE EXCEPTION 'ADMIN_DATABASE_MUST_BE_DEDICATED'; END IF;
 IF (SELECT max(version) FROM admin_schema_migrations) NOT IN (2,3) THEN RAISE EXCEPTION 'ADMIN_SCHEMA_UNSUPPORTED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='platform_admin_requests'::regclass AND conname='platform_admin_requests_request_type_check')
 THEN RAISE EXCEPTION 'ADMIN_REQUEST_TYPE_CONSTRAINT_MISSING'; END IF;
END $$;
