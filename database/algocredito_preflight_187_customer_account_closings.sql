\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations)<>186 THEN RAISE EXCEPTION 'CLOSINGS187_SCHEMA_REQUIRED'; END IF;
 IF to_regclass('public.customer_account_closings') IS NOT NULL THEN RAISE EXCEPTION 'CLOSINGS187_UNEXPECTED_TABLE'; END IF;
 IF to_regprocedure('public.customer_account_minimum_balance_162(uuid,uuid)') IS NULL
 THEN RAISE EXCEPTION 'CLOSINGS187_MINIMUM_FUNCTION_REQUIRED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='customer_accounts'::regclass AND contype='u'
   AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, id)')
 OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='customer_account_withdrawals'::regclass AND contype='u'
   AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, id)')
 OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='customer_account_transfers'::regclass AND contype='u'
   AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, id)')
 OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='customer_account_holds'::regclass AND contype='u'
   AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, id)')
 THEN RAISE EXCEPTION 'CLOSINGS187_ACCOUNT_KEYS_REQUIRED'; END IF;
END $$;
