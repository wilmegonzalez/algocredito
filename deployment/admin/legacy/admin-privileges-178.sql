-- Privilegios del rol técnico de AlgoCrédito Admin (schema178).
--
-- Uso (lo ejecuta el dueño/migrador, después de runtime-privileges.sql):
--   psql ... -v ON_ERROR_STOP=1 -v admin_role=<rol del panel> -v app_role=<rol runtime> -f admin-privileges.sql
--
-- Mínimo privilegio y explícito, nunca ALL TABLES: el panel lee identidad,
-- suscripción y revisión institucional; anula factores y sesiones; no recibe
-- lectura ni escritura sobre préstamos, pagos, Caja, cuentas, asientos ni
-- documentos financieros. Las columnas secretas (hash de contraseña, secretos
-- TOTP) no se conceden en lectura. RLS/FORCE RLS siguen aplicando: el rol no
-- tiene BYPASSRLS y cada lectura de empresa fija app.tenant_id.
-- Idempotente.

SELECT :'admin_role' = :'app_role' OR :'admin_role' = current_user
  OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'admin_role')
  OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'admin_role'
    AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb))
  OR EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname <> :'admin_role'
    AND (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolname LIKE 'pg\_%' ESCAPE '\')
    AND pg_has_role(:'admin_role', r.oid, 'MEMBER'))
  OR pg_has_role(:'admin_role', :'app_role', 'MEMBER')
  OR pg_has_role(:'app_role', :'admin_role', 'MEMBER')
  OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND pg_has_role(:'admin_role', c.relowner, 'MEMBER'))
  OR EXISTS (SELECT 1 FROM pg_database d WHERE d.datname = current_database()
    AND pg_has_role(:'admin_role', d.datdba, 'MEMBER')) AS admin_role_invalid
\gset
\if :admin_role_invalid
  DO $$ BEGIN
    RAISE EXCEPTION 'ADMIN_ROLE_INVALID: el rol del panel debe existir, ser distinto del runtime y del dueño, sin superusuario, BYPASSRLS, membresías elevadas ni relación con el runtime.'
      USING ERRCODE = '22023';
  END $$;
\endif

SELECT to_regclass('public.platform_admin_users') IS NULL AS admin_schema_missing
\gset
\if :admin_schema_missing
  DO $$ BEGIN RAISE EXCEPTION 'ADMIN_SCHEMA_MISSING: aplica la migración 178 antes de conceder privilegios.'; END $$;
\endif

SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'admin_role')
\gexec
GRANT USAGE ON SCHEMA public TO :"admin_role";
SELECT format('REVOKE TEMPORARY ON DATABASE %I FROM %I', current_database(), :'admin_role')
\gexec

-- Punto de partida limpio: nada heredado de concesiones anteriores.
SELECT format('REVOKE ALL ON TABLE %s FROM %I', c.oid::regclass, :'admin_role')
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
\gexec
SELECT format('REVOKE ALL ON ROUTINE %s FROM %I', p.oid::regprocedure, :'admin_role')
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.prokind IN ('f','a','w')
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
\gexec

-- Tablas propias del panel. Bitácora, eventos y concesiones: sin UPDATE/DELETE.
GRANT SELECT, INSERT, UPDATE ON platform_admin_users, platform_admin_sessions, platform_admin_requests TO :"admin_role";
GRANT SELECT, INSERT, UPDATE ON platform_admin_role_grants TO :"admin_role";
GRANT SELECT, INSERT ON platform_admin_audit_log, platform_admin_request_events TO :"admin_role";
GRANT SELECT, INSERT, UPDATE ON password_recovery_tokens TO :"admin_role";

-- Versión del esquema (comprobación de arranque y estado de plataforma).
GRANT SELECT (version) ON schema_migrations TO :"admin_role";

-- Identidad de las empresas (sin hash de contraseña ni secretos TOTP).
GRANT SELECT (id, name, email, username, is_active, auth_version, must_change_password, password_changed_at,
  created_at, updated_at) ON users TO :"admin_role";
GRANT UPDATE (auth_version) ON users TO :"admin_role";
GRANT SELECT (id, tenant_id, user_id, role, role_id, is_active, created_at, updated_at, mfa_enabled,
  mfa_enrollment_pending, mfa_enabled_at, mfa_last_used_at, mfa_failed_attempts, mfa_locked_until,
  mfa_last_reset_at, mfa_last_reset_by) ON memberships TO :"admin_role";
GRANT UPDATE (mfa_enabled, mfa_enrollment_pending, mfa_secret_ciphertext, mfa_secret_iv, mfa_secret_auth_tag,
  mfa_key_version, mfa_pending_secret_ciphertext, mfa_pending_secret_iv, mfa_pending_secret_auth_tag,
  mfa_pending_key_version, mfa_enabled_at, mfa_last_totp_counter, mfa_failed_attempts, mfa_locked_until,
  mfa_last_reset_at, mfa_last_reset_by) ON memberships TO :"admin_role";
GRANT SELECT (tenant_id, membership_id) ON mfa_recovery_codes TO :"admin_role";
GRANT DELETE ON mfa_recovery_codes TO :"admin_role";
GRANT SELECT (id, tenant_id, user_id, issued_at, expires_at, last_seen_at, revoked_at, revoked_reason,
  ip_address, device_name, client_type, auth_method, created_at) ON auth_sessions TO :"admin_role";
GRANT UPDATE (revoked_at, revoked_reason) ON auth_sessions TO :"admin_role";
GRANT SELECT (id, user_id, name, created_at, last_used_at, revoked_at, backup_eligible) ON user_passkeys TO :"admin_role";
GRANT UPDATE (revoked_at, updated_at) ON user_passkeys TO :"admin_role";
GRANT INSERT ON security_notifications TO :"admin_role";
GRANT SELECT (id, tenant_id, user_id, action, entity_type, entity_id, ip_address, created_at) ON audit_logs TO :"admin_role";

-- Empresas, suscripción y prueba (la autoridad del pago es AlgoBack: solo lectura de su proyección).
GRANT SELECT (id, name, slug, legal_name, tax_id, tax_id_type, entity_type, is_active, created_at, timezone,
  currency, require_mfa_for_all_users, platform_suspended_at, platform_suspended_by, platform_suspension_reason) ON organizations TO :"admin_role";
GRANT UPDATE (is_active, platform_suspended_at, platform_suspended_by, platform_suspension_reason) ON organizations TO :"admin_role";
GRANT SELECT ON subscriptions, plans, subscription_entitlement_snapshots TO :"admin_role";
GRANT UPDATE (trial_ends_at, status) ON subscriptions TO :"admin_role";
GRANT SELECT, INSERT ON subscription_trial_periods TO :"admin_role";
GRANT UPDATE (ends_at, closed_at) ON subscription_trial_periods TO :"admin_role";
GRANT SELECT (id, tenant_id, status) ON branches TO :"admin_role";
SELECT format('GRANT SELECT ON %s TO %I', c.oid::regclass, :'admin_role')
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relname IN ('algoback_subscription_links')
\gexec

-- Revisión de plataforma de instituciones representadas (decisión vía contrato definer de 178).
GRANT SELECT ON account_institution_links, account_institution_link_events, account_enablement_documents TO :"admin_role";
GRANT SELECT (id, tenant_id, storage_key, mime_type, sha256, byte_size, original_name) ON stored_files TO :"admin_role";
GRANT SELECT (tenant_id, version, source, entity_type, tax_id_type, tax_id, legal_name, institution_link_id,
  origin, created_at) ON tenant_operator_versions TO :"admin_role";

-- Rastro e idempotencia compartidos con la API interna de plataforma.
GRANT SELECT, INSERT ON internal_platform_audit_log TO :"admin_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON internal_platform_idempotency TO :"admin_role";

GRANT EXECUTE ON FUNCTION platform_admin_tenant_counts_178() TO :"admin_role";
GRANT EXECUTE ON FUNCTION platform_admin_pending_institution_links_178(integer,integer) TO :"admin_role";
GRANT EXECUTE ON FUNCTION platform_admin_institution_decision_178(uuid,uuid,text,integer,uuid,text) TO :"admin_role";
GRANT EXECUTE ON FUNCTION internal_platform_tenant_ids_v074(text,text,text,text,text,integer,integer) TO :"admin_role";
-- Guardas invocadas por disparadores de las tablas concedidas.
SELECT format('GRANT EXECUTE ON ROUTINE %s TO %I', p.oid::regprocedure, :'admin_role')
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname IN ('platform_admin_append_only_178','platform_admin_request_guard_178',
   'platform_admin_request_history_178','platform_admin_role_grant_guard_178','password_recovery_token_guard_178',
   'set_updated_at','internal_full_remote_only_145',
   -- Restricciones CHECK de organizations evaluadas al suspender o reactivar.
   'is_valid_dominican_rnc_064','is_valid_dominican_cedula_064','is_valid_dominican_phone_064')
\gexec
