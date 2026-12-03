-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;

-- These policies require both settings to be true. Evaluate each once.

ALTER POLICY tenant_isolation ON public.report_collection_revisions USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id',true),'')::uuid)
  AND (SELECT current_setting('app.branch_scope_enabled',true)='true')
  AND (SELECT current_setting('app.branch_all',true)='true')
);

ALTER POLICY tenant_isolation ON public.report_collection_revision_amounts USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id',true),'')::uuid)
  AND (SELECT current_setting('app.branch_scope_enabled',true)='true')
  AND (SELECT current_setting('app.branch_all',true)='true')
);

-- Match branch_scope_allows_043 exactly, including empty settings and NULL branch IDs.
-- ALTER POLICY retains the command, roles, restrictiveness and implicit WITH CHECK.

ALTER POLICY external_interest_preparations_scope_224 ON public.external_interest_preparations_224 USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id',true),'')::uuid)
  AND (branch_id IS NULL OR ((SELECT coalesce(nullif(current_setting('app.branch_scope_enabled',true),''),'false') <> 'true')
        OR (SELECT coalesce(nullif(current_setting('app.branch_all',true),''),'false') = 'true')
        OR branch_id = ANY(((SELECT coalesce(string_to_array(
             nullif(current_setting('app.branch_ids',true),''),',')::uuid[],'{}'::uuid[])))::uuid[])))
);

ALTER POLICY external_interest_reservations_scope_225 ON public.external_interest_reservations_225 USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id',true),'')::uuid)
  AND ((SELECT coalesce(nullif(current_setting('app.branch_scope_enabled',true),''),'false') <> 'true')
        OR (SELECT coalesce(nullif(current_setting('app.branch_all',true),''),'false') = 'true')
        OR branch_id = ANY(((SELECT coalesce(string_to_array(
             nullif(current_setting('app.branch_ids',true),''),',')::uuid[],'{}'::uuid[])))::uuid[]))
);

ALTER POLICY external_interest_cash_postings_scope_226 ON public.external_interest_cash_postings_226 USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id',true),'')::uuid)
  AND ((SELECT coalesce(nullif(current_setting('app.branch_scope_enabled',true),''),'false') <> 'true')
        OR (SELECT coalesce(nullif(current_setting('app.branch_all',true),''),'false') = 'true')
        OR branch_id = ANY(((SELECT coalesce(string_to_array(
             nullif(current_setting('app.branch_ids',true),''),',')::uuid[],'{}'::uuid[])))::uuid[]))
);

ALTER POLICY external_interest_return_requests_scope_226 ON public.external_interest_return_requests_226 USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id',true),'')::uuid)
  AND ((SELECT coalesce(nullif(current_setting('app.branch_scope_enabled',true),''),'false') <> 'true')
        OR (SELECT coalesce(nullif(current_setting('app.branch_all',true),''),'false') = 'true')
        OR branch_id = ANY(((SELECT coalesce(string_to_array(
             nullif(current_setting('app.branch_ids',true),''),',')::uuid[],'{}'::uuid[])))::uuid[]))
);

ALTER POLICY interest_bank_beneficiary_scope_227 ON public.interest_bank_beneficiaries_227 USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id',true),'')::uuid)
  AND ((SELECT coalesce(nullif(current_setting('app.branch_scope_enabled',true),''),'false') <> 'true')
        OR (SELECT coalesce(nullif(current_setting('app.branch_all',true),''),'false') = 'true')
        OR branch_id = ANY(((SELECT coalesce(string_to_array(
             nullif(current_setting('app.branch_ids',true),''),',')::uuid[],'{}'::uuid[])))::uuid[]))
);

ALTER POLICY interest_bank_order_scope_227 ON public.interest_bank_orders_227 USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id',true),'')::uuid)
  AND ((SELECT coalesce(nullif(current_setting('app.branch_scope_enabled',true),''),'false') <> 'true')
        OR (SELECT coalesce(nullif(current_setting('app.branch_all',true),''),'false') = 'true')
        OR branch_id = ANY(((SELECT coalesce(string_to_array(
             nullif(current_setting('app.branch_ids',true),''),',')::uuid[],'{}'::uuid[])))::uuid[]))
);

ALTER POLICY interest_bank_inbox_scope_227 ON public.interest_bank_inbox_227 USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id',true),'')::uuid)
  AND ((SELECT coalesce(nullif(current_setting('app.branch_scope_enabled',true),''),'false') <> 'true')
        OR (SELECT coalesce(nullif(current_setting('app.branch_all',true),''),'false') = 'true')
        OR branch_id = ANY(((SELECT coalesce(string_to_array(
             nullif(current_setting('app.branch_ids',true),''),',')::uuid[],'{}'::uuid[])))::uuid[]))
);

ALTER POLICY report_principal_gl_branch_228 ON public.report_portfolio_capture_principal_gl USING (
  (SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
  OR (SELECT current_setting('app.branch_all',true)='true')
  OR branch_id = ANY(((SELECT string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[]))::uuid[])
);

-- The delivery policy deliberately uses a correlated visibility check, not a
-- session lookup. Keep the same query under the invoker's privileges and
-- RLS; no elevated role or access to hidden schedules is provided.
CREATE FUNCTION public.report_schedule_visible_231(p_tenant_id uuid,p_schedule_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.report_schedules s
    WHERE (s.tenant_id,s.id)=(p_tenant_id,p_schedule_id));
$function$;

ALTER POLICY report_schedule_branch_223 ON public.report_schedule_deliveries
  USING (public.report_schedule_visible_231(tenant_id,schedule_id));

INSERT INTO public.schema_migrations(version,name)
VALUES (231,'Reporting and external interest RLS InitPlans');
COMMIT;
