-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 066: posición de caja implícita.
\set ON_ERROR_STOP on

SELECT 'migracion_066' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 66;

SELECT 'funciones_066' AS check, count(*) AS found, 2 AS expected
FROM pg_proc
WHERE proname IN (
  'ensure_default_cash_register_066',
  'cash_cashier_sequence_monotonic_066'
);

-- Ninguna sucursal activa puede quedarse sin su caja: el cajero se asigna
-- por sucursal y la caja se resuelve sola.
SELECT 'sucursales_sin_caja' AS check, count(*) AS found, 0 AS expected
FROM branches AS branch
WHERE branch.status = 'ACTIVE'
  AND branch.archived_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM cash_registers AS register
    WHERE register.tenant_id = branch.tenant_id
      AND register.branch_id = branch.id
      AND register.currency = branch.currency
      AND register.status = 'ACTIVE'
      AND register.archived_at IS NULL
  );

SELECT 'estado_secuencias_066' AS check, count(*) AS found, 2 AS expected
FROM information_schema.columns
WHERE table_name = 'cash_cashier_sequences'
  AND column_name IN ('income_status', 'egress_status');

SELECT 'restricciones_estado_066' AS check, count(*) AS found, 2 AS expected
FROM pg_constraint
WHERE conname IN (
  'cash_cashier_sequences_income_status_valid_066',
  'cash_cashier_sequences_egress_status_valid_066'
);

SELECT 'disparador_monotonico_066' AS check, count(*) AS found, 1 AS expected
FROM pg_trigger
WHERE NOT tgisinternal
  AND tgname = 'cash_cashier_sequence_monotonic_066';

-- El disparador de siembra debe resolver la caja por la moneda de la
-- sucursal: si vuelve a leer la de la empresa, una sucursal en otra moneda
-- nace sin caja.
SELECT 'siembra_usa_moneda_de_sucursal' AS check, count(*) AS found, 1 AS expected
FROM pg_proc
WHERE proname = 'seed_cash_register_for_branch_048'
  AND prosrc LIKE '%ensure_default_cash_register_066%';

-- Ninguna caja histórica puede haber perdido su identidad.
SELECT 'cajas_con_codigo' AS check, count(*) AS found, 0 AS expected
FROM cash_registers WHERE code IS NULL OR btrim(code) = '';
