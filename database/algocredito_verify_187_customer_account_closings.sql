-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_class c WHERE c.oid=to_regclass('public.customer_account_closings')
   AND c.relrowsecurity AND c.relforcerowsecurity)
 OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='customer_account_closings'
   AND policyname='tenant_isolation')
 OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='customer_account_closings'
   AND policyname='branch_scope_restriction_187' AND permissive='RESTRICTIVE')
 THEN RAISE EXCEPTION 'CLOSINGS187_RLS_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='customer_account_closings_open_187'::regclass AND indisunique)
 OR NOT EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='customer_account_closings_key_187'::regclass AND indisunique)
 OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='customer_account_closings'::regclass
   AND tgname='customer_account_closing_guard_187' AND tgenabled='O')
 OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='customer_account_closings'::regclass
   AND tgname='customer_account_closing_complete_187' AND tgenabled='O' AND tgdeferrable AND tginitdeferred)
 THEN RAISE EXCEPTION 'CLOSINGS187_INTEGRITY_INVALID'; END IF;
 -- El mínimo solo se deja de exigir por un cierre en curso.
 IF position('customer_account_closings' IN
      pg_get_functiondef('public.customer_account_minimum_balance_162(uuid,uuid)'::regprocedure)) = 0
 THEN RAISE EXCEPTION 'CLOSINGS187_MINIMUM_FUNCTION_INVALID'; END IF;
 -- La guarda del subledger sigue siendo la de 169 (reverso de transferencias incluido).
 IF position('customer_account_transfer_reversal' IN
      pg_get_functiondef('public.customer_account_movement_guard_162()'::regprocedure)) = 0
 THEN RAISE EXCEPTION 'CLOSINGS187_MOVEMENT_GUARD_CHANGED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=187) THEN RAISE EXCEPTION 'CLOSINGS187_LEDGER_MISSING'; END IF;
END $$;
