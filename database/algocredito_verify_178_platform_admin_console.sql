-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE missing text;
BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<178 THEN RAISE EXCEPTION 'Missing178';END IF;
 SELECT string_agg(t,',') INTO missing FROM unnest(ARRAY['platform_admin_users','platform_admin_role_grants',
  'platform_admin_sessions','platform_admin_audit_log','platform_admin_requests','platform_admin_request_events',
  'password_recovery_tokens']) t WHERE to_regclass('public.'||t) IS NULL;
 IF missing IS NOT NULL THEN RAISE EXCEPTION 'Missing178 tables: %',missing;END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE proname LIKE '%\_178' AND prosecdef
   AND proname<>'platform_admin_institution_decision_178')
 THEN RAISE EXCEPTION 'Admin console functions must be invoker';END IF;
 IF EXISTS(SELECT 1 FROM pg_proc p WHERE p.proname LIKE '%\_178' AND (p.proconfig IS NULL
   OR NOT 'search_path=pg_catalog, public'=ANY(p.proconfig)))
 THEN RAISE EXCEPTION 'Admin console functions require fixed search_path';END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('platform_admin_audit_append_only_178','platform_admin_audit_no_truncate_178',
   'platform_admin_request_events_append_only_178','platform_admin_request_events_no_truncate_178',
   'platform_admin_request_guard_178','platform_admin_request_history_178','platform_admin_requests_no_truncate_178',
   'platform_admin_role_grant_guard_178','platform_admin_role_grants_no_truncate_178','password_recovery_token_guard_178',
   'password_recovery_tokens_no_truncate_178','platform_admin_users_no_delete_178','platform_admin_users_no_truncate_178')
   AND tgenabled='O')<>13
 THEN RAISE EXCEPTION 'Missing admin console guards';END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.platform_admin_requests'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%reviewer_id <> requested_by%')
 THEN RAISE EXCEPTION 'Missing requester/reviewer separation';END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.platform_admin_users'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%mfa_enabled_at IS NOT NULL%')
 THEN RAISE EXCEPTION 'Active administrators must require MFA';END IF;
 IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.password_recovery_tokens'::regclass AND attname IN ('token','raw_token'))
 THEN RAISE EXCEPTION 'Recovery tokens must be stored hashed';END IF;
END $$;
