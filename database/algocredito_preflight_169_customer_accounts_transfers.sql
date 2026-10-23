-- Preflight 169 (solo lectura): transferencias internas entre cuentas de clientes.
-- Comprueba que la base está en 168 con el subledger, las guardas de pasivo y el
-- índice hecho↔movimiento que 169 sustituye, y que ningún dato previo usa ya
-- los tipos de transferencia ni comparte un hecho contable entre movimientos.
-- No repara ni modifica datos.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 168 THEN
    RAISE EXCEPTION 'Preflight 169 requires 168';
  END IF;
  IF to_regclass('public.customer_account_movements') IS NULL OR to_regclass('public.customer_account_holds') IS NULL
     OR to_regclass('public.customer_account_operation_vouchers') IS NULL OR to_regclass('public.customer_account_statements') IS NULL THEN
    RAISE EXCEPTION 'Preflight 169: customer accounts subledger, operations and statements are required';
  END IF;
  IF to_regprocedure('public.account_liability_entry_valid_165(uuid,uuid)') IS NULL
     OR to_regprocedure('public.account_liability_controlled_165(uuid,uuid)') IS NULL
     OR to_regprocedure('public.customer_account_movement_guard_162()') IS NULL
     OR to_regprocedure('public.accounting_line_guard_124()') IS NULL
     OR to_regprocedure('public.accounting_source_exists_124(uuid,text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Preflight 169: protected guards from 124/162/165 are required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.account_movement_types WHERE code = 'TRANSFER_IN' AND direction = 'CREDIT' AND requires_accounting_event)
     OR NOT EXISTS (SELECT 1 FROM public.account_movement_types WHERE code = 'TRANSFER_OUT' AND direction = 'DEBIT' AND requires_accounting_event) THEN
    RAISE EXCEPTION 'Preflight 169: reserved transfer movement types are missing';
  END IF;
  -- Ningún movimiento previo de transferencia: los tipos estaban reservados.
  IF EXISTS (SELECT 1 FROM public.customer_account_movements WHERE movement_type IN ('TRANSFER_IN','TRANSFER_OUT')) THEN
    RAISE EXCEPTION 'Preflight 169: transfer movements already exist';
  END IF;
  -- El índice sustituido garantizaba un movimiento por hecho; la historia lo cumple.
  IF EXISTS (SELECT 1 FROM public.customer_account_movements WHERE accounting_event_id IS NOT NULL
              GROUP BY tenant_id, accounting_event_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Preflight 169: an accounting event already backs more than one movement';
  END IF;
  IF EXISTS (SELECT 1 FROM public.accounting_events WHERE operation_type = 'CUSTOMER_ACCOUNT_TRANSFER'
                                                       OR source_type = 'customer_account_transfer') THEN
    RAISE EXCEPTION 'Preflight 169: transfer accounting facts already exist';
  END IF;
END $$;
