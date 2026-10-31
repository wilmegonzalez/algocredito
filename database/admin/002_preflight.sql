\set ON_ERROR_STOP on
DO $$ BEGIN
 IF current_database() !~ '^algocredito_admin($|_)' OR to_regclass('public.users') IS NOT NULL
 OR to_regclass('public.admin_schema_migrations') IS NULL THEN RAISE EXCEPTION 'ADMIN_DATABASE_MUST_BE_DEDICATED'; END IF;
 IF (SELECT max(version) FROM admin_schema_migrations) NOT IN (1,2) THEN RAISE EXCEPTION 'ADMIN_SCHEMA_UNSUPPORTED'; END IF;
END $$;
