-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 065: disparador de sucursal de tablas hijas.
\set ON_ERROR_STOP on

SELECT 'migracion_065' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 65;

SELECT 'funciones_065' AS check, count(*) AS found, 2 AS expected
FROM pg_proc
WHERE proname IN (
  'set_loan_servicing_branch_065',
  'set_loan_snapshot_branch_scope_065'
);

-- La función compartida del 042 no debe seguir existiendo: referenciaba una
-- columna que dos de sus cinco tablas no tienen.
SELECT 'funcion_042_retirada' AS check, count(*) AS found, 0 AS expected
FROM pg_proc WHERE proname = 'set_loan_child_branch_scope_042';

SELECT 'disparadores_042_retirados' AS check, count(*) AS found, 0 AS expected
FROM pg_trigger
WHERE NOT tgisinternal
  AND tgname IN (
    'set_collection_action_branch_scope_042',
    'set_payment_promise_branch_scope_042',
    'set_aging_snapshot_branch_scope_042',
    'set_goal_snapshot_branch_scope_042',
    'set_rate_snapshot_branch_scope_042'
  );

SELECT 'disparadores_065' AS check, count(*) AS found, 5 AS expected
FROM pg_trigger
WHERE NOT tgisinternal
  AND tgname IN (
    'set_collection_action_branch_scope_065',
    'set_payment_promise_branch_scope_065',
    'set_aging_snapshot_branch_scope_065',
    'set_goal_snapshot_branch_scope_065',
    'set_rate_snapshot_branch_scope_065'
  );

-- Cada disparador debe usar la función que corresponde a las columnas reales
-- de su tabla: sin `origin_branch_id` la función de fotos no compilaría.
SELECT 'sin_origen_usa_funcion_simple' AS check, count(*) AS found, 2 AS expected
FROM pg_trigger AS trigger_row
JOIN pg_proc AS function_row ON function_row.oid = trigger_row.tgfoid
JOIN pg_class AS table_row ON table_row.oid = trigger_row.tgrelid
WHERE NOT trigger_row.tgisinternal
  AND table_row.relname IN ('collection_actions', 'payment_promises')
  AND function_row.proname = 'set_loan_servicing_branch_065';

SELECT 'con_origen_usa_funcion_completa' AS check, count(*) AS found, 3 AS expected
FROM pg_trigger AS trigger_row
JOIN pg_proc AS function_row ON function_row.oid = trigger_row.tgfoid
JOIN pg_class AS table_row ON table_row.oid = trigger_row.tgrelid
WHERE NOT trigger_row.tgisinternal
  AND table_row.relname IN (
    'portfolio_aging_snapshot_loans',
    'collection_goal_portfolio_snapshots',
    'portfolio_rate_snapshot_loans'
  )
  AND function_row.proname = 'set_loan_snapshot_branch_scope_065';

-- Ninguna tabla enganchada a la función simple puede tener `origin_branch_id`
-- sin heredarla: si alguien añade la columna, debe pasar a la otra función.
SELECT 'coherencia_columnas' AS check, count(*) AS found, 0 AS expected
FROM pg_trigger AS trigger_row
JOIN pg_proc AS function_row ON function_row.oid = trigger_row.tgfoid
JOIN pg_class AS table_row ON table_row.oid = trigger_row.tgrelid
WHERE NOT trigger_row.tgisinternal
  AND function_row.proname = 'set_loan_snapshot_branch_scope_065'
  AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = table_row.relname
      AND column_name = 'origin_branch_id'
  );
