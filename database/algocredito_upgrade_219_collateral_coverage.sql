-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=219) AS apply_219 \gset
\if :apply_219
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 218 THEN
    RAISE EXCEPTION 'COLLATERAL_219_REQUIRES_218';
  END IF;
END $$;

CREATE TABLE public.collateral_valuation_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  version integer NOT NULL CHECK (version>0),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 3 AND 160),
  commercial_pct numeric NOT NULL CHECK (commercial_pct BETWEEN 0 AND 100 AND scale(commercial_pct)<=6),
  realization_pct numeric NOT NULL CHECK (realization_pct BETWEEN 0 AND 100 AND scale(realization_pct)<=6),
  basis text NOT NULL CHECK (length(btrim(basis)) BETWEEN 10 AND 1000),
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text CHECK (length(btrim(decision_reason)) BETWEEN 10 AND 1000),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,version),
  FOREIGN KEY (tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK ((status='PROPOSED' AND decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL)
    OR (status IN ('APPROVED','REJECTED') AND decided_by IS NOT NULL AND decided_by<>prepared_by
      AND decided_at IS NOT NULL AND decision_reason IS NOT NULL))
);
CREATE UNIQUE INDEX collateral_one_proposed_method_219 ON public.collateral_valuation_methods(tenant_id) WHERE status='PROPOSED';

CREATE TABLE public.collateral_valuations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  collateral_id uuid NOT NULL,
  version integer NOT NULL CHECK (version>0),
  method_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  kind text NOT NULL CHECK (kind IN ('INITIAL','PERIODIC','EXTRAORDINARY')),
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  commercial numeric(14,2) NOT NULL CHECK (commercial>=0),
  realization numeric(14,2) NOT NULL CHECK (realization>=0 AND realization<=commercial),
  ownership_pct numeric NOT NULL CHECK (ownership_pct>0 AND ownership_pct<=100 AND scale(ownership_pct)<=6),
  appraised_on date NOT NULL,
  remind_on date NOT NULL,
  valid_until date NOT NULL,
  appraiser text NOT NULL CHECK (length(btrim(appraiser)) BETWEEN 3 AND 160),
  basis text NOT NULL CHECK (length(btrim(basis)) BETWEEN 10 AND 1000),
  restriction text CHECK (length(btrim(restriction)) BETWEEN 3 AND 500),
  liens jsonb NOT NULL CHECK (jsonb_typeof(liens)='array' AND jsonb_array_length(liens)<=50),
  allocations jsonb NOT NULL CHECK (jsonb_typeof(allocations)='array' AND jsonb_array_length(allocations)<=100),
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text CHECK (length(btrim(decision_reason)) BETWEEN 10 AND 1000),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,collateral_id,version),
  FOREIGN KEY (tenant_id,collateral_id) REFERENCES public.collateral_assets(tenant_id,id),
  FOREIGN KEY (tenant_id,method_id) REFERENCES public.collateral_valuation_methods(tenant_id,id),
  FOREIGN KEY (tenant_id,evidence_id) REFERENCES public.guarantee_documents(tenant_id,id),
  FOREIGN KEY (tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK (appraised_on<=remind_on AND remind_on<=valid_until AND valid_until>appraised_on),
  CHECK ((status='PROPOSED' AND decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL)
    OR (status IN ('APPROVED','REJECTED') AND decided_by IS NOT NULL AND decided_by<>prepared_by
      AND decided_at IS NOT NULL AND decision_reason IS NOT NULL))
);
CREATE UNIQUE INDEX collateral_one_proposed_value_219 ON public.collateral_valuations(tenant_id,collateral_id) WHERE status='PROPOSED';
CREATE INDEX collateral_approved_value_219 ON public.collateral_valuations(tenant_id,collateral_id,version DESC) WHERE status='APPROVED';

ALTER TABLE public.collateral_valuation_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collateral_valuation_methods FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.collateral_valuation_methods
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
CREATE POLICY collateral_institutional_219 ON public.collateral_valuation_methods AS RESTRICTIVE
  USING ((SELECT current_setting('app.branch_all',true)='true'));

ALTER TABLE public.collateral_valuations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collateral_valuations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.collateral_valuations
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
CREATE POLICY collateral_institutional_219 ON public.collateral_valuations AS RESTRICTIVE
  USING ((SELECT current_setting('app.branch_all',true)='true'));

CREATE FUNCTION public.collateral_review_guard_219() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  actor uuid;
  permission_key text;
  last_version integer;
  today date;
  is_method boolean := TG_TABLE_NAME='collateral_valuation_methods';
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'COLLATERAL_219_IMMUTABLE'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('collateral-valuation:'||NEW.tenant_id,0));
  IF TG_OP='INSERT' THEN
    actor := NEW.prepared_by;
    permission_key := 'guarantees.create';
    NEW.prepared_at := statement_timestamp();
    IF is_method THEN
      SELECT coalesce(max(version),0) INTO last_version FROM public.collateral_valuation_methods WHERE tenant_id=NEW.tenant_id;
    ELSE
      SELECT coalesce(max(version),0) INTO last_version FROM public.collateral_valuations
        WHERE tenant_id=NEW.tenant_id AND collateral_id=NEW.collateral_id;
    END IF;
    IF NEW.status<>'PROPOSED' OR NEW.version<>last_version+1 THEN
      RAISE EXCEPTION 'COLLATERAL_219_VERSION';
    END IF;
  ELSE
    actor := NEW.decided_by;
    permission_key := 'guarantees.validate';
    IF OLD.status<>'PROPOSED' OR NEW.status NOT IN ('APPROVED','REJECTED')
      OR (to_jsonb(NEW)-ARRAY['status','decided_by','decision_reason','decided_at'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decision_reason','decided_at'])
    THEN RAISE EXCEPTION 'COLLATERAL_219_IMMUTABLE'; END IF;
    IF actor=OLD.prepared_by THEN RAISE EXCEPTION 'COLLATERAL_219_FORBIDDEN'; END IF;
    NEW.decided_at := statement_timestamp();
  END IF;

  IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.collateral_actor',true),'')::uuid
    OR NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
      CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS keys) p
      WHERE m.tenant_id=NEW.tenant_id AND m.user_id=actor AND m.is_active AND u.is_active
        AND m.role<>'COLLECTOR' AND NOT p.keys @> ARRAY['portfolio.assigned']
        AND ('*'=ANY(p.keys) OR p.keys @> ARRAY['branches.view-all','loans.view','clients.view','guarantees.view',permission_key])
    ) THEN RAISE EXCEPTION 'COLLATERAL_219_FORBIDDEN'; END IF;
  IF is_method OR NEW.status='REJECTED' THEN RETURN NEW; END IF;

  SELECT (statement_timestamp() AT TIME ZONE timezone)::date INTO today FROM public.organizations WHERE id=NEW.tenant_id;
  IF NEW.appraised_on>today OR NEW.valid_until<=today THEN RAISE EXCEPTION 'COLLATERAL_219_DATES'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.collateral_assets a JOIN public.clients c ON (c.tenant_id,c.id)=(a.tenant_id,a.client_id)
      WHERE (a.tenant_id,a.id)=(NEW.tenant_id,NEW.collateral_id) AND a.is_active AND NOT c.is_archived AND NOT c.is_anonymized)
    OR NOT EXISTS (
      SELECT 1 FROM public.guarantee_documents d JOIN public.stored_files f ON (f.tenant_id,f.id)=(d.tenant_id,d.file_id)
      WHERE (d.tenant_id,d.id,d.collateral_id)=(NEW.tenant_id,NEW.evidence_id,NEW.collateral_id)
        AND d.is_active AND f.sha256=NEW.evidence_sha256 AND f.malware_scan_status IN ('CLEAN','SKIPPED_DEVELOPMENT')
    )
  THEN RAISE EXCEPTION 'COLLATERAL_219_EVIDENCE'; END IF;
  IF NEW.method_id IS DISTINCT FROM (SELECT id FROM public.collateral_valuation_methods
      WHERE tenant_id=NEW.tenant_id AND status='APPROVED' ORDER BY version DESC LIMIT 1)
  THEN RAISE EXCEPTION 'COLLATERAL_219_METHOD'; END IF;
  IF (NEW.kind='INITIAL') IS DISTINCT FROM (NOT EXISTS (
    SELECT 1 FROM public.collateral_valuations v WHERE (v.tenant_id,v.collateral_id)=(NEW.tenant_id,NEW.collateral_id)
      AND v.status='APPROVED' AND v.id<>NEW.id))
  THEN RAISE EXCEPTION 'COLLATERAL_219_KIND'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.collateral_valuations v WHERE (v.tenant_id,v.collateral_id)=(NEW.tenant_id,NEW.collateral_id)
      AND v.status='APPROVED' AND v.id<>NEW.id AND v.appraised_on>NEW.appraised_on
  ) THEN RAISE EXCEPTION 'COLLATERAL_219_DATES'; END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(NEW.liens) AS l(reference text,priority integer,amount numeric,currency text)
    WHERE length(btrim(coalesce(l.reference,''))) NOT BETWEEN 3 AND 160 OR l.priority IS NULL OR l.priority<=0
      OR l.currency IS DISTINCT FROM NEW.currency OR l.amount IS NULL OR l.amount<=0
      OR l.amount>999999999999.99 OR scale(l.amount)>2
  ) OR (SELECT count(DISTINCT lower(btrim(l->>'reference'))) FROM jsonb_array_elements(NEW.liens) l)<>jsonb_array_length(NEW.liens)
  THEN RAISE EXCEPTION 'COLLATERAL_219_LIEN'; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(NEW.allocations) AS a("linkId" uuid,percent numeric)
    LEFT JOIN public.loan_collateral g ON (g.tenant_id,g.id,g.collateral_id)=(NEW.tenant_id,a."linkId",NEW.collateral_id) AND g.is_active
    LEFT JOIN public.loans l ON (l.tenant_id,l.id)=(g.tenant_id,g.loan_id)
    WHERE l.id IS NULL OR l.currency IS DISTINCT FROM NEW.currency OR a.percent IS NULL
      OR a.percent<=0 OR a.percent>100 OR scale(a.percent)>6
  ) OR (SELECT count(DISTINCT (a->>'linkId')::uuid) FROM jsonb_array_elements(NEW.allocations) a)<>jsonb_array_length(NEW.allocations)
    OR coalesce((SELECT sum(a.percent) FROM jsonb_to_recordset(NEW.allocations) AS a(percent numeric)),0)>100
  THEN RAISE EXCEPTION 'COLLATERAL_219_ALLOCATION'; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER collateral_valuation_guard_219 BEFORE INSERT OR UPDATE OR DELETE ON public.collateral_valuations
  FOR EACH ROW EXECUTE FUNCTION public.collateral_review_guard_219();
CREATE TRIGGER collateral_method_guard_219 BEFORE INSERT OR UPDATE OR DELETE ON public.collateral_valuation_methods
  FOR EACH ROW EXECUTE FUNCTION public.collateral_review_guard_219();
CREATE TRIGGER collateral_valuation_truncate_219 BEFORE TRUNCATE ON public.collateral_valuations
  FOR EACH STATEMENT EXECUTE FUNCTION public.collateral_review_guard_219();
CREATE TRIGGER collateral_method_truncate_219 BEFORE TRUNCATE ON public.collateral_valuation_methods
  FOR EACH STATEMENT EXECUTE FUNCTION public.collateral_review_guard_219();

REVOKE ALL ON public.collateral_valuations,public.collateral_valuation_methods FROM PUBLIC;
REVOKE ALL ON FUNCTION public.collateral_review_guard_219() FROM PUBLIC;
INSERT INTO public.schema_migrations(version,name) VALUES (219,'collateral_coverage');
\endif
COMMIT;
