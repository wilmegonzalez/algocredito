\set ON_ERROR_STOP on
BEGIN;

-- Reuse the immutable KYC version. Existing integrations can omit new fields.
ALTER TABLE public.client_compliance_profiles
  ADD COLUMN IF NOT EXISTS occupation_snapshot varchar(160),
  ADD COLUMN IF NOT EXISTS relationship_purpose varchar(500),
  ADD COLUMN IF NOT EXISTS economic_profile varchar(1000),
  ADD COLUMN IF NOT EXISTS expected_activity varchar(1000);

-- The institution supplies every score, band, documentary requirement and interval.
-- This validator is also the canonical scoring function, with no financial effects.
CREATE OR REPLACE FUNCTION public.compliance_risk_result_198(matrix jsonb, selections jsonb DEFAULT NULL)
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
  IF jsonb_typeof(matrix) IS DISTINCT FROM 'object'
     OR (matrix->>'schema') IS DISTINCT FROM 'compliance-risk-v1'
     OR jsonb_typeof(matrix->'factors') IS DISTINCT FROM 'object'
     OR jsonb_typeof(matrix->'bands') IS DISTINCT FROM 'array'
     OR (matrix - ARRAY['schema','factors','bands']) <> '{}'::jsonb
     OR ((matrix->'factors') - ARRAY['client','product','channel','jurisdiction','activity']) <> '{}'::jsonb
     OR (selections IS NOT NULL AND (jsonb_typeof(selections) <> 'object'
       OR (selections - ARRAY['client','product','channel','jurisdiction','activity']) <> '{}'::jsonb)) THEN
    RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID';
  END IF;
  FOREACH factor IN ARRAY ARRAY['client','product','channel','jurisdiction','activity'] LOOP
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
  IF jsonb_array_length(bands) NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID'; END IF;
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

ALTER TABLE public.compliance_policy_versions
  ADD COLUMN IF NOT EXISTS c2_matrix_approved boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.compliance_matrix_approval_guard_198() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  NEW.c2_matrix_approved := CASE WHEN TG_OP='UPDATE' THEN OLD.c2_matrix_approved ELSE false END;
  IF TG_OP='UPDATE' AND NEW.status = 'APPROVED' AND OLD.status IS DISTINCT FROM NEW.status AND EXISTS (
    SELECT 1 FROM public.compliance_policies p WHERE p.tenant_id=NEW.tenant_id
      AND p.id=NEW.policy_id AND p.code='C2-RISK-MATRIX'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.compliance_policies p WHERE p.tenant_id=NEW.tenant_id
        AND p.id=NEW.policy_id AND p.category='RISK'
    ) THEN RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID'; END IF;
    BEGIN
      PERFORM public.compliance_risk_result_198(NEW.content::jsonb);
      NEW.c2_matrix_approved := true;
    EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'COMPLIANCE_MATRIX_INVALID';
    END;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS compliance_matrix_approval_198 ON public.compliance_policy_versions;
CREATE TRIGGER compliance_matrix_approval_198 BEFORE INSERT OR UPDATE ON public.compliance_policy_versions
 FOR EACH ROW EXECUTE FUNCTION public.compliance_matrix_approval_guard_198();

CREATE TABLE IF NOT EXISTS public.compliance_risk_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  client_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  policy_version_id uuid NOT NULL,
  version integer NOT NULL CHECK(version > 0),
  selections jsonb NOT NULL,
  result jsonb NOT NULL,
  document_ids uuid[] NOT NULL DEFAULT '{}',
  evidence jsonb NOT NULL,
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 2000),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  idempotency_key uuid NOT NULL,
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,client_id,version),
  UNIQUE(tenant_id,idempotency_key),
  FOREIGN KEY(tenant_id,client_id) REFERENCES public.clients(tenant_id,id),
  FOREIGN KEY(tenant_id,profile_id) REFERENCES public.client_compliance_profiles(tenant_id,id),
  FOREIGN KEY(tenant_id,policy_version_id) REFERENCES public.compliance_policy_versions(tenant_id,id),
  FOREIGN KEY(tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE TABLE IF NOT EXISTS public.compliance_risk_assessment_reviews (
  tenant_id uuid NOT NULL,
  assessment_id uuid NOT NULL,
  reviewed_by uuid NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decision text NOT NULL CHECK(decision IN ('APPROVED','RETURNED')),
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 2000),
  next_review_on date,
  PRIMARY KEY(tenant_id,assessment_id),
  FOREIGN KEY(tenant_id,assessment_id) REFERENCES public.compliance_risk_assessments(tenant_id,id),
  FOREIGN KEY(tenant_id,reviewed_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK ((decision='APPROVED') = (next_review_on IS NOT NULL))
);

CREATE OR REPLACE FUNCTION public.compliance_risk_permission_198(tenant uuid, actor uuid, required text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
 SELECT EXISTS (
  SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id AND u.is_active
  WHERE m.tenant_id=tenant AND m.user_id=actor AND m.is_active
    AND ARRAY['*',required] && public.membership_effective_permissions_058(m.tenant_id,m.id)
 );
$$;

CREATE OR REPLACE FUNCTION public.compliance_risk_assessment_guard_198() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  policy jsonb;
  company_day date;
  evidence_count integer;
BEGIN
  PERFORM public.compliance_assert_actor_197(NEW.prepared_by);
  IF NOT public.compliance_risk_permission_198(NEW.tenant_id,NEW.prepared_by,'clients.compliance.edit')
    OR public.user_client_conflicted_161(NEW.tenant_id,NEW.prepared_by,NEW.client_id) THEN
    RAISE EXCEPTION 'COMPLIANCE_RISK_ACTOR_FORBIDDEN';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('compliance-risk:' || NEW.tenant_id || ':' || NEW.client_id,198));
  SELECT (statement_timestamp() AT TIME ZONE timezone)::date INTO company_day
    FROM public.organizations WHERE id=NEW.tenant_id;
  SELECT v.content::jsonb INTO policy FROM public.compliance_policy_versions v JOIN public.compliance_policies p
    ON p.tenant_id=v.tenant_id AND p.id=v.policy_id WHERE v.tenant_id=NEW.tenant_id AND v.id=NEW.policy_version_id
    AND p.category='RISK' AND p.code='C2-RISK-MATRIX' AND v.c2_matrix_approved AND v.status='APPROVED' AND v.effective_from<=company_day
    FOR SHARE OF v;
  IF policy IS NULL THEN RAISE EXCEPTION 'COMPLIANCE_MATRIX_NOT_ACTIVE'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.client_compliance_profiles p JOIN public.clients c ON c.tenant_id=p.tenant_id AND c.id=p.client_id
    WHERE p.tenant_id=NEW.tenant_id AND p.client_id=NEW.client_id AND p.id=NEW.profile_id
      AND NOT c.is_anonymized AND NOT c.is_archived
      AND NOT EXISTS (SELECT 1 FROM public.client_compliance_profiles n WHERE n.tenant_id=p.tenant_id AND n.client_id=p.client_id AND n.version>p.version)
  ) THEN RAISE EXCEPTION 'COMPLIANCE_RISK_PROFILE_STALE'; END IF;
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
  SELECT coalesce(max(version),0)+1 INTO NEW.version FROM public.compliance_risk_assessments
    WHERE tenant_id=NEW.tenant_id AND client_id=NEW.client_id;
  NEW.prepared_at := statement_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.compliance_risk_review_guard_198() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a public.compliance_risk_assessments%ROWTYPE;
DECLARE company_day date;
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
  IF EXISTS (SELECT 1 FROM public.compliance_risk_assessments n WHERE n.tenant_id=a.tenant_id AND n.client_id=a.client_id AND n.version>a.version)
    OR (NEW.decision='APPROVED' AND (
      EXISTS (SELECT 1 FROM public.client_compliance_profiles n JOIN public.client_compliance_profiles p
        ON p.tenant_id=n.tenant_id AND p.client_id=n.client_id
        WHERE p.tenant_id=a.tenant_id AND p.id=a.profile_id AND n.version>p.version)
      OR NOT EXISTS (SELECT 1 FROM public.compliance_policy_versions WHERE tenant_id=a.tenant_id
         AND id=a.policy_version_id AND status='APPROVED' AND effective_from<=company_day FOR SHARE)
      OR cardinality(a.document_ids) <> (SELECT count(*) FROM public.client_identity_documents WHERE tenant_id=a.tenant_id
         AND client_id=a.client_id AND id=ANY(a.document_ids) AND is_active AND (expires_on IS NULL OR expires_on>=company_day))
    )) THEN
    RAISE EXCEPTION 'COMPLIANCE_RISK_PROFILE_STALE';
  END IF;
  NEW.reviewed_at := statement_timestamp();
  NEW.next_review_on := CASE WHEN NEW.decision='APPROVED' THEN company_day + (a.result->'band'->>'reviewDays')::int END;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS compliance_risk_insert_198 ON public.compliance_risk_assessments;
CREATE TRIGGER compliance_risk_insert_198 BEFORE INSERT ON public.compliance_risk_assessments
 FOR EACH ROW EXECUTE FUNCTION public.compliance_risk_assessment_guard_198();
DROP TRIGGER IF EXISTS compliance_risk_insert_198 ON public.compliance_risk_assessment_reviews;
CREATE TRIGGER compliance_risk_insert_198 BEFORE INSERT ON public.compliance_risk_assessment_reviews
 FOR EACH ROW EXECUTE FUNCTION public.compliance_risk_review_guard_198();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['compliance_risk_assessments','compliance_risk_assessment_reviews'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I',t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')::uuid)',t);
    EXECUTE format('DROP TRIGGER IF EXISTS compliance_risk_retain_198 ON public.%I',t);
    EXECUTE format('CREATE TRIGGER compliance_risk_retain_198 BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.compliance_retained_197()',t);
    EXECUTE format('DROP TRIGGER IF EXISTS compliance_risk_no_truncate_198 ON public.%I',t);
    EXECUTE format('CREATE TRIGGER compliance_risk_no_truncate_198 BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_retained_197()',t);
  END LOOP;
END $$;
DROP POLICY IF EXISTS compliance_risk_client_scope ON public.compliance_risk_assessments;
CREATE POLICY compliance_risk_client_scope ON public.compliance_risk_assessments AS RESTRICTIVE USING (
  EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id=compliance_risk_assessments.tenant_id
    AND c.id=compliance_risk_assessments.client_id AND NOT c.is_anonymized AND NOT c.is_archived)
);
DROP POLICY IF EXISTS compliance_risk_client_scope ON public.compliance_risk_assessment_reviews;
CREATE POLICY compliance_risk_client_scope ON public.compliance_risk_assessment_reviews AS RESTRICTIVE USING (
  EXISTS (SELECT 1 FROM public.compliance_risk_assessments a WHERE a.tenant_id=compliance_risk_assessment_reviews.tenant_id
    AND a.id=compliance_risk_assessment_reviews.assessment_id)
);
INSERT INTO public.schema_migrations(version,name) VALUES (198,'compliance_due_diligence') ON CONFLICT(version) DO NOTHING;
COMMIT;
