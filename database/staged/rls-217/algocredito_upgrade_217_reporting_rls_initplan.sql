-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;

-- As in 205, evaluate the setting in an uncorrelated scalar subquery.
-- Preserve the policy's name, roles, command, restrictiveness and NULL semantics.
ALTER POLICY report_capture_branch_216 ON public.report_portfolio_capture_loans
  USING (
    (SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
    OR (SELECT current_setting('app.branch_all',true)='true')
    OR branch_id=ANY(((SELECT string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[]))::uuid[])
  );

ALTER POLICY report_capture_branch_216 ON public.report_portfolio_capture_ledger
  USING (
    (SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
    OR (SELECT current_setting('app.branch_all',true)='true')
    OR branch_id=ANY(((SELECT string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[]))::uuid[])
  );

INSERT INTO public.schema_migrations(version,name)
VALUES (217,'Reporting RLS session InitPlan') ON CONFLICT (version) DO NOTHING;
COMMIT;
