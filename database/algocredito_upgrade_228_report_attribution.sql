-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS public.report_collection_action_receipts (
  tenant_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  action_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,payment_id),
  FOREIGN KEY (tenant_id,payment_id) REFERENCES public.payments(tenant_id,id),
  FOREIGN KEY (tenant_id,action_id) REFERENCES public.collection_actions(tenant_id,id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES public.branches(tenant_id,id),
  FOREIGN KEY (tenant_id,recorded_by) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX IF NOT EXISTS report_action_receipt_action_228 ON public.report_collection_action_receipts(tenant_id,action_id);
ALTER TABLE public.report_collection_action_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_collection_action_receipts FORCE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION public.report_attribution_immutable_228() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'REPORT_ATTRIBUTION_IMMUTABLE' USING ERRCODE='23514';
END $$;
CREATE OR REPLACE FUNCTION public.report_action_receipt_guard_228() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.payments p JOIN public.collection_actions a
      ON (a.tenant_id,a.loan_id)=(p.tenant_id,p.loan_id)
    WHERE (p.tenant_id,p.id)=(NEW.tenant_id,NEW.payment_id) AND a.id=NEW.action_id
      AND p.status='CONFIRMED' AND p.recorded_by=NEW.recorded_by
      AND p.collection_branch_id=NEW.branch_id AND a.servicing_branch_id=NEW.branch_id
      AND a.occurred_at<=p.created_at AND a.operational_date<=p.operational_date
  ) THEN RAISE EXCEPTION 'REPORT_ACTION_RECEIPT_INVALID' USING ERRCODE='23514'; END IF;
  NEW.recorded_at:=clock_timestamp();
  RETURN NEW;
END $$;
DROP POLICY IF EXISTS report_action_receipt_tenant_228 ON public.report_collection_action_receipts;
CREATE POLICY report_action_receipt_tenant_228 ON public.report_collection_action_receipts
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
DROP POLICY IF EXISTS report_action_receipt_branch_228 ON public.report_collection_action_receipts;
CREATE POLICY report_action_receipt_branch_228 ON public.report_collection_action_receipts AS RESTRICTIVE USING (
  (SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
  OR (SELECT current_setting('app.branch_all',true)='true')
  OR branch_id=ANY(((SELECT string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[]))::uuid[]));
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.report_collection_action_receipts'::regclass AND tgname='report_action_receipt_guard_228') THEN
    CREATE TRIGGER report_action_receipt_guard_228 BEFORE INSERT ON public.report_collection_action_receipts
      FOR EACH ROW EXECUTE FUNCTION public.report_action_receipt_guard_228();
    CREATE TRIGGER report_action_receipt_immutable_228 BEFORE UPDATE OR DELETE ON public.report_collection_action_receipts
      FOR EACH ROW EXECUTE FUNCTION public.report_attribution_immutable_228();
    CREATE TRIGGER report_action_receipt_no_truncate_228 BEFORE TRUNCATE ON public.report_collection_action_receipts
      FOR EACH STATEMENT EXECUTE FUNCTION public.report_attribution_immutable_228();
    CREATE TRIGGER report_client_branch_history_immutable_228 BEFORE UPDATE OR DELETE ON public.client_branch_transfers
      FOR EACH ROW EXECUTE FUNCTION public.report_attribution_immutable_228();
    CREATE TRIGGER report_client_branch_history_no_truncate_228 BEFORE TRUNCATE ON public.client_branch_transfers
      FOR EACH STATEMENT EXECUTE FUNCTION public.report_attribution_immutable_228();
  END IF;
END $$;
REVOKE ALL ON public.report_collection_action_receipts FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.report_action_receipt_guard_228(),public.report_attribution_immutable_228() FROM PUBLIC;
CREATE TABLE IF NOT EXISTS public.report_portfolio_capture_principal_gl (
  tenant_id uuid NOT NULL,
  observed_on date NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  branch_id uuid NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  account_id uuid,
  principal numeric NOT NULL CHECK (principal>=0),
  ledger numeric,
  PRIMARY KEY (tenant_id,observed_on,branch_id,currency),
  FOREIGN KEY (tenant_id,observed_on) REFERENCES public.report_portfolio_captures(tenant_id,observed_on),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES public.branches(tenant_id,id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES public.accounting_chart_of_accounts(tenant_id,id),
  CHECK ((account_id IS NULL)=(ledger IS NULL))
);
ALTER TABLE public.report_portfolio_capture_principal_gl ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_portfolio_capture_principal_gl FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.report_portfolio_capture_principal_gl FROM PUBLIC;
DROP POLICY IF EXISTS report_principal_gl_tenant_228 ON public.report_portfolio_capture_principal_gl;
CREATE POLICY report_principal_gl_tenant_228 ON public.report_portfolio_capture_principal_gl
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
DROP POLICY IF EXISTS report_principal_gl_branch_228 ON public.report_portfolio_capture_principal_gl;
CREATE POLICY report_principal_gl_branch_228 ON public.report_portfolio_capture_principal_gl AS RESTRICTIVE USING (
  (SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
  OR (SELECT current_setting('app.branch_all',true)='true')
  OR branch_id=ANY(string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[]));
DROP TRIGGER IF EXISTS report_principal_gl_rows_228 ON public.report_portfolio_capture_principal_gl;
CREATE TRIGGER report_principal_gl_rows_228 BEFORE INSERT OR UPDATE OR DELETE ON public.report_portfolio_capture_principal_gl
  FOR EACH ROW EXECUTE FUNCTION public.report_guard_portfolio_capture_216();
DROP TRIGGER IF EXISTS report_principal_gl_truncate_228 ON public.report_portfolio_capture_principal_gl;
CREATE TRIGGER report_principal_gl_truncate_228 BEFORE TRUNCATE ON public.report_portfolio_capture_principal_gl
  FOR EACH STATEMENT EXECUTE FUNCTION public.report_guard_portfolio_capture_216();
INSERT INTO public.schema_migrations(version,name) VALUES(228,'Durable report collection and branch attribution') ON CONFLICT (version) DO NOTHING;
COMMIT;
