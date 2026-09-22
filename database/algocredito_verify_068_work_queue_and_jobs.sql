-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 068: cola de trabajos y alertas operativas.
\set ON_ERROR_STOP on

SELECT 'migracion_068' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 68;

SELECT 'tablas_068' AS check, count(*) AS found, 2 AS expected
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('background_jobs', 'operational_alerts');

SELECT 'funciones_068' AS check, count(*) AS found, 3 AS expected
FROM pg_proc
WHERE proname IN (
  'claim_background_job_068',
  'finish_background_job_068',
  'raise_operational_alert_068'
);

-- La toma de trabajos debe llevar empresa: sin ella, el worker tendría que
-- evitar la RLS para ver la cola.
SELECT 'toma_por_empresa_068' AS check, count(*) AS found, 1 AS expected
FROM pg_proc
WHERE proname = 'claim_background_job_068'
  AND pg_get_function_identity_arguments(oid)
      = 'target_tenant_id uuid, worker_types text[]';

-- Ninguna de las dos funciones puede evitar la seguridad por fila.
SELECT 'sin_security_definer_068' AS check, count(*) AS found, 0 AS expected
FROM pg_proc
WHERE proname IN ('claim_background_job_068', 'finish_background_job_068')
  AND prosecdef;

-- Dos peticiones idénticas producen un solo trabajo.
SELECT 'idempotencia_068' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'background_job_idempotency_key_068';

-- Un mismo problema no puede generar cien alertas iguales.
SELECT 'alerta_sin_duplicar_068' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'operational_alert_fingerprint_key_068';

SELECT 'rls_forzada_068' AS check, count(*) AS found, 2 AS expected
FROM pg_class
WHERE relname IN ('background_jobs', 'operational_alerts')
  AND relrowsecurity AND relforcerowsecurity;
