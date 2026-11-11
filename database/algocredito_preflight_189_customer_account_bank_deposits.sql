\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations)<>188 THEN RAISE EXCEPTION 'BANKDEP189_SCHEMA_REQUIRED'; END IF;
 IF to_regclass('public.customer_account_bank_deposits') IS NOT NULL THEN RAISE EXCEPTION 'BANKDEP189_UNEXPECTED_TABLE'; END IF;
 IF EXISTS (SELECT 1 FROM account_movement_types WHERE code IN ('BANK_TRANSFER_IN','CHECK_DEPOSIT'))
 THEN RAISE EXCEPTION 'BANKDEP189_UNEXPECTED_MOVEMENT_TYPES'; END IF;
 IF to_regprocedure('public.customer_accounts_schema_contract_188()') IS NULL
 OR to_regprocedure('public.account_voucher_number_unique_169()') IS NULL
 OR to_regclass('public.accounting_bank_accounts') IS NULL
 THEN RAISE EXCEPTION 'BANKDEP189_FEES_CONTRACT_REQUIRED'; END IF;
 IF EXISTS (SELECT 1 FROM accounting_events WHERE operation_type='CUSTOMER_ACCOUNT_BANK_DEPOSIT' OR source_type='customer_account_bank_deposit')
 THEN RAISE EXCEPTION 'BANKDEP189_UNEXPECTED_EVENTS'; END IF;
END $$;
