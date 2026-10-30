-- AlgoCrédito Admin: ledger independiente; ninguna tabla financiera ni FK entre bases.
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS admin_schema_migrations(version integer PRIMARY KEY,name text NOT NULL,checksum text,applied_at timestamptz NOT NULL DEFAULT now());
DO $admin$ BEGIN
IF EXISTS(SELECT 1 FROM admin_schema_migrations WHERE version=1) THEN RETURN;END IF;
CREATE TABLE admin_database_identity(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),sessions_valid_from timestamptz NOT NULL DEFAULT now());
INSERT INTO admin_database_identity DEFAULT VALUES;
CREATE TABLE IF NOT EXISTS platform_admin_users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email varchar(254) NOT NULL CHECK(email=lower(btrim(email)) AND email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
 display_name varchar(120) NOT NULL CHECK(length(btrim(display_name))>=2),
 status varchar(20) NOT NULL DEFAULT 'PENDING_ACTIVATION'
  CHECK(status IN ('PENDING_ACTIVATION','ACTIVE','DISABLED')),
 password_hash text CHECK(password_hash IS NULL OR password_hash ~ '^\$2[aby]\$[0-9]{2}\$'),
 password_changed_at timestamptz,
 auth_version integer NOT NULL DEFAULT 1 CHECK(auth_version>0),
 failed_attempts integer NOT NULL DEFAULT 0 CHECK(failed_attempts BETWEEN 0 AND 1000),
 locked_until timestamptz,
 mfa_secret_ciphertext bytea, mfa_secret_iv bytea, mfa_secret_auth_tag bytea,
 mfa_key_version smallint, mfa_enabled_at timestamptz, mfa_last_counter bigint,
 activation_token_hash char(64), activation_expires_at timestamptz,
 created_via varchar(12) NOT NULL CHECK(created_via IN ('LOCAL_CLI','ADMIN_PANEL')),
 created_by uuid REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 last_login_at timestamptz,
 CHECK((mfa_enabled_at IS NULL)=(mfa_secret_ciphertext IS NULL)),
 CHECK(mfa_secret_ciphertext IS NULL OR (mfa_secret_iv IS NOT NULL AND mfa_secret_auth_tag IS NOT NULL AND mfa_key_version IS NOT NULL)),
 -- Un administrador activo siempre tiene contraseña y MFA; no existe acceso sin segundo factor.
 CHECK(status<>'ACTIVE' OR (password_hash IS NOT NULL AND mfa_enabled_at IS NOT NULL)),
 CHECK((activation_token_hash IS NULL)=(activation_expires_at IS NULL)),
 CHECK(activation_token_hash IS NULL OR status='PENDING_ACTIVATION'),
 CHECK((created_via='LOCAL_CLI')=(created_by IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_users_email_178 ON platform_admin_users(email);
CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_users_activation_178 ON platform_admin_users(activation_token_hash)
 WHERE activation_token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS platform_admin_role_grants (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 admin_user_id uuid NOT NULL REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE,
 role varchar(24) NOT NULL CHECK(role IN ('SUPERADMIN','SECURITY_ADMIN','SUPPORT_OPERATOR','COMMERCIAL_ADMIN','AUDITOR')),
 granted_by uuid REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE,
 granted_via varchar(12) NOT NULL CHECK(granted_via IN ('LOCAL_CLI','ADMIN_PANEL')),
 grant_reason text NOT NULL CHECK(length(btrim(grant_reason))>=3),
 granted_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz, revoked_by uuid REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE, revoke_reason text,
 CHECK((granted_via='LOCAL_CLI')=(granted_by IS NULL)),
 -- Nadie se concede roles a sí mismo desde el panel.
 CHECK(granted_by IS NULL OR granted_by<>admin_user_id),
 CHECK((revoked_at IS NULL)=(revoked_by IS NULL) AND (revoked_at IS NULL)=(revoke_reason IS NULL)),
 CHECK(revoked_by IS NULL OR revoked_by<>admin_user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_role_active_178 ON platform_admin_role_grants(admin_user_id,role) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS platform_admin_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 admin_user_id uuid NOT NULL REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE,
 token_hash char(64) NOT NULL UNIQUE,
 csrf_token_hash char(64) NOT NULL,
 stage varchar(12) NOT NULL CHECK(stage IN ('MFA_PENDING','ACTIVE')),
 auth_version integer NOT NULL,
 mfa_attempts integer NOT NULL DEFAULT 0 CHECK(mfa_attempts BETWEEN 0 AND 100),
 created_at timestamptz NOT NULL DEFAULT now(),
 last_seen_at timestamptz NOT NULL DEFAULT now(),
 idle_expires_at timestamptz NOT NULL,
 absolute_expires_at timestamptz NOT NULL,
 mfa_verified_at timestamptz,
 reauthenticated_at timestamptz,
 revoked_at timestamptz, revoked_reason varchar(40),
 ip_address inet, user_agent varchar(300),
 CHECK(absolute_expires_at<=created_at+interval '24 hours'),
 CHECK(idle_expires_at<=absolute_expires_at),
 CHECK((stage='ACTIVE')=(mfa_verified_at IS NOT NULL)),
 CHECK((revoked_at IS NULL)=(revoked_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS platform_admin_sessions_user_178 ON platform_admin_sessions(admin_user_id) WHERE revoked_at IS NULL;

-- Bitácora del panel: de solo añadir para cualquier rol.
CREATE TABLE IF NOT EXISTS platform_admin_audit_log (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 admin_user_id uuid REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE,
 session_id uuid REFERENCES platform_admin_sessions(id) DEFERRABLE INITIALLY IMMEDIATE,
 action varchar(80) NOT NULL CHECK(action ~ '^[A-Z][A-Z0-9_]{2,79}$'),
 outcome varchar(10) NOT NULL CHECK(outcome IN ('SUCCESS','DENIED','FAILURE')),
 target_type varchar(40), target_id varchar(80),
 -- Empresa afectada (no propietaria): el registro es de la plataforma, no de la empresa.
 subject_tenant_id uuid ,
 reason text, request_id uuid NOT NULL,
 ip_address inet, user_agent varchar(300),
 metadata jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(metadata)='object'),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_admin_audit_created_178 ON platform_admin_audit_log(created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS platform_admin_audit_actor_178 ON platform_admin_audit_log(admin_user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_audit_target_178 ON platform_admin_audit_log(target_type,target_id,created_at DESC);

-- Solicitudes centrales: autorización separada de ejecución. La base exige que
-- nadie apruebe ni ejecute lo que pidió; en un reset de MFA, además, una
-- verificación de identidad hecha por otra persona.
CREATE TABLE IF NOT EXISTS platform_admin_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 request_type varchar(32) NOT NULL CHECK(request_type IN ('USER_MFA_RESET','USER_ACCESS_UNLOCK',
  'TENANT_SUSPEND','TENANT_REACTIVATE','TRIAL_EXTEND','TRIAL_GRANT_14_DAYS')),
 status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','IN_REVIEW','NEEDS_INFO',
  'APPROVED','REJECTED','EXECUTED','CANCELED')),
 subject_tenant_id uuid ,
 target_user_id uuid ,
 payload jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(payload)='object'),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000),
 identity_verification jsonb CHECK(identity_verification IS NULL OR jsonb_typeof(identity_verification)='object'),
 requested_by uuid NOT NULL REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE,
 requested_at timestamptz NOT NULL DEFAULT now(),
 reviewer_id uuid REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE, reviewed_at timestamptz, review_note text,
 executed_by uuid REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE, executed_at timestamptz,
 execution_result jsonb, last_error varchar(120),
 last_actor_id uuid NOT NULL REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE,
 last_note text,
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 idempotency_key varchar(80) NOT NULL CHECK(idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{11,79}$'),
 request_fingerprint char(64) NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(requested_by,idempotency_key),
 CHECK(request_type NOT IN ('USER_MFA_RESET','USER_ACCESS_UNLOCK') OR target_user_id IS NOT NULL),
 CHECK(request_type IN ('USER_MFA_RESET','USER_ACCESS_UNLOCK') OR subject_tenant_id IS NOT NULL),
 CHECK(reviewer_id IS NULL OR reviewer_id<>requested_by),
 CHECK(executed_by IS NULL OR executed_by<>requested_by),
 CHECK(status NOT IN ('APPROVED','EXECUTED') OR reviewer_id IS NOT NULL),
 CHECK((status='EXECUTED')=(executed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS platform_admin_requests_status_178 ON platform_admin_requests(status,requested_at DESC);
-- Una sola solicitud viva del mismo tipo por objetivo evita aprobaciones paralelas.
CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_requests_live_178 ON platform_admin_requests(request_type,
 coalesce(target_user_id,'00000000-0000-0000-0000-000000000000'::uuid),coalesce(subject_tenant_id,'00000000-0000-0000-0000-000000000000'::uuid))
 WHERE status IN ('PENDING','IN_REVIEW','NEEDS_INFO','APPROVED');

CREATE TABLE IF NOT EXISTS platform_admin_request_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 request_id uuid NOT NULL REFERENCES platform_admin_requests(id) DEFERRABLE INITIALLY IMMEDIATE,
 version integer NOT NULL,
 from_status varchar(16), to_status varchar(16) NOT NULL,
 actor_id uuid NOT NULL REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE,
 note text,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(request_id,version)
);

CREATE FUNCTION platform_admin_append_only_178() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog,public AS $f$
BEGIN RAISE EXCEPTION 'PLATFORM_ADMIN_APPEND_ONLY' USING ERRCODE='42501'; END $f$;

CREATE FUNCTION platform_admin_request_guard_178() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog,public AS $f$
DECLARE allowed boolean;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PLATFORM_ADMIN_APPEND_ONLY' USING ERRCODE='42501'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'PENDING' OR NEW.version<>1 OR NEW.reviewer_id IS NOT NULL OR NEW.executed_by IS NOT NULL
   OR NEW.last_actor_id<>NEW.requested_by OR NEW.identity_verification IS NOT NULL THEN
   RAISE EXCEPTION 'PLATFORM_ADMIN_REQUEST_INVALID_START';
  END IF;
  NEW.requested_at:=now(); NEW.updated_at:=now();
  RETURN NEW;
 END IF;
 IF NEW.request_type<>OLD.request_type OR NEW.subject_tenant_id IS DISTINCT FROM OLD.subject_tenant_id
  OR NEW.target_user_id IS DISTINCT FROM OLD.target_user_id OR NEW.payload<>OLD.payload
  OR NEW.reason<>OLD.reason OR NEW.requested_by<>OLD.requested_by OR NEW.requested_at<>OLD.requested_at
  OR NEW.idempotency_key<>OLD.idempotency_key OR NEW.request_fingerprint<>OLD.request_fingerprint THEN
  RAISE EXCEPTION 'PLATFORM_ADMIN_REQUEST_IMMUTABLE';
 END IF;
 IF NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'PLATFORM_ADMIN_REQUEST_STALE'; END IF;
 allowed:=CASE OLD.status
  WHEN 'PENDING' THEN NEW.status IN ('PENDING','IN_REVIEW','NEEDS_INFO','APPROVED','REJECTED','CANCELED')
  WHEN 'IN_REVIEW' THEN NEW.status IN ('IN_REVIEW','NEEDS_INFO','APPROVED','REJECTED','CANCELED')
  WHEN 'NEEDS_INFO' THEN NEW.status IN ('PENDING','REJECTED','CANCELED')
  WHEN 'APPROVED' THEN NEW.status IN ('APPROVED','EXECUTED','CANCELED')
  ELSE false END;
 IF NOT allowed THEN RAISE EXCEPTION 'PLATFORM_ADMIN_REQUEST_TRANSITION_INVALID'; END IF;
 -- Solo quien pidió aporta información o cancela antes de la decisión.
 IF (OLD.status='NEEDS_INFO' AND NEW.status='PENDING') AND NEW.last_actor_id<>OLD.requested_by THEN
  RAISE EXCEPTION 'PLATFORM_ADMIN_REQUEST_REQUESTER_ONLY';
 END IF;
 IF NEW.status IN ('APPROVED','REJECTED') AND OLD.status NOT IN ('APPROVED','REJECTED') THEN
  IF NEW.last_actor_id=NEW.requested_by OR NEW.reviewer_id IS DISTINCT FROM NEW.last_actor_id THEN
   RAISE EXCEPTION 'PLATFORM_ADMIN_SELF_APPROVAL';
  END IF;
  NEW.reviewed_at:=now();
 ELSIF NEW.reviewer_id IS DISTINCT FROM OLD.reviewer_id OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at THEN
  RAISE EXCEPTION 'PLATFORM_ADMIN_REQUEST_IMMUTABLE';
 END IF;
 IF NEW.identity_verification IS DISTINCT FROM OLD.identity_verification THEN
  IF OLD.identity_verification IS NOT NULL OR OLD.status NOT IN ('PENDING','IN_REVIEW')
   OR NEW.request_type<>'USER_MFA_RESET' OR NEW.last_actor_id=NEW.requested_by
   OR (NEW.identity_verification->>'verifiedBy') IS DISTINCT FROM NEW.last_actor_id::text
   OR length(btrim(coalesce(NEW.identity_verification->>'method','')))<3
   OR length(btrim(coalesce(NEW.identity_verification->>'reference','')))<3 THEN
   RAISE EXCEPTION 'PLATFORM_ADMIN_IDENTITY_VERIFICATION_INVALID';
  END IF;
 END IF;
 IF NEW.status='APPROVED' AND NEW.request_type='USER_MFA_RESET' AND (NEW.identity_verification IS NULL
   OR NEW.identity_verification->>'verifiedBy'=NEW.requested_by::text) THEN
  RAISE EXCEPTION 'PLATFORM_ADMIN_IDENTITY_VERIFICATION_REQUIRED';
 END IF;
 IF NEW.status='EXECUTED' AND OLD.status<>'EXECUTED' THEN
  IF NEW.executed_by IS DISTINCT FROM NEW.last_actor_id OR NEW.executed_by=NEW.requested_by THEN
   RAISE EXCEPTION 'PLATFORM_ADMIN_SELF_EXECUTION';
  END IF;
  NEW.executed_at:=now();
 ELSIF NEW.executed_by IS DISTINCT FROM OLD.executed_by OR NEW.executed_at IS DISTINCT FROM OLD.executed_at
   OR NEW.execution_result IS DISTINCT FROM OLD.execution_result THEN
  RAISE EXCEPTION 'PLATFORM_ADMIN_REQUEST_IMMUTABLE';
 END IF;
 IF NEW.status='CANCELED' AND OLD.status<>'CANCELED' AND OLD.status='APPROVED'
   AND NEW.last_actor_id=OLD.requested_by THEN
  -- Cancelar lo aprobado corresponde a quien lo aprobó o a otra persona, no al solicitante.
  RAISE EXCEPTION 'PLATFORM_ADMIN_REQUEST_REQUESTER_ONLY';
 END IF;
 NEW.updated_at:=now();
 RETURN NEW;
END $f$;

CREATE FUNCTION platform_admin_request_history_178() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog,public AS $f$
BEGIN
 INSERT INTO platform_admin_request_events(request_id,version,from_status,to_status,actor_id,note)
 VALUES(NEW.id,NEW.version,CASE WHEN TG_OP='UPDATE' THEN OLD.status END,NEW.status,NEW.last_actor_id,
  CASE WHEN TG_OP='INSERT' THEN NULL ELSE NEW.last_note END);
 RETURN NULL;
END $f$;

CREATE FUNCTION platform_admin_role_grant_guard_178() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog,public AS $f$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PLATFORM_ADMIN_APPEND_ONLY' USING ERRCODE='42501'; END IF;
 IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.admin_user_id<>OLD.admin_user_id
  OR NEW.role<>OLD.role OR NEW.granted_by IS DISTINCT FROM OLD.granted_by OR NEW.granted_at<>OLD.granted_at
  OR NEW.granted_via<>OLD.granted_via OR NEW.grant_reason<>OLD.grant_reason THEN
  RAISE EXCEPTION 'PLATFORM_ADMIN_ROLE_GRANT_IMMUTABLE';
 END IF;
 RETURN NEW;
END $f$;

CREATE TRIGGER platform_admin_audit_append_only_178 BEFORE UPDATE OR DELETE ON platform_admin_audit_log
 FOR EACH ROW EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER platform_admin_audit_no_truncate_178 BEFORE TRUNCATE ON platform_admin_audit_log
 FOR EACH STATEMENT EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER platform_admin_request_events_append_only_178 BEFORE UPDATE OR DELETE ON platform_admin_request_events
 FOR EACH ROW EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER platform_admin_request_events_no_truncate_178 BEFORE TRUNCATE ON platform_admin_request_events
 FOR EACH STATEMENT EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER platform_admin_request_guard_178 BEFORE INSERT OR UPDATE OR DELETE ON platform_admin_requests
 FOR EACH ROW EXECUTE FUNCTION platform_admin_request_guard_178();
CREATE TRIGGER platform_admin_request_history_178 AFTER INSERT OR UPDATE ON platform_admin_requests
 FOR EACH ROW EXECUTE FUNCTION platform_admin_request_history_178();
CREATE TRIGGER platform_admin_requests_no_truncate_178 BEFORE TRUNCATE ON platform_admin_requests
 FOR EACH STATEMENT EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER platform_admin_role_grant_guard_178 BEFORE UPDATE OR DELETE ON platform_admin_role_grants
 FOR EACH ROW EXECUTE FUNCTION platform_admin_role_grant_guard_178();
CREATE TRIGGER platform_admin_role_grants_no_truncate_178 BEFORE TRUNCATE ON platform_admin_role_grants
 FOR EACH STATEMENT EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER platform_admin_users_no_delete_178 BEFORE DELETE ON platform_admin_users
 FOR EACH ROW EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER platform_admin_users_no_truncate_178 BEFORE TRUNCATE ON platform_admin_users
 FOR EACH STATEMENT EXECUTE FUNCTION platform_admin_append_only_178();

-- Intención durable antes del efecto en la base principal. No hay transacción distribuida.
CREATE TABLE platform_admin_integration_commands(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),command_key text NOT NULL UNIQUE,
 operation text NOT NULL,actor_id uuid NOT NULL REFERENCES platform_admin_users(id) DEFERRABLE INITIALLY IMMEDIATE,
 admin_request_id uuid REFERENCES platform_admin_requests(id) DEFERRABLE INITIALLY IMMEDIATE,
 request_fingerprint char(64) NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(admin_request_id)
);
CREATE TRIGGER integration_commands_immutable BEFORE UPDATE OR DELETE ON platform_admin_integration_commands
 FOR EACH ROW EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER integration_commands_no_truncate BEFORE TRUNCATE ON platform_admin_integration_commands
 FOR EACH STATEMENT EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TABLE platform_admin_command_cancellations(
 command_id uuid PRIMARY KEY REFERENCES platform_admin_integration_commands(id),
 actor_id uuid NOT NULL REFERENCES platform_admin_users(id),created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER command_cancellations_immutable BEFORE UPDATE OR DELETE ON platform_admin_command_cancellations
 FOR EACH ROW EXECUTE FUNCTION platform_admin_append_only_178();
CREATE FUNCTION admin_request_delivery_guard_a001() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.status='APPROVED' AND NEW.status='CANCELED' AND EXISTS(SELECT 1 FROM platform_admin_integration_commands c WHERE admin_request_id=OLD.id AND NOT EXISTS(SELECT 1 FROM platform_admin_command_cancellations x WHERE x.command_id=c.id))
 THEN RAISE EXCEPTION 'ADMIN_EFFECT_RECONCILIATION_REQUIRED';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER admin_request_delivery_guard BEFORE UPDATE ON platform_admin_requests FOR EACH ROW EXECUTE FUNCTION admin_request_delivery_guard_a001();
INSERT INTO admin_schema_migrations(version,name) VALUES(1,'independent_admin_database');
END $admin$;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
COMMIT;
