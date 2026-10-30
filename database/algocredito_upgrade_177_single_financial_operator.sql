-- migration-window: maintenance
-- Una empresa = una operadora estable. El suscriptor de organizations no cambia.
-- Autorización expresa del propietario 2026-10-28: identidad, nunca dinero/libros paralelos.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$ BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version>=177) THEN RETURN;END IF;

ALTER TABLE account_institution_links ADD COLUMN representation_valid_until date;

--176 acreditaba representación para Cuentas. La nueva solicitud confirma la
-- responsabilidad de la única operadora; las aprobaciones anteriores no se amplían.
DECLARE definition text;
BEGIN
 definition:=pg_get_functiondef('account_institution_link_guard_176()'::regprocedure);
 IF position('INSTITUTION-176-1' IN definition)=0 THEN RAISE EXCEPTION '177 expected representation contract176';END IF;
 definition:=replace(definition,'INSTITUTION-176-1','INSTITUTION-177-1');
 definition:=replace(definition,'Declaro, como propietario de esta empresa en AlgoCrédito, que represento legalmente a la institución indicada con las facultades descritas en los documentos aportados, que son auténticos y vigentes. Me comprometo a informar cualquier cambio. Esta vinculación no habilita por sí sola ningún tipo de cuenta ni constituye una licencia gubernamental o una verificación oficial de AlgoCrédito.','Declaro que esta institución será la única operadora financiera de esta empresa en AlgoCrédito, responsable de sus préstamos, cuentas, Caja, contabilidad y documentos. Acredito mi representación con documentación auténtica y vigente y las facultades necesarias para esta actividad. La fecha final indicada corresponde al documento; si no tiene vencimiento declarado, me comprometo a comunicar cualquier cambio o revocación. Comprendo que no se trasladan obligaciones de otra entidad y que la identidad jurídica no se sustituye desde Configuración. Esta vinculación no habilita ahorro por sí sola ni constituye licencia gubernamental o verificación oficial de AlgoCrédito.');
 EXECUTE definition;
END;

CREATE TABLE IF NOT EXISTS tenant_operator_versions (
 tenant_id uuid NOT NULL REFERENCES organizations(id), version integer NOT NULL CHECK(version>0),
 source varchar(12) NOT NULL CHECK(source IN ('DIRECT','REPRESENTED')),
 entity_type varchar(12) NOT NULL CHECK(entity_type IN ('PERSON','COMPANY')),
 tax_id_type varchar(12),tax_id text,legal_name text NOT NULL CHECK(length(btrim(legal_name))>0),
 institution_link_id uuid,origin varchar(24) NOT NULL CHECK(origin IN ('HISTORICAL','FIRST_OPERATION','APPROVED_LINK','NAME_UPDATE')),
 actor_id uuid,reason text NOT NULL CHECK(length(btrim(reason))>=3),document_ids uuid[] NOT NULL DEFAULT '{}',
 document_snapshot jsonb NOT NULL DEFAULT '[]',idempotency_key uuid,fingerprint char(64),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,version),UNIQUE(tenant_id,idempotency_key),FOREIGN KEY(tenant_id,institution_link_id) REFERENCES account_institution_links(tenant_id,id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES memberships(tenant_id,user_id),
 CHECK((source='REPRESENTED')=(institution_link_id IS NOT NULL)),
 CHECK(source<>'REPRESENTED' OR (entity_type='COMPANY' AND tax_id_type='RNC' AND tax_id IS NOT NULL))
);
ALTER TABLE tenant_operator_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_operator_versions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenant_operator_versions;
CREATE POLICY tenant_isolation ON tenant_operator_versions
 USING(tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));

-- Lista de raíces, no saldos: incluye rechazados, cerrados, anulados, borradores,
-- obligaciones resueltas, documentos y sesiones sin saldo. No cuenta configuración.
CREATE FUNCTION financial_operator_roots_177() RETURNS text[] LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,public,pg_temp AS $$ SELECT ARRAY[
 'loans','loan_contracts','loan_disbursements','payments','payment_receipts','payment_financial_snapshots',
 'loan_workouts','loan_charge_offs','loan_accounting_adjustments','loan_interest_rate_changes',
 'customer_accounts','customer_account_movements','customer_account_deposits','customer_account_withdrawals',
 'customer_account_transfers','customer_account_loan_payments','customer_account_operations',
 'customer_account_statements','customer_account_vouchers','customer_account_withdrawal_vouchers',
 'customer_account_transfer_vouchers','customer_account_loan_payment_vouchers','customer_account_operation_vouchers',
 'customer_account_interest_accruals','customer_account_interest_postings','customer_account_interest_vouchers',
 'customer_account_autodebit_mandates','cash_sessions','cash_vault_days','cash_movements','cash_vault_movements',
 'cash_officer_custodies','cash_officer_custody_closures','cash_fund_deliveries','cash_transfers','cash_audits',
 'cash_session_closures','cash_difference_events','cash_legacy_regularizations','cash_post_closure_adjustments',
 'cash_evidence_documents','accounting_events','accounting_event_components','accounting_journal_entries',
 'accounting_journal_lines','accounting_adoptions','accounting_manual_entries','accounting_export_batches',
 'accounting_fiscal_year_closes','accounting_operational_expenses','accounting_operational_expense_payments',
 'accounting_payroll_payments','employee_advances','accounting_bank_reconciliations','operational_day_closures','operational_day_closing_rounds','payroll_periods','payroll_items','fiscal_ncf_sequences','fiscal_documents','fiscal_report_exports','fiscal_adjustments','fiscal_depreciation_entries','fiscal_ir2_lines','fiscal_ncf_voids',
 'financial_reversals']::text[] $$;

CREATE FUNCTION financial_operator_history_177(p_tenant uuid) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE tab text;found boolean;result jsonb:='{}';branch_all text:=current_setting('app.branch_all',true);
BEGIN
 IF p_tenant IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'')::uuid THEN
  RAISE EXCEPTION 'FINANCIAL_OPERATOR_TENANT_REQUIRED' USING ERRCODE='P0001';END IF;
 -- Revisar toda la empresa aunque quien solicita solo vea una sucursal. Solo se
 -- devuelven nombres de raíces con historia; nunca filas, importes o identidades.
 PERFORM set_config('app.branch_all','true',true);
 FOREACH tab IN ARRAY financial_operator_roots_177() LOOP
  EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I WHERE tenant_id=$1)',tab) INTO found USING p_tenant;
  IF found THEN result:=result||jsonb_build_object(tab,true);END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM employees WHERE tenant_id=p_tenant AND base_salary>0)
  OR EXISTS(SELECT 1 FROM employee_history WHERE tenant_id=p_tenant AND change_type IN ('SALARY','CONTRACT'))
  OR EXISTS(SELECT 1 FROM employee_documents WHERE tenant_id=p_tenant AND document_type='CONTRACT')
 THEN result:=result||'{"employment_obligations":true}'::jsonb;END IF;
 PERFORM set_config('app.branch_all',coalesce(branch_all,''),true);RETURN result;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('app.branch_all',coalesce(branch_all,''),true);RAISE;
END $$;

CREATE FUNCTION financial_operator_current_177(p_tenant uuid) RETURNS SETOF tenant_operator_versions
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT * FROM tenant_operator_versions WHERE tenant_id=p_tenant ORDER BY version DESC LIMIT 1
$$;

CREATE FUNCTION financial_operator_version_guard_177() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE first_version tenant_operator_versions;last_version integer;org organizations;link account_institution_links;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_HISTORY_IMMUTABLE' USING ERRCODE='P0001';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('financial-operator:'||NEW.tenant_id,177));
 SELECT * INTO first_version FROM tenant_operator_versions WHERE tenant_id=NEW.tenant_id ORDER BY version LIMIT 1;
 SELECT coalesce(max(version),0) INTO last_version FROM tenant_operator_versions WHERE tenant_id=NEW.tenant_id;
 IF NEW.version<>last_version+1 THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_STALE' USING ERRCODE='P0001';END IF;
 IF first_version.tenant_id IS NOT NULL AND (NEW.source<>first_version.source OR NEW.entity_type<>first_version.entity_type
  OR NEW.tax_id_type IS DISTINCT FROM first_version.tax_id_type OR NEW.tax_id IS DISTINCT FROM first_version.tax_id)
 THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_SUBSTITUTION_FORBIDDEN' USING ERRCODE='P0001';END IF;
 IF NEW.source='REPRESENTED' THEN
  SELECT * INTO link FROM account_institution_links WHERE tenant_id=NEW.tenant_id AND id=NEW.institution_link_id;
  IF link.status IS DISTINCT FROM 'APPROVED' OR link.terms_version<>'INSTITUTION-177-1' OR link.tax_id<>NEW.tax_id OR link.legal_name<>NEW.legal_name
   THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_REPRESENTATION_REQUIRED' USING ERRCODE='P0001';END IF;
  IF first_version.tenant_id IS NULL AND financial_operator_history_177(NEW.tenant_id)<>'{}'::jsonb
   THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_HISTORY_INCOMPATIBLE' USING ERRCODE='P0001';END IF;
  NEW.document_ids:=link.document_ids;NEW.document_snapshot:=link.document_snapshot;
 ELSE
  SELECT * INTO org FROM organizations WHERE id=NEW.tenant_id;
  IF first_version.tenant_id IS NULL AND (NEW.entity_type<>org.entity_type OR NEW.tax_id IS DISTINCT FROM org.tax_id
   OR NEW.tax_id_type IS DISTINCT FROM org.tax_id_type OR NEW.legal_name<>coalesce(nullif(org.legal_name,''),org.name))
   THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_IDENTITY_MISMATCH' USING ERRCODE='P0001';END IF;
  IF last_version>0 THEN
   IF NEW.origin<>'NAME_UPDATE' OR NOT account_declaration_owner_174(NEW.tenant_id,NEW.actor_id)
    OR NEW.tax_id IS NULL OR cardinality(NEW.document_ids)<1
    OR cardinality(NEW.document_ids)<>(SELECT count(DISTINCT d.id) FROM account_enablement_documents d
       JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id AND f.sha256=d.sha256
       WHERE d.tenant_id=NEW.tenant_id AND d.id=ANY(NEW.document_ids) AND d.kind='LEGAL_BASIS')
   THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_NAME_EVIDENCE_REQUIRED' USING ERRCODE='P0001';END IF;
   SELECT jsonb_agg(jsonb_build_object('id',d.id,'fileId',d.file_id,'sha256',d.sha256,'reference',d.reference) ORDER BY d.id)
    INTO NEW.document_snapshot FROM account_enablement_documents d WHERE d.tenant_id=NEW.tenant_id AND d.id=ANY(NEW.document_ids);
  END IF;
 END IF;
 NEW.created_at:=now();RETURN NEW;
END $$;
CREATE TRIGGER operator_version_guard_177 BEFORE INSERT OR UPDATE OR DELETE ON tenant_operator_versions
 FOR EACH ROW EXECUTE FUNCTION financial_operator_version_guard_177();

CREATE FUNCTION financial_operator_pin_177(p_tenant uuid) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE org organizations;link account_institution_links;
BEGIN
 -- Una identidad existente es inmutable. No serializar dinero entre sucursales.
 IF EXISTS(SELECT 1 FROM tenant_operator_versions WHERE tenant_id=p_tenant) THEN RETURN;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('financial-operator:'||p_tenant,177));
 IF EXISTS(SELECT 1 FROM tenant_operator_versions WHERE tenant_id=p_tenant) THEN RETURN;END IF;
 SELECT * INTO link FROM account_institution_links WHERE tenant_id=p_tenant AND status='APPROVED';
 IF link.id IS NOT NULL THEN
  IF link.terms_version<>'INSTITUTION-177-1' THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_REVIEW_REQUIRED';END IF;
  INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,tax_id_type,tax_id,legal_name,institution_link_id,origin,reason)
   VALUES(p_tenant,1,'REPRESENTED','COMPANY','RNC',link.tax_id,link.legal_name,link.id,'APPROVED_LINK','Vinculación revisada sin historia financiera previa');
 ELSE
  IF EXISTS(SELECT 1 FROM account_institution_links WHERE tenant_id=p_tenant AND status='PENDING_REVIEW')
   THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_REVIEW_PENDING' USING ERRCODE='P0001';END IF;
  SELECT * INTO STRICT org FROM organizations WHERE id=p_tenant;
  INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,tax_id_type,tax_id,legal_name,origin,reason)
   VALUES(p_tenant,1,'DIRECT',org.entity_type,org.tax_id_type,org.tax_id,coalesce(nullif(org.legal_name,''),org.name),
    'FIRST_OPERATION','Operación propia del titular, identidad fijada antes del primer hecho financiero');
 END IF;
END $$;

CREATE FUNCTION financial_operator_active_177(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce((SELECT v.source='DIRECT' OR EXISTS(SELECT 1 FROM account_institution_links l
  WHERE l.tenant_id=v.tenant_id AND l.status='APPROVED' AND l.terms_version='INSTITUTION-177-1' AND l.tax_id=v.tax_id
  AND (l.representation_valid_until IS NULL OR l.representation_valid_until>=(now() AT TIME ZONE (SELECT timezone FROM organizations WHERE id=p_tenant))::date))
  FROM financial_operator_current_177(p_tenant) v),true)
$$;

-- Toda raíz fija la identidad en la misma transacción y bajo el mismo lock que
-- la aprobación. Ningún insert de dinero/ledger necesita otra dimensión jurídica.
-- La devolución autorizada y los hechos de obligaciones previas no se bloquean.
ALTER TABLE loans ADD COLUMN operator_identity_snapshot jsonb;
CREATE FUNCTION financial_operator_fact_guard_177() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v tenant_operator_versions;requires_authority boolean;
BEGIN
 IF TG_OP='UPDATE' AND TG_TABLE_NAME='loans' THEN
  IF NEW.tenant_id<>OLD.tenant_id OR NEW.operator_identity_snapshot IS DISTINCT FROM OLD.operator_identity_snapshot THEN
   RAISE EXCEPTION 'FINANCIAL_OPERATOR_LOAN_IDENTITY_IMMUTABLE' USING ERRCODE='P0001';END IF;RETURN NEW;
 END IF;
 PERFORM financial_operator_pin_177(NEW.tenant_id);
 requires_authority:=TG_TABLE_NAME IN ('loans','loan_disbursements','loan_workouts','loan_interest_rate_changes','customer_accounts','customer_account_deposits','customer_account_transfers',
  'customer_account_loan_payments','customer_account_autodebit_mandates','employee_advances','employees',
  'accounting_operational_expenses','accounting_manual_entries');
 IF TG_TABLE_NAME='cash_movements' THEN requires_authority:=NEW.movement_type IN ('ADDITIONAL_FUND','OTHER');END IF;
 IF requires_authority THEN
  SELECT * INTO STRICT v FROM financial_operator_current_177(NEW.tenant_id);
  IF EXISTS(SELECT 1 FROM fiscal_tax_profiles f WHERE f.tenant_id=NEW.tenant_id AND f.status='ACTIVE'
   AND (f.taxpayer_id IS DISTINCT FROM v.tax_id OR f.taxpayer_id_type IS DISTINCT FROM v.tax_id_type OR f.taxpayer_kind<>v.entity_type))
   THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_FISCAL_IDENTITY_MISMATCH';END IF;
  IF v.source='REPRESENTED' THEN
   -- SHARE permite operaciones paralelas, pero una revocación no confirma a mitad
   -- de una operación admitida. Una actualización previa se revalida al esperar.
   PERFORM 1 FROM account_institution_links l WHERE l.tenant_id=NEW.tenant_id AND l.status='APPROVED' AND l.terms_version='INSTITUTION-177-1' AND l.tax_id=v.tax_id
    AND (l.representation_valid_until IS NULL OR l.representation_valid_until>=(now() AT TIME ZONE (SELECT timezone FROM organizations WHERE id=NEW.tenant_id))::date)
    FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_REPRESENTATION_REQUIRED' USING ERRCODE='P0001';END IF;
  END IF;
 END IF;
 IF TG_TABLE_NAME='loans' THEN
  SELECT * INTO STRICT v FROM financial_operator_current_177(NEW.tenant_id);
  NEW.operator_identity_snapshot:=jsonb_build_object('name',v.legal_name,'legalName',v.legal_name,'taxId',v.tax_id,
   'taxIdType',v.tax_id_type,'entityType',v.entity_type,'operatorVersion',v.version,'source',v.source);
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER a_operator_salary_guard_177 BEFORE INSERT OR UPDATE OF base_salary,contract_type,contract_starts_on,contract_ends_on ON employees
 FOR EACH ROW WHEN (NEW.base_salary>0) EXECUTE FUNCTION financial_operator_fact_guard_177();
CREATE TRIGGER a_operator_employment_history_177 BEFORE INSERT ON employee_history
 FOR EACH ROW WHEN (NEW.change_type IN ('SALARY','CONTRACT')) EXECUTE FUNCTION financial_operator_fact_guard_177();
CREATE TRIGGER a_operator_employment_document_177 BEFORE INSERT ON employee_documents
 FOR EACH ROW WHEN (NEW.document_type='CONTRACT') EXECUTE FUNCTION financial_operator_fact_guard_177();
CREATE TRIGGER operator_loan_snapshot_177 BEFORE UPDATE OF operator_identity_snapshot,tenant_id ON loans
 FOR EACH ROW EXECUTE FUNCTION financial_operator_fact_guard_177();

-- La representación puede renovarse para la MISMA entidad; nunca sustituirla,
-- tampoco después de una revocación. La guarda176 conserva revisión/MFA/evidencia.
CREATE FUNCTION financial_operator_link_guard_177() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v tenant_operator_versions;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('financial-operator:'||NEW.tenant_id,177));
 IF TG_OP='UPDATE' AND NEW.representation_valid_until IS DISTINCT FROM OLD.representation_valid_until THEN
  RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_IMMUTABLE' USING ERRCODE='P0001';END IF;
 IF NEW.status='APPROVED' AND NEW.representation_valid_until<(now() AT TIME ZONE (SELECT timezone FROM organizations WHERE id=NEW.tenant_id))::date THEN
  RAISE EXCEPTION 'FINANCIAL_OPERATOR_REPRESENTATION_EXPIRED' USING ERRCODE='P0001';END IF;
 IF TG_OP='INSERT' OR NEW.status='APPROVED' THEN
  SELECT * INTO v FROM financial_operator_current_177(NEW.tenant_id);
  IF v.tenant_id IS NOT NULL AND (v.source<>'REPRESENTED' OR v.tax_id IS DISTINCT FROM NEW.tax_id)
   THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_SUBSTITUTION_FORBIDDEN' USING ERRCODE='P0001';END IF;
  IF v.tenant_id IS NULL AND financial_operator_history_177(NEW.tenant_id)<>'{}'::jsonb
   THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_HISTORY_INCOMPATIBLE' USING ERRCODE='P0001';END IF;
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER a_operator_link_guard_177 BEFORE INSERT OR UPDATE ON account_institution_links
 FOR EACH ROW EXECUTE FUNCTION financial_operator_link_guard_177();
CREATE FUNCTION financial_operator_link_approved_177() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v tenant_operator_versions;
BEGIN
 IF NEW.status='APPROVED' AND OLD.status<>'APPROVED' THEN
  SELECT * INTO v FROM financial_operator_current_177(NEW.tenant_id);
  IF v.tenant_id IS NULL THEN PERFORM financial_operator_pin_177(NEW.tenant_id);
  ELSE
   INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,tax_id_type,tax_id,legal_name,institution_link_id,origin,reason)
    VALUES(NEW.tenant_id,v.version+1,'REPRESENTED','COMPANY','RNC',NEW.tax_id,NEW.legal_name,NEW.id,'APPROVED_LINK',NEW.review_reason);
  END IF;
 END IF;RETURN NULL;
END $$;
CREATE TRIGGER operator_link_approved_177 AFTER UPDATE ON account_institution_links
 FOR EACH ROW EXECUTE FUNCTION financial_operator_link_approved_177();

-- La identidad efectiva de habilitación exige representación vigente; el emisor
-- estable se consulta aparte incluso al devolver fondos tras revocación.
CREATE OR REPLACE FUNCTION account_effective_institution_176(p_tenant uuid)
RETURNS TABLE(source varchar,legal_name text,tax_id text,link_id uuid) LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT v.source,v.legal_name,v.tax_id,CASE WHEN v.source='REPRESENTED' THEN
  (SELECT l.id FROM account_institution_links l WHERE l.tenant_id=p_tenant AND l.status='APPROVED' AND l.tax_id=v.tax_id
  AND (l.representation_valid_until IS NULL OR l.representation_valid_until>=(now() AT TIME ZONE (SELECT timezone FROM organizations WHERE id=p_tenant))::date)) END
 FROM financial_operator_current_177(p_tenant) v WHERE v.entity_type='COMPANY' AND v.tax_id_type='RNC'
  AND is_valid_dominican_rnc_064(v.tax_id) AND financial_operator_active_177(p_tenant)
 UNION ALL
 SELECT 'DIRECT'::varchar,o.legal_name,o.tax_id,NULL::uuid FROM organizations o
 WHERE o.id=p_tenant AND account_direct_institution_valid_176(p_tenant)
  AND NOT EXISTS(SELECT 1 FROM tenant_operator_versions WHERE tenant_id=p_tenant)
  AND NOT EXISTS(SELECT 1 FROM account_institution_links WHERE tenant_id=p_tenant AND status IN ('PENDING_REVIEW','APPROVED'))
 LIMIT 1
$$;

CREATE FUNCTION financial_operator_accounts_ready_177(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce((SELECT v.source='DIRECT' OR (financial_operator_active_177(p_tenant) AND EXISTS(
  SELECT 1 FROM fiscal_tax_profiles f WHERE f.tenant_id=p_tenant AND f.status='ACTIVE'
   AND f.taxpayer_kind='COMPANY' AND f.taxpayer_id_type='RNC' AND f.taxpayer_id=v.tax_id AND f.legal_name=v.legal_name))
 FROM financial_operator_current_177(p_tenant) v),true)
$$;
CREATE FUNCTION financial_operator_declaration_guard_177() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM financial_operator_pin_177(NEW.tenant_id);
 IF NEW.fiscal_mode='WITHHOLDING_REQUIRED' AND EXISTS(SELECT 1 FROM financial_operator_current_177(NEW.tenant_id) WHERE source='REPRESENTED') THEN
  RAISE EXCEPTION 'ACCOUNT_OPERATOR_FISCAL_MODE_UNSUPPORTED';END IF;
 IF NOT financial_operator_accounts_ready_177(NEW.tenant_id) THEN
  RAISE EXCEPTION 'ACCOUNT_OPERATOR_FISCAL_PROFILE_REQUIRED';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER a_operator_declaration_guard_177 BEFORE INSERT ON account_type_declarations
 FOR EACH ROW WHEN (NEW.action='ENABLED') EXECUTE FUNCTION financial_operator_declaration_guard_177();

-- Compatibilidad histórica: fijar el titular original, jamás la vinculación176
-- que hasta ahora no podía emitir ni operar fondos. Ninguna fila antigua cambia.
DECLARE org organizations;tab text;previous_tenant text:=current_setting('app.tenant_id',true);
BEGIN
 FOR org IN SELECT * FROM organizations LOOP
  PERFORM set_config('app.tenant_id',org.id::text,true);
  IF financial_operator_history_177(org.id)<>'{}'::jsonb THEN
   INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,tax_id_type,tax_id,legal_name,origin,reason)
    VALUES(org.id,1,'DIRECT',org.entity_type,org.tax_id_type,org.tax_id,coalesce(nullif(org.legal_name,''),org.name),
     'HISTORICAL','Historia anterior a177: conservar titular original, sin reasignar obligaciones');
  END IF;
  -- Sin historia: una aprobación176 se conserva, pero necesita la aceptación
  -- y revisión del alcance de operadora única antes de fijar identidad o financiar.
 END LOOP;
 PERFORM set_config('app.tenant_id',coalesce(previous_tenant,''),true);
 FOREACH tab IN ARRAY financial_operator_roots_177() LOOP
  EXECUTE format('CREATE TRIGGER a_operator_fact_guard_177 BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION financial_operator_fact_guard_177()',tab);
 END LOOP;
END;

-- Las firmas161 siguen identificando al suscriptor. Nunca se retargetean a la
-- institución representada: esta necesita su declaración propia vigente.
CREATE OR REPLACE FUNCTION account_class_authorized_161(p_tenant uuid,p_class varchar) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN account_platform_prohibited_174(p_tenant,p_class) THEN false
 WHEN EXISTS(SELECT 1 FROM account_current_declaration_174(p_tenant,p_class)) THEN coalesce((SELECT d.action='ENABLED'
  AND d.accepted AND d.valid_from<=(now() AT TIME ZONE o.timezone)::date
  AND (d.valid_until IS NULL OR d.valid_until>=(now() AT TIME ZONE o.timezone)::date)
  AND account_declaration_institution_current_176(p_tenant,d.tax_id,d.institution_link_id)
  AND financial_operator_accounts_ready_177(p_tenant)
  FROM account_current_declaration_174(p_tenant,p_class) d JOIN organizations o ON o.id=d.tenant_id),false)
 ELSE NOT EXISTS(SELECT 1 FROM financial_operator_current_177(p_tenant) WHERE source='REPRESENTED')
  AND NOT EXISTS(SELECT 1 FROM financial_operator_current_177(p_tenant) v JOIN organizations o ON o.id=v.tenant_id
   WHERE v.tax_id IS DISTINCT FROM o.tax_id OR v.tax_id_type IS DISTINCT FROM o.tax_id_type OR v.entity_type<>o.entity_type)
  AND (EXISTS(SELECT 1 FROM financial_operator_current_177(p_tenant) WHERE source='DIRECT')
   OR NOT EXISTS(SELECT 1 FROM account_institution_links WHERE tenant_id=p_tenant AND status IN ('PENDING_REVIEW','APPROVED')))
  AND account_signed_class_authorized_174(p_tenant,p_class) END
$$;


-- Vista de presentación financiera: mismas políticas RLS que sus tablas, sin
-- owner/SECURITY DEFINER. La suscripción continúa consultando organizations.
DECLARE cols text;
BEGIN
 SELECT string_agg(CASE a.attname
  WHEN 'legal_name' THEN 'CASE WHEN v.tenant_id IS NULL THEN o.legal_name ELSE v.legal_name END AS legal_name'
  WHEN 'tax_id' THEN 'CASE WHEN v.tenant_id IS NULL THEN o.tax_id ELSE v.tax_id END AS tax_id'
  WHEN 'tax_id_type' THEN 'CASE WHEN v.tenant_id IS NULL THEN o.tax_id_type ELSE v.tax_id_type END AS tax_id_type'
  WHEN 'entity_type' THEN 'CASE WHEN v.tenant_id IS NULL THEN o.entity_type ELSE v.entity_type END AS entity_type'
  WHEN 'name' THEN 'CASE WHEN v.tenant_id IS NULL THEN o.name ELSE v.legal_name END AS name'
  WHEN 'identity_declared_at' THEN 'CASE WHEN v.source=''REPRESENTED'' THEN v.created_at ELSE o.identity_declared_at END AS identity_declared_at'
  ELSE format('o.%I',a.attname) END,',' ORDER BY a.attname) INTO cols
  FROM pg_attribute a WHERE a.attrelid='organizations'::regclass AND a.attnum>0 AND NOT a.attisdropped;
 EXECUTE 'CREATE VIEW financial_organizations_177 WITH(security_invoker=true) AS SELECT '||cols||
  ' FROM organizations o LEFT JOIN LATERAL financial_operator_current_177(o.id) v ON true';
END;

CREATE FUNCTION financial_loan_issuer_177(p_tenant uuid,p_loan uuid) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce(l.operator_identity_snapshot,
  (SELECT c.terms_snapshot->'company' FROM loan_contracts c WHERE c.tenant_id=l.tenant_id AND c.loan_id=l.id
   ORDER BY c.generated_at,c.contract_version LIMIT 1),
  CASE WHEN nullif(l.policy_snapshot->>'taxId','') IS NOT NULL THEN jsonb_build_object('name',l.policy_snapshot->>'name',
   'legalName',l.policy_snapshot->>'legalName','taxId',l.policy_snapshot->>'taxId') END,
  (SELECT jsonb_build_object('name',v.legal_name,'legalName',v.legal_name,'taxId',v.tax_id,'taxIdType',v.tax_id_type)
   FROM tenant_operator_versions v JOIN organizations o ON o.id=v.tenant_id WHERE v.tenant_id=l.tenant_id ORDER BY v.version LIMIT 1))
 FROM loans l WHERE l.tenant_id=p_tenant AND l.id=p_loan
$$;

-- Mantener la validación fiscal142; solo resolver la identidad de la operadora.
DECLARE definition text;
BEGIN
 definition:=pg_get_functiondef('fiscal_tax_profile_insert_guard_142()'::regprocedure);
 IF position('FROM organizations WHERE id = NEW.tenant_id' IN definition)=0 THEN
  RAISE EXCEPTION '177 expected fiscal identity contract142';END IF;
 EXECUTE replace(definition,'FROM organizations WHERE id = NEW.tenant_id','FROM financial_organizations_177 WHERE id = NEW.tenant_id');
END;

CREATE FUNCTION single_financial_operator_schema_contract_177() RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE tab text;
BEGIN
 PERFORM customer_accounts_schema_contract_176();
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.tenant_operator_versions'::regclass AND relrowsecurity AND relforcerowsecurity)
  OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tenant_operator_versions' AND qual LIKE '%SELECT%' AND with_check LIKE '%SELECT%')
 THEN RAISE EXCEPTION 'Missing operator FORCE RLS InitPlan';END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE proname LIKE '%\_177' AND prosecdef)
 THEN RAISE EXCEPTION 'Operator functions must be invoker';END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='financial_organizations_177'::regclass AND reloptions @> ARRAY['security_invoker=true'])
 THEN RAISE EXCEPTION 'Financial identity view must be invoker';END IF;
 FOREACH tab IN ARRAY financial_operator_roots_177() LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.'||tab) AND tgname='a_operator_fact_guard_177' AND tgenabled='O')
   THEN RAISE EXCEPTION 'Missing operator financial root guard: %',tab;END IF;
 END LOOP;
 IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('operator_version_guard_177','operator_loan_snapshot_177',
  'a_operator_link_guard_177','operator_link_approved_177','a_operator_declaration_guard_177',
  'a_operator_salary_guard_177','a_operator_employment_history_177','a_operator_employment_document_177') AND tgenabled='O')<>8
 THEN RAISE EXCEPTION 'Missing operator identity guards';END IF;
 IF position('financial_operator_current_177' IN pg_get_functiondef('account_effective_institution_176(uuid)'::regprocedure))=0
  OR position('financial_operator_accounts_ready_177' IN pg_get_functiondef('account_class_authorized_161(uuid,character varying)'::regprocedure))=0
  OR position('financial_organizations_177' IN pg_get_functiondef('fiscal_tax_profile_insert_guard_142()'::regprocedure))=0
 THEN RAISE EXCEPTION 'Missing stable institution or fiscal contract';END IF;
END $$;

COMMENT ON COLUMN organizations.entity_type IS 'Identidad del titular de la suscripción. La operadora financiera estable se conserva separadamente en tenant_operator_versions.';

INSERT INTO schema_migrations(version,name) VALUES(177,'single_financial_operator') ON CONFLICT(version) DO NOTHING;
END $upgrade$;
COMMIT;
