-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=231)
    OR EXISTS (
      SELECT 1 FROM (VALUES
        ('report_collection_revisions','tenant_isolation','PERMISSIVE',3),
        ('report_collection_revision_amounts','tenant_isolation','PERMISSIVE',3),
        ('external_interest_preparations_224','external_interest_preparations_scope_224','PERMISSIVE',4),
        ('external_interest_reservations_225','external_interest_reservations_scope_225','PERMISSIVE',4),
        ('external_interest_cash_postings_226','external_interest_cash_postings_scope_226','PERMISSIVE',4),
        ('external_interest_return_requests_226','external_interest_return_requests_scope_226','PERMISSIVE',4),
        ('interest_bank_beneficiaries_227','interest_bank_beneficiary_scope_227','PERMISSIVE',4),
        ('interest_bank_orders_227','interest_bank_order_scope_227','PERMISSIVE',4),
        ('interest_bank_inbox_227','interest_bank_inbox_scope_227','PERMISSIVE',4),
        ('report_portfolio_capture_principal_gl','report_principal_gl_branch_228','RESTRICTIVE',3),
        ('report_schedule_deliveries','report_schedule_branch_223','RESTRICTIVE',0)
      ) AS expected(rel,policy,mode,settings)
      LEFT JOIN pg_catalog.pg_policies p ON p.schemaname='public'
        AND p.tablename=expected.rel::name AND p.policyname=expected.policy::name
      LEFT JOIN pg_catalog.pg_class c ON c.oid=to_regclass('public.'||expected.rel)
      WHERE p.policyname IS NULL OR p.permissive<>expected.mode OR p.cmd<>'ALL'
        OR p.roles<>ARRAY['public'::name] OR p.with_check IS NOT NULL
        OR NOT (c.relrowsecurity AND c.relforcerowsecurity)
        OR p.qual LIKE '%branch_scope_allows_043(%'
        OR (length(p.qual)-length(replace(p.qual,'current_setting(''app.','')))/21<>expected.settings
        OR (length(p.qual)-length(replace(p.qual,'( SELECT ','')))/9<>expected.settings
        OR (expected.rel='report_schedule_deliveries' AND p.qual NOT LIKE '%report_schedule_visible_231(%')
    )
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
      WHERE oid=to_regprocedure('public.report_schedule_visible_231(uuid,uuid)')
        AND NOT prosecdef AND provolatile='s')
  THEN RAISE EXCEPTION 'REPORTING_RLS_231_INCOMPLETE'; END IF;
END $$;
