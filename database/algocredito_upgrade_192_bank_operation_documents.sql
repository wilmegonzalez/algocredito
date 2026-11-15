-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS bank_operation_documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES organizations(id),
 branch_id uuid NOT NULL,deposit_id uuid,statement_import_id uuid,reconciliation_id uuid,
 file_id uuid NOT NULL,sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 purpose text NOT NULL CHECK(purpose IN ('RECEIPT','CHECK_IMAGE','CONFIRMATION','REJECTION','STATEMENT','RECONCILIATION','OTHER')),
 title text NOT NULL CHECK(length(trim(title)) BETWEEN 3 AND 180),
 operation_status_at_upload text NOT NULL,uploaded_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT current_timestamp,
 idempotency_key uuid NOT NULL,archived_at timestamptz,archived_by uuid,archive_reason text,
 UNIQUE(tenant_id,id),UNIQUE(tenant_id,idempotency_key),
 UNIQUE NULLS NOT DISTINCT(tenant_id,deposit_id,statement_import_id,reconciliation_id,sha256),
 CHECK(num_nonnulls(deposit_id,statement_import_id,reconciliation_id)=1),
 CHECK((archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL) OR
 (archived_at IS NOT NULL AND archived_by IS NOT NULL AND length(trim(archive_reason)) BETWEEN 3 AND 1000)),
 FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id),
 FOREIGN KEY(tenant_id,deposit_id) REFERENCES customer_account_bank_deposits(tenant_id,id),
 FOREIGN KEY(tenant_id,statement_import_id) REFERENCES bank_statement_imports(tenant_id,id),
 FOREIGN KEY(tenant_id,reconciliation_id) REFERENCES accounting_bank_reconciliations(tenant_id,id),
 FOREIGN KEY(tenant_id,file_id) REFERENCES stored_files(tenant_id,id),
 FOREIGN KEY(tenant_id,uploaded_by) REFERENCES memberships(tenant_id,user_id),
 FOREIGN KEY(tenant_id,archived_by) REFERENCES memberships(tenant_id,user_id)
);
ALTER TABLE bank_operation_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_operation_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON bank_operation_documents;
CREATE POLICY tenant_isolation ON bank_operation_documents USING(tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
DROP POLICY IF EXISTS bank_document_branch_192 ON bank_operation_documents;
CREATE POLICY bank_document_branch_192 ON bank_operation_documents AS RESTRICTIVE
 USING((SELECT coalesce(nullif(current_setting('app.branch_scope_enabled',true),''),'false')<>'true') OR (SELECT coalesce(nullif(current_setting('app.branch_all',true),''),'false')='true') OR branch_id=ANY((SELECT coalesce(string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[],'{}'::uuid[]))::uuid[]));
CREATE OR REPLACE FUNCTION bank_document_guard_192() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target_branch uuid;target_status text;
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'BANK_DOCUMENT_IMMUTABLE';END IF;
 IF TG_OP='UPDATE' THEN
  IF OLD.archived_at IS NOT NULL OR NEW.archived_at IS NULL OR NEW.archived_by IS NULL OR
   (to_jsonb(NEW)-ARRAY['archived_at','archived_by','archive_reason']) IS DISTINCT FROM
   (to_jsonb(OLD)-ARRAY['archived_at','archived_by','archive_reason']) THEN RAISE EXCEPTION 'BANK_DOCUMENT_IMMUTABLE';END IF;
  NEW.archived_at:=CURRENT_TIMESTAMP;RETURN NEW;
 END IF;
 IF NEW.archived_at IS NOT NULL OR NEW.archived_by IS NOT NULL OR NEW.archive_reason IS NOT NULL THEN RAISE EXCEPTION 'BANK_DOCUMENT_INVALID';END IF;
 IF NEW.deposit_id IS NOT NULL THEN
  SELECT d.branch_id,d.status INTO target_branch,target_status FROM public.customer_account_bank_deposits d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.deposit_id;
 ELSIF NEW.statement_import_id IS NOT NULL THEN
  SELECT s.branch_id,'IMPORTED' INTO target_branch,target_status FROM public.bank_statement_imports s WHERE s.tenant_id=NEW.tenant_id AND s.id=NEW.statement_import_id;
 ELSE
  SELECT b.branch_id,r.status INTO target_branch,target_status FROM public.accounting_bank_reconciliations r JOIN public.accounting_bank_accounts b ON b.tenant_id=r.tenant_id AND b.id=r.bank_account_id WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.reconciliation_id;
 END IF;
 IF target_branch IS NULL OR NEW.branch_id<>target_branch OR NOT EXISTS(SELECT 1 FROM public.stored_files f WHERE f.tenant_id=NEW.tenant_id AND f.id=NEW.file_id AND f.sha256=NEW.sha256) THEN RAISE EXCEPTION 'BANK_DOCUMENT_INVALID';END IF;
 NEW.operation_status_at_upload:=target_status;NEW.created_at:=CURRENT_TIMESTAMP;RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bank_document_guard_192 ON bank_operation_documents;
CREATE TRIGGER bank_document_guard_192 BEFORE INSERT OR UPDATE OR DELETE ON bank_operation_documents FOR EACH ROW EXECUTE FUNCTION bank_document_guard_192();
DROP TRIGGER IF EXISTS bank_document_truncate_192 ON bank_operation_documents;
CREATE TRIGGER bank_document_truncate_192 BEFORE TRUNCATE ON bank_operation_documents FOR EACH STATEMENT EXECUTE FUNCTION bank_document_guard_192();
CREATE OR REPLACE FUNCTION bank_documents_contract_192() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.bank_operation_documents'::regclass AND relrowsecurity AND relforcerowsecurity) THEN RAISE EXCEPTION 'BANK_DOCUMENT_INVALID'; END IF;
END $$;
INSERT INTO schema_migrations(version,name) VALUES(192,'Optional bank operation document evidence') ON CONFLICT(version) DO NOTHING;
COMMIT;
