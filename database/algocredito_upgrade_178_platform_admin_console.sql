-- AlgoCrédito Admin (178): identidades, sesiones, solicitudes y auditoría de la
-- plataforma, separadas de users/memberships de las empresas; recuperación de
-- contraseña de un solo uso. Solo objetos nuevos: no toca tablas financieras,
-- saldos, asientos, acreedores ni el contrato de la operadora (177).
-- Autorización expresa del propietario (2026-10-29) para el entorno local.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$ BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version>=178) THEN RETURN;END IF;

-- Personas de la plataforma. Nunca se derivan de users: un OWNER de empresa no
-- entra al panel por serlo. Sin contraseña por defecto: el alta inicial la hace
-- una operación local explícita y las siguientes una activación de un solo uso.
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
 created_by uuid REFERENCES platform_admin_users(id),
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
 admin_user_id uuid NOT NULL REFERENCES platform_admin_users(id),
 role varchar(24) NOT NULL CHECK(role IN ('SUPERADMIN','SECURITY_ADMIN','SUPPORT_OPERATOR','COMMERCIAL_ADMIN','AUDITOR')),
 granted_by uuid REFERENCES platform_admin_users(id),
 granted_via varchar(12) NOT NULL CHECK(granted_via IN ('LOCAL_CLI','ADMIN_PANEL')),
 grant_reason text NOT NULL CHECK(length(btrim(grant_reason))>=3),
 granted_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz, revoked_by uuid REFERENCES platform_admin_users(id), revoke_reason text,
 CHECK((granted_via='LOCAL_CLI')=(granted_by IS NULL)),
 -- Nadie se concede roles a sí mismo desde el panel.
 CHECK(granted_by IS NULL OR granted_by<>admin_user_id),
 CHECK((revoked_at IS NULL)=(revoked_by IS NULL) AND (revoked_at IS NULL)=(revoke_reason IS NULL)),
 CHECK(revoked_by IS NULL OR revoked_by<>admin_user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_role_active_178 ON platform_admin_role_grants(admin_user_id,role) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS platform_admin_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 admin_user_id uuid NOT NULL REFERENCES platform_admin_users(id),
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
 admin_user_id uuid REFERENCES platform_admin_users(id),
 session_id uuid REFERENCES platform_admin_sessions(id),
 action varchar(80) NOT NULL CHECK(action ~ '^[A-Z][A-Z0-9_]{2,79}$'),
 outcome varchar(10) NOT NULL CHECK(outcome IN ('SUCCESS','DENIED','FAILURE')),
 target_type varchar(40), target_id varchar(80),
 -- Empresa afectada (no propietaria): el registro es de la plataforma, no de la empresa.
 subject_tenant_id uuid REFERENCES organizations(id) ON DELETE SET NULL,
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
 subject_tenant_id uuid REFERENCES organizations(id),
 target_user_id uuid REFERENCES users(id),
 payload jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(payload)='object'),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000),
 identity_verification jsonb CHECK(identity_verification IS NULL OR jsonb_typeof(identity_verification)='object'),
 requested_by uuid NOT NULL REFERENCES platform_admin_users(id),
 requested_at timestamptz NOT NULL DEFAULT now(),
 reviewer_id uuid REFERENCES platform_admin_users(id), reviewed_at timestamptz, review_note text,
 executed_by uuid REFERENCES platform_admin_users(id), executed_at timestamptz,
 execution_result jsonb, last_error varchar(120),
 last_actor_id uuid NOT NULL REFERENCES platform_admin_users(id),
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
 request_id uuid NOT NULL REFERENCES platform_admin_requests(id),
 version integer NOT NULL,
 from_status varchar(16), to_status varchar(16) NOT NULL,
 actor_id uuid NOT NULL REFERENCES platform_admin_users(id),
 note text,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(request_id,version)
);

-- Recuperación de contraseña: solo el SHA-256 del token, un uso, expiración corta.
-- Nadie (ni soporte) conoce ni fija la contraseña: la escribe su titular.
CREATE TABLE IF NOT EXISTS password_recovery_tokens (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users(id),
 token_hash char(64) NOT NULL UNIQUE CHECK(token_hash ~ '^[0-9a-f]{64}$'),
 initiated_by varchar(16) NOT NULL CHECK(initiated_by IN ('SELF','PLATFORM_ADMIN')),
 admin_user_id uuid REFERENCES platform_admin_users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 used_at timestamptz,
 invalidated_at timestamptz, invalidated_reason varchar(40),
 delivery_status varchar(12) NOT NULL DEFAULT 'PENDING' CHECK(delivery_status IN ('PENDING','SENT','SPOOLED','DISABLED','FAILED')),
 request_ip inet,
 CHECK((initiated_by='PLATFORM_ADMIN')=(admin_user_id IS NOT NULL)),
 CHECK(expires_at>created_at AND expires_at<=created_at+interval '2 hours'),
 CHECK(used_at IS NULL OR invalidated_at IS NULL),
 CHECK((invalidated_at IS NULL)=(invalidated_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS password_recovery_tokens_user_178 ON password_recovery_tokens(user_id,created_at DESC);

-- Guardas ----------------------------------------------------------------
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

CREATE FUNCTION password_recovery_token_guard_178() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog,public AS $f$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PLATFORM_ADMIN_APPEND_ONLY' USING ERRCODE='42501'; END IF;
 IF NEW.user_id<>OLD.user_id OR NEW.token_hash<>OLD.token_hash OR NEW.initiated_by<>OLD.initiated_by
  OR NEW.admin_user_id IS DISTINCT FROM OLD.admin_user_id OR NEW.created_at<>OLD.created_at
  OR NEW.expires_at<>OLD.expires_at OR NEW.request_ip IS DISTINCT FROM OLD.request_ip
  OR (OLD.used_at IS NOT NULL AND NEW.used_at IS DISTINCT FROM OLD.used_at)
  OR (OLD.invalidated_at IS NOT NULL AND (NEW.invalidated_at IS DISTINCT FROM OLD.invalidated_at OR NEW.used_at IS NOT NULL))
  OR (OLD.used_at IS NOT NULL AND NEW.invalidated_at IS NOT NULL)
  OR (NEW.used_at IS NOT NULL AND OLD.used_at IS NULL AND (OLD.invalidated_at IS NOT NULL OR OLD.expires_at<=now())) THEN
  RAISE EXCEPTION 'PASSWORD_RECOVERY_TOKEN_IMMUTABLE';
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
CREATE TRIGGER password_recovery_token_guard_178 BEFORE UPDATE OR DELETE ON password_recovery_tokens
 FOR EACH ROW EXECUTE FUNCTION password_recovery_token_guard_178();
CREATE TRIGGER password_recovery_tokens_no_truncate_178 BEFORE TRUNCATE ON password_recovery_tokens
 FOR EACH STATEMENT EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER platform_admin_users_no_delete_178 BEFORE DELETE ON platform_admin_users
 FOR EACH ROW EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER platform_admin_users_no_truncate_178 BEFORE TRUNCATE ON platform_admin_users
 FOR EACH STATEMENT EXECUTE FUNCTION platform_admin_append_only_178();

-- Lecturas transversales acotadas (invoker): recorren empresas fijando
-- app.tenant_id como internal_platform_tenant_ids_v074, sin BYPASSRLS ni
-- SECURITY DEFINER. Solo conteos y metadatos de revisión; ningún importe.
CREATE FUNCTION platform_admin_tenant_counts_178()
 RETURNS TABLE(tenants_total integer,tenants_active integer,tenants_inactive integer,tenants_suspended integer,
  trials_active integer,trials_expiring_7d integer,subscriptions_trialing integer,subscriptions_active integer,
  subscriptions_past_due integer,subscriptions_canceled integer,institution_links_pending integer)
 LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $f$
DECLARE org record; previous text:=current_setting('app.tenant_id',true); st text; trial_end timestamptz;
BEGIN
 tenants_total:=0;tenants_active:=0;tenants_inactive:=0;tenants_suspended:=0;trials_active:=0;trials_expiring_7d:=0;
 subscriptions_trialing:=0;subscriptions_active:=0;subscriptions_past_due:=0;subscriptions_canceled:=0;institution_links_pending:=0;
 FOR org IN SELECT o.id,o.is_active,o.platform_suspended_at FROM public.organizations o LOOP
  PERFORM set_config('app.tenant_id',org.id::text,true);
  tenants_total:=tenants_total+1;
  IF org.platform_suspended_at IS NOT NULL THEN tenants_suspended:=tenants_suspended+1;
  ELSIF org.is_active THEN tenants_active:=tenants_active+1; ELSE tenants_inactive:=tenants_inactive+1; END IF;
  SELECT s.status::text INTO st FROM public.subscriptions s WHERE s.tenant_id=org.id LIMIT 1;
  IF st='TRIALING' THEN subscriptions_trialing:=subscriptions_trialing+1;
  ELSIF st='ACTIVE' THEN subscriptions_active:=subscriptions_active+1;
  ELSIF st IN ('PAST_DUE','GRACE_PERIOD') THEN subscriptions_past_due:=subscriptions_past_due+1;
  ELSIF st IN ('CANCELED','CANCELLED','EXPIRED','SUSPENDED') THEN subscriptions_canceled:=subscriptions_canceled+1; END IF;
  trial_end:=NULL;
  SELECT p.ends_at INTO trial_end FROM public.subscription_trial_periods p
   WHERE p.tenant_id=org.id AND p.closed_at IS NULL AND p.ends_at>CURRENT_TIMESTAMP ORDER BY p.ends_at DESC LIMIT 1;
  IF trial_end IS NOT NULL THEN
   trials_active:=trials_active+1;
   IF trial_end<=CURRENT_TIMESTAMP+interval '7 days' THEN trials_expiring_7d:=trials_expiring_7d+1; END IF;
  END IF;
  institution_links_pending:=institution_links_pending+(SELECT count(*)::integer FROM public.account_institution_links l
   WHERE l.tenant_id=org.id AND l.status='PENDING_REVIEW');
 END LOOP;
 PERFORM set_config('app.tenant_id',coalesce(previous,''),true);
 RETURN NEXT;
END $f$;

CREATE FUNCTION platform_admin_pending_institution_links_178(p_limit integer,p_offset integer)
 RETURNS TABLE(tenant_id uuid,tenant_name text,link_id uuid,legal_name text,tax_id text,requested_at timestamptz,
  version integer,total_count integer)
 LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $f$
DECLARE org record; previous text:=current_setting('app.tenant_id',true); collected jsonb:='[]'::jsonb;
BEGIN
 IF p_limit NOT BETWEEN 1 AND 100 OR p_offset NOT BETWEEN 0 AND 100000 THEN RAISE EXCEPTION 'PLATFORM_ADMIN_PAGE_INVALID'; END IF;
 FOR org IN SELECT o.id,o.name FROM public.organizations o LOOP
  PERFORM set_config('app.tenant_id',org.id::text,true);
  collected:=collected||coalesce((SELECT jsonb_agg(jsonb_build_object('tenant_id',l.tenant_id,'tenant_name',org.name,
    'link_id',l.id,'legal_name',l.legal_name,'tax_id',l.tax_id,'requested_at',l.requested_at,'version',l.version))
   FROM public.account_institution_links l WHERE l.tenant_id=org.id AND l.status='PENDING_REVIEW'),'[]'::jsonb);
 END LOOP;
 PERFORM set_config('app.tenant_id',coalesce(previous,''),true);
 RETURN QUERY SELECT r.tenant_id,r.tenant_name,r.link_id,r.legal_name,r.tax_id,r.requested_at,r.version,
   (count(*) OVER ())::integer
  FROM jsonb_to_recordset(collected) AS r(tenant_id uuid,tenant_name text,link_id uuid,legal_name text,tax_id text,
   requested_at timestamptz,version integer)
  ORDER BY r.requested_at,r.link_id LIMIT p_limit OFFSET p_offset;
END $f$;

-- Única excepción definer, acotada: la decisión de plataforma sobre una
-- institución representada. Las guardas 176/177 (invoker) revisan historia
-- financiera; ejecutarlas como dueño evita conceder esas lecturas al rol del
-- panel. Exige el contexto de la misma empresa, un administrador activo con rol
-- de seguridad, versión esperada y transición válida; las guardas existentes
-- siguen decidiendo (autorrevisión, operadora fijada, vigencia, alcance177).
CREATE FUNCTION platform_admin_institution_decision_178(p_tenant uuid,p_link uuid,p_decision text,
 p_expected_version integer,p_actor uuid,p_reason text)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $f$
DECLARE link record; expected_status text;
BEGIN
 IF nullif(current_setting('app.tenant_id',true),'')::uuid IS DISTINCT FROM p_tenant THEN
  RAISE EXCEPTION 'PLATFORM_ADMIN_TENANT_CONTEXT';
 END IF;
 IF p_decision NOT IN ('APPROVE','REJECT','REVOKE') OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 10 AND 500 THEN
  RAISE EXCEPTION 'PLATFORM_ADMIN_DECISION_INVALID';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.platform_admin_users u JOIN public.platform_admin_role_grants g
   ON g.admin_user_id=u.id AND g.revoked_at IS NULL AND g.role IN ('SUPERADMIN','SECURITY_ADMIN')
   WHERE u.id=p_actor AND u.status='ACTIVE') THEN
  RAISE EXCEPTION 'PLATFORM_ADMIN_ACTOR_INVALID';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('account-institution:'||p_tenant::text,176));
 SELECT l.status,l.version INTO link FROM public.account_institution_links l
  WHERE l.tenant_id=p_tenant AND l.id=p_link FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_NOT_FOUND'; END IF;
 IF link.version<>p_expected_version THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_STALE'; END IF;
 expected_status:=CASE WHEN p_decision='REVOKE' THEN 'APPROVED' ELSE 'PENDING_REVIEW' END;
 IF link.status<>expected_status THEN
  RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_TRANSITION_INVALID';
 END IF;
 IF p_decision='REVOKE' THEN
  UPDATE public.account_institution_links SET status='REVOKED',ended_by_platform=p_actor,end_reason=p_reason,version=version+1
   WHERE tenant_id=p_tenant AND id=p_link;
 ELSE
  UPDATE public.account_institution_links SET status=CASE WHEN p_decision='APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END,
   reviewed_by_platform=p_actor,review_reason=p_reason,version=version+1
   WHERE tenant_id=p_tenant AND id=p_link;
 END IF;
 RETURN link.version+1;
END $f$;

REVOKE ALL ON platform_admin_users,platform_admin_role_grants,platform_admin_sessions,platform_admin_audit_log,
 platform_admin_requests,platform_admin_request_events,password_recovery_tokens FROM PUBLIC;
REVOKE ALL ON FUNCTION platform_admin_tenant_counts_178(),platform_admin_pending_institution_links_178(integer,integer),
 platform_admin_append_only_178(),platform_admin_request_guard_178(),platform_admin_request_history_178(),
 platform_admin_role_grant_guard_178(),password_recovery_token_guard_178(),
 platform_admin_institution_decision_178(uuid,uuid,text,integer,uuid,text) FROM PUBLIC;

COMMENT ON TABLE platform_admin_users IS 'Identidades del panel privado AlgoCrédito Admin; independientes de users/memberships de las empresas.';
COMMENT ON TABLE platform_admin_requests IS 'Solicitudes administrativas: quien solicita no aprueba ni ejecuta (178).';
COMMENT ON TABLE password_recovery_tokens IS 'Recuperación de contraseña: hash SHA-256 de un token de un uso y expiración corta.';

INSERT INTO schema_migrations(version,name) VALUES(178,'platform_admin_console') ON CONFLICT(version) DO NOTHING;
END $upgrade$;
COMMIT;
