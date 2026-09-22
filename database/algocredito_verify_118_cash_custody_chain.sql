-- verify-mode: read-only
--
-- Una sola cadena de custodia: las piezas que la base aporta existen y ningún
-- dato las contradice.
\set ON_ERROR_STOP on
DO $$
DECLARE
  faltan text;
  rotos bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=118 OR (version>118 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN RAISE EXCEPTION 'FALLO 118: migración no registrada'; END IF;

  -- Tipos de operación contable por origen y por método.
  SELECT string_agg(tipo, ', ') INTO faltan
  FROM (VALUES
    ('CASHIER_SHORTAGE'), ('CASHIER_OVERAGE'), ('OFFICER_SHORTAGE'),
    ('OFFICER_OVERAGE'), ('LOAN_PAYMENT_BANK'), ('LOAN_PAYMENT_CARD'),
    ('LOAN_DISBURSEMENT_CASH')
  ) AS esperado(tipo)
  WHERE position(esperado.tipo IN pg_get_constraintdef((
    SELECT oid FROM pg_constraint
     WHERE conname = 'accounting_mapping_operation_valid_118'
  ))) = 0;
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 118: el mapeo contable no admite %', faltan;
  END IF;

  -- Toda empresa con plan de cuentas tiene los mapeos nuevos que sí tienen
  -- cuenta por defecto (la tarjeta se configura a mano).
  SELECT count(*) INTO rotos
    FROM (SELECT DISTINCT tenant_id FROM accounting_chart_of_accounts) plan
   CROSS JOIN (VALUES
     ('CASHIER_SHORTAGE'), ('CASHIER_OVERAGE'), ('OFFICER_SHORTAGE'),
     ('OFFICER_OVERAGE'), ('LOAN_PAYMENT_BANK'), ('LOAN_DISBURSEMENT_CASH')
   ) AS regla(operation_type)
   WHERE NOT EXISTS (
     SELECT 1 FROM accounting_operation_mappings m
      WHERE m.tenant_id = plan.tenant_id AND m.operation_type = regla.operation_type
   );
  IF rotos <> 0 THEN
    RAISE EXCEPTION 'FALLO 118: % mapeo(s) por origen/método sin instalar', rotos;
  END IF;

  -- Guardas y candados.
  SELECT string_agg(esperado.nombre, ', ') INTO faltan
  FROM (VALUES
    ('cash_movement_source_reversal_118', 'cash_movements'),
    ('cash_denomination_movement_guard_118', 'cash_denomination_movements'),
    ('cash_officer_denomination_guard_118', 'cash_officer_denomination_movements'),
    ('cash_session_guard_118', 'cash_sessions'),
    ('cash_officer_custody_guard_118', 'cash_officer_custodies'),
    ('cash_movement_business_day_118', 'cash_movements'),
    ('cash_fund_delivery_business_day_118', 'cash_fund_deliveries'),
    ('cash_vault_movement_business_day_118', 'cash_vault_movements'),
    ('cash_difference_custody_kind_118', 'cash_reconciliation_differences')
  ) AS esperado(nombre, tabla)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger disparador
    JOIN pg_class tabla ON tabla.oid = disparador.tgrelid
    WHERE disparador.tgname = esperado.nombre
      AND tabla.relname = esperado.tabla
      AND NOT disparador.tgisinternal
      AND disparador.tgenabled <> 'D'
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 118: faltan guardas: %', faltan;
  END IF;

  -- Libro de billetes del oficial con RLS forzada.
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = 'cash_officer_denomination_movements'
       AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'FALLO 118: falta el libro de billetes del oficial o su RLS';
  END IF;

  -- Cada diferencia sabe en qué manos ocurrió, y el vínculo de traspasos con
  -- la custodia existe.
  SELECT string_agg(esperado.columna, ', ') INTO faltan
  FROM (VALUES
    ('cash_reconciliation_differences', 'custody_kind'),
    ('cash_reconciliation_differences', 'delivery_id'),
    ('cash_transfers', 'custody_id')
  ) AS esperado(tabla, columna)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = esperado.tabla
       AND column_name = esperado.columna
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 118: faltan columnas: %', faltan;
  END IF;
  SELECT count(*) INTO rotos FROM cash_reconciliation_differences WHERE custody_kind IS NULL;
  IF rotos <> 0 THEN
    RAISE EXCEPTION 'FALLO 118: % diferencia(s) sin clase de custodia', rotos;
  END IF;

  -- Ningún movimiento atado a un hecho de negocio está REVERSED.
  SELECT count(*) INTO rotos
    FROM cash_movements
   WHERE source_type IS NOT NULL AND status = 'REVERSED';
  IF rotos <> 0 THEN
    RAISE EXCEPTION 'FALLO 118: % movimiento(s) de origen formal marcados REVERSED', rotos;
  END IF;

  RAISE NOTICE 'VERIFY 118 OK';
END $$;
