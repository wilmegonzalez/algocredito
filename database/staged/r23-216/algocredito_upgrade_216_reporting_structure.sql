-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS public.report_portfolio_captures (
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  observed_on date NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  observed_at timestamptz NOT NULL,
  methodology_version smallint NOT NULL CHECK (methodology_version > 0),
  insertion_tx xid8 NOT NULL,
  PRIMARY KEY (tenant_id, observed_on),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.report_portfolio_capture_loans (
  tenant_id uuid NOT NULL,
  observed_on date NOT NULL,
  loan_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  product_id uuid,
  assigned_to uuid,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  principal numeric NOT NULL CHECK (principal > 0),
  oldest_principal_due date,
  delinquency_days integer NOT NULL CHECK (delinquency_days >= 0),
  PRIMARY KEY (tenant_id, observed_on, loan_id),
  FOREIGN KEY (tenant_id, observed_on) REFERENCES public.report_portfolio_captures(tenant_id, observed_on)
);
CREATE INDEX IF NOT EXISTS report_portfolio_capture_branch_216
  ON public.report_portfolio_capture_loans(tenant_id, branch_id, observed_on);

CREATE TABLE IF NOT EXISTS public.report_portfolio_capture_ledger (
  tenant_id uuid NOT NULL,
  observed_on date NOT NULL,
  loan_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  product_id uuid,
  assigned_to uuid,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  provision_movements numeric NOT NULL,
  allowance_consumed numeric NOT NULL,
  principal_charged_off numeric NOT NULL,
  recoveries numeric NOT NULL,
  PRIMARY KEY (tenant_id, observed_on, loan_id, branch_id, currency),
  FOREIGN KEY (tenant_id, observed_on) REFERENCES public.report_portfolio_captures(tenant_id, observed_on)
);
CREATE INDEX IF NOT EXISTS report_portfolio_ledger_branch_216
  ON public.report_portfolio_capture_ledger(tenant_id, branch_id, observed_on);

CREATE OR REPLACE FUNCTION public.report_guard_portfolio_capture_216() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'REPORT_PORTFOLIO_CAPTURE_IMMUTABLE' USING ERRCODE='55000';
  END IF;
  IF TG_TABLE_NAME='report_portfolio_captures' THEN
    SELECT statement_timestamp(), (statement_timestamp() AT TIME ZONE timezone)::date
      INTO NEW.observed_at, NEW.observed_on FROM public.organizations
      WHERE id=NEW.tenant_id AND is_active;
    NEW.insertion_tx := pg_current_xact_id();
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.report_portfolio_captures h
    WHERE h.tenant_id=NEW.tenant_id AND h.observed_on=NEW.observed_on AND h.insertion_tx=pg_current_xact_id()
  ) THEN
    RAISE EXCEPTION 'REPORT_PORTFOLIO_CAPTURE_SEALED' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['report_portfolio_captures','report_portfolio_capture_loans','report_portfolio_capture_ledger'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',relation);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',relation);
    EXECUTE format('DROP POLICY IF EXISTS report_capture_tenant_216 ON public.%I',relation);
    EXECUTE format($policy$CREATE POLICY report_capture_tenant_216 ON public.%I
      USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid))$policy$,relation);
    EXECUTE format('DROP TRIGGER IF EXISTS report_capture_rows_216 ON public.%I',relation);
    EXECUTE format('CREATE TRIGGER report_capture_rows_216 BEFORE INSERT OR UPDATE OR DELETE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION public.report_guard_portfolio_capture_216()',relation);
    EXECUTE format('DROP TRIGGER IF EXISTS report_capture_truncate_216 ON public.%I',relation);
    EXECUTE format('CREATE TRIGGER report_capture_truncate_216 BEFORE TRUNCATE ON public.%I
      FOR EACH STATEMENT EXECUTE FUNCTION public.report_guard_portfolio_capture_216()',relation);
  END LOOP;
END $$;
DROP POLICY IF EXISTS report_capture_branch_216 ON public.report_portfolio_capture_loans;
CREATE POLICY report_capture_branch_216 ON public.report_portfolio_capture_loans AS RESTRICTIVE
  USING (
    (SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
    OR (SELECT current_setting('app.branch_all',true)='true')
    OR branch_id=ANY(string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[])
  );
DROP POLICY IF EXISTS report_capture_branch_216 ON public.report_portfolio_capture_ledger;
CREATE POLICY report_capture_branch_216 ON public.report_portfolio_capture_ledger AS RESTRICTIVE
  USING (
    (SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
    OR (SELECT current_setting('app.branch_all',true)='true')
    OR branch_id=ANY(string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[])
  );

INSERT INTO public.schema_migrations(version,name) VALUES (216,'Reporting structural observations') ON CONFLICT DO NOTHING;
COMMIT;
