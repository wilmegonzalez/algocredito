-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=220) AS apply_220 \gset
\if :apply_220
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 219 THEN
    RAISE EXCEPTION 'COLLECTION_METHODOLOGY_220_REQUIRES_219';
  END IF;
END $$;

CREATE TABLE public.report_collection_methods (
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  version integer NOT NULL CHECK (version>0),
  effective_on date NOT NULL CHECK (extract(day FROM effective_on)=1),
  basis text NOT NULL CHECK (length(btrim(basis)) BETWEEN 10 AND 1000),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text CHECK (length(btrim(decision_reason)) BETWEEN 10 AND 1000),
  PRIMARY KEY (tenant_id,version),
  FOREIGN KEY (tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK ((status='PROPOSED' AND num_nonnulls(decided_by,decided_at,decision_reason)=0)
      OR (status<>'PROPOSED' AND num_nonnulls(decided_by,decided_at,decision_reason)=3 AND decided_by<>prepared_by))
);
CREATE UNIQUE INDEX report_collection_effective_220
  ON public.report_collection_methods(tenant_id,effective_on) WHERE status='APPROVED';

CREATE TABLE public.report_collection_boundaries (
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  boundary_date date NOT NULL CHECK (extract(day FROM boundary_date)=1),
  observed_at timestamptz NOT NULL,
  insertion_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  PRIMARY KEY (tenant_id,boundary_date)
);

CREATE TABLE public.report_collection_obligations (
  tenant_id uuid NOT NULL,
  opens_on date NOT NULL,
  installment_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  product_id uuid,
  assigned_to uuid,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  due_on date NOT NULL,
  principal numeric NOT NULL CHECK (principal>0),
  PRIMARY KEY(tenant_id,opens_on,installment_id),
  FOREIGN KEY(tenant_id,opens_on) REFERENCES public.report_collection_boundaries(tenant_id,boundary_date)
);

-- Receipts already visible when the cohort opened, including receipts on day one.
CREATE TABLE public.report_collection_open_receipts (
  tenant_id uuid NOT NULL,
  opens_on date NOT NULL,
  payment_id uuid NOT NULL,
  PRIMARY KEY(tenant_id,opens_on,payment_id),
  FOREIGN KEY(tenant_id,opens_on) REFERENCES public.report_collection_boundaries(tenant_id,boundary_date)
);

CREATE TABLE public.report_collection_results (
  tenant_id uuid NOT NULL,
  opens_on date NOT NULL,
  closes_on date NOT NULL CHECK (closes_on>opens_on),
  grain text NOT NULL CHECK (grain IN ('MONTHLY','QUARTERLY','ANNUAL')),
  method_version integer NOT NULL,
  installment_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  product_id uuid,
  assigned_to uuid,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  overdue boolean NOT NULL,
  principal numeric NOT NULL CHECK (principal>0),
  recovered numeric NOT NULL CHECK (recovered BETWEEN 0 AND principal),
  advance numeric NOT NULL CHECK (advance>=0),
  reversed numeric NOT NULL CHECK (reversed>=0),
  workout boolean NOT NULL,
  charged_off boolean NOT NULL,
  incomplete boolean NOT NULL,
  PRIMARY KEY(tenant_id,closes_on,grain,installment_id),
  FOREIGN KEY(tenant_id,closes_on) REFERENCES public.report_collection_boundaries(tenant_id,boundary_date),
  FOREIGN KEY(tenant_id,opens_on,installment_id) REFERENCES public.report_collection_obligations(tenant_id,opens_on,installment_id),
  FOREIGN KEY(tenant_id,method_version) REFERENCES public.report_collection_methods(tenant_id,version)
);

CREATE FUNCTION public.report_collection_method_guard_220() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; permission_key text;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'PROPOSED' THEN RAISE EXCEPTION 'COLLECTION_PROPOSAL_REQUIRED'; END IF;
    actor:=NEW.prepared_by;
    permission_key:='collection-goals.manage';
    NEW.prepared_at:=statement_timestamp();
  ELSIF TG_OP='UPDATE' THEN
    IF OLD.status<>'PROPOSED' OR NEW.status NOT IN ('APPROVED','REJECTED')
      OR (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_reason'])
         IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_reason']) THEN
      RAISE EXCEPTION 'COLLECTION_METHOD_IMMUTABLE';
    END IF;
    actor:=NEW.decided_by;
    permission_key:='accounting.period.manage';
    NEW.decided_at:=statement_timestamp();
  ELSE
    RAISE EXCEPTION 'COLLECTION_METHOD_IMMUTABLE';
  END IF;
  IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.report_collection_actor',true),'')::uuid
    OR NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
      CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS keys) p
      WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,actor) AND m.is_active AND u.is_active
        AND (p.keys @> ARRAY['*'] OR p.keys @> ARRAY[permission_key,'branches.view-all','reports.view','collections.view','payments.view'])
    ) THEN RAISE EXCEPTION 'COLLECTION_METHOD_ACTOR_FORBIDDEN'; END IF;
  IF NEW.status='APPROVED' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('report-collection:'||NEW.tenant_id,0));
    IF NEW.effective_on<=(SELECT (statement_timestamp() AT TIME ZONE timezone)::date FROM public.organizations WHERE id=NEW.tenant_id)
      OR EXISTS(SELECT 1 FROM public.report_collection_methods m WHERE m.tenant_id=NEW.tenant_id
         AND m.status='APPROVED' AND m.effective_on>=NEW.effective_on) THEN
      RAISE EXCEPTION 'COLLECTION_METHOD_EFFECTIVE_DATE_INVALID';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.report_collection_snapshot_guard_220() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'COLLECTION_COHORT_IMMUTABLE'; END IF;
  IF TG_TABLE_NAME='report_collection_boundaries' THEN
    NEW.insertion_tx:=pg_current_xact_id();
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.report_collection_boundaries b WHERE b.tenant_id=NEW.tenant_id
      AND b.boundary_date=(CASE WHEN TG_TABLE_NAME='report_collection_results'
            THEN (to_jsonb(NEW)->>'closes_on')::date ELSE NEW.opens_on END)
      AND b.insertion_tx=pg_current_xact_id()
  ) THEN RAISE EXCEPTION 'COLLECTION_COHORT_SEALED'; END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE rel text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['report_collection_methods','report_collection_boundaries','report_collection_obligations','report_collection_results','report_collection_open_receipts']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',rel);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',rel);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',rel);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON public.%I
      USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid))$p$,rel);
    IF rel IN ('report_collection_obligations','report_collection_results') THEN
      EXECUTE format($p$CREATE POLICY collection_branch_220 ON public.%I AS RESTRICTIVE USING (
        (SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
        OR (SELECT current_setting('app.branch_all',true)='true')
        OR branch_id=ANY(((SELECT string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[]))::uuid[])
      )$p$,rel);
    END IF;
    EXECUTE format('CREATE TRIGGER collection_rows_220 BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.%I()',
      rel,CASE WHEN rel='report_collection_methods' THEN 'report_collection_method_guard_220' ELSE 'report_collection_snapshot_guard_220' END);
    EXECUTE format('CREATE TRIGGER collection_truncate_220 BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.%I()',
      rel,CASE WHEN rel='report_collection_methods' THEN 'report_collection_method_guard_220' ELSE 'report_collection_snapshot_guard_220' END);
  END LOOP;
END $$;
INSERT INTO public.schema_migrations(version,name) VALUES (220,'Institutional collection cohorts');
\endif
COMMIT;
