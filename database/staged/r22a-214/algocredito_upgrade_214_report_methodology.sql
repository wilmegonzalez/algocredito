\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=214) AS apply_214 \gset
\if :apply_214
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 213 THEN
    RAISE EXCEPTION 'REPORT_METHODOLOGY214_REQUIRES213';
  END IF;
END $$;

CREATE TABLE public.report_profitability_methodologies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version>0),
  effective_on date NOT NULL,
  classifications jsonb NOT NULL CHECK (jsonb_typeof(classifications)='object'),
  basis text NOT NULL CHECK (char_length(btrim(basis)) BETWEEN 10 AND 1000),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text CHECK (char_length(btrim(decision_reason)) BETWEEN 10 AND 1000),
  UNIQUE (tenant_id,version),
  FOREIGN KEY (tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id) ON DELETE RESTRICT,
  CHECK ((status='PROPOSED' AND decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL)
      OR (status IN ('APPROVED','REJECTED') AND decided_by IS NOT NULL AND decided_by<>prepared_by
          AND decided_at IS NOT NULL AND decision_reason IS NOT NULL))
);
CREATE UNIQUE INDEX report_profitability_approved_date_214
  ON public.report_profitability_methodologies (tenant_id,effective_on) WHERE status='APPROVED';
ALTER TABLE public.report_profitability_methodologies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_profitability_methodologies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.report_profitability_methodologies
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid))
  WITH CHECK (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));

CREATE FUNCTION public.report_profitability_guard_214() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  actor uuid;
  permission_key text;
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN
    RAISE EXCEPTION 'REPORT_METHODOLOGY_IMMUTABLE';
  ELSIF TG_OP='INSERT' THEN
    IF NEW.status<>'PROPOSED' THEN RAISE EXCEPTION 'REPORT_METHODOLOGY_PROPOSAL_REQUIRED'; END IF;
    NEW.prepared_at := statement_timestamp();
    actor := NEW.prepared_by;
    permission_key := 'accounting.settings.manage';
  ELSE
    IF OLD.status<>'PROPOSED' OR NEW.status NOT IN ('APPROVED','REJECTED')
      OR (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_reason'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_reason']) THEN
      RAISE EXCEPTION 'REPORT_METHODOLOGY_IMMUTABLE';
    END IF;
    actor := NEW.decided_by;
    permission_key := 'accounting.period.manage';
    NEW.decided_at := statement_timestamp();
  END IF;

  IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.report_methodology_actor',true),'')::uuid
    OR NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
      WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,actor) AND m.is_active AND u.is_active
        AND public.membership_effective_permissions_058(m.tenant_id,m.id) && ARRAY['*',permission_key]::text[]
        AND (m.role='OWNER' OR public.membership_effective_permissions_058(m.tenant_id,m.id)
          @> ARRAY['branches.view-all']::text[])
    ) THEN
    RAISE EXCEPTION 'REPORT_METHODOLOGY_ACTOR_FORBIDDEN';
  END IF;

  IF NEW.status='REJECTED' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_each_text(NEW.classifications))
    OR (SELECT count(*) FROM jsonb_each_text(NEW.classifications))>3000
    OR EXISTS (
      SELECT 1 FROM jsonb_each_text(NEW.classifications) c
      LEFT JOIN public.accounting_chart_of_accounts a ON a.tenant_id=NEW.tenant_id AND a.id::text=c.key
      WHERE CASE a.account_type
        WHEN 'INCOME' THEN c.value IS NULL OR c.value NOT IN ('INTEREST_INCOME','OTHER_GROSS_INCOME','EXCLUDED')
        WHEN 'EXPENSE' THEN c.value IS NULL OR c.value NOT IN ('INTEREST_EXPENSE','OPERATING_EXPENSE','EXCLUDED')
        ELSE true END
    ) THEN
    RAISE EXCEPTION 'REPORT_METHODOLOGY_INVALID_CLASSIFICATION';
  END IF;

  IF NEW.status='APPROVED' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('report-profitability:'||NEW.tenant_id,0));
    IF NEW.effective_on <= (SELECT (statement_timestamp() AT TIME ZONE o.timezone)::date
        FROM public.organizations o WHERE o.id=NEW.tenant_id)
      OR EXISTS (SELECT 1 FROM public.report_profitability_methodologies prev
        WHERE prev.tenant_id=NEW.tenant_id AND prev.status='APPROVED' AND prev.effective_on>=NEW.effective_on) THEN
      RAISE EXCEPTION 'REPORT_METHODOLOGY_EFFECTIVE_DATE_INVALID';
    END IF;
    IF EXISTS (SELECT 1 FROM public.accounting_chart_of_accounts a
      WHERE a.tenant_id=NEW.tenant_id AND a.is_active AND a.allows_posting
        AND a.account_type IN ('INCOME','EXPENSE') AND NOT NEW.classifications ? a.id::text)
      OR NOT (NEW.classifications @? '$.* ? (@ == "INTEREST_INCOME")'
        AND NEW.classifications @? '$.* ? (@ == "INTEREST_EXPENSE")'
        AND NEW.classifications @? '$.* ? (@ == "OPERATING_EXPENSE")') THEN
      RAISE EXCEPTION 'REPORT_METHODOLOGY_INCOMPLETE';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER report_profitability_guard_214 BEFORE INSERT OR UPDATE OR DELETE
  ON public.report_profitability_methodologies FOR EACH ROW EXECUTE FUNCTION public.report_profitability_guard_214();
CREATE TRIGGER report_profitability_truncate_guard_214 BEFORE TRUNCATE
  ON public.report_profitability_methodologies FOR EACH STATEMENT EXECUTE FUNCTION public.report_profitability_guard_214();

INSERT INTO public.schema_migrations(version,name) VALUES (214,'report_methodology');
\endif
COMMIT;
