-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM admin_schema_migrations)<>3
 OR (SELECT count(*) FROM admin_schema_migrations)<>3
 OR position('SAVINGS_ELIGIBILITY_GRANT' IN pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conrelid='platform_admin_requests'::regclass AND conname='platform_admin_requests_request_type_check')))=0
 OR to_regclass('public.platform_admin_passkeys') IS NULL
 THEN RAISE EXCEPTION 'ADMIN_SAVINGS_REQUEST_SCHEMA_INVALID'; END IF;
 IF to_regclass('public.users') IS NOT NULL OR to_regclass('public.loans') IS NOT NULL THEN RAISE EXCEPTION 'BUSINESS_DATA_IN_ADMIN_DATABASE'; END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('platform_admin_request_guard_178','platform_admin_request_history_178','platform_admin_audit_append_only_178','integration_commands_immutable','admin_request_delivery_guard') AND tgenabled='O')<>5 THEN RAISE EXCEPTION 'ADMIN_GUARDS_MISSING'; END IF;
END $$;
