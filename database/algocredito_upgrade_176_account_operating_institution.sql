-- migration-window: maintenance
-- 176: institución operadora separada de la identidad de facturación.
-- Autorización del propietario (2026-10-25): separar el suscriptor que paga AlgoCrédito
-- de la institución jurídica que ofrece cuentas de ahorro. La identidad de facturación
-- (organizations.entity_type/tax_id_type/tax_id) no cambia ni se reemplaza.
-- Un OWNER registra la institución que representa con evidencia de representación;
-- la vinculación solo es válida tras la revisión de la plataforma (nunca un miembro de
-- la empresa). La institución efectiva es la vinculada aprobada o, si no hay, la propia
-- empresa cuando su identidad es una persona jurídica con RNC válido (recorrido directo).
-- No cambia fórmulas, saldos, asientos, comprobantes, Billing ni migraciones históricas.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$ BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version>=176) THEN RETURN;END IF;

-- Evidencia de representación con el mismo almacén privado de 174.
ALTER TABLE account_enablement_documents DROP CONSTRAINT IF EXISTS account_enablement_documents_kind_check;
ALTER TABLE account_enablement_documents ADD CONSTRAINT account_enablement_documents_kind_check
 CHECK(kind IN ('LEGAL_BASIS','TAX_BASIS','OTHER','REPRESENTATION'));

CREATE TABLE IF NOT EXISTS account_institution_links (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES organizations(id),
 legal_name text NOT NULL CHECK(length(btrim(legal_name)) BETWEEN 3 AND 200),
 tax_id text NOT NULL CHECK(tax_id ~ '^[0-9]{9}$'),
 representative_role varchar(120) NOT NULL CHECK(length(btrim(representative_role))>=3),
 document_ids uuid[] NOT NULL,document_snapshot jsonb NOT NULL DEFAULT '[]',CHECK(cardinality(document_ids) BETWEEN 1 AND 20),
 terms_version varchar(24) NOT NULL,terms_text text NOT NULL DEFAULT '',owner_confirmed boolean NOT NULL,
 requested_by uuid NOT NULL,requested_by_name text NOT NULL DEFAULT '',requested_at timestamptz NOT NULL DEFAULT now(),
 status varchar(16) NOT NULL DEFAULT 'PENDING_REVIEW' CHECK(status IN ('PENDING_REVIEW','APPROVED','REJECTED','WITHDRAWN','REVOKED')),
 reviewed_by_platform uuid,reviewed_at timestamptz,review_reason varchar(1000),
 ended_by uuid,ended_by_platform uuid,ended_at timestamptz,end_reason varchar(1000),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 idempotency_key uuid NOT NULL,fingerprint char(64) NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 UNIQUE(tenant_id,id),UNIQUE(tenant_id,idempotency_key),
 FOREIGN KEY(tenant_id,requested_by) REFERENCES memberships(tenant_id,user_id),
 FOREIGN KEY(tenant_id,ended_by) REFERENCES memberships(tenant_id,user_id),
 CHECK(status<>'PENDING_REVIEW' OR (reviewed_by_platform IS NULL AND ended_at IS NULL)),
 CHECK(status NOT IN ('APPROVED','REJECTED','REVOKED') OR (reviewed_by_platform IS NOT NULL AND reviewed_at IS NOT NULL)),
 CHECK(status NOT IN ('WITHDRAWN','REVOKED') OR (ended_at IS NOT NULL AND (ended_by IS NULL)<>(ended_by_platform IS NULL)))
);
-- Una institución viva (en revisión o aprobada) por empresa.
CREATE UNIQUE INDEX IF NOT EXISTS account_institution_links_live_176 ON account_institution_links(tenant_id)
 WHERE status IN ('PENDING_REVIEW','APPROVED');
CREATE TABLE IF NOT EXISTS account_institution_link_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES organizations(id),
 link_id uuid NOT NULL,version integer NOT NULL,status varchar(16) NOT NULL,
 actor_kind varchar(8) NOT NULL CHECK(actor_kind IN ('OWNER','PLATFORM')),actor_id uuid NOT NULL,
 reason varchar(1000),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,link_id,version),FOREIGN KEY(tenant_id,link_id) REFERENCES account_institution_links(tenant_id,id)
);

ALTER TABLE account_institution_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_institution_links FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON account_institution_links;
CREATE POLICY tenant_isolation ON account_institution_links
 USING(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid));
ALTER TABLE account_institution_link_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_institution_link_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON account_institution_link_events;
CREATE POLICY tenant_isolation ON account_institution_link_events
 USING(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid));

-- La declaración conserva qué institución la presentó (directa o vinculada).
ALTER TABLE account_type_declarations ADD COLUMN IF NOT EXISTS institution_source varchar(12) NOT NULL DEFAULT 'DIRECT'
 CHECK(institution_source IN ('DIRECT','REPRESENTED'));
ALTER TABLE account_type_declarations ADD COLUMN IF NOT EXISTS institution_link_id uuid;
ALTER TABLE account_type_declarations DROP CONSTRAINT IF EXISTS account_type_declarations_institution_link_176;
ALTER TABLE account_type_declarations ADD CONSTRAINT account_type_declarations_institution_link_176
 FOREIGN KEY(tenant_id,institution_link_id) REFERENCES account_institution_links(tenant_id,id);
ALTER TABLE account_type_declarations DROP CONSTRAINT IF EXISTS account_type_declarations_institution_source_176;
ALTER TABLE account_type_declarations ADD CONSTRAINT account_type_declarations_institution_source_176
 CHECK((institution_source='REPRESENTED')=(institution_link_id IS NOT NULL));

-- Identidad de la empresa apta para operar directamente (persona jurídica con RNC válido).
CREATE OR REPLACE FUNCTION account_direct_institution_valid_176(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce((SELECT o.entity_type='COMPANY' AND o.tax_id_type='RNC' AND is_valid_dominican_rnc_064(o.tax_id)
   AND length(btrim(coalesce(o.legal_name,'')))>=3 FROM organizations o WHERE o.id=p_tenant),false)
$$;
-- Institución efectiva: la vinculada aprobada o, si no hay, la propia empresa apta.
CREATE OR REPLACE FUNCTION account_effective_institution_176(p_tenant uuid)
RETURNS TABLE(source varchar,legal_name text,tax_id text,link_id uuid) LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT 'REPRESENTED'::varchar,l.legal_name,l.tax_id,l.id FROM account_institution_links l
  WHERE l.tenant_id=p_tenant AND l.status='APPROVED'
 UNION ALL
 SELECT 'DIRECT'::varchar,o.legal_name,o.tax_id,NULL::uuid FROM organizations o
  WHERE o.id=p_tenant AND account_direct_institution_valid_176(p_tenant)
    AND NOT EXISTS(SELECT 1 FROM account_institution_links l WHERE l.tenant_id=p_tenant AND l.status='APPROVED')
 LIMIT 1
$$;

CREATE OR REPLACE FUNCTION account_institution_link_guard_176() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE o record;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_IMMUTABLE' USING ERRCODE='23514';END IF;
 IF TG_OP='INSERT' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('account-institution:'||NEW.tenant_id::text,176));
  IF NOT account_declaration_owner_174(NEW.tenant_id,NEW.requested_by) THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_OWNER_REQUIRED';END IF;
  IF NEW.status<>'PENDING_REVIEW' OR NEW.reviewed_by_platform IS NOT NULL OR NEW.reviewed_at IS NOT NULL OR NEW.ended_by IS NOT NULL
   OR NEW.ended_by_platform IS NOT NULL OR NEW.ended_at IS NOT NULL OR NEW.version<>1 THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_TRANSITION_INVALID';END IF;
  IF NOT NEW.owner_confirmed OR NEW.terms_version<>'INSTITUTION-176-1' THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_INCOMPLETE';END IF;
  IF NOT is_valid_dominican_rnc_064(NEW.tax_id) THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_TAX_ID_INVALID';END IF;
  SELECT tax_id,entity_type INTO o FROM organizations WHERE id=NEW.tenant_id;
  IF account_direct_institution_valid_176(NEW.tenant_id) AND regexp_replace(coalesce(o.tax_id,''),'[^0-9]','','g')=NEW.tax_id
  THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_ALREADY_DIRECT';END IF;
  IF cardinality(NEW.document_ids)<>(SELECT count(DISTINCT d) FROM unnest(NEW.document_ids) d)
   OR cardinality(NEW.document_ids)<>(SELECT count(*) FROM account_enablement_documents d JOIN stored_files f
        ON f.tenant_id=d.tenant_id AND f.id=d.file_id AND f.sha256=d.sha256 WHERE d.tenant_id=NEW.tenant_id AND d.id=ANY(NEW.document_ids))
  THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_DOCUMENT_INVALID';END IF;
  IF NOT EXISTS(SELECT 1 FROM account_enablement_documents WHERE tenant_id=NEW.tenant_id AND id=ANY(NEW.document_ids) AND kind='REPRESENTATION')
  THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_REPRESENTATION_EVIDENCE_REQUIRED';END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',d.id,'fileId',d.file_id,'sha256',d.sha256,'kind',d.kind,'reference',d.reference) ORDER BY d.id),'[]')
   INTO NEW.document_snapshot FROM account_enablement_documents d WHERE d.tenant_id=NEW.tenant_id AND d.id=ANY(NEW.document_ids);
  SELECT name INTO NEW.requested_by_name FROM users WHERE id=NEW.requested_by;
  NEW.terms_text:='Declaro, como propietario de esta empresa en AlgoCrédito, que represento legalmente a la institución indicada con las facultades descritas en los documentos aportados, que son auténticos y vigentes. Me comprometo a informar cualquier cambio. Esta vinculación no habilita por sí sola ningún tipo de cuenta ni constituye una licencia gubernamental o una verificación oficial de AlgoCrédito.';
  NEW.requested_at:=now();RETURN NEW;
 END IF;
 -- UPDATE: la identidad y la evidencia no cambian; solo transiciones de estado.
 IF NEW.tenant_id<>OLD.tenant_id OR NEW.id<>OLD.id OR NEW.legal_name<>OLD.legal_name OR NEW.tax_id<>OLD.tax_id
  OR NEW.representative_role<>OLD.representative_role OR NEW.document_ids<>OLD.document_ids OR NEW.document_snapshot<>OLD.document_snapshot
  OR NEW.terms_version<>OLD.terms_version OR NEW.terms_text<>OLD.terms_text OR NEW.owner_confirmed<>OLD.owner_confirmed
  OR NEW.requested_by<>OLD.requested_by OR NEW.requested_by_name<>OLD.requested_by_name OR NEW.requested_at<>OLD.requested_at
  OR NEW.idempotency_key<>OLD.idempotency_key OR NEW.fingerprint<>OLD.fingerprint
 THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_IMMUTABLE' USING ERRCODE='23514';END IF;
 IF NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_STALE';END IF;
 IF OLD.status='PENDING_REVIEW' AND NEW.status IN ('APPROVED','REJECTED') THEN
  -- Revisión independiente: la plataforma, nunca un miembro de la empresa ni quien solicitó.
  IF NEW.reviewed_by_platform IS NULL OR NEW.reviewed_by_platform=NEW.requested_by
   OR EXISTS(SELECT 1 FROM memberships m WHERE m.tenant_id=NEW.tenant_id AND m.user_id=NEW.reviewed_by_platform)
  THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_SELF_REVIEW';END IF;
  IF length(btrim(coalesce(NEW.review_reason,'')))<3 OR NEW.ended_by IS NOT NULL OR NEW.ended_by_platform IS NOT NULL
  THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_TRANSITION_INVALID';END IF;
  NEW.reviewed_at:=now();
 ELSIF OLD.status='PENDING_REVIEW' AND NEW.status='WITHDRAWN' OR OLD.status='APPROVED' AND NEW.status='REVOKED' THEN
  IF NEW.reviewed_by_platform IS DISTINCT FROM OLD.reviewed_by_platform OR NEW.review_reason IS DISTINCT FROM OLD.review_reason
   OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at OR length(btrim(coalesce(NEW.end_reason,'')))<3
   OR (NEW.ended_by IS NULL)=(NEW.ended_by_platform IS NULL)
   OR (NEW.status='WITHDRAWN' AND NEW.ended_by IS NULL)
  THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_TRANSITION_INVALID';END IF;
  IF NEW.ended_by IS NOT NULL AND NOT account_declaration_owner_174(NEW.tenant_id,NEW.ended_by) THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_OWNER_REQUIRED';END IF;
  IF NEW.ended_by_platform IS NOT NULL AND EXISTS(SELECT 1 FROM memberships m WHERE m.tenant_id=NEW.tenant_id AND m.user_id=NEW.ended_by_platform)
  THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_SELF_REVIEW';END IF;
  NEW.ended_at:=now();
 ELSE RAISE EXCEPTION 'ACCOUNT_INSTITUTION_LINK_TRANSITION_INVALID';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS institution_link_guard_176 ON account_institution_links;
CREATE TRIGGER institution_link_guard_176 BEFORE INSERT OR UPDATE OR DELETE ON account_institution_links
 FOR EACH ROW EXECUTE FUNCTION account_institution_link_guard_176();
-- Historia de solo añadir escrita por la base en cada versión.
CREATE OR REPLACE FUNCTION account_institution_link_history_176() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 INSERT INTO account_institution_link_events(tenant_id,link_id,version,status,actor_kind,actor_id,reason)
 VALUES(NEW.tenant_id,NEW.id,NEW.version,NEW.status,
  CASE WHEN TG_OP='INSERT' OR NEW.ended_by IS NOT NULL AND NEW.status IN ('WITHDRAWN','REVOKED') THEN 'OWNER' ELSE 'PLATFORM' END,
  CASE WHEN TG_OP='INSERT' THEN NEW.requested_by WHEN NEW.status IN ('WITHDRAWN','REVOKED') THEN coalesce(NEW.ended_by,NEW.ended_by_platform)
       ELSE NEW.reviewed_by_platform END,
  CASE WHEN TG_OP='INSERT' THEN NULL WHEN NEW.status IN ('WITHDRAWN','REVOKED') THEN NEW.end_reason ELSE NEW.review_reason END);
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS institution_link_history_176 ON account_institution_links;
CREATE TRIGGER institution_link_history_176 AFTER INSERT OR UPDATE ON account_institution_links
 FOR EACH ROW EXECUTE FUNCTION account_institution_link_history_176();
DROP TRIGGER IF EXISTS immutable_176 ON account_institution_link_events;
CREATE TRIGGER immutable_176 BEFORE UPDATE OR DELETE ON account_institution_link_events
 FOR EACH ROW EXECUTE FUNCTION account_enablement_immutable_174();

-- Guarda de declaraciones: misma regla de 174, salvo la identidad, que ahora es la de la
-- institución efectiva (vinculada aprobada o la propia empresa apta).
CREATE OR REPLACE FUNCTION account_declaration_guard_174() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE o record; e record; n integer; s_source varchar; s_name text; s_tax text; s_link uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('account-enablement:'||NEW.tenant_id::text||':'||NEW.product_type,174));
 IF NOT account_declaration_owner_174(NEW.tenant_id,NEW.actor_id) THEN RAISE EXCEPTION 'ACCOUNT_DECLARATION_OWNER_REQUIRED';END IF;
 IF NEW.product_type<>'SAVINGS_DEMAND' OR NOT EXISTS(SELECT 1 FROM account_product_types WHERE code=NEW.product_type AND is_available) THEN RAISE EXCEPTION 'ACCOUNT_PRODUCT_TYPE_UNAVAILABLE';END IF;
 SELECT (now() AT TIME ZONE timezone)::date AS today INTO o FROM organizations WHERE id=NEW.tenant_id;
 SELECT source,legal_name,tax_id,link_id INTO s_source,s_name,s_tax,s_link FROM account_effective_institution_176(NEW.tenant_id);
 -- Suspender siempre es posible: si la institución de la declaración vigente ya no es la efectiva
 -- (vinculación revocada o cambiada), la suspensión se registra a nombre de esa institución.
 IF NEW.action='SUSPENDED' THEN
  SELECT d.institution_source,d.legal_name,d.tax_id,d.institution_link_id INTO e FROM account_type_declarations d
   WHERE d.tenant_id=NEW.tenant_id AND d.product_type=NEW.product_type AND d.action<>'DRAFT' ORDER BY d.version DESC LIMIT 1;
  IF e.institution_source IS NOT NULL AND (s_source IS NULL OR s_tax<>e.tax_id OR s_link IS DISTINCT FROM e.institution_link_id) THEN
   s_source:=e.institution_source;s_name:=e.legal_name;s_tax:=e.tax_id;s_link:=e.institution_link_id;
  END IF;
 END IF;
 IF s_source IS NULL THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_IDENTITY_REQUIRED';END IF;
 IF NEW.legal_name<>s_name OR NEW.tax_id<>s_tax THEN RAISE EXCEPTION 'ACCOUNT_INSTITUTION_IDENTITY_CHANGED';END IF;
 NEW.institution_source:=s_source;NEW.institution_link_id:=s_link;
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

-- Una declaración solo autoriza mientras su institución siga siendo la efectiva: revocar o
-- cambiar la institución detiene nuevas operaciones (la devolución legítima de 174 no cambia).
CREATE OR REPLACE FUNCTION account_declaration_institution_current_176(p_tenant uuid,p_tax_id text,p_link uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce((SELECT e.tax_id=p_tax_id AND e.link_id IS NOT DISTINCT FROM p_link FROM account_effective_institution_176(p_tenant) e),false)
$$;
CREATE OR REPLACE FUNCTION account_class_authorized_161(p_tenant uuid,p_class varchar) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN account_platform_prohibited_174(p_tenant,p_class) THEN false
 WHEN EXISTS(SELECT 1 FROM account_current_declaration_174(p_tenant,p_class)) THEN coalesce((SELECT d.action='ENABLED' AND d.accepted AND d.valid_from<=(now() AT TIME ZONE o.timezone)::date AND (d.valid_until IS NULL OR d.valid_until>=(now() AT TIME ZONE o.timezone)::date)
   AND account_declaration_institution_current_176(p_tenant,d.tax_id,d.institution_link_id)
   FROM account_current_declaration_174(p_tenant,p_class) d JOIN organizations o ON o.id=d.tenant_id),false)
 ELSE account_signed_class_authorized_174(p_tenant,p_class) END
$$;

CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_176() RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t text;
BEGIN
 PERFORM customer_accounts_schema_contract_174();
 FOREACH t IN ARRAY ARRAY['account_institution_links','account_institution_link_events'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity)
   OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='tenant_isolation' AND qual LIKE '%SELECT%')
  THEN RAISE EXCEPTION 'Missing FORCE RLS institution table: %',t; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE proname LIKE '%\_176' AND prosecdef) THEN RAISE EXCEPTION '176 functions must be invoker'; END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('institution_link_guard_176','institution_link_history_176','immutable_176') AND tgenabled='O')<>3
 THEN RAISE EXCEPTION 'Missing 176 institution guards'; END IF;
 IF position('account_effective_institution_176' IN pg_get_functiondef('account_declaration_guard_174()'::regprocedure))=0
  OR position('account_declaration_institution_current_176' IN pg_get_functiondef('account_class_authorized_161(uuid,character varying)'::regprocedure))=0
 THEN RAISE EXCEPTION 'Missing 176 effective institution contracts'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='account_institution_links_live_176')
 THEN RAISE EXCEPTION 'Missing single live institution index'; END IF;
END $$;

INSERT INTO schema_migrations(version,name) VALUES(176,'account_operating_institution') ON CONFLICT(version) DO NOTHING;
END $upgrade$;
COMMIT;
