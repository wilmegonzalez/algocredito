-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS public.report_governance_230 (
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('MAP','GOAL')),
  branch_id uuid,
  effective_on date NOT NULL CHECK (isfinite(effective_on)),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text CHECK (length(btrim(decision_reason)) BETWEEN 10 AND 1000),
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES public.branches(tenant_id,id),
  FOREIGN KEY (tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK ((kind='MAP')=(branch_id IS NULL)),
  CHECK ((status='PROPOSED' AND decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL)
      OR (status<>'PROPOSED' AND decided_by IS NOT NULL AND decided_by<>prepared_by AND decided_at IS NOT NULL AND decision_reason IS NOT NULL))
);
ALTER TABLE public.report_governance_230 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_governance_230 FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.report_governance_230 FROM PUBLIC;
DROP POLICY IF EXISTS report_governance_tenant_230 ON public.report_governance_230;
CREATE POLICY report_governance_tenant_230 ON public.report_governance_230
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
CREATE UNIQUE INDEX IF NOT EXISTS report_governance_map_230 ON public.report_governance_230(tenant_id,effective_on)
  WHERE kind='MAP' AND status='APPROVED';
CREATE INDEX IF NOT EXISTS report_governance_goal_230 ON public.report_governance_230
  (tenant_id,branch_id,(payload->>'metric'),(payload->>'currency'),effective_on) WHERE kind='GOAL' AND status='APPROVED';

CREATE OR REPLACE FUNCTION public.report_governance_guard_230() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; required text; today date; start_on date; end_on date; metric text; formula text;
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_IMMUTABLE'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'PROPOSED' THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_PROPOSAL_REQUIRED'; END IF;
    NEW.prepared_at:=clock_timestamp();
    actor:=NEW.prepared_by;
    required:=CASE WHEN NEW.kind='MAP' THEN 'accounting.mappings.manage' ELSE 'collection-goals.manage' END;
  ELSE
    IF OLD.status<>'PROPOSED' OR NEW.status NOT IN ('APPROVED','REJECTED') OR NEW.decided_by=OLD.prepared_by
      OR (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_reason'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_reason']) THEN
      RAISE EXCEPTION 'REPORT_GOVERNANCE_INDEPENDENT_DECISION';
    END IF;
    NEW.decided_at:=clock_timestamp();
    actor:=NEW.decided_by;
    required:='accounting.period.manage';
  END IF;
  IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.report_governance_actor',true),'')::uuid
    OR NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
      JOIN public.roles r ON (r.tenant_id,r.id)=(m.tenant_id,m.role_id)
      JOIN public.organizations o ON o.id=m.tenant_id
      CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS permissions) p
      WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,actor) AND m.is_active AND u.is_active AND o.is_active
        AND NOT u.must_change_password AND r.code<>'COLLECTOR' AND NOT ('portfolio.assigned'=ANY(p.permissions))
        AND (m.role='OWNER' OR p.permissions @> ARRAY[required,'branches.view-all',
          CASE WHEN NEW.kind='MAP' THEN 'accounting.view' ELSE 'branches.reports.view' END]::text[])
    ) THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_FORBIDDEN'; END IF;
  IF NEW.status='REJECTED' THEN RETURN NEW; END IF;
  IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_ISOLATION'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('report-governance:'||NEW.tenant_id::text,0));
  SELECT (clock_timestamp() AT TIME ZONE o.timezone)::date INTO today FROM public.organizations o WHERE o.id=NEW.tenant_id;
  IF NEW.kind='MAP' THEN
    IF NEW.effective_on<=today OR EXISTS (SELECT 1 FROM public.report_governance_230 v WHERE v.tenant_id=NEW.tenant_id
        AND v.kind='MAP' AND v.status='APPROVED' AND v.effective_on>=NEW.effective_on) THEN
      RAISE EXCEPTION 'REPORT_GOVERNANCE_MAP_DATE';
    END IF;
    IF NEW.payload->>'baseVersion' IS DISTINCT FROM (SELECT v.id::text FROM public.report_governance_230 v
      WHERE v.tenant_id=NEW.tenant_id AND v.kind='MAP' AND v.status='APPROVED' ORDER BY v.effective_on DESC LIMIT 1)
      THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_MAP_STALE'; END IF;
    IF jsonb_typeof(NEW.payload->'entries') IS DISTINCT FROM 'array'
      OR jsonb_array_length(NEW.payload->'entries') NOT BETWEEN 1 AND 5000 THEN
      RAISE EXCEPTION 'REPORT_GOVERNANCE_MAPPING_INVALID';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(NEW.payload->'entries') x("accountId" uuid,"lineId" uuid)
      LEFT JOIN public.accounting_chart_of_accounts a ON (a.tenant_id,a.id)=(NEW.tenant_id,x."accountId")
      LEFT JOIN public.accounting_report_lines l ON (l.tenant_id,l.id)=(NEW.tenant_id,x."lineId")
      WHERE a.id IS NULL OR l.id IS NULL OR NOT l.is_active OR a.account_type<>l.section
        OR l.statement<>CASE WHEN a.account_type IN ('INCOME','EXPENSE') THEN 'INCOME_STATEMENT' ELSE 'BALANCE_SHEET' END
    ) OR EXISTS (
      SELECT 1 FROM jsonb_to_recordset(NEW.payload->'entries') x("accountId" uuid,"lineId" uuid)
      GROUP BY x."accountId" HAVING count(*)>1
    ) OR EXISTS (
      SELECT 1 FROM public.accounting_chart_of_accounts a
      LEFT JOIN jsonb_to_recordset(NEW.payload->'entries') x("accountId" uuid,"lineId" uuid) ON x."accountId"=a.id
      WHERE a.tenant_id=NEW.tenant_id AND a.allows_posting AND x."accountId" IS NULL
    ) THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_MAPPING_INVALID'; END IF;
  ELSE
    start_on:=(NEW.payload->>'from')::date;
    end_on:=(NEW.payload->>'to')::date;
    metric:=NEW.payload->>'metric'; formula:=NEW.payload->>'formula';
    IF start_on IS NULL OR end_on IS NULL OR NOT isfinite(start_on) OR NOT isfinite(end_on) OR end_on<start_on
      OR NEW.effective_on NOT BETWEEN start_on AND end_on OR end_on-start_on>366
      OR coalesce(metric,'') NOT IN ('PLACEMENT','RECOVERY','SAVINGS','PORTFOLIO_GROWTH','CLIENTS','PROFITABILITY','DELINQUENCY','EFFICIENCY')
      OR coalesce(NEW.payload->>'direction','') NOT IN ('UP','DOWN')
      OR coalesce(NEW.payload->>'target','') !~ '^[0-9]{1,15}(\.[0-9]{1,4})?$'
      OR coalesce(NEW.payload->>'weight','') !~ '^[0-9]{1,3}(\.[0-9]{1,2})?$'
      OR (NEW.payload->>'weight')::numeric NOT BETWEEN 0.01 AND 100
      OR (CASE WHEN metric='CLIENTS' THEN NEW.payload->>'currency' IS DISTINCT FROM '' ELSE coalesce(NEW.payload->>'currency','') !~ '^[A-Z]{3}$' END)
      OR NOT EXISTS (SELECT 1 FROM public.branches b WHERE (b.tenant_id,b.id)=(NEW.tenant_id,NEW.branch_id) AND b.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
        WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,(NEW.payload->>'responsible')::uuid)
          AND m.is_active AND u.is_active AND (m.role='OWNER' OR
            'branches.view-all'=ANY(public.membership_effective_permissions_058(m.tenant_id,m.id)) OR EXISTS (
              SELECT 1 FROM public.user_branch_assignments a WHERE
                (a.tenant_id,a.user_id,a.branch_id)=(m.tenant_id,m.user_id,NEW.branch_id) AND a.revoked_at IS NULL)))
      OR NOT coalesce(CASE metric
        WHEN 'PLACEMENT' THEN formula='EXTERNAL_NET'
        WHEN 'RECOVERY' THEN formula IN ('PRINCIPAL','TOTAL')
        WHEN 'SAVINGS' THEN formula='NET_LEDGER'
        WHEN 'PORTFOLIO_GROWTH' THEN formula IN ('CHANGE','GROWTH_RATE')
        WHEN 'CLIENTS' THEN formula='REGISTRATIONS'
        WHEN 'PROFITABILITY' THEN formula IN ('NET_RESULT','NET_MARGIN')
        WHEN 'DELINQUENCY' THEN formula IN ('PAR30','PAR60','PAR90')
        WHEN 'EFFICIENCY' THEN formula='EXPENSE_RATIO' END,false)
      THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_GOAL_INVALID'; END IF;
    IF EXISTS (SELECT 1 FROM public.report_governance_230 v WHERE (v.tenant_id,v.branch_id)=(NEW.tenant_id,NEW.branch_id)
      AND v.kind='GOAL' AND v.status='APPROVED' AND v.payload->>'metric'=metric
      AND v.payload->>'currency'=NEW.payload->>'currency'
      AND daterange((v.payload->>'from')::date,(v.payload->>'to')::date,'[]') && daterange(start_on,end_on,'[]')
      AND ((v.payload->>'from',v.payload->>'to') IS DISTINCT FROM (NEW.payload->>'from',NEW.payload->>'to')
        OR v.effective_on>=NEW.effective_on))
      THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_GOAL_OVERLAP'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.report_mapping_history_guard_230() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_IMMUTABLE'; END IF;
  IF TG_TABLE_NAME='accounting_report_lines' THEN
    IF OLD.statement IN ('BALANCE_SHEET','INCOME_STATEMENT') THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_IMMUTABLE'; END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  -- The original bootstrap may insert only its chart-derived, actor-free template.
  IF TG_OP='INSERT' AND NEW.created_by IS NULL AND EXISTS (
    SELECT 1 FROM public.accounting_chart_of_accounts a
    LEFT JOIN public.accounting_chart_of_accounts parent ON (parent.tenant_id,parent.id)=(a.tenant_id,a.parent_id)
    JOIN public.accounting_report_lines l ON (l.tenant_id,l.id)=(a.tenant_id,NEW.report_line_id)
    WHERE (a.tenant_id,a.id)=(NEW.tenant_id,NEW.account_id) AND l.created_by IS NULL AND l.section=a.account_type
      AND ((a.parent_id IS NULL AND l.line_key='SEED_ROOT_'||a.account_type)
        OR (parent.id IS NOT NULL AND parent.parent_id IS NULL AND l.line_key='SEED_'||a.code))
  ) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'REPORT_GOVERNANCE_IMMUTABLE';
END $$;

CREATE OR REPLACE TRIGGER report_governance_rows_230 BEFORE INSERT OR UPDATE OR DELETE ON public.report_governance_230
  FOR EACH ROW EXECUTE FUNCTION public.report_governance_guard_230();
CREATE OR REPLACE TRIGGER report_governance_truncate_230 BEFORE TRUNCATE ON public.report_governance_230
  FOR EACH STATEMENT EXECUTE FUNCTION public.report_governance_guard_230();
CREATE OR REPLACE TRIGGER report_mapping_history_230 BEFORE INSERT OR UPDATE OR DELETE ON public.accounting_report_account_mappings
  FOR EACH ROW EXECUTE FUNCTION public.report_mapping_history_guard_230();
CREATE OR REPLACE TRIGGER report_mapping_history_truncate_230 BEFORE TRUNCATE ON public.accounting_report_account_mappings
  FOR EACH STATEMENT EXECUTE FUNCTION public.report_mapping_history_guard_230();
CREATE OR REPLACE TRIGGER report_mapping_lines_truncate_230 BEFORE TRUNCATE ON public.accounting_report_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.report_mapping_history_guard_230();
CREATE OR REPLACE TRIGGER report_mapping_lines_history_230 BEFORE UPDATE OR DELETE ON public.accounting_report_lines
  FOR EACH ROW EXECUTE FUNCTION public.report_mapping_history_guard_230();
REVOKE EXECUTE ON FUNCTION public.report_governance_guard_230(),public.report_mapping_history_guard_230() FROM PUBLIC;
INSERT INTO public.schema_migrations(version,name) VALUES(230,'Independent reporting goals and statement classification') ON CONFLICT (version) DO NOTHING;
COMMIT;
