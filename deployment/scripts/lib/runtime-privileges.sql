-- Privilegios del rol runtime sobre la base de la aplicación.
--
-- Fuente única para migrate.sh (después de migrar) y restore.sh (después de
-- restaurar). Antes cada script llevaba su copia y se separaron: restore.sh no
-- retiraba las restricciones contables de la 124, y tras una restauración el
-- runtime podía modificar períodos contables y su rastro hasta el siguiente
-- despliegue. Cualquier regla nueva se añade aquí y alcanza a los dos.
--
-- Uso: psql ... -v ON_ERROR_STOP=1 -v app_role=<rol runtime> -f runtime-privileges.sql
-- Lo ejecuta el rol de migraciones, dueño de los objetos. Idempotente.

-- Antes de cualquier GRANT/REVOKE: el runtime no puede ser el dueño ni
-- ser miembro del dueño (NOINHERIT todavía puede permitir SET ROLE).
-- Revocar UPDATE al mismo dueño que ejecuta una
-- SECURITY DEFINER rompe el bloqueo FOR SHARE del período (42501). Conceder
-- UPDATE al runtime ocultaría la configuración inválida y abriría escritura.
-- No reasignamos ownership aquí: requiere una intervención administrativa
-- explícita, acotada a la base y respaldada previamente.
-- 3C: reject privileged runtimes and ownership/membership of ANY application
-- object before changing ACLs. NOINHERIT is insufficient: SET ROLE also matters.
SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=:'app_role'
    AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb))
  OR EXISTS (SELECT 1 FROM pg_roles r
    WHERE (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolname LIKE 'pg\_%' ESCAPE '\')
      AND pg_has_role(:'app_role',r.oid,'MEMBER'))
  OR EXISTS (SELECT 1 FROM pg_database d WHERE d.datname=current_database()
    AND pg_has_role(:'app_role',d.datdba,'MEMBER'))
  OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND pg_has_role(:'app_role',c.relowner,'MEMBER'))
  OR EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
    WHERE n.nspname='public' AND pg_has_role(:'app_role',t.typowner,'MEMBER'))
  OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND pg_has_role(:'app_role',p.proowner,'MEMBER'))
  OR EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname='public'
    AND pg_has_role(:'app_role',n.nspowner,'MEMBER')) AS unsafe_runtime_role
\gset
\if :unsafe_runtime_role
  DO $$ BEGIN
    RAISE EXCEPTION 'RUNTIME_OWNERSHIP_CONFLICT: runtime privilegiado, propietario o miembro del propietario; no se aplicaron privilegios.' USING ERRCODE='22023';
  END $$;
\endif

SELECT current_user = :'app_role'
    OR EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' AND c.relname IN ('accounting_periods','audit_logs')
         AND pg_has_role(:'app_role', c.relowner, 'MEMBER')
    )
    OR EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='public' AND p.prosecdef
         AND p.proname IN ('accounting_period_for_date_124',
           'accounting_period_transition_124','audit_purge_expired_147','audit_erase_client_147',
           'account_authorization_record_160','account_authorization_import_161','platform_installation_id_161')
         AND pg_has_role(:'app_role', p.proowner, 'MEMBER')
    ) AS runtime_ownership_conflict
\gset
\if :runtime_ownership_conflict
  DO $$ BEGIN
    RAISE EXCEPTION 'RUNTIME_OWNERSHIP_CONFLICT: runtime y dueño/migrador deben ser roles separados, sin membresía del dueño. No se aplicaron privilegios.'
      USING ERRCODE = '22023';
  END $$;
\endif

-- Una reasignación explícita de ownership puede conservar ACL históricos
-- revocados al dueño anterior. El dueño de la función debe poder consultar,
-- crear y bloquear períodos; FOR SHARE exige UPDATE aunque no los modifica.
-- Solo se concede al dueño conjunto de tabla/función, nunca al runtime.
SELECT format('GRANT SELECT, INSERT, UPDATE ON TABLE public.accounting_periods TO %I', r.rolname)
  FROM pg_proc p
  JOIN pg_roles r ON r.oid=p.proowner
  JOIN pg_class c ON c.oid=to_regclass('public.accounting_periods') AND c.relowner=p.proowner
 WHERE p.oid=to_regprocedure('public.accounting_period_for_date_124(uuid,date)')
\gexec

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SELECT format(
  'GRANT CONNECT ON DATABASE %I TO %I',
  current_database(),
  :'app_role'
)
\gexec
GRANT USAGE ON SCHEMA public TO :"app_role";
-- REVOKE ... FROM PUBLIC que declaran las migraciones sobre funciones.
--
-- El baseline y los respaldos se restauran con --no-privileges, así que una
-- instalación nueva o restaurada pierde esos REVOKE y la función vuelve al
-- EXECUTE para PUBLIC que PostgreSQL da por defecto: el REVOKE al rol runtime
-- de más abajo no sirve de nada si lo hereda de PUBLIC. Se reaplican aquí,
-- solo si la función existe (una base restaurada puede ser anterior).
-- deployment-contract.test.sh exige que toda función revocada a PUBLIC en una
-- migración aparezca en esta lista.
SELECT 'REVOKE ALL ON FUNCTION internal_platform_tenant_ids_v074(text,text,text,text,text,integer,integer) FROM PUBLIC'
 WHERE to_regprocedure('internal_platform_tenant_ids_v074(text,text,text,text,text,integer,integer)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION platform_admin_tenant_counts_178() FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_tenant_counts_178()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION platform_admin_pending_institution_links_178(integer,integer) FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_pending_institution_links_178(integer,integer)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION platform_admin_append_only_178() FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_append_only_178()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION platform_admin_request_guard_178() FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_request_guard_178()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION platform_admin_request_history_178() FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_request_history_178()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION platform_admin_role_grant_guard_178() FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_role_grant_guard_178()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION password_recovery_token_guard_178() FROM PUBLIC'
 WHERE to_regprocedure('password_recovery_token_guard_178()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION platform_admin_institution_decision_179(uuid,uuid,text,integer,uuid,text) FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_institution_decision_179(uuid,uuid,text,integer,uuid,text)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION admin_integration_memberships_179() FROM PUBLIC'
 WHERE to_regprocedure('admin_integration_memberships_179()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION admin_integration_audit_179() FROM PUBLIC'
 WHERE to_regprocedure('admin_integration_audit_179()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION independent_admin_schema_contract_179() FROM PUBLIC'
 WHERE to_regprocedure('independent_admin_schema_contract_179()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION platform_admin_institution_decision_178(uuid,uuid,text,integer,uuid,text) FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_institution_decision_178(uuid,uuid,text,integer,uuid,text)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM PUBLIC'
 WHERE to_regprocedure('accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION audit_purge_expired_147(uuid) FROM PUBLIC'
 WHERE to_regprocedure('audit_purge_expired_147(uuid)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION audit_erase_client_147(uuid) FROM PUBLIC'
 WHERE to_regprocedure('audit_erase_client_147(uuid)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION prune_notifications_075(uuid, uuid, integer) FROM PUBLIC'
 WHERE to_regprocedure('prune_notifications_075(uuid, uuid, integer)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION operational_round_capture_152() FROM PUBLIC'
 WHERE to_regprocedure('operational_round_capture_152()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION operational_round_immutable_152() FROM PUBLIC'
 WHERE to_regprocedure('operational_round_immutable_152()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION account_authorization_record_160(uuid, varchar, varchar, varchar, varchar, varchar, date, date, char, varchar, varchar, varchar, varchar, varchar) FROM PUBLIC'
 WHERE to_regprocedure('account_authorization_record_160(uuid, varchar, varchar, varchar, varchar, varchar, date, date, char, varchar, varchar, varchar, varchar, varchar)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION account_authorization_import_161(uuid, text, varchar, char, varchar, varchar) FROM PUBLIC'
 WHERE to_regprocedure('account_authorization_import_161(uuid, text, varchar, char, varchar, varchar)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION platform_installation_id_161() FROM PUBLIC'
 WHERE to_regprocedure('platform_installation_id_161()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION economic_group_guard_218() FROM PUBLIC'
 WHERE to_regprocedure('economic_group_guard_218()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION economic_group_evidence_guard_218() FROM PUBLIC'
 WHERE to_regprocedure('economic_group_evidence_guard_218()') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION collateral_review_guard_219() FROM PUBLIC'
 WHERE to_regprocedure('collateral_review_guard_219()') IS NOT NULL
\gexec
-- Tablas y funciones de la aplicación, no las de extensiones. `ON ALL ... IN
-- SCHEMA public` también recorre los objetos de pg_stat_statements, que crea
-- el superusuario después de migrar: sobre sus vistas el migrador solo
-- obtenía avisos, pero pg_stat_statements_reset no concede EXECUTE a PUBLIC y
-- el GRANT fallaba con «permission denied». Los objetos de extensiones
-- conservan sus propios privilegios.
-- 3C.2: PUBLIC must not let read-only technical identities execute application
-- routines. Runtime receives explicit grants below; regulated imports keep
-- their narrower grants later. Extension-owned routines retain extension ACLs.
SELECT format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', p.oid::regprocedure)
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.prokind IN ('f','a','w')
 AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
 ORDER BY p.oid
\gexec
SELECT format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC, %I',current_database(),:'app_role')
\gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %s TO %I', c.oid::regclass, :'app_role')
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public'
   AND c.relname NOT IN ('external_interest_fences_225','external_interest_reservations_225',
     'external_interest_cash_rules_226','external_interest_cash_postings_226','external_interest_return_requests_226',
     'interest_bank_sim_key_227','interest_bank_sandbox_227','interest_bank_orders_227','interest_bank_beneficiaries_227','interest_bank_inbox_227','interest_bank_facts_227')
   AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
   AND NOT EXISTS (
     SELECT 1 FROM pg_depend d
      WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
   )
 ORDER BY c.oid
\gexec
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"app_role";
SELECT format('GRANT EXECUTE ON ROUTINE %s TO %I', p.oid::regprocedure, :'app_role')
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname NOT IN ('external_interest_take_fence_225','external_interest_capitalization_guard_225',
     'external_interest_reservation_guard_225','external_interest_rule_guard_226','external_interest_return_request_guard_226',
     'external_interest_posting_guard_226','external_interest_cash_leg_guard_226','external_interest_complete_226','external_interest_cash_immutable_226',
     'interest_bank_order_guard_227','interest_bank_beneficiary_guard_227','interest_bank_complete_227','interest_bank_journal_guard_227')
   AND p.prokind IN ('f', 'a', 'w')
   AND NOT EXISTS (
     SELECT 1 FROM pg_depend d
      WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
   )
 ORDER BY p.oid
\gexec
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"app_role";
ALTER DEFAULT PRIVILEGES
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO :"app_role";
-- 218: las versiones solo admiten decisiones y la evidencia es de solo añadir.
SELECT format('REVOKE UPDATE, DELETE ON economic_group_evidence FROM %I', :'app_role')
 WHERE to_regclass('public.economic_group_evidence') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE ON economic_group_versions FROM %I', :'app_role')
 WHERE to_regclass('public.economic_group_versions') IS NOT NULL
\gexec
SELECT format('GRANT UPDATE (status,decided_by,decision_reason) ON economic_group_versions TO %I', :'app_role')
 WHERE to_regclass('public.economic_group_versions') IS NOT NULL
\gexec
-- 219: el runtime decide versiones; el contenido de la propuesta es inmutable.
SELECT format('REVOKE UPDATE, DELETE ON %s FROM %I',oid::regclass,:'app_role')
  FROM pg_class WHERE relnamespace='public'::regnamespace AND relname IN ('collateral_valuations','collateral_valuation_methods')
\gexec
SELECT format('GRANT UPDATE (status,decided_by,decision_reason) ON %s TO %I',oid::regclass,:'app_role')
  FROM pg_class WHERE relnamespace='public'::regnamespace AND relname IN ('collateral_valuations','collateral_valuation_methods')
\gexec
-- 124: el estado de los períodos contables y su rastro solo cambian por el
-- flujo formal (funciones SECURITY DEFINER del dueño del esquema). El rol
-- runtime consulta e inserta períodos, pero no los actualiza ni escribe el
-- rastro, y no invoca la transición técnica interna. Va DESPUÉS de los GRANT
-- generales, que lo concederían de nuevo. Un esquema anterior a la 124 no
-- tiene esos objetos: se comprueba antes de retirar.
SELECT format('REVOKE UPDATE, DELETE ON accounting_periods FROM %I', :'app_role')
 WHERE EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounting_period_close_124')
\gexec
SELECT format('REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions FROM %I', :'app_role')
 WHERE EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounting_period_close_124')
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM %I', :'app_role')
 WHERE EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounting_period_transition_124')
\gexec
-- 138: las plantillas de catálogo son datos de referencia globales, versionados
-- por las migraciones. El rol runtime las lee para sembrar el catálogo de cada
-- empresa, pero no las escribe (una guarda ya rechaza UPDATE y DELETE; esto
-- cierra también el INSERT de una edición inventada).
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON accounting_chart_templates, accounting_chart_template_accounts FROM %I', :'app_role')
 WHERE to_regclass('public.accounting_chart_template_accounts') IS NOT NULL
\gexec
-- 140: la asignación de roles de cada edición de plantilla, igual.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON accounting_chart_template_roles FROM %I', :'app_role')
 WHERE to_regclass('public.accounting_chart_template_roles') IS NOT NULL
\gexec
-- 147: la bitácora de auditoría es de solo añadir para el rol runtime. Inserta
-- (`audit()`) y lee según RLS, pero no modifica ni borra eventos; la purga
-- por retención y el borrado de auditoría de un cliente anonimizado pasan por
-- funciones acotadas del dueño del esquema. Antes de la 147 no existen y el
-- job de retención todavía borra directamente: se comprueba antes de retirar.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM %I', :'app_role')
 WHERE to_regprocedure('audit_purge_expired_147(uuid)') IS NOT NULL
\gexec
-- H15-02: immutable history is written only by the existing closure trigger.
-- Reapply after --no-privileges restores; ordinary runtime is read-only here.
SELECT 'REVOKE ALL ON TABLE operational_day_closing_rounds, operational_day_round_reopenings FROM PUBLIC'
 WHERE to_regclass('public.operational_day_closing_rounds') IS NOT NULL
\gexec
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON operational_day_closing_rounds, operational_day_round_reopenings FROM %I', :'app_role')
 WHERE to_regclass('public.operational_day_closing_rounds') IS NOT NULL
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION operational_round_capture_152(), operational_round_immutable_152() FROM %I', :'app_role')
 WHERE to_regprocedure('public.operational_round_capture_152()') IS NOT NULL
\gexec
-- 148: la constancia de quién editó condiciones de un préstamo es de solo
-- añadir, y una solicitud de reversión de asiento manual no se borra (sus
-- guardas lo exigen también en la base; esto lo refleja en privilegios).
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON loan_term_edits FROM %I', :'app_role')
 WHERE to_regclass('public.loan_term_edits') IS NOT NULL
\gexec
SELECT format('REVOKE DELETE, TRUNCATE ON accounting_manual_reversal_requests FROM %I', :'app_role')
 WHERE to_regclass('public.accounting_manual_reversal_requests') IS NOT NULL
\gexec
-- 142: el catálogo de tipos de comprobante fiscal, igual.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON fiscal_document_types FROM %I', :'app_role')
 WHERE to_regclass('public.fiscal_document_types') IS NOT NULL
\gexec
-- 144: el catálogo de conservación contable es global e inmutable.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON accounting_retention_classes FROM %I', :'app_role')
 WHERE to_regclass('public.accounting_retention_classes') IS NOT NULL
\gexec

-- Commercial numbering reservations are append-only metadata.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON commercial_numbering_issues FROM %I', :'app_role')
 WHERE to_regclass('public.commercial_numbering_issues') IS NOT NULL
\gexec
-- 158: CJ/EG son series de la empresa emitidas por el motor de numeraciones.
-- Los códigos de los contadores por cajero quedan congelados (solo lectura)
-- y los propios contadores, como evidencia histórica que ya no se escribe:
-- ninguna ruta antigua puede volver a generar números por cajero.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON cash_sequence_legacy_codes FROM %I', :'app_role')
 WHERE to_regclass('public.cash_sequence_legacy_codes') IS NOT NULL
\gexec
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON cash_cashier_sequences FROM %I', :'app_role')
 WHERE to_regclass('public.cash_sequence_legacy_codes') IS NOT NULL
\gexec
-- 160: Cuentas de Clientes. Los catálogos de plataforma son de solo lectura;
-- las autorizaciones legales solo las escribe su función acotada (ruta interna
-- firmada); la historia de cuentas, partes, productos y cumplimiento es de
-- solo añadir y ninguna cuenta se borra.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON account_regulatory_classes, account_product_types, account_regulatory_authorizations FROM %I', :'app_role')
 WHERE to_regclass('public.account_regulatory_authorizations') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON account_product_versions, customer_account_parties, customer_account_status_events, client_compliance_profiles, client_compliance_reviews FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_status_events') IS NOT NULL
\gexec
SELECT format('REVOKE DELETE, TRUNCATE ON account_products, customer_accounts, party_affiliations FROM %I', :'app_role')
 WHERE to_regclass('public.customer_accounts') IS NOT NULL
\gexec
SELECT format('REVOKE TRUNCATE ON tenant_terminology FROM %I', :'app_role')
 WHERE to_regclass('public.tenant_terminology') IS NOT NULL
\gexec
-- 161: el runtime nunca escribe autorizaciones regulatorias. El registro sin
-- firma de la 160 queda sin EXECUTE (y retirado en la base) y la importación
-- firmada es exclusiva del rol regulatorio dedicado. La identidad de la
-- instalación y las autorizaciones son de solo lectura; vínculos y
-- declaraciones, de solo añadir (los vínculos solo cambian de estado).
SELECT format('REVOKE EXECUTE ON FUNCTION account_authorization_record_160(uuid, varchar, varchar, varchar, varchar, varchar, date, date, char, varchar, varchar, varchar, varchar, varchar) FROM %I', :'app_role')
 WHERE to_regprocedure('account_authorization_record_160(uuid, varchar, varchar, varchar, varchar, varchar, date, date, char, varchar, varchar, varchar, varchar, varchar)') IS NOT NULL
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION account_authorization_import_161(uuid, text, varchar, char, varchar, varchar) FROM %I', :'app_role')
 WHERE to_regprocedure('account_authorization_import_161(uuid, text, varchar, char, varchar, varchar)') IS NOT NULL
\gexec
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON account_signed_authorizations, platform_installation_identity FROM %I', :'app_role')
 WHERE to_regclass('public.account_signed_authorizations') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON user_client_link_events, conflict_declarations, conflict_declaration_relations, conflict_declaration_reviews FROM %I', :'app_role')
 WHERE to_regclass('public.conflict_declarations') IS NOT NULL
\gexec
SELECT format('REVOKE DELETE, TRUNCATE ON user_client_links FROM %I', :'app_role')
 WHERE to_regclass('public.user_client_links') IS NOT NULL
\gexec
-- 162: subledger de Cuentas de Clientes. Los movimientos y la historia de
-- retenciones son de solo añadir; el catálogo de tipos solo cambia por
-- migración; una retención cambia de estado (UPDATE) pero no se borra.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON account_movement_types FROM %I', :'app_role')
 WHERE to_regclass('public.account_movement_types') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_movements, customer_account_hold_events FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_movements') IS NOT NULL
\gexec
SELECT format('REVOKE DELETE, TRUNCATE ON customer_account_holds FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_holds') IS NOT NULL
\gexec
-- 163: depósitos en efectivo y sus comprobantes son de solo añadir.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_deposits, customer_account_vouchers FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_deposits') IS NOT NULL
\gexec
-- 164: un retiro solo avanza de estado (guarda de transiciones); su
-- comprobante es de solo añadir.
SELECT format('REVOKE DELETE, TRUNCATE ON customer_account_withdrawals FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_withdrawals') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_withdrawal_vouchers FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_withdrawal_vouchers') IS NOT NULL
\gexec
-- Rol regulatorio opcional (-v regulatory_role=...): solo CONNECT, USAGE y
-- EXECUTE de la importación firmada y de la identidad de instalación. Nunca
-- el runtime ni el dueño, y el runtime no puede ser miembro suyo.
\if :{?regulatory_role}
\else
\set regulatory_role ''
\endif
SELECT :'regulatory_role' <> '' AS regulatory_role_set,
       CASE WHEN :'regulatory_role' = '' THEN false
            WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'regulatory_role') THEN true
            ELSE :'regulatory_role' = :'app_role' OR :'regulatory_role' = current_user
              OR pg_has_role(:'app_role', :'regulatory_role', 'MEMBER')
              OR pg_has_role(:'regulatory_role', current_user, 'MEMBER')
              OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'regulatory_role' AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole))
              OR EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname<>:'regulatory_role' AND
                (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolname LIKE 'pg\_%' ESCAPE '\')
                AND pg_has_role(:'regulatory_role',r.oid,'MEMBER'))
       END AS regulatory_role_invalid
\gset
\if :regulatory_role_invalid
  DO $$ BEGIN
    RAISE EXCEPTION 'REGULATORY_ROLE_INVALID: el rol regulatorio debe existir, ser distinto del runtime y del dueño, sin superusuario, BYPASSRLS ni membresía del runtime.'
      USING ERRCODE = '22023';
  END $$;
\endif
\if :regulatory_role_set
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'regulatory_role')
\gexec
GRANT USAGE ON SCHEMA public TO :"regulatory_role";
SELECT format('GRANT EXECUTE ON FUNCTION account_authorization_import_161(uuid, text, varchar, char, varchar, varchar) TO %I', :'regulatory_role')
 WHERE to_regprocedure('account_authorization_import_161(uuid, text, varchar, char, varchar, varchar)') IS NOT NULL
\gexec
SELECT format('GRANT EXECUTE ON FUNCTION platform_installation_id_161() TO %I', :'regulatory_role')
 WHERE to_regprocedure('platform_installation_id_161()') IS NOT NULL
\gexec
SELECT format('GRANT SELECT ON account_signed_authorizations, organizations TO %I', :'regulatory_role')
 WHERE to_regclass('public.account_signed_authorizations') IS NOT NULL
\gexec
\endif

-- 165: workflow transitions guarded; events and compensation vouchers append-only.
SELECT format('REVOKE DELETE, TRUNCATE ON customer_account_operations FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_operations') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_operation_events, customer_account_operation_vouchers FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_operation_events') IS NOT NULL
\gexec

-- 168: estados de cuenta emitidos, append-only (la guarda también lo exige al dueño).
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_statements FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_statements') IS NOT NULL
\gexec

-- 169: transferencias internas y sus reversos avanzan solo por transiciones
-- guardadas; historia de estados y comprobantes, append-only.
SELECT format('REVOKE DELETE, TRUNCATE ON customer_account_transfers, customer_account_transfer_reversals FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_transfers') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_transfer_events, customer_account_transfer_vouchers FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_transfer_events') IS NOT NULL
\gexec

-- 170: pagos de préstamos desde cuentas avanzan solo por transiciones guardadas;
-- historia de estados y comprobantes, append-only.
SELECT format('REVOKE DELETE, TRUNCATE ON customer_account_loan_payments FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_loan_payments') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_loan_payment_events, customer_account_loan_payment_vouchers FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_loan_payment_events') IS NOT NULL
\gexec

-- 171: mandatos, configuración y ejecuciones de débitos automáticos avanzan solo
-- por transiciones guardadas; historia de mandatos e intentos, append-only.
SELECT format('REVOKE DELETE, TRUNCATE ON customer_account_autodebit_settings, customer_account_autodebit_mandates, customer_account_autodebit_executions FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_autodebit_mandates') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_autodebit_mandate_events, customer_account_autodebit_attempts FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_autodebit_mandate_events') IS NOT NULL
\gexec

-- 172: las alertas de débitos automáticos avanzan solo por transiciones guardadas;
-- su historia es append-only.
SELECT format('REVOKE DELETE, TRUNCATE ON customer_account_autodebit_alerts FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_autodebit_alerts') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_autodebit_alert_events FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_autodebit_alert_events') IS NOT NULL
\gexec

-- 187: los cierres de cuentas avanzan solo por transiciones guardadas; nunca se borran.
SELECT format('REVOKE DELETE, TRUNCATE ON customer_account_closings FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_closings') IS NOT NULL
\gexec

-- 188: tarifas, cobros y devoluciones de comisiones avanzan solo por transiciones guardadas;
-- sus comprobantes son append-only.
SELECT format('REVOKE DELETE, TRUNCATE ON account_product_fee_terms, customer_account_fee_charges, customer_account_fee_refunds FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_fee_charges') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_fee_vouchers FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_fee_vouchers') IS NOT NULL
\gexec

-- 189: depósitos bancarios y sus reversos avanzan solo por transiciones guardadas; sus comprobantes son append-only.
SELECT format('REVOKE DELETE, TRUNCATE ON customer_account_bank_deposits, customer_account_bank_deposit_reversals FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_bank_deposits') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_bank_deposit_vouchers FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_bank_deposit_vouchers') IS NOT NULL
\gexec

-- 186: el historial de comunicaciones al cliente no se borra desde la aplicación.
SELECT format('REVOKE DELETE, TRUNCATE ON client_communications FROM %I', :'app_role')
 WHERE to_regclass('public.client_communications') IS NOT NULL
\gexec
SELECT format('REVOKE DELETE, TRUNCATE ON client_communication_rules FROM %I', :'app_role')
 WHERE to_regclass('public.client_communication_rules') IS NOT NULL
\gexec

-- 173: condiciones, devengos, acreditaciones, reversos y ejecuciones de intereses
-- de ahorro avanzan solo por transiciones guardadas; comprobantes, append-only.
SELECT format('REVOKE DELETE, TRUNCATE ON account_product_interest_terms, customer_account_interest_accruals, customer_account_interest_postings, customer_account_interest_reversals, customer_account_interest_runs FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_interest_postings') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_interest_vouchers FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_interest_vouchers') IS NOT NULL
\gexec

-- Existing explicit UPDATE grants do not disappear when GRANT is narrowed.
-- 174: declaraciones responsables y evidencia legal son registros inmutables.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON account_type_declarations, account_enablement_documents FROM %I', :'app_role')
 WHERE to_regclass('public.account_type_declarations') IS NOT NULL
\gexec

-- 176: la vinculación de institución operadora solo avanza de estado (la guarda lo exige) y
-- su historia es de solo añadir; ninguna se borra.
SELECT format('REVOKE DELETE, TRUNCATE ON account_institution_links FROM %I', :'app_role')
 WHERE to_regclass('public.account_institution_links') IS NOT NULL
\gexec
-- Auditoría de seguridad 2026-10-31: la empresa solo retira su solicitud o termina
-- su propia representación. Aprobar, rechazar o revocar como plataforma exige
-- reviewed_by_platform/ended_by_platform y pasa exclusivamente por el contrato
-- definer179 del puente Admin; el runtime público no recibe esas columnas.
SELECT format('REVOKE UPDATE ON account_institution_links FROM %I', :'app_role')
 WHERE to_regclass('public.account_institution_links') IS NOT NULL
\gexec
SELECT format('GRANT UPDATE (status, ended_by, end_reason, version) ON account_institution_links TO %I', :'app_role')
 WHERE to_regclass('public.account_institution_links') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON account_institution_link_events FROM %I', :'app_role')
 WHERE to_regclass('public.account_institution_link_events') IS NOT NULL
\gexec

REVOKE UPDATE ON ALL SEQUENCES IN SCHEMA public FROM :"app_role";

-- Operadora única177: el runtime solo añade revisiones validadas por PostgreSQL.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON tenant_operator_versions FROM %I', :'app_role')
 WHERE to_regclass('public.tenant_operator_versions') IS NOT NULL
\gexec

-- 178 AlgoCrédito Admin: el runtime público no lee ni escribe identidades,
-- sesiones, solicitudes ni bitácora del panel, ni ejecuta sus contratos. Los
-- GRANT generales de arriba los concederían; aquí se retiran. La recuperación de
-- contraseña de autoservicio sí es del API público: inserta tokens y los consume,
-- sin borrarlos (rastro de un solo uso).
SELECT format('REVOKE ALL ON TABLE platform_admin_users, platform_admin_role_grants, platform_admin_sessions, platform_admin_audit_log, platform_admin_requests, platform_admin_request_events FROM %I', :'app_role')
 WHERE to_regclass('public.platform_admin_users') IS NOT NULL
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION platform_admin_tenant_counts_178(), platform_admin_pending_institution_links_178(integer,integer), platform_admin_institution_decision_178(uuid,uuid,text,integer,uuid,text) FROM %I', :'app_role')
 WHERE to_regprocedure('platform_admin_institution_decision_178(uuid,uuid,text,integer,uuid,text)') IS NOT NULL
\gexec
SELECT format('REVOKE DELETE, TRUNCATE ON password_recovery_tokens FROM %I', :'app_role')
 WHERE to_regclass('public.password_recovery_tokens') IS NOT NULL
\gexec

--179: el runtime público nunca usa el puente administrativo.
SELECT format('REVOKE ALL ON TABLE %s FROM %I',oid::regclass,:'app_role') FROM pg_class
 WHERE relnamespace='public'::regnamespace AND relname IN ('admin_integration_receipts','admin_security_interlocks','admin_security_interlock_closures')
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, PUBLIC',oid::regprocedure,:'app_role') FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname IN ('platform_admin_tenant_counts_178','platform_admin_pending_institution_links_178','platform_admin_institution_decision_179','admin_integration_memberships_179','admin_integration_audit_179')
\gexec

--180: la elegibilidad de plataforma para captación la decide solo AlgoCrédito Admin
-- (contrato definer180 del puente). El runtime la lee para admitir operaciones,
-- nunca la escribe ni ejecuta los contratos ni el inventario del panel.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON account_platform_eligibility_decisions FROM %I', :'app_role')
 WHERE to_regclass('public.account_platform_eligibility_decisions') IS NOT NULL
\gexec
-- Restauraciones --no-privileges pierden el REVOKE de la migración180: se repite aquí.
SELECT 'REVOKE ALL ON FUNCTION platform_admin_savings_eligibility_decision_180(uuid,character varying,text,uuid,uuid,integer,date,text,uuid,uuid,uuid,jsonb) FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_savings_eligibility_decision_180(uuid,character varying,text,uuid,uuid,integer,date,text,uuid,uuid,uuid,jsonb)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION platform_admin_savings_overview_180(uuid) FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_savings_overview_180(uuid)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION platform_admin_savings_queue_180(integer,integer) FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_savings_queue_180(integer,integer)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION savings_platform_eligibility_schema_contract_180() FROM PUBLIC'
 WHERE to_regprocedure('savings_platform_eligibility_schema_contract_180()') IS NOT NULL
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, PUBLIC',oid::regprocedure,:'app_role') FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname IN ('platform_admin_savings_eligibility_decision_180','platform_admin_savings_overview_180','platform_admin_savings_queue_180','savings_platform_eligibility_schema_contract_180')
\gexec

--181: el SaaS solo lee su proyección informativa; no puede falsificar revisiones.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON account_savings_review_events FROM %I', :'app_role')
 WHERE to_regclass('public.account_savings_review_events') IS NOT NULL
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, PUBLIC',oid::regprocedure,:'app_role') FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname='platform_admin_savings_review_181'
\gexec

--182: maintenance receipt is never writable by an application runtime.
SELECT format('REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON tenant_operator_identity_completions FROM %I', :'app_role')
 WHERE to_regclass('public.tenant_operator_identity_completions') IS NOT NULL
\gexec

-- Reafirmar también la firma concreta en restores sin ACL y en el contrato estático.
SELECT 'REVOKE ALL ON FUNCTION platform_admin_savings_review_181(uuid,uuid,uuid,integer,text,text) FROM PUBLIC'
 WHERE to_regprocedure('platform_admin_savings_review_181(uuid,uuid,uuid,integer,text,text)') IS NOT NULL
\gexec

-- 190: immutable evidence; financial confirmation is still the189 service.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON bank_statement_imports,bank_statement_credits,bank_statement_import_credits,bank_statement_deposit_matches FROM %I', :'app_role')
 WHERE to_regclass('public.bank_statement_imports') IS NOT NULL
\gexec

--191: manual recovery requests are append-only.
SELECT format('REVOKE UPDATE,DELETE,TRUNCATE ON customer_account_autodebit_manual_retries FROM %I', :'app_role')
 WHERE to_regclass('public.customer_account_autodebit_manual_retries') IS NOT NULL \gexec

-- Evaluaciones históricas: el runtime consulta y agrega versiones.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.loan_credit_assessments FROM %I', :'app_role')
 WHERE to_regclass('public.loan_credit_assessments') IS NOT NULL
\gexec

-- 197: Compliance. Catálogos de solo lectura; registros de gobierno y
-- evidencias sin borrado; bitácora de cumplimiento de solo añadir. La plantilla
-- de tablas confidenciales solo la usa el migrador.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON compliance_supervisors, compliance_institution_types, compliance_obligation_catalog, compliance_retention_rules FROM %I', :'app_role')
 WHERE to_regclass('public.compliance_retention_rules') IS NOT NULL
\gexec
SELECT format('REVOKE DELETE, TRUNCATE ON compliance_regulatory_profiles, compliance_officer_designations, compliance_policies, compliance_policy_versions FROM %I', :'app_role')
 WHERE to_regclass('public.compliance_officer_designations') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON compliance_evidence, compliance_audit_events FROM %I', :'app_role')
 WHERE to_regclass('public.compliance_audit_events') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION compliance_protect_confidential_table_197(regclass) FROM PUBLIC'
 WHERE to_regprocedure('compliance_protect_confidential_table_197(regclass)') IS NOT NULL
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION compliance_protect_confidential_table_197(regclass) FROM %I', :'app_role')
 WHERE to_regprocedure('compliance_protect_confidential_table_197(regclass)') IS NOT NULL
\gexec

-- 198: assessments and reviewer decisions are both append-only.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON public.compliance_risk_assessments, public.compliance_risk_assessment_reviews FROM %I', :'app_role')
 WHERE to_regclass('public.compliance_risk_assessments') IS NOT NULL
\gexec

-- Historial de C3 de solo inserción. El sincronizador solo actualiza el puntero y estado de las fuentes.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON compliance_screening_versions, compliance_screening_checks, compliance_screening_reviews, compliance_screening_pep, compliance_screening_pep_reviews FROM %I', :'app_role')
 WHERE to_regclass('public.compliance_screening_checks') IS NOT NULL
\gexec

-- C4 is an append-only confidential history apart from rule state and worker progress.
SELECT format('GRANT SELECT ON compliance_aml_operations TO %I', :'app_role')
 WHERE to_regclass('public.compliance_aml_operations') IS NOT NULL
\gexec
SELECT format('REVOKE DELETE, TRUNCATE ON compliance_aml_rules, compliance_aml_runs, compliance_aml_findings, compliance_aml_reviews FROM %I', :'app_role')
 WHERE to_regclass('public.compliance_aml_runs') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE ON compliance_aml_findings, compliance_aml_reviews FROM %I', :'app_role')
 WHERE to_regclass('public.compliance_aml_runs') IS NOT NULL
\gexec

-- K1 (201): el expediente de una empresa se conserva. El runtime agrega versiones y documentos y
-- solo cambia el estado de una versión; nunca borra ni reescribe documentos.
SELECT format('REVOKE DELETE, TRUNCATE ON client_company_profiles, client_company_documents FROM %I', :'app_role')
 WHERE to_regclass('public.client_company_profiles') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE ON client_company_documents FROM %I', :'app_role')
 WHERE to_regclass('public.client_company_documents') IS NOT NULL
\gexec

-- K2 (206): estructura, poderes y beneficiarios finales se conservan. El runtime agrega y cambia
-- estados; nunca borra.
SELECT format('REVOKE DELETE, TRUNCATE ON client_related_persons, client_related_entities, client_company_relationships, client_representation_powers, client_beneficial_owner_determinations FROM %I', :'app_role')
 WHERE to_regclass('public.client_company_relationships') IS NOT NULL
\gexec
SELECT format('REVOKE INSERT, UPDATE, DELETE ON public.client_company_counterparties_206 FROM %I', :'app_role')
 WHERE to_regclass('public.client_company_counterparties_206') IS NOT NULL
\gexec

-- K4-A (208): elegibilidad, análisis, límites y firmas se conservan; el runtime nunca borra.
SELECT format('REVOKE DELETE, TRUNCATE ON loan_product_party_eligibility, client_business_financial_analyses, client_representation_power_limits, loan_contract_signatures FROM %I', :'app_role')
 WHERE to_regclass('public.client_business_financial_analyses') IS NOT NULL
\gexec

-- K4-B (209): las constancias de puertas son de solo adición.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON loan_business_gates FROM %I', :'app_role')
 WHERE to_regclass('public.loan_business_gates') IS NOT NULL
\gexec

-- C5: investigation history is append-only, including alert assignments.
SELECT format('GRANT SELECT ON public.compliance_investigation_sources TO %I', :'app_role')
 WHERE to_regclass('public.compliance_investigation_sources') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON public.compliance_investigations, public.compliance_investigation_triage, public.compliance_investigation_events FROM %I', :'app_role')
 WHERE to_regclass('public.compliance_investigations') IS NOT NULL
\gexec

SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON public.compliance_regulatory_reports, public.compliance_regulatory_report_events FROM %I', :'app_role')
 WHERE to_regclass('public.compliance_regulatory_reports') IS NOT NULL
\gexec

SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON public.compliance_program_items, public.compliance_program_events FROM %I', :'app_role')
 WHERE to_regclass('public.compliance_program_items') IS NOT NULL
\gexec

SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON public.business_savings_product_eligibility, public.business_savings_signatures FROM %I', :'app_role')
 WHERE to_regclass('public.business_savings_signatures') IS NOT NULL
\gexec
SELECT format('REVOKE DELETE, TRUNCATE ON public.business_savings_instruments FROM %I', :'app_role')
 WHERE to_regclass('public.business_savings_instruments') IS NOT NULL
\gexec
-- K5-B (211): vínculos de apertura de solo adición; autorizaciones sin borrado (su consumo único lo guarda la base).
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON public.business_savings_account_links FROM %I', :'app_role')
 WHERE to_regclass('public.business_savings_account_links') IS NOT NULL
\gexec
SELECT format('REVOKE DELETE, TRUNCATE ON public.business_savings_authorizations FROM %I', :'app_role')
 WHERE to_regclass('public.business_savings_authorizations') IS NOT NULL
\gexec

-- 212: internal readers and trigger entrypoints need no direct runtime grant.
-- PostgreSQL checks trigger function privileges when creating the trigger.
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, PUBLIC',oid::regprocedure,:'app_role') FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND prosecdef AND proname IN
       ('business_savings_product_company_211','business_savings_contract_current_211','business_savings_signers_ok_211',
        'business_savings_guard_211','business_savings_account_status_211','business_savings_mandate_guard_211')
\gexec

-- 215: historial de sueldos de clientes. DELETE solo mediante la política de anonimización.
SELECT format('REVOKE UPDATE, TRUNCATE ON TABLE public.client_income_versions FROM %I', :'app_role')
 WHERE to_regclass('public.client_income_versions') IS NOT NULL
\gexec

-- 216: capturas de Reportes de solo adición. Las guardas sellan la transacción.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.report_portfolio_captures, public.report_portfolio_capture_loans, public.report_portfolio_capture_ledger FROM %I', :'app_role')
 WHERE to_regclass('public.report_portfolio_captures') IS NOT NULL
\gexec

SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.bank_statement_details_221, public.bank_statement_matches_221 FROM %I', :'app_role')
 WHERE to_regclass('public.bank_statement_details_221') IS NOT NULL
\gexec

-- La captura 222 se ejecuta por disparador, con escritura reservada a su dueño.
SELECT format('REVOKE INSERT ON TABLE %s FROM %I',c.oid::regclass,:'app_role')
  FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname='report_obligation_evidence'
\gexec
SELECT format('REVOKE ALL ON SEQUENCE %s FROM %I, PUBLIC',c.oid::regclass,:'app_role')
  FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='S'
    AND c.relname='report_obligation_evidence_sequence_seq'
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, PUBLIC',p.oid::regprocedure,:'app_role')
  FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname='capture_report_obligation_222' AND p.prosecdef
\gexec

-- 224: the runtime may record proposals and decide them, with DB-enforced transitions.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON public.external_interest_preparations_224 FROM %I', :'app_role')
 WHERE to_regclass('public.external_interest_preparations_224') IS NOT NULL
\gexec
SELECT format('GRANT UPDATE (status, decided_by, decision_reason) ON public.external_interest_preparations_224 TO %I', :'app_role')
 WHERE to_regclass('public.external_interest_preparations_224') IS NOT NULL
\gexec

-- 225: the application can read reservations. It cannot reserve, release or pay.
SELECT format('REVOKE ALL ON TABLE %s FROM %I, PUBLIC',c.oid::regclass,:'app_role')
  FROM pg_class c WHERE c.relnamespace='public'::regnamespace
    AND c.relname IN ('external_interest_fences_225','external_interest_reservations_225')
\gexec
SELECT format('GRANT SELECT ON public.external_interest_reservations_225 TO %I', :'app_role')
 WHERE to_regclass('public.external_interest_reservations_225') IS NOT NULL
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, PUBLIC',p.oid::regprocedure,:'app_role')
  FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN
    ('external_interest_take_fence_225','external_interest_capitalization_guard_225','external_interest_reservation_guard_225')
\gexec

-- 226: the runtime can issue guarded commands but cannot rewrite the book.
SELECT format('REVOKE ALL ON TABLE %s FROM %I, PUBLIC', c.oid::regclass, :'app_role')
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname IN
 ('external_interest_cash_rules_226','external_interest_cash_postings_226','external_interest_return_requests_226')
\gexec
SELECT format('GRANT SELECT,INSERT ON TABLE %s TO %I', c.oid::regclass, :'app_role')
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname IN
 ('external_interest_cash_rules_226','external_interest_cash_postings_226','external_interest_return_requests_226')
\gexec
SELECT format('GRANT UPDATE (decision,decided_by) ON TABLE public.external_interest_cash_rules_226 TO %I', :'app_role')
 WHERE to_regclass('public.external_interest_cash_rules_226') IS NOT NULL
\gexec
SELECT format('GRANT UPDATE (approved_by,withholding_unremitted) ON TABLE public.external_interest_return_requests_226 TO %I', :'app_role')
 WHERE to_regclass('public.external_interest_return_requests_226') IS NOT NULL
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, PUBLIC',p.oid::regprocedure,:'app_role')
 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN
 ('external_interest_rule_guard_226','external_interest_return_request_guard_226','external_interest_posting_guard_226',
  'external_interest_cash_leg_guard_226','external_interest_complete_226','external_interest_cash_immutable_226')
\gexec

-- 227: only the simulator definer can write observations or read its signing key.
SELECT format('REVOKE ALL ON TABLE %s FROM %I, PUBLIC',c.oid::regclass,:'app_role')
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname IN
 ('interest_bank_sim_key_227','interest_bank_sandbox_227','interest_bank_orders_227','interest_bank_beneficiaries_227','interest_bank_inbox_227','interest_bank_facts_227')
\gexec
SELECT format('GRANT SELECT ON TABLE %s TO %I',c.oid::regclass,:'app_role')
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname IN
 ('interest_bank_orders_227','interest_bank_inbox_227','interest_bank_facts_227')
\gexec
SELECT format('GRANT SELECT (tenant_id,branch_id,account_id,id,prepared_by,approved_by), INSERT (tenant_id,branch_id,account_id,id,destination,prepared_by), UPDATE (approved_by) ON TABLE %s TO %I',c.oid::regclass,:'app_role')
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname='interest_bank_beneficiaries_227'
\gexec
SELECT format('GRANT INSERT (tenant_id,account_id,id,request_id,beneficiary_id,rule_id,prepared_by), UPDATE (state,observation_id,return_requested_by,return_approved_by,withholding_unremitted) ON TABLE %s TO %I',c.oid::regclass,:'app_role')
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname='interest_bank_orders_227'
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, PUBLIC',p.oid::regprocedure,:'app_role')
 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN
 ('interest_bank_order_guard_227','interest_bank_beneficiary_guard_227','interest_bank_complete_227','interest_bank_journal_guard_227')
\gexec

-- 228: the runtime inserts evidence, but cannot rewrite the receipt link or branch history.
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE %s FROM %I, PUBLIC',c.oid::regclass,:'app_role')
  FROM pg_class c WHERE c.relnamespace='public'::regnamespace
    AND (c.relname IN ('report_collection_action_receipts','report_portfolio_capture_principal_gl') OR
      (c.relname='client_branch_transfers' AND to_regclass('public.report_collection_action_receipts') IS NOT NULL))
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, PUBLIC',p.oid::regprocedure,:'app_role')
  FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
    AND p.proname IN ('report_action_receipt_guard_228','report_attribution_immutable_228')
\gexec

-- 229: make approved evidence append-only; the runtime can submit and decide.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE %s FROM %I, PUBLIC',c.oid::regclass,:'app_role')
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname='report_risk_evidence_229'
\gexec
SELECT format('GRANT INSERT (tenant_id,kind,currency,effective_on,expires_on,account_id,payment_id,origin_installment_id,workout_id,reverses_id,amount,details,evidence_file_id,evidence_sha256,reason,prepared_by), UPDATE (status,decided_by,decision_reason) ON TABLE %s TO %I',c.oid::regclass,:'app_role')
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname='report_risk_evidence_229'
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, PUBLIC',p.oid::regprocedure,:'app_role')
 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname='report_risk_guard_229'
\gexec

-- 230: immutable proposals and restricted decision fields.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE %s FROM %I, PUBLIC',c.oid::regclass,:'app_role')
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname='report_governance_230'
\gexec
SELECT format('GRANT INSERT (tenant_id,kind,branch_id,effective_on,payload,reason,prepared_by), UPDATE (status,decided_by,decision_reason) ON TABLE %s TO %I',c.oid::regclass,:'app_role')
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname='report_governance_230'
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM %I, PUBLIC',p.oid::regprocedure,:'app_role')
 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('report_governance_guard_230','report_mapping_history_guard_230')
\gexec

-- 234: solo el runtime público ejecuta la admisión operativa bajo su RLS.
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', proc) FROM (
  SELECT to_regprocedure('public.account_operational_class_authorized_234(uuid,character varying)') AS proc
) AS savings WHERE proc IS NOT NULL
\gexec
SELECT format('GRANT EXECUTE ON FUNCTION %s TO %I', proc, :'app_role') FROM (
  SELECT to_regprocedure('public.account_operational_class_authorized_234(uuid,character varying)') AS proc
) AS savings WHERE proc IS NOT NULL
\gexec
