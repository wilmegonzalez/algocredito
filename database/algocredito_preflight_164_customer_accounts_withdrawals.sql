-- Preflight 164 (solo lectura): retiros en efectivo de cuentas de clientes.
-- Comprueba que la base está en 163 con las piezas que 164 amplía y que ningún
-- dato existente contradice las restricciones nuevas.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 163) THEN
    RAISE EXCEPTION 'Preflight 164: schema 163 is required';
  END IF;
  IF to_regclass('public.customer_account_deposits') IS NULL OR to_regclass('public.customer_account_holds') IS NULL
     OR to_regclass('public.customer_account_movements') IS NULL THEN
    RAISE EXCEPTION 'Preflight 164: customer account subledger and deposits are required';
  END IF;
  IF to_regprocedure('public.account_class_authorized_161(uuid,character varying)') IS NULL
     OR to_regprocedure('public.account_actor_conflicted_161(uuid,uuid,uuid)') IS NULL
     OR to_regprocedure('public.user_conflict_declaration_current_161(uuid,uuid)') IS NULL
     OR to_regprocedure('public.customer_account_ledger_balance_162(uuid,uuid,date)') IS NULL THEN
    RAISE EXCEPTION 'Preflight 164: security and balance functions from 161/162 are required';
  END IF;
  -- Las restricciones protegidas que 164 amplía existen con su nombre.
  IF (SELECT count(*) FROM pg_constraint WHERE conname IN ('cash_movements_type_valid_116','cash_movements_source_valid_118',
        'cash_denomination_movements_source_valid_118','accounting_event_operation_valid_140',
        'accounting_entry_operation_valid_140')) <> 5 THEN
    RAISE EXCEPTION 'Preflight 164: protected constraints to extend are missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM account_movement_types WHERE code = 'CASH_WITHDRAWAL' AND direction = 'DEBIT'
                   AND requires_accounting_event) THEN
    RAISE EXCEPTION 'Preflight 164: CASH_WITHDRAWAL movement type is missing';
  END IF;
  -- Ningún dato previo usa los valores nuevos (la base de cada empresa se lee con su RLS).
  IF EXISTS (SELECT 1 FROM cash_movements WHERE movement_type = 'CUSTOMER_ACCOUNT_WITHDRAWAL'
                OR source_type = 'customer_account_withdrawal') THEN
    RAISE EXCEPTION 'Preflight 164: unexpected withdrawal cash movements';
  END IF;
  IF EXISTS (SELECT 1 FROM customer_account_movements WHERE movement_type = 'CASH_WITHDRAWAL') THEN
    RAISE EXCEPTION 'Preflight 164: unexpected CASH_WITHDRAWAL movements';
  END IF;
  RAISE NOTICE 'Preflight 164 OK';
END $$;
