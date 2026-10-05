-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE target text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=146 OR (version>146 AND name ~ '^baseline_v[0-9]{3,}$')) THEN
  RAISE EXCEPTION 'FALLO 146: migration no registrada';
 END IF;
 FOREACH target IN ARRAY ARRAY['user_passkeys','webauthn_challenges'] LOOP
  IF to_regclass('public.'||target) IS NULL OR has_table_privilege('public', 'public.'||target, 'SELECT') THEN
   RAISE EXCEPTION 'FALLO 146: identidad privada % ausente o accesible a PUBLIC',target;
  END IF;
 END LOOP;
 FOREACH target IN ARRAY ARRAY['webauthn_challenge_binding_146','auth_session_assurance_146'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname=target AND convalidated) THEN
   RAISE EXCEPTION 'FALLO 146: constraint % ausente',target;
  END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='auth_sessions'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
  RAISE EXCEPTION 'FALLO 146: RLS de sesiones debe conservarse';
 END IF;
END $$;
