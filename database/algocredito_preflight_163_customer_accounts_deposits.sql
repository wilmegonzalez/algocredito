-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 -- 163 also repeats safely on a baseline_v163 ledger, which has no 162 row.
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version IN (162,163)) THEN
  RAISE EXCEPTION 'Schema162 is required before customer account cash deposits';
 END IF;
 IF to_regclass('public.customer_account_movements') IS NULL OR to_regclass('public.account_movement_types') IS NULL
    OR to_regclass('public.cash_movements') IS NULL OR to_regclass('public.cash_denomination_movements') IS NULL
    OR to_regclass('public.accounting_events') IS NULL OR to_regclass('public.accounting_journal_lines') IS NULL
    OR to_regclass('public.accounting_account_roles') IS NULL OR to_regclass('public.commercial_numbering_formats') IS NULL
    OR to_regprocedure('public.accounting_role_account_compatible_140(text,text,text)') IS NULL
    OR to_regprocedure('public.account_actor_conflicted_161(uuid,uuid,uuid)') IS NULL
    OR to_regprocedure('public.user_conflict_declaration_current_161(uuid,uuid)') IS NULL
    OR to_regprocedure('public.account_class_authorized_161(uuid,character varying)') IS NULL THEN
  RAISE EXCEPTION 'Customer account deposit dependencies are missing';
 END IF;
 -- The constraints this migration extends must exist with their known names.
 IF (SELECT count(*) FROM pg_constraint WHERE conname IN ('cash_movements_type_valid_116','cash_movements_source_valid_118',
      'cash_denomination_movements_source_valid_118','accounting_event_operation_valid_140','accounting_entry_operation_valid_140',
      'accounting_role_code_valid_140','commercial_numbering_formats_module_check','commercial_numbering_issues_module_check')) <> 8 THEN
  RAISE EXCEPTION 'A protected constraint extended by 163 is missing or renamed';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM account_movement_types WHERE code='CASH_DEPOSIT' AND direction='CREDIT' AND requires_accounting_event) THEN
  RAISE EXCEPTION 'CASH_DEPOSIT movement type differs from 162';
 END IF;
 -- No deposit or liability role can exist before 163 introduces them.
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=163) AND (
      to_regclass('public.customer_account_deposits') IS NOT NULL OR to_regclass('public.customer_account_vouchers') IS NOT NULL
      OR EXISTS(SELECT 1 FROM cash_movements WHERE movement_type='CUSTOMER_ACCOUNT_DEPOSIT')
      OR EXISTS(SELECT 1 FROM accounting_account_roles WHERE role_code='CUSTOMER_DEPOSITS_LIABILITY')
      OR EXISTS(SELECT 1 FROM account_movement_types WHERE status='ENABLED')) THEN
  RAISE EXCEPTION 'Deposit objects exist without migration 163';
 END IF;
END $$;
