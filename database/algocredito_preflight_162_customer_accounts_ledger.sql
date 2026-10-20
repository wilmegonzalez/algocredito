-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 -- 162 also repeats safely on a baseline_v162 ledger, which has no 161 row.
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version IN (161,162)) THEN
  RAISE EXCEPTION 'Schema161 is required before the customer accounts ledger';
 END IF;
 IF to_regclass('public.customer_accounts') IS NULL OR to_regclass('public.account_product_versions') IS NULL
    OR to_regclass('public.accounting_events') IS NULL OR to_regclass('public.memberships') IS NULL
    OR to_regprocedure('public.account_history_append_only_160()') IS NULL
    OR to_regprocedure('public.account_actor_conflicted_161(uuid,uuid,uuid)') IS NULL THEN
  RAISE EXCEPTION 'Customer accounts ledger dependencies are missing';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='account_product_versions'
     AND column_name='min_balance')
    OR NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='organizations'
     AND column_name='timezone')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.accounting_events'::regclass
     AND contype='u' AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, id)') THEN
  RAISE EXCEPTION 'Columns or keys required by the customer accounts ledger are missing';
 END IF;
 -- Defensive: no foreign object may already use the names this migration creates.
 IF to_regclass('public.customer_account_movements') IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=162) THEN
  RAISE EXCEPTION 'customer_account_movements exists without migration 162';
 END IF;
END $$;
