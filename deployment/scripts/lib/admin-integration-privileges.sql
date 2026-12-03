-- Puente explícito a la base principal. Nunca usar el runtime administrativo.
\set ON_ERROR_STOP on
SELECT to_regclass('public.platform_admin_users') IS NOT NULL OR to_regclass('public.organizations') IS NULL
 OR to_regclass('public.admin_integration_receipts') IS NULL AS wrong_database
\gset
\if :wrong_database
 DO $$ BEGIN RAISE EXCEPTION 'INTEGRATION_REQUIRES_MAIN179';END $$;
\endif
SELECT :'integration_role'=:'app_role' OR :'integration_role'=:'admin_role' OR :'integration_role'=current_user
 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=:'integration_role')
 OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname=:'integration_role' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb))
 OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=(SELECT oid FROM pg_roles WHERE rolname=:'integration_role'))
 OR EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND pg_has_role(:'integration_role',relowner,'MEMBER')) AS unsafe_integration
\gset
\if :unsafe_integration
 DO $$ BEGIN RAISE EXCEPTION 'INTEGRATION_ROLE_INVALID';END $$;
\endif
GRANT USAGE ON SCHEMA public TO :"integration_role";
SELECT format('REVOKE ALL ON TABLE %s FROM %I',oid::regclass,:'integration_role') FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','v','m','p','f')
\gexec
SELECT format('REVOKE ALL ON FUNCTION %s FROM %I',p.oid::regprocedure,:'integration_role') FROM pg_proc p WHERE pronamespace='public'::regnamespace AND prokind='f' AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
\gexec
GRANT SELECT(version) ON schema_migrations TO :"integration_role";
GRANT SELECT,INSERT,UPDATE ON password_recovery_tokens TO :"integration_role";
GRANT SELECT,INSERT ON admin_integration_receipts,admin_security_interlocks,admin_security_interlock_closures TO :"integration_role";
GRANT EXECUTE ON FUNCTION admin_integration_memberships_179(),admin_integration_audit_179() TO :"integration_role";
-- Identidad de las empresas (sin hash de contraseña ni secretos TOTP).
GRANT SELECT (id, name, email, username, is_active, auth_version, must_change_password, password_changed_at,
  created_at, updated_at) ON users TO :"integration_role";
GRANT UPDATE (auth_version) ON users TO :"integration_role";
GRANT SELECT (id, tenant_id, user_id, role, role_id, is_active, created_at, updated_at, mfa_enabled,
  mfa_enrollment_pending, mfa_enabled_at, mfa_last_used_at, mfa_failed_attempts, mfa_locked_until,
  mfa_last_reset_at, mfa_last_reset_by) ON memberships TO :"integration_role";
GRANT UPDATE (mfa_enabled, mfa_enrollment_pending, mfa_secret_ciphertext, mfa_secret_iv, mfa_secret_auth_tag,
  mfa_key_version, mfa_pending_secret_ciphertext, mfa_pending_secret_iv, mfa_pending_secret_auth_tag,
  mfa_pending_key_version, mfa_enabled_at, mfa_last_totp_counter, mfa_failed_attempts, mfa_locked_until,
  mfa_last_reset_at, mfa_last_reset_by) ON memberships TO :"integration_role";
GRANT SELECT (tenant_id, membership_id) ON mfa_recovery_codes TO :"integration_role";
GRANT DELETE ON mfa_recovery_codes TO :"integration_role";
GRANT SELECT (id, tenant_id, user_id, issued_at, expires_at, last_seen_at, revoked_at, revoked_reason,
  ip_address, device_name, client_type, auth_method, created_at) ON auth_sessions TO :"integration_role";
GRANT UPDATE (revoked_at, revoked_reason) ON auth_sessions TO :"integration_role";
GRANT SELECT (id, user_id, name, created_at, last_used_at, revoked_at, backup_eligible) ON user_passkeys TO :"integration_role";
GRANT UPDATE (revoked_at, updated_at) ON user_passkeys TO :"integration_role";
GRANT INSERT ON security_notifications TO :"integration_role";
GRANT SELECT (id, tenant_id, user_id, action, entity_type, entity_id, ip_address, created_at) ON audit_logs TO :"integration_role";

-- Empresas, suscripción y prueba (la autoridad del pago es AlgoBack: solo lectura de su proyección).
GRANT SELECT (id, name, slug, legal_name, tax_id, tax_id_type, entity_type, is_active, created_at, timezone,
  currency, require_mfa_for_all_users, platform_suspended_at, platform_suspended_by, platform_suspension_reason) ON organizations TO :"integration_role";
GRANT UPDATE (is_active, platform_suspended_at, platform_suspended_by, platform_suspension_reason) ON organizations TO :"integration_role";
GRANT SELECT ON subscriptions, plans, subscription_entitlement_snapshots TO :"integration_role";
GRANT UPDATE (trial_ends_at, status) ON subscriptions TO :"integration_role";
GRANT SELECT, INSERT ON subscription_trial_periods TO :"integration_role";
GRANT UPDATE (ends_at, closed_at) ON subscription_trial_periods TO :"integration_role";
GRANT SELECT (id, tenant_id, status) ON branches TO :"integration_role";
SELECT format('GRANT SELECT ON %s TO %I', c.oid::regclass, :'integration_role')
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relname IN ('algoback_subscription_links')
\gexec

-- Revisión de plataforma de instituciones representadas (decisión vía contrato definer179).
GRANT SELECT ON account_institution_links, account_institution_link_events, account_enablement_documents TO :"integration_role";
GRANT SELECT (id, tenant_id, storage_key, mime_type, sha256, byte_size, original_name) ON stored_files TO :"integration_role";
GRANT SELECT (tenant_id, version, source, entity_type, tax_id_type, tax_id, legal_name, institution_link_id,
  origin, created_at) ON tenant_operator_versions TO :"integration_role";

-- Rastro e idempotencia compartidos con la API interna de plataforma.
GRANT SELECT, INSERT ON internal_platform_audit_log TO :"integration_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON internal_platform_idempotency TO :"integration_role";

GRANT EXECUTE ON FUNCTION platform_admin_tenant_counts_178() TO :"integration_role";
GRANT EXECUTE ON FUNCTION platform_admin_pending_institution_links_178(integer,integer) TO :"integration_role";
GRANT EXECUTE ON FUNCTION platform_admin_institution_decision_179(uuid,uuid,text,integer,uuid,text) TO :"integration_role";
GRANT EXECUTE ON FUNCTION internal_platform_tenant_ids_v074(text,text,text,text,text,integer,integer) TO :"integration_role";
-- Guardas invocadas por disparadores de las tablas concedidas.
SELECT format('GRANT EXECUTE ON ROUTINE %s TO %I', p.oid::regprocedure, :'integration_role')
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname IN ('platform_admin_append_only_178','password_recovery_token_guard_178',
   'set_updated_at','internal_full_remote_only_145',
   -- Restricciones CHECK de organizations evaluadas al suspender o reactivar.
   'is_valid_dominican_rnc_064','is_valid_dominican_cedula_064','is_valid_dominican_phone_064')
\gexec

--180: elegibilidad de plataforma para captación. Decisión solo vía contrato definer180;
-- la cola y el inventario devuelven estados y conteos, nunca importes ni datos de clientes.
SELECT format('GRANT SELECT ON account_type_declarations, account_platform_eligibility_decisions, account_signed_authorizations TO %I', :'integration_role')
 WHERE to_regclass('public.account_platform_eligibility_decisions') IS NOT NULL
\gexec
SELECT format('GRANT EXECUTE ON FUNCTION %s TO %I', p.oid::regprocedure, :'integration_role') FROM pg_proc p
 WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('platform_admin_savings_eligibility_decision_180','platform_admin_savings_overview_180','platform_admin_savings_queue_180')
\gexec

--181: solo el puente entrega la proyección, dentro de intención/recibo existente.
SELECT format('GRANT EXECUTE ON FUNCTION %s TO %I',oid::regprocedure,:'integration_role') FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname='platform_admin_savings_review_181'
\gexec

-- Read-only installation identity: binds connection changes, never grants financial access.
GRANT SELECT (singleton, installation_id) ON platform_installation_identity TO :"integration_role";

-- 225: the bridge and Admin role cannot inspect or mutate interest reservations.
SELECT format('REVOKE ALL ON TABLE %s FROM %I, %I, PUBLIC',c.oid::regclass,:'integration_role',:'admin_role')
  FROM pg_class c WHERE c.relnamespace='public'::regnamespace
    AND c.relname IN ('external_interest_fences_225','external_interest_reservations_225',
      'external_interest_cash_rules_226','external_interest_cash_postings_226','external_interest_return_requests_226',
       'report_portfolio_capture_principal_gl','report_collection_action_receipts','report_risk_evidence_229','report_governance_230','interest_bank_sim_key_227','interest_bank_sandbox_227','interest_bank_orders_227','interest_bank_inbox_227','interest_bank_beneficiaries_227','interest_bank_facts_227')
\gexec
SELECT format('REVOKE ALL PRIVILEGES (%s) ON TABLE %s FROM %I, %I, PUBLIC',
       string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum),c.oid::regclass,:'integration_role',:'admin_role')
  FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  WHERE c.relnamespace='public'::regnamespace
    AND c.relname IN ('external_interest_fences_225','external_interest_reservations_225',
      'external_interest_cash_rules_226','external_interest_cash_postings_226','external_interest_return_requests_226',
       'report_portfolio_capture_principal_gl','report_collection_action_receipts','report_risk_evidence_229','report_governance_230','interest_bank_sim_key_227','interest_bank_sandbox_227','interest_bank_orders_227','interest_bank_inbox_227','interest_bank_beneficiaries_227','interest_bank_facts_227')
  GROUP BY c.oid
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, %I, PUBLIC',p.oid::regprocedure,:'integration_role',:'admin_role')
  FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN
    ('external_interest_take_fence_225','external_interest_capitalization_guard_225','external_interest_reservation_guard_225',
       'external_interest_actor_226', 'external_interest_role_account_226', 'external_interest_cash_rule_226',
       'external_interest_cursor_226', 'external_interest_reservation_command_226', 'external_interest_rule_guard_226',
       'external_interest_return_request_guard_226', 'external_interest_posting_guard_226',
       'external_interest_cash_leg_guard_226', 'external_interest_complete_226', 'external_interest_cash_immutable_226',
       'report_action_receipt_guard_228','report_attribution_immutable_228','report_risk_guard_229','report_governance_guard_230','report_mapping_history_guard_230','interest_bank_authorized_227','interest_bank_holds_227','interest_bank_simulate_227','interest_bank_complete_227',
       'interest_bank_order_guard_227','interest_bank_beneficiary_guard_227','interest_bank_journal_guard_227')
\gexec
