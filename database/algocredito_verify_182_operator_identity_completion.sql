-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='tenant_operator_identity_completions'::regclass AND relrowsecurity AND relforcerowsecurity)
 OR (SELECT count(*) FROM pg_trigger WHERE tgrelid='tenant_operator_identity_completions'::regclass AND NOT tgisinternal AND tgenabled='O')<>3
 THEN RAISE EXCEPTION 'OPERATOR_COMPLETION_CONTRACT_INVALID';END IF;
END $$;
