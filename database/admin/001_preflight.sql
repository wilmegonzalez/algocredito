-- Base administrativa dedicada; rechazar una conexión accidental a la base de negocio.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF current_database() !~ '^algocredito_admin($|_)' THEN RAISE EXCEPTION 'ADMIN_DATABASE_MUST_BE_DEDICATED';END IF;
 IF to_regclass('public.admin_schema_migrations') IS NULL AND to_regclass('public.platform_admin_users') IS NOT NULL THEN RAISE EXCEPTION 'ADMIN_SCHEMA_UNLEDGERED';END IF;
 IF to_regclass('public.organizations') IS NOT NULL OR to_regclass('public.users') IS NOT NULL
  OR to_regclass('public.loans') IS NOT NULL OR to_regclass('public.schema_migrations') IS NOT NULL
 THEN RAISE EXCEPTION 'ADMIN_DATABASE_MUST_BE_DEDICATED';END IF;
END $$;
