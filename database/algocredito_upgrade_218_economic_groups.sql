-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=218) AS apply_218 \gset
\if :apply_218
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 217 THEN
    RAISE EXCEPTION 'ECONOMIC_GROUP_REQUIRES_217';
  END IF;
END $$;

CREATE TABLE public.economic_group_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  file_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 3 AND 180),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  uploaded_by uuid NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (tenant_id,sha256),
  FOREIGN KEY (tenant_id,file_id) REFERENCES public.stored_files(tenant_id,id),
  FOREIGN KEY (tenant_id,uploaded_by) REFERENCES public.memberships(tenant_id,user_id)
);

CREATE TABLE public.economic_group_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  group_id uuid NOT NULL,
  version integer NOT NULL CHECK (version>0),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 3 AND 160),
  valid_from date NOT NULL,
  valid_until date,
  members jsonb NOT NULL CHECK (jsonb_typeof(members)='array' AND jsonb_array_length(members) BETWEEN 2 AND 100),
  relationships jsonb NOT NULL CHECK (jsonb_typeof(relationships)='array' AND jsonb_array_length(relationships) BETWEEN 1 AND 300),
  basis text NOT NULL CHECK (char_length(btrim(basis)) BETWEEN 10 AND 1000),
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text CHECK (char_length(btrim(decision_reason)) BETWEEN 10 AND 1000),
  UNIQUE (tenant_id,group_id,version),
  FOREIGN KEY (tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK (valid_until IS NULL OR valid_until>valid_from),
  CHECK ((status='PROPOSED' AND decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL)
      OR (status IN ('APPROVED','REJECTED') AND decided_by IS NOT NULL AND decided_by<>prepared_by
          AND decided_at IS NOT NULL AND decision_reason IS NOT NULL))
);
CREATE UNIQUE INDEX economic_group_one_proposal_218
  ON public.economic_group_versions (tenant_id,group_id) WHERE status='PROPOSED';
CREATE INDEX economic_group_effective_218
  ON public.economic_group_versions (tenant_id,group_id,valid_from DESC) WHERE status='APPROVED';

ALTER TABLE public.economic_group_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.economic_group_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.economic_group_evidence
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid))
  WITH CHECK (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
CREATE POLICY economic_group_scope_218 ON public.economic_group_evidence AS RESTRICTIVE
  USING ((SELECT current_setting('app.branch_all',true)='true'));

ALTER TABLE public.economic_group_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.economic_group_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.economic_group_versions
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid))
  WITH CHECK (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
CREATE POLICY economic_group_scope_218 ON public.economic_group_versions AS RESTRICTIVE
  USING ((SELECT current_setting('app.branch_all',true)='true'));

CREATE FUNCTION public.economic_group_actor_218(p_tenant uuid,p_actor uuid,p_permission text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p_actor IS NOT NULL
     AND p_actor=nullif(current_setting('app.economic_group_actor',true),'')::uuid
     AND current_setting('app.branch_all',true)='true'
     AND EXISTS (
       SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
       CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS keys) p
       WHERE m.tenant_id=p_tenant AND m.user_id=p_actor AND m.is_active AND u.is_active
         AND m.role<>'COLLECTOR' AND NOT p.keys @> ARRAY['portfolio.assigned']
         AND ('*'=ANY(p.keys) OR p.keys @> ARRAY['branches.view-all','clients.view','clients.compliance.view',p_permission])
     )
$$;

CREATE FUNCTION public.economic_group_evidence_guard_218() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'ECONOMIC_GROUP_IMMUTABLE'; END IF;
  IF public.economic_group_actor_218(NEW.tenant_id,NEW.uploaded_by,'clients.company.manage') IS DISTINCT FROM true
    OR NOT EXISTS (SELECT 1 FROM public.stored_files f WHERE f.tenant_id=NEW.tenant_id AND f.id=NEW.file_id
      AND f.sha256=NEW.sha256 AND f.created_by=NEW.uploaded_by AND f.malware_scan_status IN ('CLEAN','SKIPPED_DEVELOPMENT')) THEN
    RAISE EXCEPTION 'ECONOMIC_GROUP_EVIDENCE_INVALID';
  END IF;
  NEW.uploaded_at := statement_timestamp();
  RETURN NEW;
END $$;

CREATE FUNCTION public.economic_group_guard_218() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  org_today date;
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'ECONOMIC_GROUP_IMMUTABLE'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('economic-group:'||NEW.tenant_id,0));
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'PROPOSED' OR public.economic_group_actor_218(NEW.tenant_id,NEW.prepared_by,'clients.company.manage')
      IS DISTINCT FROM true THEN RAISE EXCEPTION 'ECONOMIC_GROUP_FORBIDDEN'; END IF;
    IF NEW.version<>(SELECT coalesce(max(v.version),0)+1 FROM public.economic_group_versions v
         WHERE (v.tenant_id,v.group_id)=(NEW.tenant_id,NEW.group_id)) THEN
      RAISE EXCEPTION 'ECONOMIC_GROUP_VERSION_CONFLICT';
    END IF;
    NEW.prepared_at := statement_timestamp();
  ELSE
    IF OLD.status<>'PROPOSED' OR NEW.status NOT IN ('APPROVED','REJECTED')
      OR (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_reason'])
         IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_reason']) THEN
      RAISE EXCEPTION 'ECONOMIC_GROUP_IMMUTABLE';
    END IF;
    IF NEW.decided_by=OLD.prepared_by OR public.economic_group_actor_218(NEW.tenant_id,NEW.decided_by,'clients.company.review')
      IS DISTINCT FROM true THEN RAISE EXCEPTION 'ECONOMIC_GROUP_FORBIDDEN'; END IF;
    NEW.decided_at := statement_timestamp();
    IF NEW.status='REJECTED' THEN RETURN NEW; END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(NEW.members) m("clientId" uuid,sector text)
    LEFT JOIN public.clients c ON c.tenant_id=NEW.tenant_id AND c.id=m."clientId"
    WHERE c.id IS NULL OR c.is_archived OR c.anonymized_at IS NOT NULL
       OR (m.sector IS NOT NULL AND (length(btrim(m.sector)) NOT BETWEEN 2 AND 100 OR m.sector ~ '[[:cntrl:]]'))
  ) OR (SELECT count(DISTINCT m->>'clientId') FROM jsonb_array_elements(NEW.members) m)<>jsonb_array_length(NEW.members) THEN
    RAISE EXCEPTION 'ECONOMIC_GROUP_MEMBER_INVALID';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(NEW.relationships) r(
      "fromId" uuid,"toId" uuid,kind text,ownership numeric,"evidenceId" uuid,"evidenceSource" text,note text)
    WHERE r."fromId" IS NULL OR r."toId" IS NULL OR r."fromId"=r."toId" OR r.kind IS NULL OR r.kind NOT IN ('OWNERSHIP','CONTROL','LINK','DEPENDENCY')
       OR NOT NEW.members @> jsonb_build_array(jsonb_build_object('clientId',r."fromId"))
       OR NOT NEW.members @> jsonb_build_array(jsonb_build_object('clientId',r."toId"))
       OR (r.kind='LINK' AND r."fromId">r."toId")
       OR (r.kind='OWNERSHIP' AND (r.ownership IS NULL OR r.ownership<=0 OR r.ownership>100 OR scale(r.ownership)>6))
       OR (r.kind<>'OWNERSHIP' AND r.ownership IS NOT NULL)
       OR length(btrim(coalesce(r.note,''))) NOT BETWEEN 3 AND 500
       OR (
         (r."evidenceSource"='GROUP' AND EXISTS (SELECT 1 FROM public.economic_group_evidence e
          WHERE e.tenant_id=NEW.tenant_id AND e.id=r."evidenceId"))
         OR (r."evidenceSource"='KYB' AND EXISTS (SELECT 1 FROM public.client_company_documents d
          JOIN public.stored_files f ON (f.tenant_id,f.id,f.sha256)=(d.tenant_id,d.file_id,d.sha256)
          WHERE d.tenant_id=NEW.tenant_id AND d.id=r."evidenceId" AND d.client_id IN (r."fromId",r."toId")
            AND f.malware_scan_status IN ('CLEAN','SKIPPED_DEVELOPMENT')))
       ) IS DISTINCT FROM TRUE
  ) OR EXISTS (
    SELECT 1 FROM jsonb_to_recordset(NEW.relationships) r("fromId" uuid,"toId" uuid,kind text)
      GROUP BY r."fromId",r."toId",r.kind HAVING count(*)>1
  ) OR EXISTS (
    SELECT 1 FROM jsonb_to_recordset(NEW.relationships) r("toId" uuid,kind text,ownership numeric)
      WHERE r.kind='OWNERSHIP' GROUP BY r."toId" HAVING sum(r.ownership)>100
  ) THEN RAISE EXCEPTION 'ECONOMIC_GROUP_RELATIONSHIP_INVALID'; END IF;

  IF EXISTS (
    WITH RECURSIVE edges AS (
      SELECT r."fromId" AS a,r."toId" AS b FROM jsonb_to_recordset(NEW.relationships) r("fromId" uuid,"toId" uuid,kind text)
        WHERE kind<>'LINK'
    ), reach(a,b) AS (
      SELECT a,b FROM edges UNION SELECT reach.a,edges.b FROM reach JOIN edges ON edges.a=reach.b
    ) SELECT 1 FROM reach WHERE a=b
  ) THEN RAISE EXCEPTION 'ECONOMIC_GROUP_CIRCULAR'; END IF;

  IF (WITH RECURSIVE edges AS (
    SELECT r."fromId" AS a,r."toId" AS b FROM jsonb_to_recordset(NEW.relationships) r("fromId" uuid,"toId" uuid)
    UNION
    SELECT r."toId",r."fromId" FROM jsonb_to_recordset(NEW.relationships) r("fromId" uuid,"toId" uuid)
  ), reach(id) AS (
    SELECT (NEW.members->0->>'clientId')::uuid UNION SELECT e.b FROM reach JOIN edges e ON e.a=reach.id
  ) SELECT count(*) FROM reach)<>jsonb_array_length(NEW.members) THEN
    RAISE EXCEPTION 'ECONOMIC_GROUP_DISCONNECTED';
  END IF;

  IF NEW.status='APPROVED' THEN
    SELECT (statement_timestamp() AT TIME ZONE o.timezone)::date INTO org_today
      FROM public.organizations o WHERE o.id=NEW.tenant_id;
    IF NEW.valid_from<org_today OR EXISTS (
      SELECT 1 FROM public.economic_group_versions v WHERE v.tenant_id=NEW.tenant_id AND v.group_id=NEW.group_id
        AND v.status='APPROVED' AND v.valid_from>=NEW.valid_from
    ) THEN RAISE EXCEPTION 'ECONOMIC_GROUP_EFFECTIVE_DATE'; END IF;

    IF EXISTS (
      WITH periods AS (
        SELECT members, valid_from, least(valid_until,lead(valid_from) OVER (PARTITION BY group_id ORDER BY valid_from)) AS until
          FROM public.economic_group_versions
          WHERE tenant_id=NEW.tenant_id AND status='APPROVED' AND group_id<>NEW.group_id
      )
      SELECT 1 FROM periods p CROSS JOIN LATERAL jsonb_array_elements(NEW.members) m
        WHERE daterange(p.valid_from,p.until,'[)') && daterange(NEW.valid_from,NEW.valid_until,'[)')
          AND p.members @> jsonb_build_array(jsonb_build_object('clientId',m->>'clientId'))
    ) THEN RAISE EXCEPTION 'ECONOMIC_GROUP_OVERLAP'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER economic_group_guard_218 BEFORE INSERT OR UPDATE OR DELETE ON public.economic_group_versions
  FOR EACH ROW EXECUTE FUNCTION public.economic_group_guard_218();
CREATE TRIGGER economic_group_truncate_218 BEFORE TRUNCATE ON public.economic_group_versions
  FOR EACH STATEMENT EXECUTE FUNCTION public.economic_group_guard_218();
CREATE TRIGGER economic_group_evidence_guard_218 BEFORE INSERT OR UPDATE OR DELETE ON public.economic_group_evidence
  FOR EACH ROW EXECUTE FUNCTION public.economic_group_evidence_guard_218();
CREATE TRIGGER economic_group_evidence_truncate_218 BEFORE TRUNCATE ON public.economic_group_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION public.economic_group_evidence_guard_218();

REVOKE ALL ON public.economic_group_versions, public.economic_group_evidence FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.economic_group_guard_218(), public.economic_group_evidence_guard_218() FROM PUBLIC;

INSERT INTO public.schema_migrations(version,name) VALUES (218,'economic_groups');
\endif
COMMIT;
