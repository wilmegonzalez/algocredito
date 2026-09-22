-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 057: límites operativos de Caja.
\set ON_ERROR_STOP on

SELECT 'migracion_057' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 57;

SELECT 'tablas_057' AS check, count(*) AS found, 2 AS expected
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('cash_limit_policies', 'cash_limit_exception_requests');

SELECT 'rls_forzada_057' AS check, count(*) AS found, 2 AS expected
FROM pg_class
WHERE relname IN ('cash_limit_policies', 'cash_limit_exception_requests')
  AND relrowsecurity = true AND relforcerowsecurity = true;

SELECT 'politicas_rls_057' AS check, count(*) AS found, 4 AS expected
FROM pg_policies
WHERE tablename IN ('cash_limit_policies', 'cash_limit_exception_requests')
  AND policyname IN ('tenant_isolation', 'branch_scope_restriction_057');

SELECT 'funciones_057' AS check, count(*) AS found, 3 AS expected
FROM pg_proc
WHERE proname IN (
  'cash_effective_limit_057',
  'cash_daily_operation_total_057',
  'cash_limit_exception_guard_057'
);

SELECT 'trigger_guarda_057' AS check, count(*) AS found, 1 AS expected
FROM pg_trigger
WHERE tgname = 'cash_limit_exception_guard_057' AND NOT tgisinternal;

-- La prohibición de autoaprobación es una restricción de base de datos, no
-- solo de aplicación.
SELECT 'check_sin_autoaprobacion_057' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint
WHERE conname = 'cash_limit_exception_no_self_approval_057';

SELECT 'check_montos_excepcion_057' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint
WHERE conname = 'cash_limit_exception_amounts_valid_057';

SELECT 'indice_consumo_unico_057' AS check, count(*) AS found, 1 AS expected
FROM pg_indexes
WHERE indexname = 'cash_limit_exception_one_consumption_057';

SELECT 'indices_una_politica_activa_057' AS check, count(*) AS found, 4 AS expected
FROM pg_indexes
WHERE indexname IN (
  'cash_limit_policies_one_active_tenant_057',
  'cash_limit_policies_one_active_branch_057',
  'cash_limit_policies_one_active_vault_057',
  'cash_limit_policies_one_active_subject_057'
);

-- Sin políticas configuradas, no hay límite: la resolución devuelve vacío y
-- las operaciones siguen exactamente como antes de esta migración.
SELECT 'sin_politica_sin_limite_057' AS check, count(*) AS found, 0 AS expected
FROM cash_effective_limit_057(
  gen_random_uuid(), gen_random_uuid(), NULL, gen_random_uuid(),
  'DOP', 'PAYMENT', 'SINGLE', CURRENT_DATE
);
