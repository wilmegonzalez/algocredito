\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 207) AS apply_207 \gset
\if :apply_207

-- K3: KYB de clientes empresa sobre los controles de Cumplimiento existentes.
--
-- * El perfil KYB es el perfil de cumplimiento de 160/198 del cliente empresa; no hay otro expediente.
-- * La evaluación de riesgo usa las tablas y el circuito de C2 con una matriz propia para empresas
--   (código K3-KYB-RISK-MATRIX). Los factores, opciones, puntos y bandas los define la institución.
-- * El screening de C3 alcanza a las contrapartes de la estructura (personas y entidades relacionadas)
--   anclándolas al cliente empresa: el alcance, la revisión y la bitácora son los de C3.
-- * Las determinaciones de beneficiarios finales registran si la empresa declara no tener capital social.
-- * Las políticas de alcance de 206 pasan a la función de 205, como exige la verificación 135.
-- Ninguna operación financiera se habilita: el bloqueo de 201 sigue intacto.

-- ---------------------------------------------------------------------------
-- 206 en la regla de 135
DROP POLICY company_scope_206 ON public.client_company_relationships;
CREATE POLICY company_scope_206 ON public.client_company_relationships AS RESTRICTIVE
  USING (public.rls_client_visible_205(tenant_id, company_client_id));
DROP POLICY company_scope_206 ON public.client_representation_powers;
CREATE POLICY company_scope_206 ON public.client_representation_powers AS RESTRICTIVE
  USING (public.rls_client_visible_205(tenant_id, company_client_id));
DROP POLICY company_scope_206 ON public.client_beneficial_owner_determinations;
CREATE POLICY company_scope_206 ON public.client_beneficial_owner_determinations AS RESTRICTIVE
  USING (public.rls_client_visible_205(tenant_id, company_client_id));

-- Una empresa sin capital social (fundación, asociación) lo declara en la determinación; sin esa
-- declaración, una empresa sin socios declarados queda con participación no identificada.
ALTER TABLE public.client_beneficial_owner_determinations
  ADD COLUMN no_share_capital_declared boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- Matriz de riesgo KYB: el mismo validador de 198, con factores definidos por la institución.
CREATE FUNCTION public.compliance_matrix_score_207(matrix jsonb, selections jsonb, factors text[])
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  factor text;
  options jsonb;
  item jsonb;
  band jsonb;
  bands jsonb;
  score integer := 0;
  maximum integer := 0;
  factor_max integer;
  upper_bound integer := -1;
  threshold integer;
  picked jsonb;
  breakdown jsonb := '{}'::jsonb;
  outcome jsonb;
BEGIN
  IF selections IS NOT NULL AND (jsonb_typeof(selections) <> 'object' OR (selections - factors) <> '{}'::jsonb) THEN
    RAISE EXCEPTION 'COMPLIANCE_MATRIX_SELECTION_INVALID';
  END IF;
  FOREACH factor IN ARRAY factors LOOP
    options := matrix->'factors'->factor;
    IF jsonb_typeof(options) IS DISTINCT FROM 'array' OR jsonb_array_length(options) NOT BETWEEN 1 AND 40 THEN
      RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID';
    END IF;
    factor_max := 0;
    picked := NULL;
    FOR item IN SELECT value FROM jsonb_array_elements(options) LOOP
      IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR (item - ARRAY['key','label','points']) <> '{}'::jsonb
        OR COALESCE(item->>'key','') !~ '^[A-Za-z0-9_-]{1,40}$'
        OR COALESCE(length(btrim(item->>'label')),0) NOT BETWEEN 1 AND 120
        OR jsonb_typeof(item->'points') IS DISTINCT FROM 'number'
        OR COALESCE(item->>'points','') !~ '^[0-9]{1,6}$' THEN
        RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID';
      END IF;
      factor_max := greatest(factor_max,(item->>'points')::int);
      IF item->>'key' = selections->>factor THEN picked := item; END IF;
    END LOOP;
    IF (SELECT count(DISTINCT value->>'key') FROM jsonb_array_elements(options)) <> jsonb_array_length(options) THEN
      RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID';
    END IF;
    IF selections IS NOT NULL THEN
      IF picked IS NULL THEN RAISE EXCEPTION 'COMPLIANCE_MATRIX_SELECTION_INVALID'; END IF;
      score := score + (picked->>'points')::int;
      breakdown := breakdown || jsonb_build_object(factor, picked);
    END IF;
    maximum := maximum + factor_max;
  END LOOP;
  bands := matrix->'bands';
  IF jsonb_typeof(bands) IS DISTINCT FROM 'array' OR jsonb_array_length(bands) NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID';
  END IF;
  FOR band IN SELECT value FROM jsonb_array_elements(bands) LOOP
    IF jsonb_typeof(band) IS DISTINCT FROM 'object'
      OR (band - ARRAY['maxScore','rating','procedure','reviewDays','requirements','minimumEvidence']) <> '{}'::jsonb
      OR jsonb_typeof(band->'maxScore') IS DISTINCT FROM 'number'
      OR COALESCE(band->>'maxScore','') !~ '^[0-9]{1,7}$'
      OR COALESCE(band->>'rating','') NOT IN ('LOW','MEDIUM','HIGH')
      OR COALESCE(band->>'procedure','') NOT IN ('SIMPLIFIED','STANDARD','ENHANCED')
      OR jsonb_typeof(band->'reviewDays') IS DISTINCT FROM 'number'
      OR COALESCE(band->>'reviewDays','') !~ '^[1-9][0-9]{0,3}$'
      OR jsonb_typeof(band->'requirements') IS DISTINCT FROM 'string'
      OR COALESCE(length(btrim(band->>'requirements')),0) NOT BETWEEN 1 AND 2000
      OR jsonb_typeof(band->'minimumEvidence') IS DISTINCT FROM 'number'
      OR COALESCE(band->>'minimumEvidence','') !~ '^([0-9]|1[0-9]|20)$' THEN
      RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID';
    END IF;
    threshold := (band->>'maxScore')::int;
    IF threshold <= upper_bound THEN RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID'; END IF;
    upper_bound := threshold;
    IF outcome IS NULL AND score <= threshold THEN outcome := band; END IF;
  END LOOP;
  IF upper_bound < maximum THEN RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID'; END IF;
  RETURN jsonb_build_object('score',score,'factors',breakdown,'band',outcome);
END $$;

-- La matriz KYB nombra sus propios factores (1 a 12): ninguno viene fijado por el sistema.
CREATE FUNCTION public.compliance_kyb_risk_result_207(matrix jsonb, selections jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE factors text[];
BEGIN
  IF jsonb_typeof(matrix) IS DISTINCT FROM 'object'
     OR (matrix->>'schema') IS DISTINCT FROM 'compliance-kyb-risk-v1'
     OR jsonb_typeof(matrix->'factors') IS DISTINCT FROM 'object'
     OR (matrix - ARRAY['schema','factors','bands','labels']) <> '{}'::jsonb
     OR (matrix ? 'labels' AND jsonb_typeof(matrix->'labels') IS DISTINCT FROM 'object') THEN
    RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID';
  END IF;
  SELECT array_agg(key ORDER BY key) INTO factors FROM jsonb_object_keys(matrix->'factors') key;
  IF coalesce(cardinality(factors), 0) NOT BETWEEN 1 AND 12
     OR EXISTS (SELECT 1 FROM unnest(factors) f WHERE f !~ '^[a-z][a-z0-9_]{1,39}$')
     OR (matrix ? 'labels' AND EXISTS (SELECT 1 FROM jsonb_each(matrix->'labels') l
          WHERE NOT (l.key = ANY(factors)) OR jsonb_typeof(l.value) <> 'string'
             OR length(btrim(l.value #>> '{}')) NOT BETWEEN 1 AND 120)) THEN
    RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID';
  END IF;
  IF selections IS NOT NULL AND (jsonb_typeof(selections) <> 'object'
     OR (SELECT count(*) FROM jsonb_object_keys(selections)) <> cardinality(factors)) THEN
    RAISE EXCEPTION 'COMPLIANCE_MATRIX_SELECTION_INVALID';
  END IF;
  RETURN public.compliance_matrix_score_207(matrix, selections, factors);
END $$;

-- La aprobación de C1 habilita también la matriz KYB, validada antes de aprobarse.
CREATE OR REPLACE FUNCTION public.compliance_matrix_approval_guard_198() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE code text;
BEGIN
  NEW.c2_matrix_approved := CASE WHEN TG_OP='UPDATE' THEN OLD.c2_matrix_approved ELSE false END;
  IF TG_OP='UPDATE' AND NEW.status = 'APPROVED' AND OLD.status IS DISTINCT FROM NEW.status THEN
    SELECT p.code INTO code FROM public.compliance_policies p
     WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.policy_id AND p.code IN ('C2-RISK-MATRIX','K3-KYB-RISK-MATRIX');
    IF code IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.compliance_policies p WHERE p.tenant_id=NEW.tenant_id
          AND p.id=NEW.policy_id AND p.category='RISK'
      ) THEN RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID'; END IF;
      BEGIN
        IF code = 'C2-RISK-MATRIX' THEN
          PERFORM public.compliance_risk_result_198(NEW.content::jsonb);
        ELSE
          PERFORM public.compliance_kyb_risk_result_207(NEW.content::jsonb);
        END IF;
        NEW.c2_matrix_approved := true;
      EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID';
      END;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Evaluación: la de persona no cambia; la de empresa usa la matriz KYB, los documentos del expediente
-- societario como evidencia y exige diligencia ampliada si una persona de su estructura es PEP.
CREATE OR REPLACE FUNCTION public.compliance_risk_assessment_guard_198() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  policy jsonb;
  company_day date;
  evidence_count integer;
  party text;
BEGIN
  PERFORM public.compliance_assert_actor_197(NEW.prepared_by);
  IF NOT public.compliance_risk_permission_198(NEW.tenant_id,NEW.prepared_by,'clients.compliance.edit')
    OR public.user_client_conflicted_161(NEW.tenant_id,NEW.prepared_by,NEW.client_id) THEN
    RAISE EXCEPTION 'COMPLIANCE_RISK_ACTOR_FORBIDDEN';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('compliance-risk:' || NEW.tenant_id || ':' || NEW.client_id,198));
  SELECT (statement_timestamp() AT TIME ZONE timezone)::date INTO company_day
    FROM public.organizations WHERE id=NEW.tenant_id;
  SELECT party_type INTO party FROM public.clients WHERE tenant_id=NEW.tenant_id AND id=NEW.client_id;
  SELECT v.content::jsonb INTO policy FROM public.compliance_policy_versions v JOIN public.compliance_policies p
    ON p.tenant_id=v.tenant_id AND p.id=v.policy_id WHERE v.tenant_id=NEW.tenant_id AND v.id=NEW.policy_version_id
    AND p.category='RISK' AND p.code=CASE WHEN party='COMPANY' THEN 'K3-KYB-RISK-MATRIX' ELSE 'C2-RISK-MATRIX' END
    AND v.c2_matrix_approved AND v.status='APPROVED' AND v.effective_from<=company_day
    FOR SHARE OF v;
  IF policy IS NULL THEN RAISE EXCEPTION 'COMPLIANCE_MATRIX_NOT_ACTIVE'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.client_compliance_profiles p JOIN public.clients c ON c.tenant_id=p.tenant_id AND c.id=p.client_id
    WHERE p.tenant_id=NEW.tenant_id AND p.client_id=NEW.client_id AND p.id=NEW.profile_id
      AND NOT c.is_anonymized AND NOT c.is_archived
      AND NOT EXISTS (SELECT 1 FROM public.client_compliance_profiles n WHERE n.tenant_id=p.tenant_id AND n.client_id=p.client_id AND n.version>p.version)
  ) THEN RAISE EXCEPTION 'COMPLIANCE_RISK_PROFILE_STALE'; END IF;
  IF party = 'COMPANY' THEN
    NEW.result := public.compliance_kyb_risk_result_207(policy, NEW.selections);
    IF NEW.result->'band'->>'procedure' <> 'ENHANCED' AND (
      EXISTS (SELECT 1 FROM public.client_compliance_profiles WHERE tenant_id=NEW.tenant_id AND id=NEW.profile_id
               AND pep_status IN ('PEP','PEP_RELATED'))
      OR public.client_company_has_pep_207(NEW.tenant_id, NEW.client_id)
    ) THEN RAISE EXCEPTION 'COMPLIANCE_RISK_PEP_ENHANCED'; END IF;
    SELECT count(*)::int, coalesce(jsonb_agg(jsonb_build_object('id',d.id,'category',d.category,'title',d.title,
      'sha256',d.sha256) ORDER BY d.id),'[]'::jsonb)
      INTO evidence_count, NEW.evidence
    FROM public.client_company_documents d
    WHERE d.tenant_id=NEW.tenant_id AND d.client_id=NEW.client_id AND d.id=ANY(NEW.document_ids);
    IF cardinality(NEW.document_ids)>20 OR evidence_count<>cardinality(NEW.document_ids)
       OR evidence_count < (NEW.result->'band'->>'minimumEvidence')::int THEN
      RAISE EXCEPTION 'COMPLIANCE_RISK_EVIDENCE_INVALID';
    END IF;
  ELSE
    NEW.result := public.compliance_risk_result_198(policy, NEW.selections);
    IF NEW.result->'band'->>'procedure' <> 'ENHANCED' AND EXISTS (
      SELECT 1 FROM public.client_compliance_profiles WHERE tenant_id=NEW.tenant_id AND id=NEW.profile_id
        AND pep_status IN ('PEP','PEP_RELATED')
    ) THEN RAISE EXCEPTION 'COMPLIANCE_RISK_PEP_ENHANCED'; END IF;
    SELECT count(*)::int, coalesce(jsonb_agg(jsonb_build_object('id',d.id,'type',d.document_type,
      'version',d.version,'side',d.side,'expiresOn',d.expires_on,'sha256',f.sha256) ORDER BY d.id),'[]'::jsonb)
      INTO evidence_count, NEW.evidence
    FROM public.client_identity_documents d JOIN public.stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id
    WHERE d.tenant_id=NEW.tenant_id AND d.client_id=NEW.client_id AND d.is_active AND d.id=ANY(NEW.document_ids)
      AND (d.expires_on IS NULL OR d.expires_on>=company_day);
    IF cardinality(NEW.document_ids)>20 OR evidence_count<>cardinality(NEW.document_ids)
       OR evidence_count < (NEW.result->'band'->>'minimumEvidence')::int
       OR (evidence_count>0 AND NOT public.compliance_risk_permission_198(NEW.tenant_id,NEW.prepared_by,'clients.documents.view')) THEN
      RAISE EXCEPTION 'COMPLIANCE_RISK_EVIDENCE_INVALID';
    END IF;
  END IF;
  SELECT coalesce(max(version),0)+1 INTO NEW.version FROM public.compliance_risk_assessments
    WHERE tenant_id=NEW.tenant_id AND client_id=NEW.client_id;
  NEW.prepared_at := statement_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.compliance_risk_review_guard_198() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a public.compliance_risk_assessments%ROWTYPE;
DECLARE company_day date;
DECLARE party text;
BEGIN
  PERFORM public.compliance_assert_actor_197(NEW.reviewed_by);
  SELECT * INTO a FROM public.compliance_risk_assessments WHERE tenant_id=NEW.tenant_id AND id=NEW.assessment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMPLIANCE_RISK_PROFILE_STALE'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('compliance-risk:' || a.tenant_id || ':' || a.client_id,198));
  IF a.prepared_by=NEW.reviewed_by THEN RAISE EXCEPTION 'COMPLIANCE_RISK_SELF_REVIEW'; END IF;
  IF NOT public.compliance_risk_permission_198(a.tenant_id,NEW.reviewed_by,'clients.compliance.review')
    OR public.user_client_conflicted_161(a.tenant_id,NEW.reviewed_by,a.client_id)
    OR NOT public.user_conflict_declaration_current_161(a.tenant_id,NEW.reviewed_by) THEN
    RAISE EXCEPTION 'COMPLIANCE_RISK_ACTOR_FORBIDDEN';
  END IF;
  SELECT (statement_timestamp() AT TIME ZONE timezone)::date INTO company_day
    FROM public.organizations WHERE id=a.tenant_id;
  SELECT party_type INTO party FROM public.clients WHERE tenant_id=a.tenant_id AND id=a.client_id;
  IF EXISTS (SELECT 1 FROM public.compliance_risk_assessments n WHERE n.tenant_id=a.tenant_id AND n.client_id=a.client_id AND n.version>a.version)
    OR (NEW.decision='APPROVED' AND (
      EXISTS (SELECT 1 FROM public.client_compliance_profiles n JOIN public.client_compliance_profiles p
        ON p.tenant_id=n.tenant_id AND p.client_id=n.client_id
        WHERE p.tenant_id=a.tenant_id AND p.id=a.profile_id AND n.version>p.version)
      OR NOT EXISTS (SELECT 1 FROM public.compliance_policy_versions WHERE tenant_id=a.tenant_id
         AND id=a.policy_version_id AND status='APPROVED' AND effective_from<=company_day FOR SHARE)
      OR (party = 'COMPANY' AND cardinality(a.document_ids) <> (SELECT count(*) FROM public.client_company_documents
         WHERE tenant_id=a.tenant_id AND client_id=a.client_id AND id=ANY(a.document_ids)))
      OR (party IS DISTINCT FROM 'COMPANY' AND cardinality(a.document_ids) <> (SELECT count(*) FROM public.client_identity_documents
         WHERE tenant_id=a.tenant_id AND client_id=a.client_id AND id=ANY(a.document_ids) AND is_active
           AND (expires_on IS NULL OR expires_on>=company_day)))
    )) THEN
    RAISE EXCEPTION 'COMPLIANCE_RISK_PROFILE_STALE';
  END IF;
  NEW.reviewed_at := statement_timestamp();
  NEW.next_review_on := CASE WHEN NEW.decision='APPROVED' THEN company_day + (a.result->'band'->>'reviewDays')::int END;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Screening y PEP de contrapartes: el sujeto es una persona o entidad de la estructura del cliente
-- empresa, al que la verificación queda anclada (client_id = empresa).
ALTER TABLE public.compliance_screening_checks
  ADD COLUMN related_person_id uuid,
  ADD COLUMN related_entity_id uuid,
  ADD CONSTRAINT compliance_screening_checks_related_person_fk FOREIGN KEY (tenant_id, related_person_id)
    REFERENCES public.client_related_persons(tenant_id, id),
  ADD CONSTRAINT compliance_screening_checks_related_entity_fk FOREIGN KEY (tenant_id, related_entity_id)
    REFERENCES public.client_related_entities(tenant_id, id),
  ADD CONSTRAINT compliance_screening_checks_subject_check CHECK (num_nonnulls(related_person_id, related_entity_id) <= 1
    AND (num_nonnulls(related_person_id, related_entity_id) = 0 OR policy_version_id IS NULL));
ALTER TABLE public.compliance_screening_pep
  ADD COLUMN related_person_id uuid,
  ADD CONSTRAINT compliance_screening_pep_related_person_fk FOREIGN KEY (tenant_id, related_person_id)
    REFERENCES public.client_related_persons(tenant_id, id),
  -- El documento de identidad de C3 es del cliente; una persona relacionada no lo tiene.
  ADD CONSTRAINT compliance_screening_pep_subject_check CHECK (related_person_id IS NULL OR document_id IS NULL);

-- Una consulta puede incluir varias contrapartes del mismo cliente empresa.
ALTER TABLE public.compliance_screening_checks DROP CONSTRAINT compliance_screening_checks_tenant_id_request_id_client_id_key;
CREATE UNIQUE INDEX compliance_screening_checks_request_subject_207 ON public.compliance_screening_checks
  (tenant_id, request_id, client_id, coalesce(related_person_id, related_entity_id, '00000000-0000-0000-0000-000000000000'::uuid));
ALTER TABLE public.compliance_screening_pep DROP CONSTRAINT compliance_screening_pep_tenant_id_request_id_client_id_key;
CREATE UNIQUE INDEX compliance_screening_pep_request_subject_207 ON public.compliance_screening_pep
  (tenant_id, request_id, client_id, coalesce(related_person_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX compliance_screening_related_person_207 ON public.compliance_screening_checks (tenant_id, related_person_id, created_at DESC)
  WHERE related_person_id IS NOT NULL;
CREATE INDEX compliance_screening_related_entity_207 ON public.compliance_screening_checks (tenant_id, related_entity_id, created_at DESC)
  WHERE related_entity_id IS NOT NULL;
CREATE INDEX compliance_screening_pep_related_207 ON public.compliance_screening_pep (tenant_id, related_person_id, created_at DESC)
  WHERE related_person_id IS NOT NULL;

-- ¿Alguna persona natural de la estructura vigente tiene como última observación PEP o PEP relacionado?
CREATE FUNCTION public.client_company_has_pep_207(p_tenant uuid, p_company uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.client_company_relationships r
     CROSS JOIN LATERAL (
       SELECT sp.observation FROM public.compliance_screening_pep sp
        WHERE sp.tenant_id = r.tenant_id
          AND ((r.counterpart_person_id IS NOT NULL AND sp.related_person_id = r.counterpart_person_id)
            OR (r.counterpart_client_id IS NOT NULL AND sp.client_id = r.counterpart_client_id AND sp.related_person_id IS NULL))
        ORDER BY sp.created_at DESC, sp.id DESC LIMIT 1) last
     WHERE r.tenant_id = p_tenant AND r.company_client_id = p_company AND r.status = 'ACTIVE'
       AND r.counterpart_entity_id IS NULL AND last.observation IN ('PEP','PEP_RELATED'))
$$;

-- La guarda de C3 sin cambios para clientes; para una contraparte exige un cliente empresa que la
-- tenga en su estructura vigente. Alcance, permisos, conflictos y revisiones siguen siendo los de C3.
CREATE OR REPLACE FUNCTION public.compliance_screening_actor_199() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE target uuid;
DECLARE required_permission text;
DECLARE prior public.compliance_screening_checks%ROWTYPE;
DECLARE observation public.compliance_screening_pep%ROWTYPE;
DECLARE related_person uuid;
DECLARE related_entity uuid;
BEGIN
  PERFORM public.compliance_assert_actor_197(NEW.actor_id);
  IF TG_TABLE_NAME='compliance_screening_pep_reviews' THEN
    SELECT * INTO observation FROM public.compliance_screening_pep WHERE (tenant_id,id)=(NEW.tenant_id,NEW.observation_id);
    IF NOT FOUND OR observation.observation NOT IN ('PEP','PEP_RELATED') THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_NOT_FOUND'; END IF;
    IF observation.actor_id=NEW.actor_id THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_SELF_REVIEW'; END IF;
    IF NEW.policy_version_id IS DISTINCT FROM public.compliance_screening_pep_policy_199(NEW.tenant_id,NEW.actor_id)
       OR NOT public.user_conflict_declaration_current_161(NEW.tenant_id,NEW.actor_id)
    THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_POLICY_REQUIRED'; END IF;
    target := observation.client_id;
    required_permission := 'compliance.pep.approve';
  ELSIF TG_TABLE_NAME='compliance_screening_reviews' THEN
    SELECT * INTO prior FROM public.compliance_screening_checks WHERE (tenant_id,id)=(NEW.tenant_id,NEW.check_id);
    IF NOT FOUND OR jsonb_array_length(prior.candidates)<=NEW.candidate_index THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_NOT_FOUND'; END IF;
    IF prior.actor_id=NEW.actor_id THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_SELF_REVIEW'; END IF;
    IF NOT public.user_conflict_declaration_current_161(NEW.tenant_id,NEW.actor_id) THEN RAISE EXCEPTION 'COMPLIANCE_RISK_ACTOR_FORBIDDEN'; END IF;
    target := prior.client_id;
    required_permission := 'compliance.screening.review';
  ELSE
    target := NEW.client_id;
    related_person := NEW.related_person_id;
    -- Cada lectura de NEW en su propia sentencia: la de PEP no tiene entidad relacionada.
    IF TG_TABLE_NAME='compliance_screening_checks' THEN related_entity := NEW.related_entity_id; END IF;
    IF related_person IS NOT NULL OR related_entity IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE (c.tenant_id,c.id)=(NEW.tenant_id,target) AND c.party_type='COMPANY')
         OR NOT EXISTS (SELECT 1 FROM public.client_company_relationships r
              WHERE r.tenant_id=NEW.tenant_id AND r.company_client_id=target AND r.status='ACTIVE'
                AND ((related_person IS NOT NULL AND r.counterpart_person_id=related_person)
                  OR (related_entity IS NOT NULL AND (r.counterpart_entity_id=related_entity OR r.holder_entity_id=related_entity)))) THEN
        RAISE EXCEPTION 'COMPLIANCE_SCREENING_SUBJECT_INVALID';
      END IF;
    END IF;
    IF TG_TABLE_NAME='compliance_screening_pep' THEN
      required_permission := 'compliance.pep.manage';
      IF NEW.document_id IS NOT NULL AND (
        NOT public.compliance_risk_permission_198(NEW.tenant_id,NEW.actor_id,'clients.documents.view') OR
        NOT EXISTS (SELECT 1 FROM public.client_identity_documents WHERE (tenant_id,client_id,id)=(NEW.tenant_id,target,NEW.document_id) AND is_active)
      ) THEN RAISE EXCEPTION 'COMPLIANCE_RISK_EVIDENCE_INVALID'; END IF;
    ELSE
      IF NEW.policy_version_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.compliance_policy_versions v
          JOIN public.compliance_policies p ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
          JOIN public.organizations o ON o.id=v.tenant_id AND o.is_active
        WHERE (v.tenant_id,v.id,v.prepared_by)=(NEW.tenant_id,NEW.policy_version_id,NEW.actor_id)
          AND p.code='C3-SCREENING-SCHEDULE' AND p.category='SANCTIONS' AND v.status='APPROVED'
          AND v.effective_from <= (statement_timestamp() AT TIME ZONE o.timezone)::date
          AND (v.review_due_on IS NULL OR v.review_due_on >= (statement_timestamp() AT TIME ZONE o.timezone)::date)
          AND public.compliance_screening_policy_object_199(v.content)->>'schema'='screening-schedule-v1'
          AND jsonb_typeof(public.compliance_screening_policy_object_199(v.content)->'clientIds')='array'
          AND public.compliance_screening_policy_object_199(v.content)->'clientIds' ? NEW.client_id::text
          AND EXISTS(SELECT 1 FROM public.compliance_evidence e
            WHERE e.tenant_id=v.tenant_id AND e.target_type='POLICY_VERSION' AND e.target_id=v.id)
        FOR SHARE OF v
      ) THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_POLICY_REQUIRED'; END IF;
      required_permission := 'compliance.screening.run';
    END IF;
  END IF;
  IF NOT public.compliance_risk_permission_198(NEW.tenant_id,NEW.actor_id,required_permission)
     OR NOT public.compliance_risk_permission_198(NEW.tenant_id,NEW.actor_id,'clients.compliance.view')
     OR NOT public.compliance_risk_permission_198(NEW.tenant_id,NEW.actor_id,'compliance.screening.view')
     OR NOT EXISTS (
       SELECT 1 FROM public.clients c JOIN public.memberships m ON m.tenant_id=c.tenant_id AND m.user_id=NEW.actor_id
       JOIN public.roles r ON (r.tenant_id,r.id)=(m.tenant_id,m.role_id)
       WHERE (c.tenant_id,c.id)=(NEW.tenant_id,target) AND NOT c.is_archived AND NOT c.is_anonymized
       AND (m.role='OWNER' OR public.compliance_risk_permission_198(NEW.tenant_id,NEW.actor_id,'branches.view-all')
         OR EXISTS (SELECT 1 FROM public.user_branch_assignments ba WHERE (ba.tenant_id,ba.user_id,ba.branch_id)
           =(c.tenant_id,NEW.actor_id,coalesce(c.servicing_branch_id,c.origin_branch_id)) AND ba.revoked_at IS NULL))
       AND ((r.code<>'COLLECTOR' AND NOT ('portfolio.assigned'=ANY(public.membership_effective_permissions_058(m.tenant_id,m.id))))
         OR c.assigned_to=NEW.actor_id OR EXISTS (
           SELECT 1 FROM public.loans l WHERE (l.tenant_id,l.client_id,l.assigned_to)=(c.tenant_id,c.id,NEW.actor_id)))
     )
     OR public.user_client_conflicted_161(NEW.tenant_id,NEW.actor_id,target)
  THEN RAISE EXCEPTION 'COMPLIANCE_RISK_ACTOR_FORBIDDEN'; END IF;
  NEW.created_at := statement_timestamp();
  RETURN NEW;
END $$;

INSERT INTO public.schema_migrations(version, name) VALUES (207, 'business_client_kyb');
\endif
COMMIT;
