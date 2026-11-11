-- migration-window: maintenance
-- Immutable bank evidence. No modification of financial tables or existing189 guards.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$ BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version=190) THEN RETURN; END IF;
 CREATE TABLE bank_statement_imports(
  tenant_id uuid NOT NULL REFERENCES organizations(id),id uuid NOT NULL DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL,bank_account_id uuid NOT NULL,currency text NOT NULL,
  file_sha256 text NOT NULL CHECK(file_sha256 ~ '^[0-9a-f]{64}$'),
  csv_text text NOT NULL CHECK(octet_length(csv_text)<=500000),
  imported_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT current_timestamp,
  PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,bank_account_id,file_sha256),
  FOREIGN KEY(tenant_id,bank_account_id) REFERENCES accounting_bank_accounts(tenant_id,id),
  FOREIGN KEY(tenant_id,imported_by) REFERENCES memberships(tenant_id,user_id)
 );
 CREATE TABLE bank_statement_credits(
  tenant_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),branch_id uuid NOT NULL,
  bank_account_id uuid NOT NULL,transaction_id text NOT NULL CHECK(length(transaction_id) BETWEEN 1 AND 100),
  bank_date date NOT NULL,currency text NOT NULL,amount numeric(20,2) NOT NULL CHECK(amount>0),
  reference text NOT NULL CHECK(public.account_bank_ref_norm_189(reference) IS NOT NULL),
  PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,bank_account_id,transaction_id),
  FOREIGN KEY(tenant_id,bank_account_id) REFERENCES accounting_bank_accounts(tenant_id,id)
 );
 CREATE TABLE bank_statement_import_credits(
  tenant_id uuid NOT NULL,import_id uuid NOT NULL,credit_id uuid NOT NULL,branch_id uuid NOT NULL,
  PRIMARY KEY(tenant_id,import_id,credit_id),
  FOREIGN KEY(tenant_id,import_id) REFERENCES bank_statement_imports(tenant_id,id),
  FOREIGN KEY(tenant_id,credit_id) REFERENCES bank_statement_credits(tenant_id,id)
 );
 CREATE TABLE bank_statement_deposit_matches(
  tenant_id uuid NOT NULL,credit_id uuid NOT NULL,deposit_id uuid NOT NULL,branch_id uuid NOT NULL,
  matched_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT current_timestamp,
  PRIMARY KEY(tenant_id,credit_id),UNIQUE(tenant_id,deposit_id),
  FOREIGN KEY(tenant_id,credit_id) REFERENCES bank_statement_credits(tenant_id,id),
  FOREIGN KEY(tenant_id,deposit_id) REFERENCES customer_account_bank_deposits(tenant_id,id),
  FOREIGN KEY(tenant_id,matched_by) REFERENCES memberships(tenant_id,user_id)
 );
 INSERT INTO schema_migrations(version,name) VALUES(190,'Bank statement evidence and unique deposit matching');
END $upgrade$;
CREATE OR REPLACE FUNCTION bank_statement_guard_190() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE b record; c record; d record; i record;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'STATEMENT_EVIDENCE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME IN ('bank_statement_imports','bank_statement_credits') THEN
  SELECT * INTO b FROM public.accounting_bank_accounts WHERE tenant_id=NEW.tenant_id AND id=NEW.bank_account_id;
  IF NOT FOUND OR NEW.branch_id<>b.branch_id OR NEW.currency<>b.currency THEN RAISE EXCEPTION 'STATEMENT_BANK_SCOPE' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='bank_statement_import_credits' THEN
  SELECT * INTO c FROM public.bank_statement_credits WHERE tenant_id=NEW.tenant_id AND id=NEW.credit_id;
  SELECT * INTO i FROM public.bank_statement_imports WHERE tenant_id=NEW.tenant_id AND id=NEW.import_id;
  IF c.id IS NULL OR i.id IS NULL OR c.bank_account_id<>i.bank_account_id OR NEW.branch_id<>i.branch_id THEN RAISE EXCEPTION 'STATEMENT_IMPORT_SCOPE' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO c FROM public.bank_statement_credits WHERE tenant_id=NEW.tenant_id AND id=NEW.credit_id;
  SELECT * INTO d FROM public.customer_account_bank_deposits WHERE tenant_id=NEW.tenant_id AND id=NEW.deposit_id;
  IF c.id IS NULL OR d.id IS NULL OR d.status NOT IN ('CREDITED','REVERSED') OR d.confirmed_by<>NEW.matched_by
   OR d.registered_by=NEW.matched_by OR d.bank_account_id<>c.bank_account_id OR d.currency<>c.currency
   OR d.amount<>c.amount OR d.value_date<>c.bank_date OR NEW.branch_id<>d.branch_id
   OR public.account_bank_ref_norm_189(d.bank_reference) IS DISTINCT FROM public.account_bank_ref_norm_189(c.reference)
  THEN RAISE EXCEPTION 'STATEMENT_DEPOSIT_MISMATCH' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['bank_statement_imports','bank_statement_credits','bank_statement_import_credits','bank_statement_deposit_matches'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE tablename=t AND policyname='tenant_isolation') THEN
 EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id=(SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK (tenant_id=(SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))',t);
 EXECUTE format($p$CREATE POLICY statement_branch_190 ON %I AS RESTRICTIVE USING(
 (SELECT coalesce(nullif(current_setting('app.branch_scope_enabled',true),''),'false')<>'true')
 OR (SELECT coalesce(nullif(current_setting('app.branch_all',true),''),'false')='true')
 OR branch_id=ANY((SELECT coalesce(string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[],'{}'::uuid[]))::uuid[]))$p$,t);
 EXECUTE format('CREATE TRIGGER statement_guard_190 BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION bank_statement_guard_190()',t);
 EXECUTE format('CREATE TRIGGER statement_no_truncate_190 BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION bank_statement_guard_190()',t);
 END IF;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_190() RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM public.customer_accounts_schema_contract_189();
 IF (SELECT count(*) FROM pg_class WHERE oid IN ('bank_statement_imports'::regclass,'bank_statement_credits'::regclass,'bank_statement_import_credits'::regclass,'bank_statement_deposit_matches'::regclass) AND relrowsecurity AND relforcerowsecurity)<>4 THEN RAISE EXCEPTION 'STATEMENT190_RLS'; END IF;
END $$;
COMMIT;
