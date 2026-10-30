-- migration-window: maintenance
--179: retirar el almacenamiento administrativo178 después de copia verificada.
-- No cambia datos/reglas financieras. No editar178 ni inventar sus checksums.
\set ON_ERROR_STOP on
BEGIN;

DO $transition$
DECLARE tab text; n bigint; h text; certificate jsonb; token text:=nullif(current_setting('app.admin_transition_receipt',true),'');
BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version>=179) THEN RETURN;END IF;
 IF (SELECT max(version) FROM schema_migrations)<>178 THEN RAISE EXCEPTION 'ADMIN_SEPARATION_REQUIRES178';END IF;
 -- Cerrar la carrera entre cotejo y retirada: una escritura tardía debe bloquear o invalidar el recibo.
 LOCK TABLE platform_admin_users,platform_admin_role_grants,platform_admin_sessions,platform_admin_audit_log,platform_admin_requests,platform_admin_request_events IN ACCESS EXCLUSIVE MODE;
 IF token IS NOT NULL THEN
  certificate:=convert_from(decode(token,'base64'),'UTF8')::jsonb;
  IF certificate->>'sourceDatabase'<>current_database() OR certificate->>'targetDatabase' !~ '^algocredito_admin($|_)'
   OR nullif(certificate->>'targetIdentity','') IS NULL OR certificate->>'verified' IS DISTINCT FROM 'true'
  THEN RAISE EXCEPTION 'ADMIN_TRANSITION_RECEIPT_INVALID';END IF;
 END IF;
 FOREACH tab IN ARRAY ARRAY['platform_admin_users','platform_admin_role_grants','platform_admin_sessions','platform_admin_audit_log','platform_admin_requests','platform_admin_request_events'] LOOP
  EXECUTE format('SELECT count(*),md5(coalesce(string_agg(to_jsonb(t)::text,E''\n'' ORDER BY to_jsonb(t)::text COLLATE "C"),'''')) FROM public.%I t',tab) INTO n,h;
  IF n>0 AND (certificate IS NULL OR (certificate->'tables'->tab->>'count')::bigint IS DISTINCT FROM n
   OR certificate->'tables'->tab->>'hash' IS DISTINCT FROM h)
  THEN RAISE EXCEPTION 'ADMIN_TRANSITION_REQUIRED: %; stop both applications, backup, import and verify first',tab;END IF;
 END LOOP;
END $transition$;

DO $upgrade$ BEGIN
IF EXISTS(SELECT 1 FROM schema_migrations WHERE version>=179) THEN RETURN;END IF;
-- UUID externo opaco, sin FK entre bases. La recuperación del usuario pertenece al API público.
CREATE TABLE IF NOT EXISTS admin_integration_receipts(
 command_key text PRIMARY KEY,operation text NOT NULL,request_fingerprint char(64) NOT NULL,
 actor_id uuid NOT NULL,requested_by uuid,reviewer_id uuid,target_user_id uuid,subject_tenant_id uuid,
 result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER admin_integration_receipts_immutable BEFORE UPDATE OR DELETE ON admin_integration_receipts
 FOR EACH ROW EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER admin_integration_receipts_no_truncate BEFORE TRUNCATE ON admin_integration_receipts
 FOR EACH STATEMENT EXECUTE FUNCTION platform_admin_append_only_178();
-- Solo marcadores mínimos de segregación/entrega, nunca sesiones o credenciales administrativas.
CREATE TABLE IF NOT EXISTS admin_security_interlocks(
 user_id uuid NOT NULL REFERENCES users(id),admin_actor_id uuid NOT NULL,request_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,admin_actor_id,request_id)
);
CREATE TRIGGER admin_security_interlocks_immutable BEFORE UPDATE OR DELETE ON admin_security_interlocks
 FOR EACH ROW EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TABLE IF NOT EXISTS admin_security_interlock_closures(request_id uuid PRIMARY KEY,closed_at timestamptz NOT NULL);
CREATE TRIGGER admin_security_interlock_closures_immutable BEFORE UPDATE OR DELETE ON admin_security_interlock_closures FOR EACH ROW EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER admin_security_interlock_closures_no_truncate BEFORE TRUNCATE ON admin_security_interlock_closures FOR EACH STATEMENT EXECUTE FUNCTION platform_admin_append_only_178();
CREATE TRIGGER admin_security_interlocks_no_truncate BEFORE TRUNCATE ON admin_security_interlocks FOR EACH STATEMENT EXECUTE FUNCTION platform_admin_append_only_178();
-- Trasladar solo marcadores de segregación necesarios, no identidades administrativas.
INSERT INTO admin_security_interlocks(user_id,admin_actor_id,request_id,created_at)
 SELECT r.target_user_id,a.actor,r.id,r.requested_at FROM platform_admin_requests r
 CROSS JOIN LATERAL unnest(ARRAY[r.requested_by,r.reviewer_id,r.executed_by]) a(actor)
 WHERE r.request_type='USER_MFA_RESET' AND a.actor IS NOT NULL ON CONFLICT DO NOTHING;
INSERT INTO admin_security_interlock_closures(request_id,closed_at)
 SELECT id,updated_at FROM platform_admin_requests WHERE request_type='USER_MFA_RESET' AND status IN ('EXECUTED','REJECTED','CANCELED');
ALTER TABLE password_recovery_tokens DROP CONSTRAINT password_recovery_tokens_admin_user_id_fkey;
DROP FUNCTION platform_admin_institution_decision_178(uuid,uuid,text,integer,uuid,text);
DROP TABLE platform_admin_request_events;
DROP TABLE platform_admin_audit_log;
DROP TABLE platform_admin_sessions;
DROP TABLE platform_admin_requests;
DROP TABLE platform_admin_role_grants;
DROP TABLE platform_admin_users;
DROP FUNCTION platform_admin_request_guard_178();
DROP FUNCTION platform_admin_request_history_178();
DROP FUNCTION platform_admin_role_grant_guard_178();
-- Dos lecturas invoker y el guard de tokens178 se conservan: no contienen identidades del panel.
CREATE FUNCTION platform_admin_institution_decision_179(p_tenant uuid,p_link uuid,p_decision text,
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
 -- Solo el rol de integración recibe EXECUTE. La identidad y los roles proceden
 -- de una sesión administrativa verificada y bloqueada en la base independiente.
 IF nullif(current_setting('app.admin_actor_id',true),'')::uuid IS DISTINCT FROM p_actor
  OR NOT coalesce(nullif(current_setting('app.admin_actor_roles',true),'')::jsonb ?| ARRAY['SUPERADMIN','SECURITY_ADMIN'],false)
 THEN RAISE EXCEPTION 'PLATFORM_ADMIN_ACTOR_INVALID';END IF;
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


-- Índice transversal invoker. Fija y restaura contexto tenant; no revela secretos.
CREATE FUNCTION admin_integration_memberships_179()
RETURNS TABLE(id uuid,tenant_id uuid,user_id uuid,role text,is_active boolean,created_at timestamptz,updated_at timestamptz,
 mfa_enabled boolean,mfa_enrollment_pending boolean,mfa_enabled_at timestamptz,mfa_last_used_at timestamptz,
 mfa_failed_attempts integer,mfa_locked_until timestamptz,mfa_last_reset_at timestamptz,mfa_last_reset_by uuid)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE org record;previous text:=current_setting('app.tenant_id',true);
BEGIN
 FOR org IN SELECT o.id FROM organizations o LOOP
  PERFORM set_config('app.tenant_id',org.id::text,true);
  RETURN QUERY SELECT m.id,m.tenant_id,m.user_id,m.role::text,m.is_active,m.created_at,m.updated_at,
   m.mfa_enabled,m.mfa_enrollment_pending,m.mfa_enabled_at,m.mfa_last_used_at,
   m.mfa_failed_attempts,m.mfa_locked_until,m.mfa_last_reset_at,m.mfa_last_reset_by
   FROM memberships m WHERE m.tenant_id=org.id;
 END LOOP;
 PERFORM set_config('app.tenant_id',coalesce(previous,''),true);
END $$;
CREATE FUNCTION admin_integration_audit_179() RETURNS SETOF internal_platform_audit_log
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE org record;previous text:=current_setting('app.tenant_id',true);
BEGIN
 FOR org IN SELECT id FROM organizations LOOP
  PERFORM set_config('app.tenant_id',org.id::text,true);
  RETURN QUERY SELECT * FROM internal_platform_audit_log WHERE tenant_id=org.id;
 END LOOP;
 PERFORM set_config('app.tenant_id',coalesce(previous,''),true);
END $$;
CREATE FUNCTION independent_admin_schema_contract_179() RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM single_financial_operator_schema_contract_177();
 IF to_regclass('platform_admin_users') IS NOT NULL OR to_regclass('platform_admin_sessions') IS NOT NULL
  OR to_regclass('platform_admin_requests') IS NOT NULL OR to_regclass('platform_admin_audit_log') IS NOT NULL
 THEN RAISE EXCEPTION 'ADMIN_IDENTITY_MUST_BE_EXTERNAL';END IF;
 IF to_regclass('password_recovery_tokens') IS NULL OR to_regclass('admin_integration_receipts') IS NULL
  OR to_regprocedure('platform_admin_institution_decision_179(uuid,uuid,text,integer,uuid,text)') IS NULL
 THEN RAISE EXCEPTION 'ADMIN_INTEGRATION_CONTRACT_MISSING';END IF;
 IF EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='password_recovery_tokens'::regclass AND contype='f'
  AND confrelid<>'users'::regclass) THEN RAISE EXCEPTION 'EXTERNAL_ADMIN_FOREIGN_KEY';END IF;
END $$;
REVOKE ALL ON admin_integration_receipts,admin_security_interlocks,admin_security_interlock_closures FROM PUBLIC;
REVOKE ALL ON FUNCTION platform_admin_institution_decision_179(uuid,uuid,text,integer,uuid,text),admin_integration_memberships_179(),admin_integration_audit_179(),independent_admin_schema_contract_179() FROM PUBLIC;
INSERT INTO schema_migrations(version,name) VALUES(179,'independent_admin_database') ON CONFLICT(version) DO NOTHING;
END $upgrade$;
COMMIT;
