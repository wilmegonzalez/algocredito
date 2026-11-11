\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations)<>187 THEN RAISE EXCEPTION 'FEES188_SCHEMA_REQUIRED'; END IF;
 IF to_regclass('public.customer_account_fee_charges') IS NOT NULL THEN RAISE EXCEPTION 'FEES188_UNEXPECTED_TABLE'; END IF;
 IF (SELECT status FROM account_movement_types WHERE code='FEE_DEBIT') IS DISTINCT FROM 'RESERVED'
 THEN RAISE EXCEPTION 'FEES188_FEE_DEBIT_NOT_RESERVED'; END IF;
 IF EXISTS (SELECT 1 FROM customer_account_movements WHERE movement_type='FEE_DEBIT')
 THEN RAISE EXCEPTION 'FEES188_UNEXPECTED_FEE_MOVEMENTS'; END IF;
 IF EXISTS (SELECT 1 FROM users WHERE id='a1880000-0000-4000-8000-000000000188')
 THEN RAISE EXCEPTION 'FEES188_EXECUTOR_ID_TAKEN'; END IF;
 IF to_regprocedure('public.customer_account_interest_entry_exact_173(uuid,uuid,numeric,text,text,text)') IS NULL
 OR to_regprocedure('public.customer_accounts_schema_contract_173()') IS NULL
 THEN RAISE EXCEPTION 'FEES188_INTEREST_CONTRACT_REQUIRED'; END IF;
END $$;
