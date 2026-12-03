\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=202) AS apply_202 \gset
\if :apply_202
CREATE FUNCTION public.compliance_investigation_actor_202(company uuid, actor uuid, permission text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT current_setting('app.branch_scope_enabled',true)='true' AND current_setting('app.branch_all',true)='true'
   AND public.compliance_aml_actor_200(company,actor) AND EXISTS (
   SELECT 1 FROM public.memberships m
   WHERE (m.tenant_id,m.user_id)=(company,actor) AND m.is_active AND m.role<>'OWNER'
     AND permission=ANY(public.membership_effective_permissions_058(m.tenant_id,m.id))
 );
$$;

CREATE FUNCTION public.compliance_investigation_subject_202(company uuid, kind text, subject uuid, internal_user uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT public.compliance_acting_user_197() IS DISTINCT FROM internal_user AND
   (kind <> 'CLIENT' OR NOT public.user_client_conflicted_161(company,public.compliance_acting_user_197(),subject));
$$;

CREATE VIEW public.compliance_investigation_sources WITH (security_invoker=true) AS
 SELECT s.tenant_id,'SCREENING'::text AS source,s.id AS source_id,(c.ordinality-1)::integer AS candidate,
   'CLIENT'::text AS subject_kind,s.client_id AS subject_id,s.created_at AS detected_at,r.decision AS source_decision,
   'Coincidencia de screening'::text AS label
 FROM public.compliance_screening_checks s
 CROSS JOIN LATERAL jsonb_array_elements(s.candidates) WITH ORDINALITY c(value,ordinality)
 LEFT JOIN public.compliance_screening_reviews r ON (r.tenant_id,r.check_id,r.candidate_index)=(s.tenant_id,s.id,(c.ordinality-1)::integer)
 WHERE public.compliance_investigation_actor_202(s.tenant_id,public.compliance_acting_user_197(),'compliance.investigations.view')
   AND public.compliance_investigation_subject_202(s.tenant_id,'CLIENT',s.client_id)
 UNION ALL
 SELECT f.tenant_id,'AML',f.id,-1,f.subject_kind,f.subject_id,f.detected_at,r.decision,a.title
 FROM public.compliance_aml_findings f
 JOIN public.compliance_aml_rules a ON (a.tenant_id,a.id)=(f.tenant_id,f.rule_id)
 LEFT JOIN public.compliance_aml_reviews r ON (r.tenant_id,r.finding_id)=(f.tenant_id,f.id)
 WHERE NOT f.simulation
   AND public.compliance_investigation_actor_202(f.tenant_id,public.compliance_acting_user_197(),'compliance.investigations.view')
   AND public.compliance_investigation_subject_202(f.tenant_id,f.subject_kind,f.subject_id);
REVOKE ALL ON public.compliance_investigation_sources FROM PUBLIC;

CREATE TABLE public.compliance_investigations (
 tenant_id uuid NOT NULL REFERENCES public.organizations(id),
 id uuid NOT NULL,
 subject_kind text NOT NULL CHECK(subject_kind IN ('CLIENT','BRANCH')),
 subject_id uuid NOT NULL,
 internal_user_id uuid,
 title text NOT NULL CHECK(length(btrim(title)) BETWEEN 3 AND 180),
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES public.memberships(tenant_id,user_id),
 FOREIGN KEY(tenant_id,internal_user_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX compliance_investigations_recent ON public.compliance_investigations(tenant_id,created_at DESC,id DESC);
CREATE INDEX compliance_investigations_subject ON public.compliance_investigations(tenant_id,subject_kind,subject_id);

-- Append-only. Source rows stay in C3/C4. The current assignment, severity and
-- case links are derived from the latest triage event on each source.
CREATE TABLE public.compliance_investigation_triage (
 tenant_id uuid NOT NULL REFERENCES public.organizations(id),
 id uuid NOT NULL,
 source text NOT NULL CHECK(source IN ('SCREENING','AML')),
 source_id uuid NOT NULL,
 candidate integer NOT NULL,
 revision integer NOT NULL CHECK(revision>=0),
 subject_kind text NOT NULL CHECK(subject_kind IN ('CLIENT','BRANCH')),
 subject_id uuid NOT NULL,
 investigation_id uuid,
 assignee_id uuid,
 severity text CHECK(severity ~ '^[A-Z0-9_-]{1,40}$'),
 severity_label text CHECK(length(btrim(severity_label)) BETWEEN 1 AND 100),
 policy_version_id uuid,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 2000),
 actor_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,source,source_id,candidate,revision),
 FOREIGN KEY(tenant_id,investigation_id) REFERENCES public.compliance_investigations(tenant_id,id),
 FOREIGN KEY(tenant_id,assignee_id) REFERENCES public.memberships(tenant_id,user_id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
 FOREIGN KEY(tenant_id,policy_version_id) REFERENCES public.compliance_policy_versions(tenant_id,id)
);
CREATE INDEX compliance_investigation_triage_case ON public.compliance_investigation_triage(tenant_id,investigation_id,created_at,id);

CREATE TABLE public.compliance_investigation_events (
 tenant_id uuid NOT NULL,
 id uuid NOT NULL,
 investigation_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>=0),
 action text NOT NULL CHECK(action IN ('NOTE','ASSIGN','DEADLINE','PROPOSE','CONFIRM','DECLINE','WITHDRAW','EVIDENCE','EVIDENCE_READ')),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 2000),
 payload jsonb NOT NULL DEFAULT '{}',
 actor_id uuid NOT NULL,
 status text NOT NULL CHECK(status IN ('INVESTIGATING','ESCALATED','DISMISSED','CLOSED')),
 assignee_id uuid,
 due_on date,
 pending_id uuid,
 proposal text,
 policy_version_id uuid,
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,investigation_id,revision),
 FOREIGN KEY(tenant_id,investigation_id) REFERENCES public.compliance_investigations(tenant_id,id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
 FOREIGN KEY(tenant_id,assignee_id) REFERENCES public.memberships(tenant_id,user_id),
 FOREIGN KEY(tenant_id,pending_id) REFERENCES public.compliance_investigation_events(tenant_id,id),
 FOREIGN KEY(tenant_id,policy_version_id) REFERENCES public.compliance_policy_versions(tenant_id,id)
);

DO $$
DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['compliance_investigations','compliance_investigation_events','compliance_investigation_triage'] LOOP
   EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id=(SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))',tbl);
   PERFORM public.compliance_protect_confidential_table_197(format('public.%I',tbl)::regclass);
   EXECUTE format('CREATE POLICY c5_explicit_permission ON public.%I AS RESTRICTIVE USING (public.compliance_investigation_actor_202(tenant_id,public.compliance_acting_user_197(),''compliance.investigations.view''))',tbl);
   EXECUTE format('CREATE TRIGGER c5_no_changes BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.compliance_retained_197()',tbl);
   EXECUTE format('CREATE TRIGGER c5_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_retained_197()',tbl);
 END LOOP;
END $$;
CREATE POLICY c5_subject ON public.compliance_investigations AS RESTRICTIVE USING (
 public.compliance_investigation_subject_202(tenant_id,subject_kind,subject_id,internal_user_id)
);
CREATE POLICY c5_subject ON public.compliance_investigation_triage AS RESTRICTIVE USING (
 public.compliance_investigation_subject_202(tenant_id,subject_kind,subject_id)
 AND (investigation_id IS NULL OR EXISTS (
   SELECT 1 FROM public.compliance_investigations i WHERE (i.tenant_id,i.id)=(compliance_investigation_triage.tenant_id,compliance_investigation_triage.investigation_id)
 ))
);
CREATE POLICY c5_subject ON public.compliance_investigation_events AS RESTRICTIVE USING (
 EXISTS (SELECT 1 FROM public.compliance_investigations i WHERE (i.tenant_id,i.id)=(compliance_investigation_events.tenant_id,compliance_investigation_events.investigation_id))
);

CREATE FUNCTION public.compliance_investigation_policy_202(company uuid, lock_version boolean DEFAULT false)
RETURNS TABLE(id uuid, content jsonb) LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT public.compliance_investigation_actor_202(company,public.compliance_acting_user_197(),'compliance.investigations.view') THEN RETURN; END IF;
 IF lock_version THEN
   -- Re-read under a row lock so a concurrent C1 revocation cannot be bypassed.
   PERFORM v.id FROM public.compliance_policy_versions v JOIN public.compliance_policies p
     ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
     WHERE v.tenant_id=company AND p.code='C5-INVESTIGATION-PROCEDURE' AND v.status='APPROVED'
     FOR SHARE OF v;
 END IF;
 RETURN QUERY
 SELECT v.id,public.compliance_screening_policy_object_199(v.content)
 FROM public.compliance_policy_versions v
 JOIN public.compliance_policies p ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
 JOIN public.organizations o ON o.id=v.tenant_id AND o.is_active
 WHERE v.tenant_id=company AND p.code='C5-INVESTIGATION-PROCEDURE' AND p.category='GOVERNANCE'
   AND v.status='APPROVED' AND v.prepared_by<>v.decided_by
   AND v.effective_from <= (statement_timestamp() AT TIME ZONE o.timezone)::date
   AND coalesce(v.review_due_on,'infinity'::date) >= (statement_timestamp() AT TIME ZONE o.timezone)::date
   AND public.compliance_screening_policy_object_199(v.content)->>'schema'='investigation-procedure-v1'
   AND EXISTS (SELECT 1 FROM public.compliance_evidence e WHERE (e.tenant_id,e.target_id)=(v.tenant_id,v.id) AND e.target_type='POLICY_VERSION')
 ORDER BY v.version DESC LIMIT 1;
END $$;

CREATE FUNCTION public.compliance_investigation_write_202() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
 actor uuid := public.compliance_acting_user_197();
 source_row record;
 previous record;
 dossier public.compliance_investigations%ROWTYPE;
 pending public.compliance_investigation_events%ROWTYPE;
 policy record;
 requested uuid;
BEGIN
 NEW.created_at := statement_timestamp();
 IF TG_TABLE_NAME='compliance_investigations' THEN
   IF NEW.created_by IS DISTINCT FROM actor OR NOT public.compliance_investigation_actor_202(NEW.tenant_id,actor,'compliance.investigations.manage')
     OR NOT public.compliance_investigation_subject_202(NEW.tenant_id,NEW.subject_kind,NEW.subject_id,NEW.internal_user_id)
     OR (NEW.subject_kind='CLIENT' AND NOT EXISTS (SELECT 1 FROM public.clients c WHERE (c.tenant_id,c.id)=(NEW.tenant_id,NEW.subject_id)))
     OR (NEW.subject_kind='BRANCH' AND NOT EXISTS (SELECT 1 FROM public.branches b WHERE (b.tenant_id,b.id)=(NEW.tenant_id,NEW.subject_id))) THEN
     RAISE EXCEPTION 'C5_SCOPE';
   END IF;
   RETURN NEW;
 END IF;
 IF NEW.actor_id IS DISTINCT FROM actor THEN RAISE EXCEPTION 'C5_SCOPE'; END IF;
 IF TG_TABLE_NAME='compliance_investigation_triage' THEN
   IF NOT public.compliance_investigation_actor_202(NEW.tenant_id,actor,'compliance.investigations.manage') THEN RAISE EXCEPTION 'C5_SCOPE'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','c5-alert',NEW.tenant_id,NEW.source,NEW.source_id,NEW.candidate),202));
   SELECT * INTO source_row FROM public.compliance_investigation_sources s WHERE (s.tenant_id,s.source,s.source_id,s.candidate)=(NEW.tenant_id,NEW.source,NEW.source_id,NEW.candidate);
   IF NOT FOUND OR source_row.source_decision='FALSE_POSITIVE' THEN RAISE EXCEPTION 'C5_ALERT_UNAVAILABLE'; END IF;
   NEW.subject_kind := source_row.subject_kind;
   NEW.subject_id := source_row.subject_id;
   SELECT * INTO previous FROM public.compliance_investigation_triage t
   WHERE (t.tenant_id,t.source,t.source_id,t.candidate)=(NEW.tenant_id,NEW.source,NEW.source_id,NEW.candidate)
   ORDER BY t.revision DESC LIMIT 1;
   IF NEW.revision IS DISTINCT FROM coalesce(previous.revision,0) THEN RAISE EXCEPTION 'C5_STALE'; END IF;
   IF previous.investigation_id IS NOT NULL AND NEW.investigation_id IS DISTINCT FROM previous.investigation_id THEN RAISE EXCEPTION 'C5_ALERT_UNAVAILABLE'; END IF;
   IF NEW.investigation_id IS NOT NULL THEN
     PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','c5-case',NEW.tenant_id,NEW.investigation_id),202));
     SELECT * INTO dossier FROM public.compliance_investigations i
     WHERE (i.tenant_id,i.id,i.subject_kind,i.subject_id)=(NEW.tenant_id,NEW.investigation_id,NEW.subject_kind,NEW.subject_id);
     IF NOT FOUND OR coalesce((SELECT status FROM public.compliance_investigation_events e
        WHERE (e.tenant_id,e.investigation_id)=(NEW.tenant_id,NEW.investigation_id) ORDER BY revision DESC LIMIT 1),'INVESTIGATING')<>'INVESTIGATING' THEN
        RAISE EXCEPTION 'C5_ALERT_UNAVAILABLE';
     END IF;
   END IF;
   IF NEW.assignee_id IS NOT NULL AND (NOT public.compliance_investigation_actor_202(NEW.tenant_id,NEW.assignee_id,'compliance.investigations.view')
      OR NEW.assignee_id=dossier.internal_user_id OR (NEW.subject_kind='CLIENT' AND public.user_client_conflicted_161(NEW.tenant_id,NEW.assignee_id,NEW.subject_id))) THEN
      RAISE EXCEPTION 'C5_ASSIGNEE';
   END IF;
   NEW.policy_version_id := previous.policy_version_id;
   NEW.severity_label := previous.severity_label;
   IF NEW.severity IS DISTINCT FROM previous.severity THEN
     SELECT * INTO policy FROM public.compliance_investigation_policy_202(NEW.tenant_id,true);
     IF NEW.severity IS NOT NULL AND (policy.id IS NULL OR NOT coalesce(
       jsonb_typeof(policy.content->'severities')='object' AND jsonb_typeof(policy.content->'severities'->NEW.severity)='string'
       AND length(btrim(policy.content->'severities'->>NEW.severity)) BETWEEN 1 AND 100,false)) THEN
       RAISE EXCEPTION 'C5_POLICY_REQUIRED';
     END IF;
     NEW.policy_version_id := CASE WHEN NEW.severity IS NOT NULL THEN policy.id END;
     NEW.severity_label := policy.content->'severities'->>NEW.severity;
   END IF;
   NEW.revision := NEW.revision + 1;
   RETURN NEW;
 END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','c5-case',NEW.tenant_id,NEW.investigation_id),202));
 SELECT * INTO dossier FROM public.compliance_investigations i WHERE (i.tenant_id,i.id)=(NEW.tenant_id,NEW.investigation_id);
 IF NOT FOUND THEN RAISE EXCEPTION 'C5_SCOPE'; END IF;
 IF NOT public.compliance_investigation_actor_202(NEW.tenant_id,actor,
   CASE WHEN NEW.action IN ('CONFIRM','DECLINE') THEN 'compliance.investigations.decide'
        WHEN NEW.action='EVIDENCE_READ' THEN 'compliance.investigations.view' ELSE 'compliance.investigations.manage' END) THEN
   RAISE EXCEPTION 'C5_SCOPE';
 END IF;
 SELECT * INTO previous FROM public.compliance_investigation_events e WHERE (e.tenant_id,e.investigation_id)=(NEW.tenant_id,NEW.investigation_id)
 ORDER BY revision DESC LIMIT 1;
 IF NEW.action NOT IN ('EVIDENCE','EVIDENCE_READ') AND NEW.revision IS DISTINCT FROM coalesce(previous.revision,0) THEN RAISE EXCEPTION 'C5_STALE'; END IF;
 NEW.revision := coalesce(previous.revision,0)+1;
 NEW.status := coalesce(previous.status,'INVESTIGATING');
 NEW.assignee_id := previous.assignee_id;
 NEW.due_on := previous.due_on;
 NEW.pending_id := previous.pending_id;
 NEW.proposal := NULL;
 NEW.policy_version_id := NULL;
 IF NEW.action NOT IN ('PROPOSE','CONFIRM','DECLINE','WITHDRAW','EVIDENCE_READ') AND NEW.status NOT IN ('INVESTIGATING','ESCALATED') THEN
   RAISE EXCEPTION 'C5_TRANSITION';
 END IF;

 CASE NEW.action
 WHEN 'ASSIGN' THEN
   requested := (NEW.payload->>'assigneeId')::uuid;
   IF requested IS NOT NULL AND (NOT public.compliance_investigation_actor_202(NEW.tenant_id,requested,'compliance.investigations.view')
      OR requested=dossier.internal_user_id OR (dossier.subject_kind='CLIENT' AND public.user_client_conflicted_161(NEW.tenant_id,requested,dossier.subject_id))) THEN RAISE EXCEPTION 'C5_ASSIGNEE'; END IF;
   NEW.assignee_id := requested;
 WHEN 'DEADLINE' THEN
   SELECT * INTO policy FROM public.compliance_investigation_policy_202(NEW.tenant_id,true);
   IF NOT coalesce(policy.content->'allowDeadline'='true'::jsonb,false) THEN RAISE EXCEPTION 'C5_POLICY_REQUIRED'; END IF;
   NEW.policy_version_id := policy.id;
   NEW.due_on := (NEW.payload->>'dueOn')::date;
 WHEN 'PROPOSE' THEN
   NEW.proposal := NEW.payload->>'decision';
   IF NEW.pending_id IS NOT NULL OR NOT coalesce(CASE NEW.proposal
      WHEN 'ESCALATE' THEN NEW.status='INVESTIGATING'
      WHEN 'CLOSE' THEN NEW.status IN ('INVESTIGATING','ESCALATED')
      WHEN 'DISMISS' THEN NEW.status IN ('INVESTIGATING','ESCALATED')
      WHEN 'REOPEN' THEN NEW.status IN ('DISMISSED','CLOSED')
      ELSE false END,false) THEN RAISE EXCEPTION 'C5_TRANSITION'; END IF;
   SELECT * INTO policy FROM public.compliance_investigation_policy_202(NEW.tenant_id,true);
   IF NOT coalesce(jsonb_typeof(policy.content->'actions')='array' AND policy.content->'actions' ? NEW.proposal,false) THEN
     RAISE EXCEPTION 'C5_POLICY_REQUIRED';
   END IF;
   NEW.policy_version_id := policy.id;
   WHEN 'CONFIRM','DECLINE','WITHDRAW' THEN
   SELECT * INTO pending FROM public.compliance_investigation_events e WHERE (e.tenant_id,e.id)=(NEW.tenant_id,NEW.pending_id);
   IF NOT FOUND OR pending.id IS DISTINCT FROM (NEW.payload->>'proposalId')::uuid THEN RAISE EXCEPTION 'C5_TRANSITION'; END IF;
   IF (NEW.action='WITHDRAW' AND pending.actor_id<>actor)
     OR (NEW.action<>'WITHDRAW' AND (pending.actor_id=actor OR NOT public.user_conflict_declaration_current_161(NEW.tenant_id,actor))) THEN
      RAISE EXCEPTION 'C5_INDEPENDENT_REVIEW';
   END IF;
   NEW.proposal := pending.proposal;
   NEW.policy_version_id := pending.policy_version_id;
   IF NEW.action='CONFIRM' THEN
     SELECT * INTO policy FROM public.compliance_investigation_policy_202(NEW.tenant_id,true);
     IF policy.id IS DISTINCT FROM pending.policy_version_id THEN RAISE EXCEPTION 'C5_POLICY_REQUIRED'; END IF;
     NEW.status := CASE pending.proposal WHEN 'ESCALATE' THEN 'ESCALATED' WHEN 'CLOSE' THEN 'CLOSED'
       WHEN 'DISMISS' THEN 'DISMISSED' WHEN 'REOPEN' THEN 'INVESTIGATING' END;
   END IF;
   NEW.pending_id := NULL;
 ELSE NULL;
 END CASE;
 IF NEW.action='PROPOSE' THEN NEW.pending_id := NEW.id; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER c5_write BEFORE INSERT ON public.compliance_investigations FOR EACH ROW EXECUTE FUNCTION public.compliance_investigation_write_202();
CREATE TRIGGER c5_write BEFORE INSERT ON public.compliance_investigation_triage FOR EACH ROW EXECUTE FUNCTION public.compliance_investigation_write_202();
CREATE TRIGGER c5_write BEFORE INSERT ON public.compliance_investigation_events FOR EACH ROW EXECUTE FUNCTION public.compliance_investigation_write_202();

CREATE FUNCTION public.compliance_investigation_initial_link_202() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.compliance_investigation_triage t WHERE (t.tenant_id,t.investigation_id)=(NEW.tenant_id,NEW.id)) THEN
   RAISE EXCEPTION 'C5_ALERT_UNAVAILABLE';
 END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER c5_initial_link AFTER INSERT ON public.compliance_investigations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.compliance_investigation_initial_link_202();

ALTER TABLE public.compliance_evidence DROP CONSTRAINT compliance_evidence_target_type_check;
ALTER TABLE public.compliance_evidence ADD CONSTRAINT compliance_evidence_target_type_check
 CHECK(target_type IN ('PROFILE','DESIGNATION','POLICY_VERSION','KYC_INCOME','KYC_FUNDS','KYC_ACTIVITY','KYC_DUE_DILIGENCE','INVESTIGATION'));
CREATE POLICY c5_evidence_scope ON public.compliance_evidence AS RESTRICTIVE USING (
 target_type<>'INVESTIGATION' OR EXISTS (
   SELECT 1 FROM public.compliance_investigations i WHERE (i.tenant_id,i.id)=(compliance_evidence.tenant_id,compliance_evidence.target_id)
 )
);
-- The documentary bridge can read its existing six columns without any privileges
-- on cases. This helper returns false before reading a case for non-runtime roles.
CREATE FUNCTION public.compliance_investigation_file_visible_202(company uuid, key text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
 actor uuid;
 case_id uuid;
BEGIN
 IF split_part(key,'/',2)<>'compliance-cases' THEN RETURN true; END IF;
 IF NOT has_table_privilege(coalesce(nullif(current_setting('role',true),'none'),session_user::text),
   'public.compliance_investigations','SELECT') THEN RETURN false; END IF;
 IF company IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'')::uuid THEN RETURN false; END IF;
 actor := public.compliance_acting_user_197();
 IF NOT public.compliance_investigation_actor_202(company,actor,'compliance.investigations.view') THEN RETURN false; END IF;
 IF split_part(key,'/',3)!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
 case_id := split_part(key,'/',3)::uuid;
 RETURN EXISTS (SELECT 1 FROM public.compliance_investigations i WHERE (i.tenant_id,i.id)=(company,case_id)
   AND public.compliance_investigation_subject_202(company,i.subject_kind,i.subject_id,i.internal_user_id));
END $$;
CREATE POLICY c5_file_scope ON public.stored_files AS RESTRICTIVE USING (
 public.compliance_investigation_file_visible_202(tenant_id,storage_key)
);
CREATE FUNCTION public.compliance_investigation_file_guard_202() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP<>'INSERT' AND split_part(OLD.storage_key,'/',2)='compliance-cases' THEN
   RAISE EXCEPTION 'COMPLIANCE_RECORD_RETAINED';
 END IF;
 IF TG_OP<>'DELETE' AND split_part(NEW.storage_key,'/',2)='compliance-cases' THEN
   IF TG_OP <> 'INSERT' OR NEW.created_by IS DISTINCT FROM public.compliance_acting_user_197()
     OR NOT public.compliance_investigation_actor_202(NEW.tenant_id,NEW.created_by,'compliance.investigations.manage') THEN
     RAISE EXCEPTION 'C5_SCOPE';
   END IF;
 END IF;
 RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER c5_file_guard BEFORE INSERT OR UPDATE OR DELETE ON public.stored_files
 FOR EACH ROW EXECUTE FUNCTION public.compliance_investigation_file_guard_202();

CREATE OR REPLACE FUNCTION public.compliance_evidence_guard_197() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE target_status text;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'COMPLIANCE_RECORD_RETAINED'; END IF;
  PERFORM public.compliance_assert_actor_197(NEW.uploaded_by);
  IF NOT EXISTS (SELECT 1 FROM public.stored_files f WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.file_id AND f.sha256 = NEW.sha256) THEN
    RAISE EXCEPTION 'COMPLIANCE_EVIDENCE_INVALID';
  END IF;
  IF NEW.target_type <> 'INVESTIGATION' AND EXISTS (SELECT 1 FROM public.stored_files f
    WHERE (f.tenant_id,f.id)=(NEW.tenant_id,NEW.file_id) AND split_part(f.storage_key,'/',2)='compliance-cases') THEN
    RAISE EXCEPTION 'COMPLIANCE_EVIDENCE_INVALID';
  END IF;
  IF NEW.target_type = 'INVESTIGATION' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','c5-case',NEW.tenant_id,NEW.target_id),202));
    SELECT coalesce((SELECT e.status FROM public.compliance_investigation_events e
      WHERE (e.tenant_id,e.investigation_id)=(i.tenant_id,i.id) ORDER BY revision DESC LIMIT 1),'INVESTIGATING')
      INTO target_status FROM public.compliance_investigations i
      WHERE (i.tenant_id,i.id)=(NEW.tenant_id,NEW.target_id)
        AND public.compliance_investigation_actor_202(NEW.tenant_id,NEW.uploaded_by,'compliance.investigations.manage')
        AND EXISTS (SELECT 1 FROM public.stored_files f WHERE (f.tenant_id,f.id)=(NEW.tenant_id,NEW.file_id)
          AND split_part(f.storage_key,'/',2)='compliance-cases' AND split_part(f.storage_key,'/',3)=NEW.target_id::text);
    IF target_status NOT IN ('INVESTIGATING','ESCALATED') THEN RAISE EXCEPTION 'C5_TRANSITION'; END IF;
  ELSIF NEW.target_type = 'PROFILE' THEN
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

CREATE FUNCTION public.compliance_investigation_evidence_event_202() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 INSERT INTO public.compliance_investigation_events(tenant_id,id,investigation_id,revision,action,reason,payload,actor_id)
 VALUES(NEW.tenant_id,gen_random_uuid(),NEW.target_id,0,'EVIDENCE','Evidencia adjuntada',
   jsonb_build_object('evidenceId',NEW.id,'sha256',NEW.sha256),NEW.uploaded_by);
 RETURN NEW;
END $$;
CREATE TRIGGER c5_evidence_event AFTER INSERT ON public.compliance_evidence
 FOR EACH ROW WHEN (NEW.target_type='INVESTIGATION') EXECUTE FUNCTION public.compliance_investigation_evidence_event_202();

INSERT INTO public.schema_migrations(version,name) VALUES(202,'compliance_investigations');
\endif
COMMIT;
