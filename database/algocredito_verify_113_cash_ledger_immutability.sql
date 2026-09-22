-- verify-mode: read-only
--
-- Comprueba el RESULTADO, no que el script corriera: que las cuatro guardas
-- existan, cubran UPDATE y DELETE y estén activas.
--
-- No intenta editar una fila para ver si la guarda la rechaza: migrate.sh
-- ejecuta las verificaciones de solo lectura con
-- `default_transaction_read_only = on`, y ahí un UPDATE muere por la
-- transacción de solo lectura antes de llegar a la guarda —la prueba daría
-- FALLO en una base perfectamente protegida—. Que las guardas rechacen de
-- verdad lo prueba postgres-cash-ledger-immutability.test.ts sobre
-- PostgreSQL real.
\set ON_ERROR_STOP on
DO $$
DECLARE
  faltan text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=113 OR (version>113 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN RAISE EXCEPTION 'FALLO 113: migración no registrada'; END IF;

  SELECT string_agg(esperado.nombre, ', ') INTO faltan
  FROM (VALUES
    ('cash_movement_guard_113', 'cash_movements'),
    ('cash_vault_movement_guard_113', 'cash_vault_movements'),
    ('cash_fund_delivery_guard_113', 'cash_fund_deliveries'),
    ('cash_session_closure_guard_113', 'cash_session_closures')
  ) AS esperado(nombre, tabla)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger disparador
    JOIN pg_class tabla ON tabla.oid = disparador.tgrelid
    WHERE disparador.tgname = esperado.nombre
      AND tabla.relname = esperado.tabla
      AND NOT disparador.tgisinternal
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 113: faltan guardas: %', faltan;
  END IF;

  -- Las guardas tienen que cubrir UPDATE y DELETE: solo UPDATE dejaría el
  -- borrado abierto, que es la forma más limpia de que un movimiento
  -- desaparezca del libro.
  SELECT string_agg(disparador.tgname, ', ') INTO faltan
  FROM pg_trigger disparador
  WHERE disparador.tgname IN (
    'cash_movement_guard_113', 'cash_vault_movement_guard_113',
    'cash_fund_delivery_guard_113', 'cash_session_closure_guard_113'
  )
  -- tgtype: bit 2 = UPDATE (16), bit 3 = DELETE (8).
  AND (disparador.tgtype & 16 = 0 OR disparador.tgtype & 8 = 0);
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 113: guardas que no cubren UPDATE y DELETE: %', faltan;
  END IF;

  -- Y activas: una guarda deshabilitada con ALTER TABLE ... DISABLE TRIGGER
  -- existe en el catálogo y no protege nada.
  SELECT string_agg(disparador.tgname, ', ') INTO faltan
  FROM pg_trigger disparador
  WHERE disparador.tgname IN (
    'cash_movement_guard_113', 'cash_vault_movement_guard_113',
    'cash_fund_delivery_guard_113', 'cash_session_closure_guard_113'
  )
  AND disparador.tgenabled = 'D';
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 113: guardas deshabilitadas: %', faltan;
  END IF;

  RAISE NOTICE 'VERIFY 113 OK';
END $$;
