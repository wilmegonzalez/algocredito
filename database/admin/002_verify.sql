-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM admin_schema_migrations)<>2
 OR (SELECT count(*) FROM admin_schema_migrations)<>2
 OR to_regclass('public.platform_admin_passkeys') IS NULL
 OR to_regclass('public.platform_admin_webauthn_challenges') IS NULL
 OR NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='platform_admin_sessions' AND column_name='strong_auth_method')
 THEN RAISE EXCEPTION 'ADMIN_PASSKEY_SCHEMA_INVALID'; END IF;
 IF to_regclass('public.users') IS NOT NULL OR to_regclass('public.loans') IS NOT NULL THEN RAISE EXCEPTION 'BUSINESS_DATA_IN_ADMIN_DATABASE'; END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('platform_admin_request_guard_178','platform_admin_request_history_178','platform_admin_audit_append_only_178','integration_commands_immutable','admin_request_delivery_guard') AND tgenabled='O')<>5 THEN RAISE EXCEPTION 'ADMIN_GUARDS_MISSING'; END IF;
END $$;
