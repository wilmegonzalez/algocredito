-- verify-mode: read-only
--
-- El desembolso en efectivo y su salida de caja se exigen mutuamente.
\set ON_ERROR_STOP on
DO $$
DECLARE
  faltan text;
  rotos bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=116 OR (version>116 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN RAISE EXCEPTION 'FALLO 116: migración no registrada'; END IF;

  SELECT string_agg(esperado.columna, ', ') INTO faltan
  FROM (VALUES
    ('method'), ('amount'), ('currency'), ('branch_id'),
    ('cash_session_id'), ('cash_register_id'), ('cash_movement_id')
  ) AS esperado(columna)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='loan_disbursements'
       AND column_name=esperado.columna
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 116: faltan columnas en loan_disbursements: %', faltan;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgname='loan_disbursement_cash_complete_116'
       AND tgdeferrable AND tginitdeferred AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'FALLO 116: falta la guarda diferida del desembolso en efectivo';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE tablename='cash_movements'
       AND indexname='cash_movements_one_per_source_116'
  ) THEN
    RAISE EXCEPTION 'FALLO 116: falta la unicidad por origen en cash_movements';
  END IF;

  -- Ni un desembolso en efectivo sin su salida de caja...
  SELECT count(*) INTO rotos
    FROM loan_disbursements
   WHERE method='CASH' AND status='CONFIRMED' AND cash_movement_id IS NULL;
  IF rotos <> 0 THEN
    RAISE EXCEPTION 'FALLO 116: % desembolso(s) en efectivo sin movimiento de caja', rotos;
  END IF;

  -- ...ni una salida de caja de desembolso sin desembolso que la explique.
  SELECT count(*) INTO rotos
    FROM cash_movements movement
   WHERE movement.movement_type='LOAN_DISBURSEMENT'
     AND NOT EXISTS (
       SELECT 1 FROM loan_disbursements disbursement
        WHERE disbursement.tenant_id = movement.tenant_id
          AND disbursement.id = movement.source_id
     );
  IF rotos <> 0 THEN
    RAISE EXCEPTION 'FALLO 116: % movimiento(s) de desembolso sin desembolso', rotos;
  END IF;

  RAISE NOTICE 'VERIFY 116 OK';
END $$;
