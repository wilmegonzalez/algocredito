\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=199) AS apply_199 \gset
\if :apply_199
CREATE TABLE public.compliance_screening_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('OFAC-SDN','OFAC-NON-SDN','UN','EU')),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  fetched_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  entries jsonb NOT NULL CHECK (jsonb_typeof(entries)='array' AND jsonb_array_length(entries) BETWEEN 1 AND 100000),
  UNIQUE (source,sha256)
);
CREATE TABLE public.compliance_screening_sources (
  source text PRIMARY KEY CHECK (source IN ('OFAC-SDN','OFAC-NON-SDN','UN','EU')),
  version_id uuid REFERENCES public.compliance_screening_versions(id),
  checked_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  error text CHECK (error IS NULL OR error='SOURCE_UNAVAILABLE'),
  next_attempt_at timestamptz NOT NULL,
  failures integer NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 8)
);
CREATE TABLE public.compliance_screening_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  client_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
  policy_version_id uuid,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  coverage jsonb NOT NULL,
  candidates jsonb NOT NULL CHECK (jsonb_typeof(candidates)='array' AND jsonb_array_length(candidates)<=100),
  incomplete boolean NOT NULL,
  FOREIGN KEY (tenant_id,client_id) REFERENCES public.clients(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,policy_version_id) REFERENCES public.compliance_policy_versions(tenant_id,id),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,request_id,client_id)
);
CREATE INDEX compliance_screening_client_history ON public.compliance_screening_checks(tenant_id,client_id,created_at DESC,id DESC);
CREATE INDEX compliance_screening_periodic ON public.compliance_screening_checks(tenant_id,policy_version_id,client_id,created_at DESC) WHERE policy_version_id IS NOT NULL;
CREATE INDEX compliance_screening_recent ON public.compliance_screening_checks(tenant_id,created_at DESC,id DESC);
CREATE TABLE public.compliance_screening_reviews (
  tenant_id uuid NOT NULL,
  check_id uuid NOT NULL,
  candidate_index integer NOT NULL CHECK (candidate_index BETWEEN 0 AND 99),
  actor_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('FALSE_POSITIVE','REFER_FOR_INVESTIGATION')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (tenant_id,check_id,candidate_index),
  FOREIGN KEY (tenant_id,check_id) REFERENCES public.compliance_screening_checks(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE TABLE public.compliance_screening_pep (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  client_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  observation text NOT NULL CHECK (observation IN ('PEP','PEP_RELATED','NOT_PEP','UNKNOWN')),
  source text NOT NULL CHECK (length(btrim(source)) BETWEEN 3 AND 200),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
  document_id uuid,
  FOREIGN KEY (tenant_id,client_id) REFERENCES public.clients(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,document_id) REFERENCES public.client_identity_documents(tenant_id,id),
  UNIQUE (tenant_id,request_id,client_id)
);
ALTER TABLE public.compliance_screening_pep ADD UNIQUE(tenant_id,id);
CREATE TABLE public.compliance_screening_pep_reviews (
  tenant_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  policy_version_id uuid NOT NULL,
  decision text NOT NULL CHECK(decision IN ('APPROVED','RETURNED')),
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY(tenant_id,observation_id),
  FOREIGN KEY(tenant_id,observation_id) REFERENCES public.compliance_screening_pep(tenant_id,id),
  FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,policy_version_id) REFERENCES public.compliance_policy_versions(tenant_id,id)
);
CREATE INDEX compliance_screening_pep_history ON public.compliance_screening_pep(tenant_id,client_id,created_at DESC,id DESC);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['compliance_screening_checks','compliance_screening_reviews','compliance_screening_pep','compliance_screening_pep_reviews'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')::uuid)',t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['compliance_screening_versions','compliance_screening_checks','compliance_screening_reviews','compliance_screening_pep','compliance_screening_pep_reviews'] LOOP
    EXECUTE format('CREATE TRIGGER compliance_screening_retained BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.compliance_retained_197()',t);
    EXECUTE format('CREATE TRIGGER compliance_screening_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_retained_197()',t);
  END LOOP;
END $$;
CREATE POLICY compliance_screening_client ON public.compliance_screening_checks AS RESTRICTIVE USING (
  EXISTS (SELECT 1 FROM public.clients c WHERE (c.tenant_id,c.id)=(compliance_screening_checks.tenant_id,compliance_screening_checks.client_id)
    AND NOT c.is_archived AND NOT c.is_anonymized)
);
CREATE POLICY compliance_screening_client ON public.compliance_screening_pep AS RESTRICTIVE USING (
  EXISTS (SELECT 1 FROM public.clients c WHERE (c.tenant_id,c.id)=(compliance_screening_pep.tenant_id,compliance_screening_pep.client_id)
    AND NOT c.is_archived AND NOT c.is_anonymized)
);
CREATE POLICY compliance_screening_client ON public.compliance_screening_reviews AS RESTRICTIVE USING (
  EXISTS (SELECT 1 FROM public.compliance_screening_checks c WHERE (c.tenant_id,c.id)=(compliance_screening_reviews.tenant_id,compliance_screening_reviews.check_id))
);
CREATE POLICY compliance_screening_client ON public.compliance_screening_pep_reviews AS RESTRICTIVE USING (
  EXISTS (SELECT 1 FROM public.compliance_screening_pep p WHERE (p.tenant_id,p.id)=(compliance_screening_pep_reviews.tenant_id,compliance_screening_pep_reviews.observation_id))
);
CREATE FUNCTION public.compliance_screening_policy_object_199(content text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN content::jsonb;
EXCEPTION WHEN invalid_text_representation THEN RETURN NULL;
END $$;
CREATE FUNCTION public.compliance_screening_pep_policy_199(tenant uuid, approver uuid) RETURNS uuid
LANGUAGE sql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT v.id FROM public.compliance_policy_versions v JOIN public.compliance_policies p ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
  JOIN public.organizations o ON o.id=v.tenant_id AND o.is_active
  WHERE v.tenant_id=tenant AND p.code='C3-PEP-HIGH-MANAGEMENT' AND p.category='DUE_DILIGENCE'
    AND v.status='APPROVED' AND v.decided_by IS NOT NULL AND v.prepared_by<>v.decided_by
    AND v.effective_from <= (statement_timestamp() AT TIME ZONE o.timezone)::date
    AND (v.review_due_on IS NULL OR v.review_due_on >= (statement_timestamp() AT TIME ZONE o.timezone)::date)
    AND public.compliance_screening_policy_object_199(v.content)->>'schema'='pep-management-v1'
    AND jsonb_typeof(public.compliance_screening_policy_object_199(v.content)->'approvers')='array'
    AND public.compliance_screening_policy_object_199(v.content)->'approvers' ? approver::text
    AND EXISTS(SELECT 1 FROM public.compliance_evidence e
      WHERE e.tenant_id=tenant AND e.target_type='POLICY_VERSION' AND e.target_id=v.id)
  ORDER BY v.version DESC LIMIT 1 FOR SHARE OF v;
$$;
CREATE FUNCTION public.compliance_screening_actor_199() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE target uuid;
DECLARE required_permission text;
DECLARE prior public.compliance_screening_checks%ROWTYPE;
DECLARE observation public.compliance_screening_pep%ROWTYPE;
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
CREATE TRIGGER compliance_screening_insert BEFORE INSERT ON public.compliance_screening_checks
  FOR EACH ROW EXECUTE FUNCTION public.compliance_screening_actor_199();
CREATE TRIGGER compliance_screening_insert BEFORE INSERT ON public.compliance_screening_reviews
  FOR EACH ROW EXECUTE FUNCTION public.compliance_screening_actor_199();
CREATE TRIGGER compliance_screening_insert BEFORE INSERT ON public.compliance_screening_pep_reviews
  FOR EACH ROW EXECUTE FUNCTION public.compliance_screening_actor_199();
CREATE TRIGGER compliance_screening_insert BEFORE INSERT ON public.compliance_screening_pep
  FOR EACH ROW EXECUTE FUNCTION public.compliance_screening_actor_199();

ALTER TABLE public.compliance_evidence DROP CONSTRAINT compliance_evidence_target_type_check;
ALTER TABLE public.compliance_evidence ADD CONSTRAINT compliance_evidence_target_type_check
  CHECK(target_type IN ('PROFILE','DESIGNATION','POLICY_VERSION','KYC_INCOME','KYC_FUNDS','KYC_ACTIVITY','KYC_DUE_DILIGENCE'));
CREATE POLICY compliance_kyc_evidence_scope ON public.compliance_evidence AS RESTRICTIVE USING (
  target_type NOT LIKE 'KYC_%' OR EXISTS (
    SELECT 1 FROM public.client_compliance_profiles p JOIN public.clients c ON (c.tenant_id,c.id)=(p.tenant_id,p.client_id)
    WHERE (p.tenant_id,p.id)=(compliance_evidence.tenant_id,compliance_evidence.target_id) AND NOT c.is_archived AND NOT c.is_anonymized
  )
);
CREATE OR REPLACE FUNCTION public.compliance_evidence_guard_197() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE target_status text;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'COMPLIANCE_RECORD_RETAINED'; END IF;
  PERFORM public.compliance_assert_actor_197(NEW.uploaded_by);
  IF NOT EXISTS (SELECT 1 FROM public.stored_files f WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.file_id AND f.sha256 = NEW.sha256) THEN
    RAISE EXCEPTION 'COMPLIANCE_EVIDENCE_INVALID';
  END IF;
  IF NEW.target_type = 'PROFILE' THEN
    SELECT status INTO target_status FROM public.compliance_regulatory_profiles WHERE tenant_id = NEW.tenant_id AND id = NEW.target_id;
  ELSIF NEW.target_type = 'DESIGNATION' THEN
    SELECT status INTO target_status FROM public.compliance_officer_designations WHERE tenant_id = NEW.tenant_id AND id = NEW.target_id;
  ELSIF NEW.target_type LIKE 'KYC_%' THEN
    SELECT 'VERSIONED' INTO target_status FROM public.client_compliance_profiles p JOIN public.clients c
      ON (c.tenant_id,c.id)=(p.tenant_id,p.client_id)
      WHERE (p.tenant_id,p.id)=(NEW.tenant_id,NEW.target_id) AND NOT c.is_anonymized AND NOT c.is_archived
      AND public.compliance_risk_permission_198(NEW.tenant_id,NEW.uploaded_by,'clients.compliance.edit')
      AND public.compliance_risk_permission_198(NEW.tenant_id,NEW.uploaded_by,'clients.documents.view')
      AND NOT public.user_client_conflicted_161(NEW.tenant_id,NEW.uploaded_by,c.id);
  ELSE
    SELECT status INTO target_status FROM public.compliance_policy_versions WHERE tenant_id = NEW.tenant_id AND id = NEW.target_id;
  END IF;
  IF target_status IS NULL THEN RAISE EXCEPTION 'COMPLIANCE_EVIDENCE_INVALID'; END IF;
  NEW.target_status_at_upload := target_status;
  NEW.created_at := statement_timestamp();
  RETURN NEW;
END $$;

INSERT INTO public.schema_migrations(version,name) VALUES (199,'compliance_screening');
\endif
COMMIT;
