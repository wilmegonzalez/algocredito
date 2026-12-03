-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.report_collection_action_receipts'::regclass AND relrowsecurity AND relforcerowsecurity)
    OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.report_portfolio_capture_principal_gl'::regclass AND relrowsecurity AND relforcerowsecurity)
    OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='report_portfolio_capture_principal_gl')<>2
    OR (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.report_portfolio_capture_principal_gl'::regclass AND tgname IN ('report_principal_gl_rows_228','report_principal_gl_truncate_228') AND tgenabled='O')<>2
    OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='report_collection_action_receipts')<>2
    OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('report_action_receipt_guard_228','report_action_receipt_immutable_228','report_action_receipt_no_truncate_228','report_client_branch_history_immutable_228','report_client_branch_history_no_truncate_228') AND tgenabled='O')<>5 THEN
    RAISE EXCEPTION 'REPORT_ATTRIBUTION_CONTRACT_228';
  END IF;
END $$;
