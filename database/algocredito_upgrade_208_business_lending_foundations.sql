\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 208) AS apply_208 \gset
\if :apply_208

-- K4-A: fundamentos del financiamiento a personas jurídicas. Todo es preparatorio.
-- No se toca loans, loan_products, product_snapshot, contratos emitidos, saldos ni asientos.
-- El bloqueo financiero de 201 (loans_company_guard_201) sigue igual: ningún préstamo a empresa
-- es posible. Las firmas de contratos empresariales quedan modeladas pero rechazadas hasta K4-B.
-- Umbrales, documentos exigidos y facultades por acto los define la institución; aquí no se fijan.

-- 1. Elegibilidad de productos por tipo de cliente. Revisiones de solo adición; sin revisión, el
-- producto es solo para personas naturales, como hasta ahora. No forma parte del producto ni de su
-- instantánea en los préstamos.
CREATE TABLE public.loan_product_party_eligibility (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  product_id uuid NOT NULL,
  revision integer NOT NULL,
  party_types text[] NOT NULL,
  reason varchar(1000) NOT NULL,
  changed_by uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT loan_product_party_eligibility_pkey PRIMARY KEY (id),
  CONSTRAINT loan_product_party_eligibility_revision_key UNIQUE (tenant_id, product_id, revision),
  CONSTRAINT loan_product_party_eligibility_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT loan_product_party_eligibility_product_fk FOREIGN KEY (tenant_id, product_id) REFERENCES public.loan_products(tenant_id, id),
  CONSTRAINT loan_product_party_eligibility_actor_fk FOREIGN KEY (tenant_id, changed_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT loan_product_party_eligibility_types_check CHECK (cardinality(party_types) BETWEEN 1 AND 2
    AND party_types <@ ARRAY['PERSON','COMPANY']::text[]
    AND (cardinality(party_types) = 1 OR party_types[1] <> party_types[2])),
  CONSTRAINT loan_product_party_eligibility_reason_check CHECK (length(btrim(reason)) >= 10),
  CONSTRAINT loan_product_party_eligibility_revision_check CHECK (revision >= 1)
);

-- 2. Análisis financiero de la empresa: versiones de solo adición, como la evaluación 196 de
-- préstamos. Mientras el bloqueo de 201 impida que exista el préstamo, el análisis se ancla al
-- expediente de la empresa; K4-B lo enlazará a la evaluación del préstamo (loan_id).
-- Los indicadores los calcula el backend; content_sha256 es la huella del contenido guardado.
CREATE TABLE public.client_business_financial_analyses (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  version integer NOT NULL,
  currency char(3) NOT NULL,
  periods jsonb NOT NULL,
  cash_flows jsonb NOT NULL,
  debts jsonb NOT NULL,
  proposal jsonb,
  indicators jsonb NOT NULL,
  document_ids uuid[] NOT NULL DEFAULT '{}',
  reason varchar(2000) NOT NULL,
  content_sha256 char(64) NOT NULL,
  loan_id uuid,
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  idempotency_key uuid NOT NULL,
  request_hash char(64) NOT NULL,
  CONSTRAINT client_business_financial_analyses_pkey PRIMARY KEY (id),
  CONSTRAINT client_business_financial_analyses_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT client_business_financial_analyses_version_key UNIQUE (tenant_id, client_id, version),
  CONSTRAINT client_business_financial_analyses_idempotency_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT client_business_financial_analyses_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT client_business_financial_analyses_client_fk FOREIGN KEY (tenant_id, client_id) REFERENCES public.clients(tenant_id, id),
  CONSTRAINT client_business_financial_analyses_loan_fk FOREIGN KEY (tenant_id, loan_id) REFERENCES public.loans(tenant_id, id),
  CONSTRAINT client_business_financial_analyses_preparer_fk FOREIGN KEY (tenant_id, prepared_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_business_financial_analyses_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT client_business_financial_analyses_shape_check CHECK (
    jsonb_typeof(periods) = 'array' AND jsonb_array_length(periods) BETWEEN 1 AND 10
    AND jsonb_typeof(cash_flows) = 'array' AND jsonb_array_length(cash_flows) <= 10
    AND jsonb_typeof(debts) = 'array' AND jsonb_array_length(debts) <= 50
    AND (proposal IS NULL OR jsonb_typeof(proposal) = 'object')
    AND jsonb_typeof(indicators) = 'object'),
  CONSTRAINT client_business_financial_analyses_documents_check CHECK (cardinality(document_ids) <= 20),
  CONSTRAINT client_business_financial_analyses_reason_check CHECK (length(btrim(reason)) BETWEEN 3 AND 2000),
  CONSTRAINT client_business_financial_analyses_hash_check CHECK (content_sha256 ~ '^[0-9a-f]{64}$' AND request_hash ~ '^[0-9a-f]{64}$'),
  -- El préstamo no se puede enlazar mientras sigan los bloqueos de K1–K3.
  CONSTRAINT client_business_financial_analyses_loan_check CHECK (loan_id IS NULL)
);
CREATE INDEX client_business_financial_analyses_client_208 ON public.client_business_financial_analyses (tenant_id, client_id, version DESC);

-- 3. Límites estructurados de un poder: actos, moneda, monto máximo por acto y plazo máximo.
-- Los prepara una persona y los aprueba otra, también el propietario. Una versión aprobada sustituye
-- a la anterior del mismo poder; nada se edita.
CREATE TABLE public.client_representation_power_limits (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  company_client_id uuid NOT NULL,
  power_id uuid NOT NULL,
  version integer NOT NULL,
  acts text[] NOT NULL,
  currency char(3) NOT NULL,
  max_amount numeric(18,2),
  max_term_months integer,
  notes varchar(1000),
  status varchar(16) NOT NULL DEFAULT 'PENDING_REVIEW',
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  idempotency_key uuid NOT NULL,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_notes varchar(1000),
  revoked_by uuid,
  revoked_at timestamptz,
  revoke_reason varchar(1000),
  CONSTRAINT client_representation_power_limits_pkey PRIMARY KEY (id),
  CONSTRAINT client_representation_power_limits_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT client_representation_power_limits_version_key UNIQUE (tenant_id, power_id, version),
  CONSTRAINT client_representation_power_limits_idempotency_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT client_representation_power_limits_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT client_representation_power_limits_company_fk FOREIGN KEY (tenant_id, company_client_id) REFERENCES public.clients(tenant_id, id),
  CONSTRAINT client_representation_power_limits_power_fk FOREIGN KEY (tenant_id, power_id) REFERENCES public.client_representation_powers(tenant_id, id),
  CONSTRAINT client_representation_power_limits_preparer_fk FOREIGN KEY (tenant_id, prepared_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_representation_power_limits_reviewer_fk FOREIGN KEY (tenant_id, reviewed_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_representation_power_limits_revoker_fk FOREIGN KEY (tenant_id, revoked_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_representation_power_limits_acts_check CHECK (cardinality(acts) BETWEEN 1 AND 7
    AND acts <@ ARRAY['LOAN_REQUEST','CONTRACT_SIGN','ACCOUNT_OPEN','ACCOUNT_WITHDRAW','ACCOUNT_TRANSFER',
                      'AUTODEBIT_AUTHORIZE','GUARANTEE_GRANT']::text[]),
  CONSTRAINT client_representation_power_limits_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT client_representation_power_limits_values_check CHECK (
    (max_amount IS NULL OR max_amount > 0) AND (max_term_months IS NULL OR max_term_months BETWEEN 1 AND 600)
    AND (max_amount IS NOT NULL OR max_term_months IS NOT NULL)),
  CONSTRAINT client_representation_power_limits_status_check CHECK (status IN ('PENDING_REVIEW','APPROVED','REJECTED','REVOKED')),
  CONSTRAINT client_representation_power_limits_review_check CHECK (
    (status = 'PENDING_REVIEW' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (status IN ('APPROVED','REJECTED') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND reviewed_by <> prepared_by)
    OR (status = 'REVOKED' AND (reviewed_by IS NULL OR reviewed_by <> prepared_by))),
  CONSTRAINT client_representation_power_limits_rejection_check CHECK (
    status <> 'REJECTED' OR length(btrim(coalesce(review_notes, ''))) >= 3),
  CONSTRAINT client_representation_power_limits_revocation_check CHECK (
    (status = 'REVOKED') = (revoked_by IS NOT NULL AND revoked_at IS NOT NULL AND length(btrim(coalesce(revoke_reason, ''))) >= 3))
);
CREATE INDEX client_representation_power_limits_power_208 ON public.client_representation_power_limits (tenant_id, power_id, version DESC);
CREATE UNIQUE INDEX client_representation_power_limits_pending_208 ON public.client_representation_power_limits (tenant_id, power_id)
  WHERE status = 'PENDING_REVIEW';

-- 4. Firmas de contratos de financiamiento empresarial. Una fila por firma, ligada a la versión
-- exacta del contrato, al poder y a su evidencia. Registrar una firma documenta que se presentó; no
-- acredita su validez jurídica. Hasta K4-B la base rechaza toda firma: no hay contratos de empresa.
CREATE TABLE public.loan_contract_signatures (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  contract_version integer NOT NULL,
  company_client_id uuid NOT NULL,
  power_id uuid NOT NULL,
  relationship_id uuid NOT NULL,
  signer_name varchar(200) NOT NULL,
  signer_document varchar(80) NOT NULL,
  method varchar(30) NOT NULL,
  signed_at timestamptz NOT NULL,
  evidence_file_id uuid NOT NULL,
  evidence_sha256 char(64) NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  idempotency_key uuid NOT NULL,
  CONSTRAINT loan_contract_signatures_pkey PRIMARY KEY (id),
  CONSTRAINT loan_contract_signatures_signer_key UNIQUE (tenant_id, contract_id, contract_version, relationship_id),
  CONSTRAINT loan_contract_signatures_idempotency_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT loan_contract_signatures_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT loan_contract_signatures_contract_fk FOREIGN KEY (tenant_id, contract_id) REFERENCES public.loan_contracts(tenant_id, id),
  CONSTRAINT loan_contract_signatures_company_fk FOREIGN KEY (tenant_id, company_client_id) REFERENCES public.clients(tenant_id, id),
  CONSTRAINT loan_contract_signatures_power_fk FOREIGN KEY (tenant_id, power_id) REFERENCES public.client_representation_powers(tenant_id, id),
  CONSTRAINT loan_contract_signatures_relationship_fk FOREIGN KEY (tenant_id, relationship_id) REFERENCES public.client_company_relationships(tenant_id, id),
  CONSTRAINT loan_contract_signatures_evidence_fk FOREIGN KEY (tenant_id, evidence_file_id) REFERENCES public.stored_files(tenant_id, id),
  CONSTRAINT loan_contract_signatures_recorder_fk FOREIGN KEY (tenant_id, recorded_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT loan_contract_signatures_method_check CHECK (method IN ('HANDWRITTEN','NOTARIZED','ELECTRONIC_CERTIFICATE')),
  CONSTRAINT loan_contract_signatures_version_check CHECK (contract_version >= 1),
  CONSTRAINT loan_contract_signatures_hash_check CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$')
);

-- Guardas
CREATE FUNCTION public.business_lending_guard_208()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  next_version integer;
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'BUSINESS_LENDING_RECORD_IMMUTABLE'; END IF;
  IF TG_TABLE_NAME = 'loan_contract_signatures' THEN
    RAISE EXCEPTION 'BUSINESS_SIGNATURES_NOT_ENABLED';
  END IF;
  IF TG_TABLE_NAME = 'loan_product_party_eligibility' THEN
    IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'BUSINESS_LENDING_RECORD_IMMUTABLE'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('product-eligibility:' || NEW.tenant_id || ':' || NEW.product_id, 208));
    SELECT coalesce(max(revision), 0) + 1 INTO NEW.revision FROM public.loan_product_party_eligibility
     WHERE tenant_id = NEW.tenant_id AND product_id = NEW.product_id;
    NEW.changed_at := statement_timestamp();
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'client_business_financial_analyses' THEN
    IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'BUSINESS_LENDING_RECORD_IMMUTABLE'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.client_id
                     AND c.party_type = 'COMPANY' AND NOT c.is_archived AND NOT c.is_anonymized) THEN
      RAISE EXCEPTION 'CLIENT_COMPANY_PROFILE_REQUIRES_COMPANY';
    END IF;
    IF (SELECT count(*) FROM public.client_company_documents d WHERE d.tenant_id = NEW.tenant_id
          AND d.client_id = NEW.client_id AND d.id = ANY(NEW.document_ids)) <> cardinality(NEW.document_ids) THEN
      RAISE EXCEPTION 'CLIENT_COMPANY_EVIDENCE_NOT_IN_FILE';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('business-analysis:' || NEW.tenant_id || ':' || NEW.client_id, 208));
    SELECT coalesce(max(version), 0) + 1 INTO NEW.version FROM public.client_business_financial_analyses
     WHERE tenant_id = NEW.tenant_id AND client_id = NEW.client_id;
    NEW.prepared_at := statement_timestamp();
    RETURN NEW;
  END IF;
  -- Límites de poderes
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING_REVIEW' THEN RAISE EXCEPTION 'BUSINESS_POWER_LIMIT_IMMUTABLE'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.client_representation_powers w WHERE w.tenant_id = NEW.tenant_id
                     AND w.id = NEW.power_id AND w.company_client_id = NEW.company_client_id
                     AND w.status IN ('PENDING_REVIEW','APPROVED') AND NEW.acts <@ w.acts) THEN
      RAISE EXCEPTION 'BUSINESS_POWER_LIMIT_POWER_INVALID';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('power-limit:' || NEW.tenant_id || ':' || NEW.power_id, 208));
    SELECT coalesce(max(version), 0) + 1 INTO NEW.version FROM public.client_representation_power_limits
     WHERE tenant_id = NEW.tenant_id AND power_id = NEW.power_id;
    NEW.prepared_at := statement_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status','reviewed_by','reviewed_at','review_notes','revoked_by','revoked_at','revoke_reason'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','reviewed_by','reviewed_at','review_notes','revoked_by','revoked_at','revoke_reason'])
     OR NOT ((OLD.status = 'PENDING_REVIEW' AND NEW.status IN ('APPROVED','REJECTED') AND NEW.revoked_by IS NULL)
          OR (OLD.status IN ('PENDING_REVIEW','APPROVED') AND NEW.status = 'REVOKED'
              AND (NEW.reviewed_by, NEW.reviewed_at, NEW.review_notes) IS NOT DISTINCT FROM
                  (OLD.reviewed_by, OLD.reviewed_at, OLD.review_notes))) THEN
    RAISE EXCEPTION 'BUSINESS_POWER_LIMIT_IMMUTABLE';
  END IF;
  IF NEW.status = 'APPROVED' THEN
    IF NOT EXISTS (SELECT 1 FROM public.client_representation_powers w WHERE w.tenant_id = NEW.tenant_id
                     AND w.id = NEW.power_id AND w.status = 'APPROVED') THEN
      RAISE EXCEPTION 'BUSINESS_POWER_LIMIT_POWER_INVALID';
    END IF;
    -- La versión aprobada sustituye a la anterior aprobada del mismo poder.
    UPDATE public.client_representation_power_limits
       SET status = 'REVOKED', revoked_by = NEW.reviewed_by, revoked_at = NEW.reviewed_at,
           revoke_reason = 'Sustituido por la versión ' || NEW.version
     WHERE tenant_id = NEW.tenant_id AND power_id = NEW.power_id AND status = 'APPROVED' AND id <> NEW.id;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER loan_product_party_eligibility_guard_208 BEFORE INSERT OR UPDATE OR DELETE ON public.loan_product_party_eligibility
  FOR EACH ROW EXECUTE FUNCTION public.business_lending_guard_208();
CREATE TRIGGER client_business_financial_analyses_guard_208 BEFORE INSERT OR UPDATE OR DELETE ON public.client_business_financial_analyses
  FOR EACH ROW EXECUTE FUNCTION public.business_lending_guard_208();
CREATE TRIGGER client_representation_power_limits_guard_208 BEFORE INSERT OR UPDATE OR DELETE ON public.client_representation_power_limits
  FOR EACH ROW EXECUTE FUNCTION public.business_lending_guard_208();
CREATE TRIGGER loan_contract_signatures_guard_208 BEFORE INSERT OR UPDATE OR DELETE ON public.loan_contract_signatures
  FOR EACH ROW EXECUTE FUNCTION public.business_lending_guard_208();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['loan_product_party_eligibility','client_business_financial_analyses',
                           'client_representation_power_limits','loan_contract_signatures'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.business_lending_guard_208()',
      t || '_no_truncate_208', t);
  END LOOP;
END $$;

-- La sucursal se hereda del cliente empresa (función de invocador de 205).
CREATE POLICY company_scope_208 ON public.client_business_financial_analyses AS RESTRICTIVE
  USING (public.rls_client_visible_205(tenant_id, client_id));
CREATE POLICY company_scope_208 ON public.client_representation_power_limits AS RESTRICTIVE
  USING (public.rls_client_visible_205(tenant_id, company_client_id));
CREATE POLICY company_scope_208 ON public.loan_contract_signatures AS RESTRICTIVE
  USING (public.rls_client_visible_205(tenant_id, company_client_id));

INSERT INTO public.schema_migrations(version, name) VALUES (208, 'business_lending_foundations');
\endif
COMMIT;
