-- Exclusivamente algocredito_admin. Ejecutar como dueño de ESA base, nunca del negocio.
\set ON_ERROR_STOP on
SELECT to_regclass('public.admin_schema_migrations') IS NULL OR to_regclass('public.organizations') IS NOT NULL AS wrong_database
\gset
\if :wrong_database
 DO $$ BEGIN RAISE EXCEPTION 'ADMIN_DATABASE_MUST_BE_DEDICATED';END $$;
\endif
SELECT :'admin_role'=current_user OR :'admin_role'=:'app_role'
 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=:'admin_role')
 OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname=:'admin_role' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb))
 OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=:'admin_role'))
 OR EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND pg_has_role(:'admin_role',relowner,'MEMBER')) AS unsafe_admin
\gset
\if :unsafe_admin
 DO $$ BEGIN RAISE EXCEPTION 'ADMIN_ROLE_INVALID';END $$;
\endif
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"admin_role";
GRANT SELECT ON admin_schema_migrations,admin_database_identity TO :"admin_role";
GRANT SELECT,INSERT,UPDATE ON platform_admin_users,platform_admin_sessions,platform_admin_role_grants,platform_admin_requests TO :"admin_role";
GRANT SELECT,INSERT ON platform_admin_audit_log,platform_admin_request_events,platform_admin_integration_commands,platform_admin_command_cancellations TO :"admin_role";
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO :"admin_role";
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO :"admin_role";

GRANT SELECT,INSERT,UPDATE ON platform_admin_passkeys TO :"admin_role";
GRANT SELECT,INSERT,UPDATE,DELETE ON platform_admin_webauthn_challenges TO :"admin_role";
