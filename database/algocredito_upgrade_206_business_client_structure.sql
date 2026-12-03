\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 206) AS apply_206 \gset
\if :apply_206

-- K2: estructura societaria, representación y beneficiarios finales de un cliente empresa.
-- Todo es aditivo y societario: no toca saldos, cálculos ni asientos, y no levanta el bloqueo
-- financiero de 201. Las reglas que no fija la norma (facultades exigidas por acto, cargos,
-- documentos) quedan como declaración de la empresa; no se inventan.

-- Normalización de documentos: la misma de clients (022).
CREATE FUNCTION public.client_document_normalized_206(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT NULLIF(upper(regexp_replace(btrim(coalesce(p_value, '')), '[^A-Za-z0-9]', '', 'g')), '')
$$;

-- Persona física relacionada que no es cliente (Reglamento 408-17 art. 39): documento y país,
-- identificación tributaria de su residencia fiscal, nacionalidad y domicilio. Una por documento en
-- la empresa usuaria, reutilizable entre expedientes; si ya es cliente, se enlaza al cliente.
CREATE TABLE public.client_related_persons (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  full_name varchar(200) NOT NULL,
  document_type varchar(12) NOT NULL,
  document_number varchar(40) NOT NULL,
  document_country char(2) NOT NULL,
  normalized_document varchar(80) NOT NULL,
  tax_id varchar(40),
  tax_residence_country char(2),
  nationality char(2),
  address varchar(500),
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by uuid,
  updated_at timestamptz,
  CONSTRAINT client_related_persons_pkey PRIMARY KEY (id),
  CONSTRAINT client_related_persons_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT client_related_persons_document_key UNIQUE (tenant_id, document_type, document_country, normalized_document),
  CONSTRAINT client_related_persons_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT client_related_persons_creator_fk FOREIGN KEY (tenant_id, created_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_related_persons_updater_fk FOREIGN KEY (tenant_id, updated_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_related_persons_type_check CHECK (document_type IN ('CEDULA','PASSPORT','FOREIGN_ID')),
  CONSTRAINT client_related_persons_country_check CHECK (document_country ~ '^[A-Z]{2}$'
    AND (tax_residence_country IS NULL OR tax_residence_country ~ '^[A-Z]{2}$')
    AND (nationality IS NULL OR nationality ~ '^[A-Z]{2}$')),
  CONSTRAINT client_related_persons_cedula_check CHECK (document_type <> 'CEDULA'
    OR (document_country = 'DO' AND normalized_document ~ '^[0-9]{11}$')),
  CONSTRAINT client_related_persons_text_check CHECK (length(btrim(full_name)) >= 3 AND length(normalized_document) >= 4),
  CONSTRAINT client_related_persons_version_check CHECK (version >= 1)
);

-- Entidad intermedia de una cadena de titularidad que no es cliente (art. 39): razón social,
-- identificación tributaria y país, domicilio.
CREATE TABLE public.client_related_entities (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  legal_name varchar(200) NOT NULL,
  tax_id varchar(40) NOT NULL,
  tax_country char(2) NOT NULL,
  normalized_tax_id varchar(80) NOT NULL,
  address varchar(500),
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by uuid,
  updated_at timestamptz,
  CONSTRAINT client_related_entities_pkey PRIMARY KEY (id),
  CONSTRAINT client_related_entities_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT client_related_entities_tax_key UNIQUE (tenant_id, tax_country, normalized_tax_id),
  CONSTRAINT client_related_entities_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT client_related_entities_creator_fk FOREIGN KEY (tenant_id, created_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_related_entities_updater_fk FOREIGN KEY (tenant_id, updated_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_related_entities_country_check CHECK (tax_country ~ '^[A-Z]{2}$'),
  CONSTRAINT client_related_entities_rnc_check CHECK (tax_country <> 'DO' OR public.is_valid_dominican_rnc_064(normalized_tax_id)),
  CONSTRAINT client_related_entities_text_check CHECK (length(btrim(legal_name)) >= 2 AND length(normalized_tax_id) >= 4),
  CONSTRAINT client_related_entities_version_check CHECK (version >= 1)
);

-- Una persona o entidad relacionada nunca duplica a un cliente: si el documento ya es de un
-- cliente, se relaciona el cliente. El documento no se corrige editando: se registra otra.
CREATE FUNCTION public.client_related_parties_guard_206()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN
    RAISE EXCEPTION 'CLIENT_RELATED_PARTY_IMMUTABLE';
  END IF;
  IF TG_TABLE_NAME = 'client_related_persons' THEN
    NEW.normalized_document := public.client_document_normalized_206(NEW.document_number);
    IF NEW.normalized_document IS NULL THEN RAISE EXCEPTION 'CLIENT_RELATED_PARTY_INVALID_DOCUMENT'; END IF;
    IF TG_OP = 'UPDATE' AND (NEW.id, NEW.tenant_id, NEW.document_type, NEW.document_country, NEW.normalized_document,
         NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.document_type,
         OLD.document_country, OLD.normalized_document, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'CLIENT_RELATED_PARTY_IMMUTABLE';
    END IF;
    IF NEW.document_type IN ('CEDULA','PASSPORT') AND EXISTS (
         SELECT 1 FROM public.clients c WHERE c.tenant_id = NEW.tenant_id AND c.document_type = NEW.document_type
            AND c.normalized_document_number = NEW.normalized_document
            AND (NEW.document_type = 'CEDULA' OR c.issuing_country IS NOT DISTINCT FROM NEW.document_country)) THEN
      RAISE EXCEPTION 'CLIENT_RELATED_PARTY_IS_CLIENT';
    END IF;
  ELSE
    NEW.normalized_tax_id := public.client_document_normalized_206(NEW.tax_id);
    IF NEW.normalized_tax_id IS NULL THEN RAISE EXCEPTION 'CLIENT_RELATED_PARTY_INVALID_DOCUMENT'; END IF;
    IF TG_OP = 'UPDATE' AND (NEW.id, NEW.tenant_id, NEW.tax_country, NEW.normalized_tax_id, NEW.created_by,
         NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.tax_country, OLD.normalized_tax_id,
         OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'CLIENT_RELATED_PARTY_IMMUTABLE';
    END IF;
    IF NEW.tax_country = 'DO' AND EXISTS (
         SELECT 1 FROM public.clients c WHERE c.tenant_id = NEW.tenant_id AND c.document_type = 'RNC'
            AND c.normalized_document_number = NEW.normalized_tax_id) THEN
      RAISE EXCEPTION 'CLIENT_RELATED_PARTY_IS_CLIENT';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.version <> OLD.version + 1 OR NEW.updated_by IS NULL OR NEW.updated_at IS NULL) THEN
    RAISE EXCEPTION 'CLIENT_RELATED_PARTY_STALE';
  END IF;
  RETURN NEW;
END $$;

-- Relación de la empresa (o de una entidad de su cadena) con una persona o entidad. La cadena
-- pertenece al expediente de la empresa: los socios de una entidad intermedia se declaran en él.
CREATE TABLE public.client_company_relationships (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  company_client_id uuid NOT NULL,
  holder_entity_id uuid,
  relationship_type varchar(30) NOT NULL,
  counterpart_client_id uuid,
  counterpart_person_id uuid,
  counterpart_entity_id uuid,
  ownership_percent numeric(9,6),
  control_basis varchar(1000),
  position_title varchar(160),
  management_rank smallint,
  valid_from date,
  valid_until date,
  evidence_document_id uuid,
  notes varchar(1000),
  status varchar(10) NOT NULL DEFAULT 'ACTIVE',
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key uuid NOT NULL,
  ended_by uuid,
  ended_at timestamptz,
  end_reason varchar(1000),
  CONSTRAINT client_company_relationships_pkey PRIMARY KEY (id),
  CONSTRAINT client_company_relationships_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT client_company_relationships_idempotency_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT client_company_relationships_company_fk FOREIGN KEY (tenant_id, company_client_id) REFERENCES public.clients(tenant_id, id),
  CONSTRAINT client_company_relationships_holder_fk FOREIGN KEY (tenant_id, holder_entity_id) REFERENCES public.client_related_entities(tenant_id, id),
  CONSTRAINT client_company_relationships_client_fk FOREIGN KEY (tenant_id, counterpart_client_id) REFERENCES public.clients(tenant_id, id),
  CONSTRAINT client_company_relationships_person_fk FOREIGN KEY (tenant_id, counterpart_person_id) REFERENCES public.client_related_persons(tenant_id, id),
  CONSTRAINT client_company_relationships_entity_fk FOREIGN KEY (tenant_id, counterpart_entity_id) REFERENCES public.client_related_entities(tenant_id, id),
  CONSTRAINT client_company_relationships_evidence_fk FOREIGN KEY (tenant_id, evidence_document_id) REFERENCES public.client_company_documents(tenant_id, id),
  CONSTRAINT client_company_relationships_creator_fk FOREIGN KEY (tenant_id, created_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_company_relationships_ender_fk FOREIGN KEY (tenant_id, ended_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_company_relationships_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT client_company_relationships_type_check CHECK (relationship_type IN ('LEGAL_REPRESENTATIVE',
    'ATTORNEY_IN_FACT','SHAREHOLDER','PARTNER','DIRECTOR','SENIOR_MANAGER','CONTROLLER_OTHER_MEANS')),
  CONSTRAINT client_company_relationships_counterpart_check CHECK (
    num_nonnulls(counterpart_client_id, counterpart_person_id, counterpart_entity_id) = 1
    AND counterpart_client_id IS DISTINCT FROM company_client_id
    AND (holder_entity_id IS NULL OR counterpart_entity_id IS DISTINCT FROM holder_entity_id)),
  -- La participación solo existe en accionistas y socios, entre 0 (excluido) y 100.
  CONSTRAINT client_company_relationships_ownership_check CHECK (
    (relationship_type IN ('SHAREHOLDER','PARTNER') AND ownership_percent > 0 AND ownership_percent <= 100)
    OR (relationship_type NOT IN ('SHAREHOLDER','PARTNER') AND ownership_percent IS NULL)),
  -- En la cadena solo se declara propiedad; el control y la gerencia son de la empresa cliente.
  CONSTRAINT client_company_relationships_chain_check CHECK (
    holder_entity_id IS NULL OR relationship_type IN ('SHAREHOLDER','PARTNER')),
  -- Representación, gerencia y control por otros medios son de personas naturales.
  CONSTRAINT client_company_relationships_natural_check CHECK (
    relationship_type IN ('SHAREHOLDER','PARTNER') OR counterpart_entity_id IS NULL),
  CONSTRAINT client_company_relationships_control_check CHECK (
    relationship_type <> 'CONTROLLER_OTHER_MEANS' OR length(btrim(coalesce(control_basis, ''))) >= 10),
  CONSTRAINT client_company_relationships_rank_check CHECK (management_rank IS NULL
    OR (management_rank BETWEEN 1 AND 99 AND relationship_type IN ('DIRECTOR','SENIOR_MANAGER'))),
  CONSTRAINT client_company_relationships_validity_check CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until >= valid_from),
  CONSTRAINT client_company_relationships_status_check CHECK (
    (status = 'ACTIVE' AND ended_by IS NULL AND ended_at IS NULL AND end_reason IS NULL)
    OR (status = 'ENDED' AND ended_by IS NOT NULL AND ended_at IS NOT NULL AND length(btrim(end_reason)) >= 3))
);
-- La misma relación vigente no se declara dos veces.
CREATE UNIQUE INDEX client_company_relationships_active_206 ON public.client_company_relationships (tenant_id,
  company_client_id, coalesce(holder_entity_id, '00000000-0000-0000-0000-000000000000'::uuid), relationship_type,
  coalesce(counterpart_client_id, counterpart_person_id, counterpart_entity_id)) WHERE status = 'ACTIVE';
CREATE INDEX client_company_relationships_company_206 ON public.client_company_relationships (tenant_id, company_client_id, status);
CREATE INDEX client_company_relationships_person_206 ON public.client_company_relationships (tenant_id, counterpart_person_id) WHERE counterpart_person_id IS NOT NULL;
CREATE INDEX client_company_relationships_entity_206 ON public.client_company_relationships (tenant_id, counterpart_entity_id) WHERE counterpart_entity_id IS NOT NULL;
CREATE INDEX client_company_relationships_client_206 ON public.client_company_relationships (tenant_id, counterpart_client_id) WHERE counterpart_client_id IS NOT NULL;

CREATE FUNCTION public.client_company_relationships_guard_206()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ACTIVE' THEN RAISE EXCEPTION 'CLIENT_COMPANY_RELATIONSHIP_IMMUTABLE'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.company_client_id
                     AND c.party_type = 'COMPANY') THEN
      RAISE EXCEPTION 'CLIENT_COMPANY_PROFILE_REQUIRES_COMPANY';
    END IF;
    -- Los socios de una entidad se declaran solo si esa entidad ya está en la estructura vigente.
    IF NEW.holder_entity_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.client_company_relationships r WHERE r.tenant_id = NEW.tenant_id
            AND r.company_client_id = NEW.company_client_id AND r.counterpart_entity_id = NEW.holder_entity_id
            AND r.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'CLIENT_COMPANY_RELATIONSHIP_HOLDER_NOT_IN_STRUCTURE';
    END IF;
    IF NEW.counterpart_client_id IS NOT NULL AND NEW.relationship_type NOT IN ('SHAREHOLDER','PARTNER')
       AND NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = NEW.tenant_id
                        AND c.id = NEW.counterpart_client_id AND c.party_type = 'PERSON') THEN
      RAISE EXCEPTION 'CLIENT_COMPANY_RELATIONSHIP_REQUIRES_PERSON';
    END IF;
    IF NEW.evidence_document_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.client_company_documents d WHERE d.tenant_id = NEW.tenant_id
            AND d.id = NEW.evidence_document_id AND d.client_id = NEW.company_client_id) THEN
      RAISE EXCEPTION 'CLIENT_COMPANY_EVIDENCE_NOT_IN_FILE';
    END IF;
    RETURN NEW;
  END IF;
  -- Una relación vigente solo termina; corregirla es terminarla y declarar otra.
  IF TG_OP <> 'UPDATE' OR OLD.status <> 'ACTIVE' OR NEW.status <> 'ENDED'
     OR (to_jsonb(NEW) - ARRAY['status','ended_by','ended_at','end_reason'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','ended_by','ended_at','end_reason']) THEN
    RAISE EXCEPTION 'CLIENT_COMPANY_RELATIONSHIP_IMMUTABLE';
  END IF;
  RETURN NEW;
END $$;

-- Poder de representación: lo prepara una persona y lo aprueba otra; respaldado por un documento
-- del expediente. Los actos son operaciones del sistema; qué acto exige qué poder lo decide la
-- institución en K4/K5, no aquí.
CREATE TABLE public.client_representation_powers (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  company_client_id uuid NOT NULL,
  relationship_id uuid NOT NULL,
  acts text[] NOT NULL,
  limits varchar(1000),
  signature_mode varchar(10) NOT NULL,
  required_signatures smallint NOT NULL DEFAULT 1,
  valid_from date NOT NULL,
  valid_until date,
  document_id uuid NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING_REVIEW',
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key uuid NOT NULL,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_notes varchar(1000),
  revoked_by uuid,
  revoked_at timestamptz,
  revoke_reason varchar(1000),
  CONSTRAINT client_representation_powers_pkey PRIMARY KEY (id),
  CONSTRAINT client_representation_powers_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT client_representation_powers_idempotency_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT client_representation_powers_company_fk FOREIGN KEY (tenant_id, company_client_id) REFERENCES public.clients(tenant_id, id),
  CONSTRAINT client_representation_powers_relationship_fk FOREIGN KEY (tenant_id, relationship_id) REFERENCES public.client_company_relationships(tenant_id, id),
  CONSTRAINT client_representation_powers_document_fk FOREIGN KEY (tenant_id, document_id) REFERENCES public.client_company_documents(tenant_id, id),
  CONSTRAINT client_representation_powers_preparer_fk FOREIGN KEY (tenant_id, prepared_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_representation_powers_reviewer_fk FOREIGN KEY (tenant_id, reviewed_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_representation_powers_revoker_fk FOREIGN KEY (tenant_id, revoked_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_representation_powers_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT client_representation_powers_acts_check CHECK (cardinality(acts) BETWEEN 1 AND 7
    AND acts <@ ARRAY['LOAN_REQUEST','CONTRACT_SIGN','ACCOUNT_OPEN','ACCOUNT_WITHDRAW','ACCOUNT_TRANSFER',
                      'AUTODEBIT_AUTHORIZE','GUARANTEE_GRANT']::text[]),
  CONSTRAINT client_representation_powers_signature_check CHECK (
    (signature_mode = 'INDIVIDUAL' AND required_signatures = 1)
    OR (signature_mode = 'JOINT' AND required_signatures BETWEEN 2 AND 20)),
  CONSTRAINT client_representation_powers_validity_check CHECK (valid_until IS NULL OR valid_until >= valid_from),
  CONSTRAINT client_representation_powers_status_check CHECK (status IN ('PENDING_REVIEW','APPROVED','REJECTED','REVOKED')),
  -- Quien prepara un poder nunca lo decide, tampoco el propietario.
  CONSTRAINT client_representation_powers_review_check CHECK (
    (status = 'PENDING_REVIEW' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (status IN ('APPROVED','REJECTED') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND reviewed_by <> prepared_by)
    OR (status = 'REVOKED' AND (reviewed_by IS NULL OR reviewed_by <> prepared_by))),
  CONSTRAINT client_representation_powers_rejection_check CHECK (
    status <> 'REJECTED' OR length(btrim(coalesce(review_notes, ''))) >= 3),
  CONSTRAINT client_representation_powers_revocation_check CHECK (
    (status = 'REVOKED') = (revoked_by IS NOT NULL AND revoked_at IS NOT NULL AND length(btrim(coalesce(revoke_reason, ''))) >= 3))
);
CREATE INDEX client_representation_powers_company_206 ON public.client_representation_powers (tenant_id, company_client_id, status);

CREATE FUNCTION public.client_representation_powers_guard_206()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING_REVIEW' THEN RAISE EXCEPTION 'CLIENT_REPRESENTATION_POWER_IMMUTABLE'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.client_company_relationships r WHERE r.tenant_id = NEW.tenant_id
                     AND r.id = NEW.relationship_id AND r.company_client_id = NEW.company_client_id
                     AND r.holder_entity_id IS NULL AND r.status = 'ACTIVE'
                     AND r.relationship_type IN ('LEGAL_REPRESENTATIVE','ATTORNEY_IN_FACT')) THEN
      RAISE EXCEPTION 'CLIENT_REPRESENTATION_POWER_REQUIRES_REPRESENTATIVE';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.client_company_documents d WHERE d.tenant_id = NEW.tenant_id
                     AND d.id = NEW.document_id AND d.client_id = NEW.company_client_id) THEN
      RAISE EXCEPTION 'CLIENT_COMPANY_EVIDENCE_NOT_IN_FILE';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'UPDATE'
     OR (to_jsonb(NEW) - ARRAY['status','reviewed_by','reviewed_at','review_notes','revoked_by','revoked_at','revoke_reason'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','reviewed_by','reviewed_at','review_notes','revoked_by','revoked_at','revoke_reason'])
     OR NOT ((OLD.status = 'PENDING_REVIEW' AND NEW.status IN ('APPROVED','REJECTED') AND NEW.revoked_by IS NULL)
          OR (OLD.status IN ('PENDING_REVIEW','APPROVED') AND NEW.status = 'REVOKED'
              AND (NEW.reviewed_by, NEW.reviewed_at, NEW.review_notes) IS NOT DISTINCT FROM
                  (OLD.reviewed_by, OLD.reviewed_at, OLD.review_notes))) THEN
    RAISE EXCEPTION 'CLIENT_REPRESENTATION_POWER_IMMUTABLE';
  END IF;
  RETURN NEW;
END $$;

-- Determinación de beneficiarios finales: el backend la calcula con la regla del Reglamento
-- 408-17 (arts. 4 y 38) sobre la estructura vigente, una persona la prepara y otra la aprueba.
-- Guarda la estructura usada y su huella para saber si quedó desactualizada.
CREATE TABLE public.client_beneficial_owner_determinations (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  company_client_id uuid NOT NULL,
  version integer NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING_REVIEW',
  rule_code varchar(40) NOT NULL,
  threshold_percent numeric(5,2) NOT NULL,
  method varchar(20) NOT NULL,
  owners jsonb NOT NULL,
  issues jsonb NOT NULL,
  blocking boolean NOT NULL,
  structure_snapshot jsonb NOT NULL,
  structure_fingerprint char(64) NOT NULL,
  justification varchar(2000) NOT NULL,
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key uuid NOT NULL,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_notes varchar(1000),
  CONSTRAINT client_bo_determinations_pkey PRIMARY KEY (id),
  CONSTRAINT client_bo_determinations_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT client_bo_determinations_version_key UNIQUE (tenant_id, company_client_id, version),
  CONSTRAINT client_bo_determinations_idempotency_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT client_bo_determinations_company_fk FOREIGN KEY (tenant_id, company_client_id) REFERENCES public.clients(tenant_id, id),
  CONSTRAINT client_bo_determinations_preparer_fk FOREIGN KEY (tenant_id, prepared_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_bo_determinations_reviewer_fk FOREIGN KEY (tenant_id, reviewed_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_bo_determinations_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT client_bo_determinations_version_check CHECK (version >= 1),
  CONSTRAINT client_bo_determinations_status_check CHECK (status IN ('PENDING_REVIEW','APPROVED','REJECTED','SUPERSEDED')),
  CONSTRAINT client_bo_determinations_method_check CHECK (method IN ('OWNERSHIP','CONTROL','SENIOR_MANAGEMENT','UNDETERMINED')),
  CONSTRAINT client_bo_determinations_shape_check CHECK (jsonb_typeof(owners) = 'array' AND jsonb_typeof(issues) = 'array'
    AND jsonb_typeof(structure_snapshot) = 'object' AND structure_fingerprint ~ '^[0-9a-f]{64}$'
    AND threshold_percent > 0 AND threshold_percent <= 100),
  CONSTRAINT client_bo_determinations_justification_check CHECK (length(btrim(justification)) >= 10),
  -- Con bloqueos (ciclo, cadena incompleta, más de 100 %) no hay aprobación: se corrige la estructura.
  CONSTRAINT client_bo_determinations_blocking_check CHECK (status <> 'APPROVED' OR (NOT blocking AND method <> 'UNDETERMINED')),
  CONSTRAINT client_bo_determinations_review_check CHECK (
    (status = 'PENDING_REVIEW' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (status = 'SUPERSEDED')
    OR (status IN ('APPROVED','REJECTED') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL
        AND reviewed_by <> prepared_by)),
  CONSTRAINT client_bo_determinations_rejection_check CHECK (
    status <> 'REJECTED' OR length(btrim(coalesce(review_notes, ''))) >= 3)
);
CREATE UNIQUE INDEX client_bo_determinations_one_pending_206
  ON public.client_beneficial_owner_determinations (tenant_id, company_client_id) WHERE status = 'PENDING_REVIEW';

CREATE FUNCTION public.client_bo_determinations_guard_206()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING_REVIEW' THEN RAISE EXCEPTION 'CLIENT_BENEFICIAL_OWNERS_IMMUTABLE'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.company_client_id
                     AND c.party_type = 'COMPANY') THEN
      RAISE EXCEPTION 'CLIENT_COMPANY_PROFILE_REQUIRES_COMPANY';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'UPDATE'
     OR (to_jsonb(NEW) - ARRAY['status','reviewed_by','reviewed_at','review_notes'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','reviewed_by','reviewed_at','review_notes'])
     OR NOT ((OLD.status = 'PENDING_REVIEW' AND NEW.status IN ('APPROVED','REJECTED'))
          OR (OLD.status = 'APPROVED' AND NEW.status = 'SUPERSEDED'
              AND (NEW.reviewed_by, NEW.reviewed_at, NEW.review_notes) IS NOT DISTINCT FROM
                  (OLD.reviewed_by, OLD.reviewed_at, OLD.review_notes))) THEN
    RAISE EXCEPTION 'CLIENT_BENEFICIAL_OWNERS_IMMUTABLE';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER client_related_persons_guard_206 BEFORE INSERT OR UPDATE OR DELETE ON public.client_related_persons
  FOR EACH ROW EXECUTE FUNCTION public.client_related_parties_guard_206();
CREATE TRIGGER client_related_entities_guard_206 BEFORE INSERT OR UPDATE OR DELETE ON public.client_related_entities
  FOR EACH ROW EXECUTE FUNCTION public.client_related_parties_guard_206();
CREATE TRIGGER client_company_relationships_guard_206 BEFORE INSERT OR UPDATE OR DELETE ON public.client_company_relationships
  FOR EACH ROW EXECUTE FUNCTION public.client_company_relationships_guard_206();
CREATE TRIGGER client_representation_powers_guard_206 BEFORE INSERT OR UPDATE OR DELETE ON public.client_representation_powers
  FOR EACH ROW EXECUTE FUNCTION public.client_representation_powers_guard_206();
CREATE TRIGGER client_bo_determinations_guard_206 BEFORE INSERT OR UPDATE OR DELETE ON public.client_beneficial_owner_determinations
  FOR EACH ROW EXECUTE FUNCTION public.client_bo_determinations_guard_206();

CREATE FUNCTION public.client_structure_no_truncate_206()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'CLIENT_COMPANY_STRUCTURE_IMMUTABLE';
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_related_persons','client_related_entities','client_company_relationships',
                           'client_representation_powers','client_beneficial_owner_determinations'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.client_structure_no_truncate_206()',
      t || '_no_truncate_206', t);
  END LOOP;
END $$;

-- La sucursal se hereda del cliente empresa: lo que no se ve de la empresa no se ve aquí.
CREATE POLICY company_scope_206 ON public.client_company_relationships AS RESTRICTIVE
  USING (EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = client_company_relationships.tenant_id
                   AND c.id = client_company_relationships.company_client_id));
CREATE POLICY company_scope_206 ON public.client_representation_powers AS RESTRICTIVE
  USING (EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = client_representation_powers.tenant_id
                   AND c.id = client_representation_powers.company_client_id));
CREATE POLICY company_scope_206 ON public.client_beneficial_owner_determinations AS RESTRICTIVE
  USING (EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = client_beneficial_owner_determinations.tenant_id
                   AND c.id = client_beneficial_owner_determinations.company_client_id));
-- Las personas y entidades relacionadas son de la empresa usuaria y reutilizables entre expedientes
-- de distintas sucursales, para no duplicar identidades: su RLS es solo de empresa. El backend las
-- expone únicamente a través de un expediente visible y con clients.related.view.

-- Contrapartes vigentes de cada expediente, preparadas para el screening de K3: quién es, de qué
-- tipo y por qué relación. Con los permisos de quien consulta.
CREATE VIEW public.client_company_counterparties_206 WITH (security_invoker = true) AS
SELECT r.tenant_id, r.company_client_id, r.id AS relationship_id, r.relationship_type, r.holder_entity_id,
       CASE WHEN r.counterpart_client_id IS NOT NULL THEN 'CLIENT'
            WHEN r.counterpart_person_id IS NOT NULL THEN 'RELATED_PERSON' ELSE 'RELATED_ENTITY' END AS counterpart_kind,
       coalesce(r.counterpart_client_id, r.counterpart_person_id, r.counterpart_entity_id) AS counterpart_id
  FROM public.client_company_relationships r
 WHERE r.status = 'ACTIVE';

INSERT INTO public.schema_migrations(version, name) VALUES (206, 'business_client_structure');
\endif
COMMIT;
