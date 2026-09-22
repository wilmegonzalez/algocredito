-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 067: conciliación y cierre de la fecha operativa.
\set ON_ERROR_STOP on

SELECT 'migracion_067' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 67;

SELECT 'tablas_067' AS check, count(*) AS found, 2 AS expected
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN (
    'financial_reconciliation_findings', 'operational_day_closures'
  );

SELECT 'funciones_067' AS check, count(*) AS found, 3 AS expected
FROM pg_proc
WHERE proname IN (
  'detect_financial_inconsistencies_067',
  'operational_day_is_closed_067',
  'reject_closed_operational_day_067'
);

-- Un día cerrado tiene que rechazar operaciones nuevas en pagos y en
-- desembolsos: si falta un disparador, esa vía queda abierta.
SELECT 'disparadores_retroactividad_067' AS check, count(*) AS found, 2 AS expected
FROM pg_trigger
WHERE NOT tgisinternal
  AND tgname IN (
    'payments_reject_closed_day_067', 'disbursements_reject_closed_day_067'
  );

-- Un hallazgo es la prueba de que algo se detectó: no se borra nunca.
SELECT 'hallazgo_no_borrable_067' AS check, count(*) AS found, 1 AS expected
FROM pg_trigger
WHERE NOT tgisinternal AND tgname = 'financial_finding_no_delete_067';

-- Cerrar un hallazgo exige explicar por qué, y reabrir un día también.
SELECT 'restricciones_estado_067' AS check, count(*) AS found, 2 AS expected
FROM pg_constraint
WHERE conname IN (
  'financial_finding_reviewed_state_067', 'operational_day_reopen_state_067'
);

-- El mismo problema detectado dos veces no puede duplicar el registro.
SELECT 'huella_unica_067' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint
WHERE conname = 'financial_finding_tenant_fingerprint_key_067';

-- Ambas tablas llevan datos de empresa: la RLS debe estar forzada.
SELECT 'rls_forzada_067' AS check, count(*) AS found, 2 AS expected
FROM pg_class
WHERE relname IN (
    'financial_reconciliation_findings', 'operational_day_closures'
  )
  AND relrowsecurity AND relforcerowsecurity;
