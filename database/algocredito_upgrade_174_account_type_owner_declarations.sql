-- migration-window: maintenance
-- 174: declaraciones responsables OWNER y evidencia legal versionada.
-- Autorización3D: admisión legal/fiscal y autorización humana adicional limitada
-- para devolución legítima de fondos existentes tras suspensión o vencimiento.
-- Firmas anteriores intactas; prohibiciones explícitas prevalecen.
-- No financial formulas, balances, accounting bodies or historical data changed.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$ BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version>=174) THEN RETURN;END IF;
CREATE TABLE IF NOT EXISTS account_enablement_documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES organizations(id),
 file_id uuid NOT NULL,kind varchar(16) NOT NULL CHECK(kind IN ('LEGAL_BASIS','TAX_BASIS','OTHER')),
 reference varchar(180) NOT NULL CHECK(length(btrim(reference))>=3),sha256 char(64) NOT NULL,
 upload_key uuid NOT NULL,UNIQUE(tenant_id,upload_key),created_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),FOREIGN KEY(tenant_id,file_id) REFERENCES stored_files(tenant_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES memberships(tenant_id,user_id)
);
CREATE TABLE IF NOT EXISTS account_type_declarations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES organizations(id),
 product_type varchar(24) NOT NULL REFERENCES account_product_types(code), version integer NOT NULL,
 action varchar(10) NOT NULL CHECK(action IN ('DRAFT','ENABLED','SUSPENDED')),
 institution_kind varchar(24) NOT NULL CHECK(institution_kind IN ('SUPERVISED_DEPOSIT','COOPERATIVE','CREDIT_ONLY','OTHER')),
 country char(2) NOT NULL DEFAULT 'DO',legal_name text NOT NULL,tax_id text NOT NULL,
 legal_reference varchar(180) NOT NULL,authority varchar(180) NOT NULL,
 fiscal_mode varchar(30) NOT NULL CHECK(fiscal_mode IN ('NON_REMUNERATED','WITHHOLDING_REQUIRED','NO_WITHHOLDING_DOCUMENTED')),
 valid_from date NOT NULL,valid_until date,document_ids uuid[] NOT NULL DEFAULT '{}',
 document_snapshot jsonb NOT NULL DEFAULT '[]',CHECK(cardinality(document_ids)<=20),terms_version varchar(20) NOT NULL,
 terms_text text NOT NULL DEFAULT 'Declaro, como propietario responsable, que la institución dispone de facultades legales vigentes para ofrecer el tipo de cuenta seleccionado dentro del alcance y jurisdicción declarados. La documentación aportada es auténtica y corresponde a la institución. Asumo su actualización y el cumplimiento legal y fiscal. Esta declaración y la carga de documentos no constituyen una licencia gubernamental ni una verificación oficial de AlgoCrédito.',actor_name text NOT NULL DEFAULT '',accepted boolean NOT NULL DEFAULT false,identity_confirmed boolean NOT NULL DEFAULT false,
 reason varchar(1000) NOT NULL,actor_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 idempotency_key uuid NOT NULL,fingerprint char(64) NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 UNIQUE(tenant_id,id),UNIQUE(tenant_id,product_type,version),UNIQUE(tenant_id,idempotency_key),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES memberships(tenant_id,user_id),
 CHECK(valid_until IS NULL OR valid_until>=valid_from),CHECK(version>0),CHECK(length(btrim(reason))>=3)
);
CREATE INDEX IF NOT EXISTS account_type_declarations_head_174 ON account_type_declarations(tenant_id,product_type,version DESC);
CREATE OR REPLACE FUNCTION account_enablement_immutable_174() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'ACCOUNT_DECLARATION_IMMUTABLE' USING ERRCODE='23514'; END $$;
DROP TRIGGER IF EXISTS immutable_174 ON account_type_declarations;
CREATE TRIGGER immutable_174 BEFORE UPDATE OR DELETE ON account_type_declarations FOR EACH ROW EXECUTE FUNCTION account_enablement_immutable_174();
DROP TRIGGER IF EXISTS immutable_174 ON account_enablement_documents;
CREATE TRIGGER immutable_174 BEFORE UPDATE OR DELETE ON account_enablement_documents FOR EACH ROW EXECUTE FUNCTION account_enablement_immutable_174();
ALTER TABLE account_type_declarations ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_type_declarations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON account_type_declarations;
CREATE POLICY tenant_isolation ON account_type_declarations USING(tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE account_enablement_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_enablement_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON account_enablement_documents;
CREATE POLICY tenant_isolation ON account_enablement_documents USING(tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);
CREATE OR REPLACE FUNCTION account_declaration_owner_174(p_tenant uuid,p_actor uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM memberships m JOIN roles r ON r.tenant_id=m.tenant_id AND r.id=m.role_id
 JOIN users u ON u.id=m.user_id WHERE m.tenant_id=p_tenant AND m.user_id=p_actor AND m.is_active AND u.is_active AND r.is_owner)
$$;
CREATE OR REPLACE FUNCTION account_enablement_document_guard_174() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT account_declaration_owner_174(NEW.tenant_id,NEW.created_by) THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_OWNER_REQUIRED';END IF;
 IF NOT EXISTS(SELECT 1 FROM stored_files f WHERE f.tenant_id=NEW.tenant_id AND f.id=NEW.file_id AND f.sha256=NEW.sha256 AND f.malware_scan_status IN ('CLEAN','SKIPPED_DEVELOPMENT')) THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_DOCUMENT_INVALID';END IF;
 NEW.created_at:=now();RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS document_guard_174 ON account_enablement_documents;
CREATE TRIGGER document_guard_174 BEFORE INSERT ON account_enablement_documents FOR EACH ROW EXECUTE FUNCTION account_enablement_document_guard_174();
CREATE OR REPLACE FUNCTION account_declaration_guard_174() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE o record; n integer;today date;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('account-enablement:'||NEW.tenant_id::text||':'||NEW.product_type,174));
 IF NOT account_declaration_owner_174(NEW.tenant_id,NEW.actor_id) THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_OWNER_REQUIRED';END IF;
 IF NEW.product_type<>'SAVINGS_DEMAND' OR NOT EXISTS(SELECT 1 FROM account_product_types WHERE code=NEW.product_type AND is_available) THEN RAISE EXCEPTION 'ACCOUNT_PRODUCT_TYPE_UNAVAILABLE';END IF;
 SELECT legal_name,tax_id,entity_type,tax_id_type,(now() AT TIME ZONE timezone)::date AS today INTO o FROM organizations WHERE id=NEW.tenant_id;
 IF o.entity_type<>'COMPANY' OR o.tax_id_type<>'RNC' OR NOT is_valid_dominican_rnc_064(o.tax_id) OR length(btrim(coalesce(o.legal_name,'')))<3 THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_IDENTITY_REQUIRED';END IF;
 IF NEW.legal_name<>o.legal_name OR NEW.tax_id<>o.tax_id THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_IDENTITY_CHANGED';END IF;
 SELECT coalesce(max(version),0)+1 INTO n FROM account_type_declarations WHERE tenant_id=NEW.tenant_id AND product_type=NEW.product_type;
 IF NEW.version<>n THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_STALE';END IF;
 IF NEW.terms_version<>'OWNER-3D-1' OR NEW.country<>'DO' THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_SCOPE_UNSUPPORTED';END IF;
 IF cardinality(NEW.document_ids)<>(SELECT count(DISTINCT d) FROM unnest(NEW.document_ids) d) THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_DOCUMENT_INVALID';END IF;
 IF cardinality(NEW.document_ids)<>(SELECT count(*) FROM account_enablement_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id AND f.sha256=d.sha256 WHERE d.tenant_id=NEW.tenant_id AND d.id=ANY(NEW.document_ids)) THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_DOCUMENT_INVALID';END IF;
 IF NEW.action='ENABLED' THEN
  IF account_platform_prohibited_174(NEW.tenant_id,'DEPOSIT_TAKING') THEN RAISE EXCEPTION 'ACCOUNT_PLATFORM_PROHIBITION';END IF;
  IF NOT NEW.accepted OR NOT NEW.identity_confirmed OR NEW.institution_kind NOT IN ('SUPERVISED_DEPOSIT','COOPERATIVE') OR length(btrim(NEW.authority))<3 OR length(btrim(NEW.legal_reference))<3 THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_INCOMPLETE';END IF;
  IF NEW.valid_from>o.today OR (NEW.valid_until IS NOT NULL AND NEW.valid_until<o.today) THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_NOT_CURRENT';END IF;
  IF NOT EXISTS(SELECT 1 FROM account_enablement_documents WHERE tenant_id=NEW.tenant_id AND id=ANY(NEW.document_ids) AND kind='LEGAL_BASIS') THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_LEGAL_EVIDENCE_REQUIRED';END IF;
  IF NEW.fiscal_mode='NO_WITHHOLDING_DOCUMENTED' AND NOT EXISTS(SELECT 1 FROM account_enablement_documents WHERE tenant_id=NEW.tenant_id AND id=ANY(NEW.document_ids) AND kind='TAX_BASIS') THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_TAX_EVIDENCE_REQUIRED';END IF;
 END IF;
 IF NEW.action='SUSPENDED' AND NOT EXISTS(SELECT 1 FROM account_type_declarations WHERE tenant_id=NEW.tenant_id AND product_type=NEW.product_type AND action='ENABLED') AND NOT account_signed_class_authorized_174(NEW.tenant_id,'DEPOSIT_TAKING') THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_NOT_ENABLED';END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',d.id,'fileId',d.file_id,'sha256',d.sha256,'kind',d.kind,'reference',d.reference) ORDER BY d.id),'[]') INTO NEW.document_snapshot FROM account_enablement_documents d WHERE d.tenant_id=NEW.tenant_id AND d.id=ANY(NEW.document_ids);
 SELECT name INTO NEW.actor_name FROM users WHERE id=NEW.actor_id;
 NEW.terms_text:='Declaro, como propietario responsable, que la institución dispone de facultades legales vigentes para ofrecer el tipo de cuenta seleccionado dentro del alcance y jurisdicción declarados. La documentación aportada es auténtica y corresponde a la institución. Asumo su actualización y el cumplimiento legal y fiscal. Esta declaración y la carga de documentos no constituyen una licencia gubernamental ni una verificación oficial de AlgoCrédito.';
 NEW.created_at:=now();RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS declaration_guard_174 ON account_type_declarations;
CREATE TRIGGER declaration_guard_174 BEFORE INSERT ON account_type_declarations FOR EACH ROW EXECUTE FUNCTION account_declaration_guard_174();
CREATE OR REPLACE FUNCTION account_evidence_file_guard_174() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF EXISTS(SELECT 1 FROM account_enablement_documents WHERE tenant_id=OLD.tenant_id AND file_id=OLD.id) THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_DOCUMENT_IMMUTABLE';END IF;IF TG_OP='UPDATE' THEN RETURN NEW;END IF;RETURN OLD;END $$;
DROP TRIGGER IF EXISTS account_evidence_file_guard_174 ON stored_files;
CREATE TRIGGER account_evidence_file_guard_174 BEFORE UPDATE OR DELETE ON stored_files FOR EACH ROW EXECUTE FUNCTION account_evidence_file_guard_174();
-- Preserve the former SQL signed authorization predicate verbatim under a new name.
CREATE OR REPLACE FUNCTION account_signed_class_authorized_174(p_tenant uuid, p_class varchar)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE
    WHEN NOT (SELECT requires_authorization FROM public.account_regulatory_classes WHERE code = p_class) THEN true
    ELSE COALESCE((
      SELECT last.action IN ('GRANTED','REINSTATED')
         AND last.installation_id = (SELECT installation_id FROM public.platform_installation_identity WHERE singleton)
         AND last.valid_from <= local_day.today
         AND LEAST(last.valid_until, COALESCE(last.legal_valid_until, last.valid_until)) >= local_day.today
        FROM (SELECT a.action, a.installation_id, a.valid_from, a.valid_until, a.legal_valid_until
                FROM public.account_signed_authorizations a
               WHERE a.tenant_id = p_tenant AND a.regulatory_class = p_class
               ORDER BY a.sequence DESC LIMIT 1) last
       CROSS JOIN (SELECT (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date AS today
                     FROM public.organizations o WHERE o.id = p_tenant) local_day
    ), false)
  END
$$;
CREATE OR REPLACE FUNCTION account_platform_prohibited_174(p_tenant uuid,p_class varchar) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce((SELECT action IN ('SUSPENDED','REVOKED') FROM account_signed_authorizations WHERE tenant_id=p_tenant AND regulatory_class=p_class ORDER BY sequence DESC LIMIT 1),false)
$$;
CREATE OR REPLACE FUNCTION account_current_declaration_174(p_tenant uuid,p_class varchar) RETURNS SETOF account_type_declarations LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT d.* FROM account_type_declarations d JOIN account_product_types t ON t.code=d.product_type WHERE d.tenant_id=p_tenant AND t.regulatory_class=p_class AND t.is_available AND d.product_type='SAVINGS_DEMAND' AND action<>'DRAFT' ORDER BY version DESC LIMIT 1
$$;
CREATE OR REPLACE FUNCTION account_class_authorized_161(p_tenant uuid,p_class varchar) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN account_platform_prohibited_174(p_tenant,p_class) THEN false
 WHEN EXISTS(SELECT 1 FROM account_current_declaration_174(p_tenant,p_class)) THEN coalesce((SELECT d.action='ENABLED' AND d.accepted AND d.valid_from<=(now() AT TIME ZONE o.timezone)::date AND (d.valid_until IS NULL OR d.valid_until>=(now() AT TIME ZONE o.timezone)::date) FROM account_current_declaration_174(p_tenant,p_class) d JOIN organizations o ON o.id=d.tenant_id),false)
 ELSE account_signed_class_authorized_174(p_tenant,p_class) END
$$;
CREATE OR REPLACE FUNCTION account_interest_authorized_174(p_tenant uuid,p_class varchar) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT account_class_authorized_161(p_tenant,p_class) AND coalesce((SELECT fiscal_mode='NO_WITHHOLDING_DOCUMENTED' FROM account_current_declaration_174(p_tenant,p_class)),true)
$$;
CREATE OR REPLACE FUNCTION account_return_allowed_174(p_tenant uuid,p_account uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT NOT account_platform_prohibited_174(p_tenant,t.regulatory_class) AND (
 account_class_authorized_161(p_tenant,t.regulatory_class) OR
 EXISTS(SELECT 1 FROM account_type_declarations d WHERE d.tenant_id=p_tenant AND d.product_type=a.product_type AND d.action='ENABLED' AND d.created_at<=a.activated_at) OR
 EXISTS(SELECT 1 FROM account_signed_authorizations s WHERE s.tenant_id=p_tenant AND s.regulatory_class=t.regulatory_class AND s.action IN ('GRANTED','REINSTATED') AND s.imported_at<=a.activated_at AND s.valid_from<=(a.activated_at AT TIME ZONE o.timezone)::date AND least(s.valid_until,coalesce(s.legal_valid_until,s.valid_until))>=(a.activated_at AT TIME ZONE o.timezone)::date))
 FROM customer_accounts a JOIN account_product_types t ON t.code=a.product_type JOIN organizations o ON o.id=a.tenant_id WHERE a.tenant_id=p_tenant AND a.id=p_account AND a.activated_at IS NOT NULL
$$;
-- Additional fiscal admission only; no interest calculation/posting body altered.
CREATE OR REPLACE FUNCTION account_declaration_interest_guard_174() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c varchar;
BEGIN
 SELECT t.regulatory_class INTO c FROM account_products p JOIN account_product_types t ON t.code=p.product_type WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.product_id;
 IF NEW.status IN ('PENDING','APPROVED') AND NEW.remunerated AND NOT account_interest_authorized_174(NEW.tenant_id,c) THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_FISCAL_OR_AUTHORIZATION_REQUIRED';END IF;RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS declaration_interest_174 ON account_product_interest_terms;
CREATE TRIGGER declaration_interest_174 BEFORE INSERT OR UPDATE ON account_product_interest_terms FOR EACH ROW EXECUTE FUNCTION account_declaration_interest_guard_174();
-- Separate trigger function avoids accessing a nonexistent NEW.remunerated field.
CREATE OR REPLACE FUNCTION account_declaration_posting_guard_174() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c varchar;
BEGIN SELECT t.regulatory_class INTO c FROM account_products p JOIN account_product_types t ON t.code=p.product_type WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.product_id;
 IF NOT account_interest_authorized_174(NEW.tenant_id,c) THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_FISCAL_OR_AUTHORIZATION_REQUIRED';END IF;RETURN NEW;END $$;
DROP TRIGGER IF EXISTS declaration_interest_174 ON customer_account_interest_postings;
CREATE TRIGGER declaration_interest_174 BEFORE INSERT ON customer_account_interest_postings FOR EACH ROW EXECUTE FUNCTION account_declaration_posting_guard_174();
CREATE OR REPLACE FUNCTION account_declaration_member_guard_174() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a record;c uuid;kind varchar;
BEGIN
 IF TG_TABLE_NAME='customer_accounts' THEN
  IF TG_OP='UPDATE' AND OLD.status<>'PENDING_APPROVAL' THEN RETURN NULL;END IF;
  SELECT * INTO a FROM customer_accounts WHERE tenant_id=NEW.tenant_id AND id=NEW.id;
 ELSE
  SELECT * INTO a FROM customer_accounts WHERE tenant_id=NEW.tenant_id AND id=NEW.account_id;
 END IF;
 IF a.status NOT IN ('PENDING_APPROVAL','ACTIVE') THEN RETURN NULL;END IF;
 SELECT d.institution_kind INTO kind FROM account_current_declaration_174(a.tenant_id,'DEPOSIT_TAKING') d;
 IF kind='COOPERATIVE' THEN
  SELECT client_id INTO c FROM customer_account_parties WHERE tenant_id=a.tenant_id AND account_id=a.id AND role='PRIMARY_HOLDER' AND valid_until IS NULL;
  IF c IS NOT NULL AND NOT EXISTS(SELECT 1 FROM party_affiliations WHERE tenant_id=a.tenant_id AND client_id=c AND affiliation_type='MEMBER' AND status='ACTIVE') THEN RAISE EXCEPTION 'ACCOUNT_COOPERATIVE_MEMBERSHIP_REQUIRED';END IF;
 END IF;RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS declaration_member_174 ON customer_accounts;
CREATE CONSTRAINT TRIGGER declaration_member_174 AFTER INSERT OR UPDATE ON customer_accounts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION account_declaration_member_guard_174();
DROP TRIGGER IF EXISTS declaration_member_174 ON customer_account_parties;
CREATE CONSTRAINT TRIGGER declaration_member_174 AFTER INSERT ON customer_account_parties DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION account_declaration_member_guard_174();
-- Owner-authorized exception: legitimate return of existing funds only. All
-- other guards of the canonical withdrawal actor check remain byte-identical.
CREATE OR REPLACE FUNCTION customer_account_withdrawal_actor_check_164(p_tenant uuid, p_account uuid, p_client uuid, p_actor uuid)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account record;
BEGIN
  SELECT a.id, a.status, a.restriction, t.regulatory_class INTO account
    FROM public.customer_accounts a JOIN public.account_product_types t ON t.code = a.product_type
   WHERE a.tenant_id = p_tenant AND a.id = p_account;
  IF account.id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF account.status <> 'ACTIVE' THEN RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE'; END IF;
  IF account.restriction IN ('NO_DEBITS','TOTAL') THEN RAISE EXCEPTION 'ACCOUNT_RESTRICTED'; END IF;
  -- Solo el titular vigente retira en 2C; representantes y terceros, después.
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_parties p
                  WHERE p.tenant_id = p_tenant AND p.account_id = p_account AND p.client_id = p_client
                    AND p.role = 'PRIMARY_HOLDER' AND p.valid_until IS NULL) THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_NOT_HOLDER';
  END IF;
  -- Devolución legítima histórica o habilitación vigente, sin levantar prohibiciones explícitas.
  IF NOT public.account_return_allowed_174(p_tenant, p_account) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REQUIRED';
  END IF;
  IF NOT public.user_conflict_declaration_current_161(p_tenant, p_actor) THEN
    RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED';
  END IF;
  IF public.account_actor_conflicted_161(p_tenant, p_account, p_actor) THEN
    RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
  END IF;
END $$;
CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_174() RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t text;
BEGIN
 PERFORM customer_accounts_schema_contract_173();
 FOREACH t IN ARRAY ARRAY['account_type_declarations','account_enablement_documents'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity)
   OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='tenant_isolation')
   OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.'||t) AND tgname='immutable_174' AND tgenabled='O')
  THEN RAISE EXCEPTION 'Missing immutable/FORCE RLS declaration table: %',t; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE proname LIKE '%\_174' AND prosecdef) THEN RAISE EXCEPTION '174 functions must be invoker'; END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('declaration_interest_174','declaration_member_174','account_evidence_file_guard_174','document_guard_174','declaration_guard_174') AND tgenabled='O')<>7 THEN RAISE EXCEPTION 'Missing 174 admission/evidence guards'; END IF;
 IF to_regprocedure('public.account_return_allowed_174(uuid,uuid)') IS NULL
  OR to_regprocedure('public.account_interest_authorized_174(uuid,character varying)') IS NULL
  OR position('account_return_allowed_174' IN pg_get_functiondef('customer_account_withdrawal_actor_check_164(uuid,uuid,uuid,uuid)'::regprocedure))=0
 THEN RAISE EXCEPTION 'Missing174 authorization contracts'; END IF;
 IF EXISTS(SELECT 1 FROM account_product_types WHERE is_available AND code<>'SAVINGS_DEMAND') THEN RAISE EXCEPTION 'Reserved product availability changed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='account_type_declarations'::regclass AND contype='u' AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, product_type, version)')
  OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='account_type_declarations'::regclass AND contype='u' AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, idempotency_key)')
 THEN RAISE EXCEPTION 'Missing declaration uniqueness'; END IF;
END $$;

INSERT INTO schema_migrations(version,name) VALUES(174,'account_type_owner_declarations') ON CONFLICT(version) DO NOTHING;
END $upgrade$;
COMMIT;
