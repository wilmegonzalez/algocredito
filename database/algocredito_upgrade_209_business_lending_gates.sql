\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 209) AS apply_209 \gset
\if :apply_209

-- K4-B: puertas del financiamiento a personas jurídicas (FC-1 a FC-5), autorizado por el propietario.
-- No cambian cuotas, interés, mora, reparto, pagos, Caja, asientos, reversos, cierres ni numeración.
-- Préstamos de persona: sin cambios observables. Cuentas y afiliaciones de empresa siguen bloqueadas.
-- La habilitación queda apagada: solo una política K4 aprobada con companyLendingEnabled la enciende.

-- Utilidades (invocador: respetan RLS del usuario que opera).
CREATE FUNCTION public.business_today_209(p_tenant uuid)
RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT (statement_timestamp() AT TIME ZONE o.timezone)::date FROM public.organizations o WHERE o.id = p_tenant
$$;

CREATE FUNCTION public.business_lending_enabled_209(p_tenant uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE content text;
BEGIN
  SELECT v.content INTO content
    FROM public.compliance_policy_versions v
    JOIN public.compliance_policies p ON p.tenant_id = v.tenant_id AND p.id = v.policy_id
   WHERE v.tenant_id = p_tenant AND p.code = 'K4-BUSINESS-LENDING' AND v.status = 'APPROVED'
     AND v.effective_from <= public.business_today_209(p_tenant)
     AND (v.review_due_on IS NULL OR v.review_due_on >= public.business_today_209(p_tenant))
   ORDER BY v.effective_from DESC, v.version DESC LIMIT 1;
  IF content IS NULL THEN RETURN false; END IF;
  RETURN coalesce((content::jsonb ->> 'companyLendingEnabled')::boolean, false);
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value THEN
  RETURN false;
END $$;

-- Poder vigente para un acto: aprobado, relación activa y dentro de su vigencia.
CREATE FUNCTION public.business_power_effective_209(p_tenant uuid, p_power uuid, p_act text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.client_representation_powers w
     JOIN public.client_company_relationships r ON r.tenant_id = w.tenant_id AND r.id = w.relationship_id
    WHERE w.tenant_id = p_tenant AND w.id = p_power AND w.status = 'APPROVED' AND p_act = ANY(w.acts)
      AND r.status = 'ACTIVE' AND w.valid_from <= public.business_today_209(p_tenant)
      AND (w.valid_until IS NULL OR w.valid_until >= public.business_today_209(p_tenant)))
$$;

-- KYB aprobado y vigente: última versión del perfil revisada con APPROVED.
CREATE FUNCTION public.business_kyb_approved_209(p_tenant uuid, p_client uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce((SELECT r.decision = 'APPROVED' AND p.next_review_on >= public.business_today_209(p_tenant)
     FROM public.client_compliance_profiles p
     LEFT JOIN public.client_compliance_reviews r ON r.tenant_id = p.tenant_id AND r.profile_id = p.id
    WHERE p.tenant_id = p_tenant AND p.client_id = p_client
    ORDER BY p.version DESC LIMIT 1), false)
$$;

CREATE FUNCTION public.business_is_company_209(p_tenant uuid, p_client uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = p_tenant AND c.id = p_client AND c.party_type = 'COMPANY')
$$;

-- FC-3: el modo de firma de cada poder se cumple sobre la versión vigente del contrato.
CREATE FUNCTION public.business_contract_signatures_satisfied_209(p_tenant uuid, p_contract uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  WITH valid AS (
    SELECT DISTINCT ON (s.relationship_id) s.relationship_id, w.signature_mode, w.required_signatures
      FROM public.loan_contract_signatures s
      JOIN public.loan_contracts c ON c.tenant_id = s.tenant_id AND c.id = s.contract_id
      JOIN public.client_representation_powers w ON w.tenant_id = s.tenant_id AND w.id = s.power_id
     WHERE s.tenant_id = p_tenant AND s.contract_id = p_contract AND s.contract_version = c.contract_version
       AND w.relationship_id = s.relationship_id
       AND public.business_power_effective_209(s.tenant_id, s.power_id, 'CONTRACT_SIGN')
     ORDER BY s.relationship_id, s.signed_at)
  SELECT EXISTS (SELECT 1 FROM valid WHERE signature_mode = 'INDIVIDUAL')
      OR coalesce((SELECT count(*) >= max(required_signatures) FROM valid WHERE signature_mode = 'JOINT'), false)
$$;

-- Constancia de puertas: el backend evalúa KYB, riesgo, beneficiarios, screening, poderes,
-- límites, documentos y análisis bajo bloqueo y deja aquí el resultado. La base exige que exista,
-- que no tenga controles fallidos y que sea de la misma transacción que la originación o el desembolso.
CREATE TABLE public.loan_business_gates (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  client_id uuid NOT NULL,
  stage varchar(16) NOT NULL,
  checks jsonb NOT NULL,
  checks_sha256 char(64) NOT NULL,
  policy_version_id uuid NOT NULL,
  analysis_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  created_txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  CONSTRAINT loan_business_gates_pkey PRIMARY KEY (id),
  CONSTRAINT loan_business_gates_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT loan_business_gates_loan_fk FOREIGN KEY (tenant_id, loan_id) REFERENCES public.loans(tenant_id, id),
  CONSTRAINT loan_business_gates_client_fk FOREIGN KEY (tenant_id, client_id) REFERENCES public.clients(tenant_id, id),
  CONSTRAINT loan_business_gates_policy_fk FOREIGN KEY (policy_version_id) REFERENCES public.compliance_policy_versions(id),
  CONSTRAINT loan_business_gates_analysis_fk FOREIGN KEY (analysis_id) REFERENCES public.client_business_financial_analyses(id),
  CONSTRAINT loan_business_gates_actor_fk FOREIGN KEY (tenant_id, created_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT loan_business_gates_stage_check CHECK (stage IN ('ORIGINATION','DISBURSEMENT')),
  CONSTRAINT loan_business_gates_checks_check CHECK (jsonb_typeof(checks) = 'array' AND jsonb_array_length(checks) > 0),
  CONSTRAINT loan_business_gates_hash_check CHECK (checks_sha256 ~ '^[0-9a-f]{64}$')
);
CREATE INDEX loan_business_gates_loan_209 ON public.loan_business_gates (tenant_id, loan_id, stage, created_at DESC);

CREATE FUNCTION public.loan_business_gates_guard_209()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'BUSINESS_GATES_IMMUTABLE'; END IF;
  NEW.created_txid := pg_current_xact_id();
  NEW.created_at := statement_timestamp();
  IF NOT EXISTS (SELECT 1 FROM public.loans l WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.loan_id AND l.client_id = NEW.client_id)
     OR NOT public.business_is_company_209(NEW.tenant_id, NEW.client_id) THEN
    RAISE EXCEPTION 'BUSINESS_GATES_INVALID';
  END IF;
  IF jsonb_path_exists(NEW.checks, '$[*] ? (@.status == "FAIL")') THEN
    RAISE EXCEPTION 'BUSINESS_GATES_FAILED';
  END IF;
  IF NOT public.business_lending_enabled_209(NEW.tenant_id) THEN
    RAISE EXCEPTION 'BUSINESS_LENDING_NOT_ENABLED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER loan_business_gates_guard_209 BEFORE INSERT OR UPDATE OR DELETE ON public.loan_business_gates
  FOR EACH ROW EXECUTE FUNCTION public.loan_business_gates_guard_209();
CREATE TRIGGER loan_business_gates_no_truncate_209 BEFORE TRUNCATE ON public.loan_business_gates
  FOR EACH STATEMENT EXECUTE FUNCTION public.loan_business_gates_guard_209();
ALTER TABLE public.loan_business_gates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loan_business_gates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.loan_business_gates
  USING (tenant_id = (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid));
CREATE POLICY company_scope_209 ON public.loan_business_gates AS RESTRICTIVE
  USING (public.rls_client_visible_205(tenant_id, client_id));

-- FC-1: en loans, el bloqueo de 201 se sustituye por elegibilidad. Los nombres de los
-- disparadores se conservan; cuentas y afiliaciones siguen rechazando empresas como antes.
CREATE OR REPLACE FUNCTION public.clients_company_financial_guard_201()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT public.business_is_company_209(NEW.tenant_id, NEW.client_id) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME <> 'loans' THEN RAISE EXCEPTION 'CLIENT_COMPANY_FINANCIAL_NOT_ENABLED'; END IF;
  IF TG_OP = 'UPDATE' AND NEW.client_id IS DISTINCT FROM OLD.client_id THEN
    RAISE EXCEPTION 'BUSINESS_LOAN_CLIENT_CHANGE_FORBIDDEN';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id THEN RETURN NEW; END IF;
  IF NOT public.business_lending_enabled_209(NEW.tenant_id) THEN
    RAISE EXCEPTION 'BUSINESS_LENDING_NOT_ENABLED';
  END IF;
  IF NOT coalesce((SELECT 'COMPANY' = ANY(e.party_types) FROM public.loan_product_party_eligibility e
                    WHERE e.tenant_id = NEW.tenant_id AND e.product_id = NEW.product_id
                    ORDER BY e.revision DESC LIMIT 1), false) THEN
    RAISE EXCEPTION 'BUSINESS_PRODUCT_NOT_ELIGIBLE';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER loans_company_guard_201 ON public.loans;
CREATE TRIGGER loans_company_guard_201 BEFORE INSERT OR UPDATE OF client_id, product_id ON public.loans
  FOR EACH ROW EXECUTE FUNCTION public.clients_company_financial_guard_201();

-- Una empresa no origina un préstamo sin su constancia de puertas en la misma transacción.
CREATE FUNCTION public.loans_business_origination_209()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.business_is_company_209(NEW.tenant_id, NEW.client_id)
     AND NOT EXISTS (SELECT 1 FROM public.loan_business_gates g WHERE g.tenant_id = NEW.tenant_id AND g.loan_id = NEW.id
                       AND g.stage = 'ORIGINATION' AND g.created_txid = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'BUSINESS_GATES_REQUIRED';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER loans_business_origination_209 AFTER INSERT ON public.loans
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.loans_business_origination_209();

-- FC-2: desembolsar a una empresa exige un contrato firmado según el modo de firma y una
-- constancia de puertas revalidada en la misma transacción del desembolso.
CREATE FUNCTION public.loans_business_disbursement_209()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.status::text <> 'DISBURSED' OR OLD.status::text = 'DISBURSED'
     OR NOT public.business_is_company_209(NEW.tenant_id, NEW.client_id) THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.loan_contracts c WHERE c.tenant_id = NEW.tenant_id AND c.loan_id = NEW.id
                   AND c.status = 'SIGNED' AND NOT c.is_archived AND c.terms_revision = NEW.terms_revision) THEN
    RAISE EXCEPTION 'BUSINESS_CONTRACT_SIGNED_REQUIRED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.loan_business_gates g WHERE g.tenant_id = NEW.tenant_id AND g.loan_id = NEW.id
                   AND g.stage = 'DISBURSEMENT' AND g.created_txid = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'BUSINESS_GATES_REQUIRED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER loans_business_disbursement_209 BEFORE UPDATE OF status ON public.loans
  FOR EACH ROW EXECUTE FUNCTION public.loans_business_disbursement_209();

-- FC-3: un contrato de empresa no pasa a SIGNED sin las firmas que exige el modo de firma.
CREATE FUNCTION public.loan_contracts_business_signed_209()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.status = 'SIGNED' AND OLD.status IS DISTINCT FROM 'SIGNED'
     AND EXISTS (SELECT 1 FROM public.loans l WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.loan_id
                   AND public.business_is_company_209(l.tenant_id, l.client_id))
     AND NOT public.business_contract_signatures_satisfied_209(NEW.tenant_id, NEW.id) THEN
    RAISE EXCEPTION 'BUSINESS_SIGNATURES_INCOMPLETE';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER loan_contracts_business_signed_209 BEFORE UPDATE OF status ON public.loan_contracts
  FOR EACH ROW EXECUTE FUNCTION public.loan_contracts_business_signed_209();

-- FC-3: las firmas se admiten, de solo adición, sobre la versión vigente de un contrato
-- pendiente, de un representante con poder vigente para firmar. No acreditan validez jurídica.
CREATE OR REPLACE FUNCTION public.business_lending_guard_208()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  next_version integer;
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'BUSINESS_LENDING_RECORD_IMMUTABLE'; END IF;
  IF TG_TABLE_NAME = 'loan_contract_signatures' THEN
    IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'BUSINESS_LENDING_RECORD_IMMUTABLE'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.loan_contracts c JOIN public.loans l ON l.tenant_id = c.tenant_id AND l.id = c.loan_id
                    WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.contract_id AND c.status = 'GENERATED'
                      AND NOT c.is_archived AND c.contract_version = NEW.contract_version
                      AND c.terms_revision = l.terms_revision AND l.client_id = NEW.company_client_id) THEN
      RAISE EXCEPTION 'BUSINESS_SIGNATURE_INVALID';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.client_representation_powers w WHERE w.tenant_id = NEW.tenant_id AND w.id = NEW.power_id
                     AND w.company_client_id = NEW.company_client_id AND w.relationship_id = NEW.relationship_id)
       OR NOT public.business_power_effective_209(NEW.tenant_id, NEW.power_id, 'CONTRACT_SIGN')
       OR NEW.signed_at > statement_timestamp() THEN
      RAISE EXCEPTION 'BUSINESS_SIGNATURE_INVALID';
    END IF;
    NEW.recorded_at := statement_timestamp();
    RETURN NEW;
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
    -- K4-B: el análisis se puede vincular a un préstamo de la misma empresa.
    IF NEW.loan_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.loans l WHERE l.tenant_id = NEW.tenant_id
                     AND l.id = NEW.loan_id AND l.client_id = NEW.client_id) THEN
      RAISE EXCEPTION 'BUSINESS_GATES_INVALID';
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
    UPDATE public.client_representation_power_limits
       SET status = 'REVOKED', revoked_by = NEW.reviewed_by, revoked_at = NEW.reviewed_at,
           revoke_reason = 'Sustituido por la versión ' || NEW.version
     WHERE tenant_id = NEW.tenant_id AND power_id = NEW.power_id AND status = 'APPROVED' AND id <> NEW.id;
  END IF;
  RETURN NEW;
END $$;

-- El análisis financiero se puede vincular a un préstamo de la empresa (antes nulo por CHECK).
ALTER TABLE public.client_business_financial_analyses DROP CONSTRAINT client_business_financial_analyses_loan_check;

-- FC-5: garante empresa y propietario empresa de un bien. Un aval corporativo no se valida sin
-- KYB aprobado del garante ni poder vigente GUARANTEE_GRANT; tampoco nace con K4 apagado.
ALTER TABLE public.guarantors
  ADD COLUMN party_type varchar(10) NOT NULL DEFAULT 'PERSON',
  ADD COLUMN company_client_id uuid,
  ADD COLUMN legal_name varchar(200),
  ADD CONSTRAINT guarantors_company_fk_209 FOREIGN KEY (tenant_id, company_client_id) REFERENCES public.clients(tenant_id, id),
  ADD CONSTRAINT guarantors_party_209 CHECK ((party_type = 'PERSON' AND company_client_id IS NULL AND legal_name IS NULL)
    OR (party_type = 'COMPANY' AND company_client_id IS NOT NULL AND legal_name IS NOT NULL AND document_type = 'RNC'));
ALTER TABLE public.guarantors DROP CONSTRAINT guarantors_document_type_check;
ALTER TABLE public.guarantors ADD CONSTRAINT guarantors_document_type_check
  CHECK (document_type IN ('CEDULA','PASSPORT','OTHER','RNC'));
ALTER TABLE public.guarantors ADD CONSTRAINT guarantors_rnc_company_209 CHECK (document_type <> 'RNC' OR party_type = 'COMPANY');
CREATE INDEX guarantors_company_209 ON public.guarantors (tenant_id, company_client_id) WHERE company_client_id IS NOT NULL;

ALTER TABLE public.collateral_assets
  ADD COLUMN owner_client_id uuid,
  ADD CONSTRAINT collateral_assets_owner_client_fk_209 FOREIGN KEY (tenant_id, owner_client_id) REFERENCES public.clients(tenant_id, id);

CREATE FUNCTION public.business_guarantee_authorized_209(p_tenant uuid, p_company uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.business_kyb_approved_209(p_tenant, p_company)
     AND EXISTS (SELECT 1 FROM public.client_representation_powers w WHERE w.tenant_id = p_tenant
                  AND w.company_client_id = p_company AND public.business_power_effective_209(p_tenant, w.id, 'GUARANTEE_GRANT'))
$$;

CREATE FUNCTION public.business_guarantee_guard_209()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE company uuid;
BEGIN
  IF TG_TABLE_NAME = 'guarantors' THEN
    IF NEW.party_type <> 'COMPANY' THEN RETURN NEW; END IF;
    company := NEW.company_client_id;
    IF TG_OP = 'INSERT' OR NEW.company_client_id IS DISTINCT FROM OLD.company_client_id THEN
      IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = NEW.tenant_id AND c.id = company
                       AND c.party_type = 'COMPANY' AND c.normalized_document_number = regexp_replace(NEW.document_number, '\D', '', 'g'))
         OR company = NEW.client_id THEN
        RAISE EXCEPTION 'BUSINESS_GUARANTOR_INVALID';
      END IF;
      IF NOT public.business_lending_enabled_209(NEW.tenant_id) THEN RAISE EXCEPTION 'BUSINESS_LENDING_NOT_ENABLED'; END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'loan_guarantors' THEN
    SELECT g.company_client_id INTO company FROM public.guarantors g
     WHERE g.tenant_id = NEW.tenant_id AND g.id = NEW.guarantor_id AND g.party_type = 'COMPANY';
    IF company IS NULL THEN RETURN NEW; END IF;
  ELSE -- collateral_assets
    company := NEW.owner_client_id;
    IF company IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'INSERT' OR NEW.owner_client_id IS DISTINCT FROM OLD.owner_client_id THEN
      IF NOT public.business_is_company_209(NEW.tenant_id, company) THEN RAISE EXCEPTION 'BUSINESS_GUARANTOR_INVALID'; END IF;
      IF NOT public.business_lending_enabled_209(NEW.tenant_id) THEN RAISE EXCEPTION 'BUSINESS_LENDING_NOT_ENABLED'; END IF;
    END IF;
  END IF;
  IF NEW.validation_status = 'VALIDATED' AND (TG_OP = 'INSERT' OR OLD.validation_status IS DISTINCT FROM 'VALIDATED')
     AND NOT public.business_guarantee_authorized_209(NEW.tenant_id, company) THEN
    RAISE EXCEPTION 'BUSINESS_GUARANTEE_NOT_AUTHORIZED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guarantors_business_guard_209 BEFORE INSERT OR UPDATE ON public.guarantors
  FOR EACH ROW EXECUTE FUNCTION public.business_guarantee_guard_209();
CREATE TRIGGER loan_guarantors_business_guard_209 BEFORE INSERT OR UPDATE OF validation_status ON public.loan_guarantors
  FOR EACH ROW EXECUTE FUNCTION public.business_guarantee_guard_209();
CREATE TRIGGER collateral_assets_business_guard_209 BEFORE INSERT OR UPDATE ON public.collateral_assets
  FOR EACH ROW EXECUTE FUNCTION public.business_guarantee_guard_209();

INSERT INTO public.schema_migrations(version, name) VALUES (209, 'business_lending_gates');
\endif
COMMIT;
