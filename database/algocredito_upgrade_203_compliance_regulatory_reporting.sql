\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=203) AS apply_203 \gset
\if :apply_203
CREATE FUNCTION public.compliance_reporting_visible_203(company uuid, beneficiary uuid, investigation uuid,
 related_clients uuid[], related_users uuid[])
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT public.compliance_investigation_actor_202(company,public.compliance_acting_user_197(),'compliance.reports.view')
  AND NOT (public.compliance_acting_user_197()=ANY(related_users))
  AND (beneficiary IS NULL OR NOT public.user_client_conflicted_161(company,public.compliance_acting_user_197(),beneficiary))
  AND NOT EXISTS(SELECT 1 FROM unnest(related_clients) c(id)
    WHERE public.user_client_conflicted_161(company,public.compliance_acting_user_197(),c.id))
  AND (investigation IS NULL OR EXISTS(SELECT 1 FROM public.compliance_investigations i WHERE (i.tenant_id,i.id)=(company,investigation)));
$$;

CREATE TABLE public.compliance_regulatory_reports (
 tenant_id uuid NOT NULL REFERENCES public.organizations(id),
 id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('ROS','RTE')),
 investigation_id uuid,
 beneficiary_id uuid,
 related_clients uuid[] NOT NULL DEFAULT '{}',
 related_users uuid[] NOT NULL DEFAULT '{}',
 period_start date,
 prepared_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,investigation_id) REFERENCES public.compliance_investigations(tenant_id,id),
 FOREIGN KEY(tenant_id,beneficiary_id) REFERENCES public.clients(tenant_id,id),
 FOREIGN KEY(tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id),
 CHECK(cardinality(related_clients)<=20 AND cardinality(related_users)<=20
  AND array_position(related_clients,NULL) IS NULL AND array_position(related_users,NULL) IS NULL),
 CHECK((kind='ROS' AND investigation_id IS NOT NULL AND period_start IS NULL AND beneficiary_id IS NULL)
    OR (kind='RTE' AND investigation_id IS NULL AND extract(day from period_start)=1 AND beneficiary_id IS NOT NULL AND period_start IS NOT NULL))
);
CREATE UNIQUE INDEX compliance_ros_per_case_203 ON public.compliance_regulatory_reports(tenant_id,investigation_id) WHERE kind='ROS';
CREATE UNIQUE INDEX compliance_rte_per_beneficiary_203 ON public.compliance_regulatory_reports(tenant_id,period_start,beneficiary_id) WHERE kind='RTE';
CREATE INDEX compliance_reports_recent_203 ON public.compliance_regulatory_reports(tenant_id,kind,created_at DESC,id);

CREATE TABLE public.compliance_regulatory_report_events (
 tenant_id uuid NOT NULL,
 id uuid NOT NULL,
 report_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 event text NOT NULL CHECK(event IN ('DRAFT','SUBMIT','RETURN','APPROVE','EXPORT','RECORD','CORRECT')),
 status text NOT NULL CHECK(status IN ('DRAFT','IN_REVIEW','APPROVED','EXPORTED','RECORDED')),
 actor_id uuid NOT NULL,
 maker_id uuid NOT NULL,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 2000),
 snapshot jsonb,
 snapshot_sha256 text GENERATED ALWAYS AS (encode(public.digest(snapshot::text,'sha256'),'hex')) STORED,
 receipt jsonb,
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,report_id,revision),
 FOREIGN KEY(tenant_id,report_id) REFERENCES public.compliance_regulatory_reports(tenant_id,id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
 FOREIGN KEY(tenant_id,maker_id) REFERENCES public.memberships(tenant_id,user_id),
 CHECK((event IN ('DRAFT','CORRECT'))=(snapshot IS NOT NULL)),
 CHECK((event='RECORD')=(receipt IS NOT NULL))
);

DO $$
DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['compliance_regulatory_reports','compliance_regulatory_report_events'] LOOP
  EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id=(SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))',tbl);
  PERFORM public.compliance_protect_confidential_table_197(format('public.%I',tbl)::regclass);
  EXECUTE format('CREATE TRIGGER c6_no_edit BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.compliance_retained_197()',tbl);
  EXECUTE format('CREATE TRIGGER c6_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_retained_197()',tbl);
 END LOOP;
END $$;
CREATE POLICY c6_access ON public.compliance_regulatory_reports AS RESTRICTIVE USING (
 public.compliance_reporting_visible_203(tenant_id,beneficiary_id,investigation_id,related_clients,related_users)
);
CREATE POLICY c6_access ON public.compliance_regulatory_report_events AS RESTRICTIVE USING (
 EXISTS(SELECT 1 FROM public.compliance_regulatory_reports r
   WHERE (r.tenant_id,r.id)=(compliance_regulatory_report_events.tenant_id,compliance_regulatory_report_events.report_id))
);

CREATE FUNCTION public.compliance_reporting_write_203() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
 actor uuid := public.compliance_acting_user_197();
 report public.compliance_regulatory_reports%ROWTYPE;
 previous public.compliance_regulatory_report_events%ROWTYPE;
 draft jsonb;
 required text;
BEGIN
 NEW.created_at := statement_timestamp();
 IF TG_TABLE_NAME='compliance_regulatory_reports' THEN
  IF NEW.prepared_by IS DISTINCT FROM actor OR NOT coalesce(public.compliance_investigation_actor_202(NEW.tenant_id,actor,'compliance.reports.prepare'),false)
    OR NOT coalesce(public.compliance_reporting_visible_203(NEW.tenant_id,NEW.beneficiary_id,NEW.investigation_id,NEW.related_clients,NEW.related_users),false)
    OR EXISTS(SELECT 1 FROM unnest(NEW.related_clients) c(id) WHERE NOT EXISTS (
      SELECT 1 FROM public.clients a WHERE (a.tenant_id,a.id)=(NEW.tenant_id,c.id)))
    OR EXISTS(SELECT 1 FROM unnest(NEW.related_users) u(id) WHERE NOT EXISTS (
      SELECT 1 FROM public.memberships m WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,u.id))) THEN RAISE EXCEPTION 'C6_SCOPE'; END IF;
  IF NEW.kind='ROS' THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','c5-case',NEW.tenant_id,NEW.investigation_id),202));
   IF (SELECT status FROM public.compliance_investigation_events e
     WHERE (e.tenant_id,e.investigation_id)=(NEW.tenant_id,NEW.investigation_id) ORDER BY revision DESC LIMIT 1) IS DISTINCT FROM 'ESCALATED' THEN
     RAISE EXCEPTION 'C6_CASE_NOT_ESCALATED';
   END IF;
  END IF;
  RETURN NEW;
 END IF;
 required := CASE WHEN NEW.event IN ('APPROVE','RETURN') THEN 'compliance.reports.approve'
    WHEN NEW.event IN ('EXPORT','RECORD') THEN 'compliance.reports.export' ELSE 'compliance.reports.prepare' END;
 IF NEW.actor_id IS DISTINCT FROM actor OR NOT coalesce(public.compliance_investigation_actor_202(NEW.tenant_id,actor,required),false) THEN
   RAISE EXCEPTION 'C6_SCOPE';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','c6-report',NEW.tenant_id,NEW.report_id),203));
 SELECT * INTO report FROM public.compliance_regulatory_reports r WHERE (r.tenant_id,r.id)=(NEW.tenant_id,NEW.report_id);
 IF NOT FOUND THEN RAISE EXCEPTION 'C6_SCOPE'; END IF;
 SELECT * INTO previous FROM public.compliance_regulatory_report_events e
  WHERE (e.tenant_id,e.report_id)=(NEW.tenant_id,NEW.report_id) ORDER BY revision DESC LIMIT 1;
 IF NEW.revision IS DISTINCT FROM coalesce(previous.revision,0)+1 THEN RAISE EXCEPTION 'C6_STALE'; END IF;
 NEW.maker_id := CASE WHEN NEW.event IN ('DRAFT','CORRECT') THEN actor ELSE previous.maker_id END;
 IF NEW.event IN ('RETURN','APPROVE') AND (NEW.maker_id=actor OR NOT public.user_conflict_declaration_current_161(NEW.tenant_id,actor)) THEN
   RAISE EXCEPTION 'C6_INDEPENDENT_REVIEW';
 END IF;
 IF NEW.event='SUBMIT' AND NEW.maker_id IS DISTINCT FROM actor THEN RAISE EXCEPTION 'C6_SCOPE'; END IF;
 NEW.status := CASE
   WHEN NEW.event='DRAFT' AND previous.id IS NULL AND actor=report.prepared_by THEN 'DRAFT'
   WHEN NEW.event='CORRECT' AND previous.status IN ('DRAFT','APPROVED','EXPORTED','RECORDED') THEN 'DRAFT'
   WHEN NEW.event='SUBMIT' AND previous.status='DRAFT' THEN 'IN_REVIEW'
   WHEN NEW.event='RETURN' AND previous.status='IN_REVIEW' THEN 'DRAFT'
   WHEN NEW.event='APPROVE' AND previous.status='IN_REVIEW' THEN 'APPROVED'
   WHEN NEW.event='EXPORT' AND previous.status IN ('APPROVED','EXPORTED') THEN 'EXPORTED'
   WHEN NEW.event='RECORD' AND previous.status IN ('APPROVED','EXPORTED') THEN 'RECORDED' END;
 IF NEW.status IS NULL THEN RAISE EXCEPTION 'C6_TRANSITION'; END IF;
 IF NEW.snapshot IS NOT NULL AND (jsonb_typeof(NEW.snapshot)<>'object'
    OR NEW.snapshot->>'format' IS DISTINCT FROM 'INTERNAL_PREPARATION'
    OR NEW.snapshot->'officialSubmissionReady' IS DISTINCT FROM 'false'::jsonb) THEN RAISE EXCEPTION 'C6_TRANSITION'; END IF;
 IF NEW.event IN ('SUBMIT','APPROVE') AND report.kind='RTE' THEN
   SELECT e.snapshot INTO draft FROM public.compliance_regulatory_report_events e WHERE
     (e.tenant_id,e.report_id)=(NEW.tenant_id,NEW.report_id) AND e.snapshot IS NOT NULL ORDER BY revision DESC LIMIT 1;
   IF draft->'cash'->'complete' IS DISTINCT FROM 'true'::jsonb OR
     NOT coalesce(jsonb_array_length(draft->'cash'->'windows')>0,false)
     OR NOT EXISTS(SELECT 1 FROM public.compliance_policy_versions v JOIN public.compliance_policies p
       ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
       WHERE v.tenant_id=NEW.tenant_id AND v.id::text=draft->>'procedureId'
        AND v.content_sha256=draft->>'procedureSha256' AND p.code='C6-REGULATORY-REPORTING' AND p.category='REPORTING'
        AND v.status='APPROVED' AND v.prepared_by<>v.decided_by
        AND v.effective_from<=(now() AT TIME ZONE 'America/Santo_Domingo')::date
        AND coalesce(v.review_due_on,'infinity'::date)>=(now() AT TIME ZONE 'America/Santo_Domingo')::date
        AND EXISTS(SELECT 1 FROM public.compliance_evidence e WHERE (e.tenant_id,e.target_id)=(v.tenant_id,v.id)
          AND e.target_type='POLICY_VERSION') FOR SHARE OF v) THEN RAISE EXCEPTION 'C6_RTE_INCOMPLETE'; END IF;
 END IF;
 IF NEW.event='RECORD' AND (jsonb_typeof(NEW.receipt) IS DISTINCT FROM 'object'
    OR NOT coalesce(length(btrim(NEW.receipt->>'reference')) BETWEEN 3 AND 300,false)
    OR NOT coalesce((NEW.receipt->>'sha256') ~ '^[0-9a-f]{64}$',false)
    OR NOT coalesce((NEW.receipt->>'filedOn')::date <= (statement_timestamp() AT TIME ZONE 'America/Santo_Domingo')::date,false)) THEN
   RAISE EXCEPTION 'C6_RECEIPT_REQUIRED';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER c6_insert BEFORE INSERT ON public.compliance_regulatory_reports
 FOR EACH ROW EXECUTE FUNCTION public.compliance_reporting_write_203();
CREATE TRIGGER c6_insert BEFORE INSERT ON public.compliance_regulatory_report_events
 FOR EACH ROW EXECUTE FUNCTION public.compliance_reporting_write_203();
CREATE FUNCTION public.compliance_reporting_requires_draft_203() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.compliance_regulatory_report_events
    WHERE (tenant_id,report_id,revision)=(NEW.tenant_id,NEW.id,1)) THEN RAISE EXCEPTION 'C6_TRANSITION'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER c6_initial_draft AFTER INSERT ON public.compliance_regulatory_reports
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.compliance_reporting_requires_draft_203();
INSERT INTO public.schema_migrations(version,name) VALUES(203,'compliance_regulatory_reporting');
\endif
COMMIT;
