-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM admin_schema_migrations)<>1 OR (SELECT count(*) FROM admin_database_identity)<>1 THEN RAISE EXCEPTION 'ADMIN_SCHEMA_INVALID';END IF;
 IF to_regclass('public.organizations') IS NOT NULL OR to_regclass('public.users') IS NOT NULL OR to_regclass('public.loans') IS NOT NULL THEN RAISE EXCEPTION 'BUSINESS_DATA_IN_ADMIN_DATABASE';END IF;
 IF EXISTS(SELECT 1 FROM pg_constraint WHERE connamespace='public'::regnamespace AND contype='f' AND confrelid NOT IN
  (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace)) THEN RAISE EXCEPTION 'ADMIN_EXTERNAL_REFERENCE';END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('platform_admin_request_guard_178','platform_admin_request_history_178','platform_admin_audit_append_only_178','integration_commands_immutable','admin_request_delivery_guard') AND tgenabled='O')<>5 THEN RAISE EXCEPTION 'ADMIN_GUARDS_MISSING';END IF;
END $$;
