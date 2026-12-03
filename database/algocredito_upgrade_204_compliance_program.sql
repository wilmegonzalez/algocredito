\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version=204) AS apply_204 \gset
\if :apply_204
CREATE FUNCTION public.compliance_program_allowed_204(company uuid, actor uuid, permission text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT current_setting('app.branch_all',true)='true' AND current_setting('app.branch_scope_enabled',true)='true'
 AND EXISTS (
  SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id AND u.is_active
   JOIN public.roles r ON (r.tenant_id,r.id)=(m.tenant_id,m.role_id)
   CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS keys) p
   WHERE (m.tenant_id,m.user_id)=(company,actor) AND m.is_active AND r.code<>'COLLECTOR'
     AND p.keys && ARRAY['*','branches.view-all'] AND NOT ('portfolio.assigned'=ANY(p.keys))
     AND p.keys && ARRAY['*','compliance.view']
     AND (permission='compliance.view' OR permission=ANY(p.keys))
 );
$$;
CREATE TABLE public.compliance_program_items (
 tenant_id uuid NOT NULL REFERENCES public.organizations(id),
 id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('PROGRAM','OBLIGATION','ACTIVITY','TRAINING','CONTROL','FINDING','REMEDIATION')),
 year integer NOT NULL CHECK(year BETWEEN 2000 AND 2200),
 catalog_code text,
 parent_id uuid,
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,parent_id) REFERENCES public.compliance_program_items(tenant_id,id),
 FOREIGN KEY(tenant_id,created_by) REFERENCES public.memberships(tenant_id,user_id),
 CHECK(id IS DISTINCT FROM parent_id),
 CHECK(parent_id IS NOT NULL OR kind IN ('PROGRAM','OBLIGATION')),
 CHECK((kind='OBLIGATION')=(catalog_code IS NOT NULL))
);
CREATE UNIQUE INDEX compliance_program_annual_204 ON public.compliance_program_items(tenant_id,year) WHERE kind='PROGRAM';
CREATE UNIQUE INDEX compliance_program_obligation_204 ON public.compliance_program_items(tenant_id,year,catalog_code) WHERE kind='OBLIGATION';
CREATE INDEX compliance_program_items_204 ON public.compliance_program_items(tenant_id,year,kind,id);
CREATE INDEX compliance_program_children_204 ON public.compliance_program_items(tenant_id,parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE public.compliance_program_events (
 tenant_id uuid NOT NULL,
 id uuid NOT NULL,
 item_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 action text NOT NULL CHECK(action IN ('CREATE','EDIT','OPEN','LOG','SUBMIT','APPROVE','RETURN','REVISE')),
 status text NOT NULL CHECK(status IN ('DRAFT','ACTIVE','IN_REVIEW','COMPLETED')),
 actor_id uuid NOT NULL,
 author_id uuid NOT NULL,
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
 definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object'),
 definition_sha256 text GENERATED ALWAYS AS (encode(public.digest(definition::text,'sha256'),'hex')) STORED,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 5 AND 2000),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,item_id,revision),
 FOREIGN KEY(tenant_id,item_id) REFERENCES public.compliance_program_items(tenant_id,id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
 FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id)
);

DO $$
DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['compliance_program_items','compliance_program_events'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tbl);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',tbl);
  EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id=(SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))',tbl);
  EXECUTE format('CREATE POLICY c7_scope ON public.%I AS RESTRICTIVE USING (public.compliance_program_allowed_204(tenant_id,public.compliance_acting_user_197(),''compliance.view''))',tbl);
  EXECUTE format('CREATE TRIGGER c7_append_only BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.compliance_retained_197()',tbl);
  EXECUTE format('CREATE TRIGGER c7_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_retained_197()',tbl);
 END LOOP;
END $$;

CREATE FUNCTION public.compliance_program_write_204() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
 local_day date;
 actor uuid:=public.compliance_acting_user_197();
 item public.compliance_program_items%ROWTYPE;
 parent public.compliance_program_items%ROWTYPE;
 previous public.compliance_program_events%ROWTYPE;
 expected text;
 is_governance boolean;
 assignee uuid;
BEGIN
 NEW.created_at:=statement_timestamp();
 IF TG_TABLE_NAME='compliance_program_items' THEN
  IF NEW.created_by IS DISTINCT FROM actor OR NOT coalesce(public.compliance_program_allowed_204(NEW.tenant_id,actor,'compliance.program.manage'),false) THEN
    RAISE EXCEPTION 'C7_SCOPE';
  END IF;
  IF NEW.parent_id IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','c7-item',NEW.tenant_id,NEW.parent_id),204));
   SELECT * INTO parent FROM public.compliance_program_items p WHERE (p.tenant_id,p.id)=(NEW.tenant_id,NEW.parent_id);
   IF NOT FOUND OR parent.year<>NEW.year OR NOT coalesce(CASE NEW.kind
     WHEN 'ACTIVITY' THEN parent.kind IN ('PROGRAM','OBLIGATION')
     WHEN 'TRAINING' THEN parent.kind='PROGRAM'
     WHEN 'CONTROL' THEN parent.kind='PROGRAM'
     WHEN 'FINDING' THEN parent.kind IN ('PROGRAM','CONTROL')
     WHEN 'REMEDIATION' THEN parent.kind='FINDING'
     ELSE false END,false) THEN RAISE EXCEPTION 'C7_PARENT'; END IF;
   IF NEW.kind='REMEDIATION' AND (SELECT e.status FROM public.compliance_program_events e
    WHERE (e.tenant_id,e.item_id)=(parent.tenant_id,parent.id) ORDER BY e.revision DESC LIMIT 1) IS DISTINCT FROM 'ACTIVE'
     THEN RAISE EXCEPTION 'C7_PARENT'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.compliance_program_events e WHERE (e.tenant_id,e.item_id)=(parent.tenant_id,parent.id)
       AND ((parent.kind IN ('PROGRAM','OBLIGATION') AND e.action='APPROVE' AND e.status='ACTIVE')
        OR (parent.kind NOT IN ('PROGRAM','OBLIGATION') AND e.status IN ('ACTIVE','COMPLETED')))) THEN
     RAISE EXCEPTION 'C7_PARENT';
   END IF;
  END IF;
  RETURN NEW;
 END IF;
 expected:=CASE WHEN NEW.action IN ('APPROVE','RETURN') THEN 'compliance.program.review' ELSE 'compliance.program.manage' END;
 IF NEW.actor_id IS DISTINCT FROM actor OR NOT coalesce(public.compliance_program_allowed_204(NEW.tenant_id,actor,expected),false) THEN
   RAISE EXCEPTION 'C7_SCOPE';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','c7-item',NEW.tenant_id,NEW.item_id),204));
 SELECT * INTO item FROM public.compliance_program_items i WHERE (i.tenant_id,i.id)=(NEW.tenant_id,NEW.item_id);
 IF NOT FOUND THEN RAISE EXCEPTION 'C7_SCOPE'; END IF;
 SELECT * INTO previous FROM public.compliance_program_events e
  WHERE (e.tenant_id,e.item_id)=(NEW.tenant_id,NEW.item_id) ORDER BY revision DESC LIMIT 1;
 IF NEW.revision IS DISTINCT FROM coalesce(previous.revision,0)+1 THEN RAISE EXCEPTION 'C7_STALE'; END IF;
 SELECT (statement_timestamp() AT TIME ZONE timezone)::date INTO local_day FROM public.organizations WHERE id=NEW.tenant_id;
 is_governance:=item.kind IN ('PROGRAM','OBLIGATION');
 NEW.status:=CASE
  WHEN NEW.action='CREATE' AND previous.id IS NULL AND item.created_by=actor THEN 'DRAFT'
  WHEN NEW.action='REVISE' AND is_governance AND previous.status='ACTIVE' THEN 'DRAFT'
  WHEN NEW.action='EDIT' AND (previous.status='DRAFT' OR (NOT is_governance AND previous.status='ACTIVE')) THEN previous.status
  WHEN NEW.action='OPEN' AND NOT is_governance AND previous.status='DRAFT' THEN 'ACTIVE'
  WHEN NEW.action='LOG' AND previous.status='ACTIVE' AND item.kind IN ('TRAINING','CONTROL','REMEDIATION') THEN 'ACTIVE'
  WHEN NEW.action='SUBMIT' AND ((is_governance AND previous.status='DRAFT') OR (NOT is_governance AND previous.status='ACTIVE')) THEN 'IN_REVIEW'
  WHEN NEW.action='RETURN' AND previous.status='IN_REVIEW' THEN CASE WHEN is_governance THEN 'DRAFT' ELSE 'ACTIVE' END
  WHEN NEW.action='APPROVE' AND previous.status='IN_REVIEW' THEN CASE WHEN is_governance THEN 'ACTIVE' ELSE 'COMPLETED' END
  END;
 IF NEW.status IS NULL THEN RAISE EXCEPTION 'C7_TRANSITION'; END IF;
 NEW.definition:=CASE WHEN NEW.action IN ('CREATE','EDIT','REVISE') THEN NEW.payload ELSE previous.definition END;
 NEW.author_id:=CASE WHEN NEW.action IN ('CREATE','EDIT','REVISE') THEN actor ELSE previous.author_id END;
 IF NEW.action IN ('CREATE','EDIT','REVISE') THEN
   assignee:=(NEW.definition->>'assigneeId')::uuid;
   IF NOT coalesce(length(btrim(NEW.definition->>'title')) BETWEEN 3 AND 180,false)
      OR NOT coalesce(length(btrim(NEW.definition->>'description')) BETWEEN 5 AND 4000,false)
      OR NOT EXISTS(SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id AND u.is_active
           WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,assignee) AND m.is_active)
      OR (NEW.definition->>'dueOn')::date < (NEW.definition->>'startOn')::date
      OR (NEW.definition->>'reminderOn')::date > (NEW.definition->>'dueOn')::date
      OR (NEW.definition ? 'reminderOn' AND NEW.definition->>'reminderOn' IS NOT NULL AND NEW.definition->>'dueOn' IS NULL)
      OR (NEW.definition->>'startOn' IS NOT NULL AND extract(year FROM (NEW.definition->>'startOn')::date)<>item.year)
      OR (NEW.definition->>'dueOn' IS NOT NULL AND extract(year FROM (NEW.definition->>'dueOn')::date)<>item.year) THEN
     RAISE EXCEPTION 'C7_DEFINITION';
   END IF;
   IF NEW.definition->>'policyVersionId' IS NOT NULL AND NOT EXISTS(
     SELECT 1 FROM public.compliance_policy_versions p WHERE (p.tenant_id,p.id)=(NEW.tenant_id,(NEW.definition->>'policyVersionId')::uuid)
       AND p.status='APPROVED' AND p.effective_from<=local_day AND coalesce(p.review_due_on,'infinity')>=local_day
   ) THEN RAISE EXCEPTION 'C7_DEFINITION'; END IF;
   IF item.kind='OBLIGATION' THEN
     IF NEW.definition->>'catalogCode' IS DISTINCT FROM item.catalog_code OR NOT coalesce(length(btrim(NEW.definition->>'basis')) BETWEEN 5 AND 2000,false)
       OR NOT coalesce(length(btrim(NEW.definition->>'frequency')) BETWEEN 3 AND 180,false)
       OR NOT EXISTS(SELECT 1 FROM public.compliance_obligation_catalog c JOIN public.compliance_regulatory_profiles p
         ON p.tenant_id=NEW.tenant_id AND p.jurisdiction=c.jurisdiction AND p.status='APPROVED' AND p.obligated_status='OBLIGATED'
         AND (c.institution_types IS NULL OR p.institution_type=ANY(c.institution_types))
         WHERE c.code=NEW.definition->>'catalogCode' AND c.verification_status='VERIFIED'
          AND c.kind IN ('LEGAL','SECTORIAL') AND p.effective_from<=local_day AND coalesce(p.effective_until,'infinity'::date)>=local_day)
       THEN RAISE EXCEPTION 'C7_OBLIGATION_SOURCE'; END IF;
   END IF;
 END IF;
 IF NEW.action='APPROVE' AND item.kind='OBLIGATION' AND NOT EXISTS (
    SELECT 1 FROM public.compliance_obligation_catalog c JOIN public.compliance_regulatory_profiles p
      ON p.tenant_id=NEW.tenant_id AND p.jurisdiction=c.jurisdiction AND p.status='APPROVED' AND p.obligated_status='OBLIGATED'
     AND (c.institution_types IS NULL OR p.institution_type=ANY(c.institution_types))
    WHERE c.code=NEW.definition->>'catalogCode' AND c.verification_status='VERIFIED'
      AND c.kind IN ('LEGAL','SECTORIAL') AND p.effective_from<=local_day AND coalesce(p.effective_until,'infinity'::date)>=local_day
    FOR SHARE OF p) THEN RAISE EXCEPTION 'C7_OBLIGATION_SOURCE'; END IF;
 IF NEW.action IN ('APPROVE','RETURN') AND (actor IN (previous.author_id,previous.actor_id)
     OR (NOT is_governance AND actor=(previous.definition->>'assigneeId')::uuid)
     OR (item.kind IN ('CONTROL','REMEDIATION') AND EXISTS(SELECT 1 FROM public.compliance_program_events e
       WHERE (e.tenant_id,e.item_id)=(NEW.tenant_id,NEW.item_id) AND e.action='LOG' AND e.actor_id=actor))) THEN
   RAISE EXCEPTION 'C7_INDEPENDENT';
 END IF;
 IF NEW.action='LOG' AND (NOT coalesce(length(btrim(NEW.payload->>'result')) BETWEEN 2 AND 1000,false)
  OR (item.kind='TRAINING' AND (NOT coalesce(NEW.payload->>'attendance' IN ('PRESENT','ABSENT','EXCUSED'),false)
      OR NOT EXISTS(SELECT 1 FROM public.memberships m WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,(NEW.payload->>'participantId')::uuid)
        AND m.is_active)))
  OR (item.kind='CONTROL' AND NOT coalesce(NEW.payload->>'effectiveness' IN ('EFFECTIVE','PARTIAL','INEFFECTIVE'),false))) THEN
    RAISE EXCEPTION 'C7_DEFINITION';
 END IF;
 IF NEW.action IN ('SUBMIT','APPROVE') THEN
   IF item.kind IN ('OBLIGATION','TRAINING','CONTROL','REMEDIATION') AND NOT EXISTS(
     SELECT 1 FROM public.compliance_evidence e WHERE (e.tenant_id,e.target_id)=(NEW.tenant_id,NEW.item_id) AND e.target_type='PROGRAM_ITEM'
       AND e.created_at>=coalesce((SELECT max(created_at) FROM public.compliance_program_events d WHERE
         (d.tenant_id,d.item_id)=(NEW.tenant_id,NEW.item_id) AND d.action IN ('CREATE','EDIT','REVISE')), '-infinity'::timestamptz)
   ) THEN RAISE EXCEPTION 'C7_EVIDENCE'; END IF;
   IF item.kind IN ('TRAINING','CONTROL','REMEDIATION') AND NOT EXISTS(
     SELECT 1 FROM public.compliance_program_events e WHERE (e.tenant_id,e.item_id)=(NEW.tenant_id,NEW.item_id) AND e.action='LOG'
     AND e.revision>(SELECT max(revision) FROM public.compliance_program_events d WHERE
       (d.tenant_id,d.item_id)=(NEW.tenant_id,NEW.item_id) AND d.action IN ('CREATE','EDIT','REVISE'))
   ) THEN RAISE EXCEPTION 'C7_EVIDENCE'; END IF;
   IF item.kind='FINDING' AND (NOT EXISTS(SELECT 1 FROM public.compliance_program_items i
       WHERE (i.tenant_id,i.parent_id)=(NEW.tenant_id,NEW.item_id) AND i.kind='REMEDIATION')
       OR EXISTS(SELECT 1 FROM public.compliance_program_items i
         WHERE (i.tenant_id,i.parent_id)=(NEW.tenant_id,NEW.item_id) AND i.kind='REMEDIATION'
         AND (SELECT e.status FROM public.compliance_program_events e WHERE (e.tenant_id,e.item_id)=(i.tenant_id,i.id)
          ORDER BY revision DESC LIMIT 1) IS DISTINCT FROM 'COMPLETED')) THEN RAISE EXCEPTION 'C7_REMEDIATION'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER c7_write BEFORE INSERT ON public.compliance_program_items FOR EACH ROW EXECUTE FUNCTION public.compliance_program_write_204();
CREATE TRIGGER c7_write BEFORE INSERT ON public.compliance_program_events FOR EACH ROW EXECUTE FUNCTION public.compliance_program_write_204();
CREATE FUNCTION public.compliance_program_first_revision_204() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.compliance_program_events WHERE (tenant_id,item_id,revision)=(NEW.tenant_id,NEW.id,1)) THEN
  RAISE EXCEPTION 'C7_DEFINITION';
 END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER c7_first_revision AFTER INSERT ON public.compliance_program_items
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.compliance_program_first_revision_204();

CREATE FUNCTION public.compliance_program_audit_204() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 INSERT INTO public.compliance_audit_events(tenant_id,seq,actor_id,action,entity_type,entity_id,detail,record_class,confidential,prev_hash,hash)
 VALUES(NEW.tenant_id,1,NEW.actor_id,'PROGRAM_'||NEW.action,'compliance-program',NEW.item_id,
   jsonb_build_object('revision',NEW.revision,'status',NEW.status,'definitionSha256',NEW.definition_sha256),
   'COMPLIANCE_GOVERNANCE',false,repeat('0',64),repeat('0',64));
 RETURN NEW;
END $$;
CREATE TRIGGER c7_audit AFTER INSERT ON public.compliance_program_events FOR EACH ROW EXECUTE FUNCTION public.compliance_program_audit_204();

ALTER TABLE public.compliance_evidence DROP CONSTRAINT compliance_evidence_target_type_check;
ALTER TABLE public.compliance_evidence ADD CONSTRAINT compliance_evidence_target_type_check
 CHECK(target_type IN ('PROFILE','DESIGNATION','POLICY_VERSION','KYC_INCOME','KYC_FUNDS','KYC_ACTIVITY','KYC_DUE_DILIGENCE','INVESTIGATION','PROGRAM_ITEM'));
CREATE POLICY c7_evidence_scope ON public.compliance_evidence AS RESTRICTIVE USING (
 target_type<>'PROGRAM_ITEM' OR EXISTS (
  SELECT 1 FROM public.compliance_program_items i WHERE (i.tenant_id,i.id)=(compliance_evidence.tenant_id,compliance_evidence.target_id)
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
  ELSIF NEW.target_type = 'PROGRAM_ITEM' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','c7-item',NEW.tenant_id,NEW.target_id),204));
    SELECT e.status INTO target_status FROM public.compliance_program_events e
     WHERE (e.tenant_id,e.item_id)=(NEW.tenant_id,NEW.target_id)
       AND public.compliance_program_allowed_204(NEW.tenant_id,NEW.uploaded_by,'compliance.program.manage')
     ORDER BY e.revision DESC LIMIT 1;
    IF target_status NOT IN ('DRAFT','ACTIVE') THEN RAISE EXCEPTION 'C7_TRANSITION'; END IF;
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

INSERT INTO public.schema_migrations(version,name) VALUES(204,'compliance_program');
\endif
COMMIT;
