-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 062: flujo de sobrantes y faltantes.
\set ON_ERROR_STOP on

SELECT 'migracion_062' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 62;

SELECT 'tablas_062' AS check, count(*) AS found, 3 AS expected
FROM information_schema.tables
WHERE table_schema = 'public' AND table_name IN (
  'cash_difference_denomination_lines',
  'cash_difference_tolerance_policies',
  'cash_difference_events'
);

-- El expediente registra todo el contexto operativo de la incidencia.
SELECT 'contexto_expediente_062' AS check, count(*) AS found, 14 AS expected
FROM information_schema.columns
WHERE table_name = 'cash_reconciliation_differences'
  AND column_name IN (
    'origin', 'vault_id', 'cash_register_id', 'cash_session_id', 'transfer_id',
    'currency', 'expected_amount', 'declared_amount', 'classification',
    'reviewer_user_id', 'decision', 'operational_date',
    'compensation_movement_id', 'accounting_account_code'
  );

SELECT 'columnas_obligatorias_062' AS check, count(*) AS found, 3 AS expected
FROM information_schema.columns
WHERE table_name = 'cash_reconciliation_differences'
  AND column_name IN ('origin', 'currency', 'operational_date')
  AND is_nullable = 'NO';

-- Los seis orígenes y los siete estados del flujo.
SELECT 'origenes_062' AS check, count(*) AS found, 6 AS expected
FROM (
  SELECT unnest(ARRAY[
    'CASHIER_CLOSURE', 'OFFICER_CLOSURE', 'VAULT_CLOSURE',
    'SURPRISE_AUDIT', 'CASH_TRANSFER', 'DENOMINATION_COUNT'
  ]) AS origin
) AS origins
WHERE pg_get_constraintdef((
  SELECT oid FROM pg_constraint WHERE conname = 'cash_difference_origin_kind_valid_062'
)) LIKE '%' || origin || '%';

SELECT 'estados_062' AS check, count(*) AS found, 7 AS expected
FROM (
  SELECT unnest(ARRAY[
    'PENDING_EXPLANATION', 'UNDER_REVIEW', 'JUSTIFIED', 'APPROVED',
    'REJECTED', 'ESCALATED', 'CLOSED'
  ]) AS state
) AS states
WHERE pg_get_constraintdef((
  SELECT oid FROM pg_constraint WHERE conname = 'cash_difference_status_valid_062'
)) LIKE '%' || state || '%';

-- Los estados históricos siguen siendo válidos: nada se rompe.
SELECT 'estados_historicos_062' AS check, count(*) AS found, 3 AS expected
FROM (SELECT unnest(ARRAY['PENDING','RESOLVED','APPROVED_EXCEPTION']) AS state) AS legacy
WHERE pg_get_constraintdef((
  SELECT oid FROM pg_constraint WHERE conname = 'cash_difference_status_valid_062'
)) LIKE '%' || state || '%';

SELECT 'funciones_062' AS check, count(*) AS found, 4 AS expected
FROM pg_proc WHERE proname IN (
  'cash_difference_tolerance_062',
  'cash_difference_recurrence_062',
  'cash_difference_guard_062',
  'cash_difference_no_delete_062'
);

SELECT 'triggers_062' AS check, count(*) AS found, 4 AS expected
FROM pg_trigger
WHERE tgname IN (
  'cash_difference_guard_062', 'cash_difference_no_delete_062',
  'cash_difference_events_immutable_062', 'cash_difference_updated_at_062'
) AND NOT tgisinternal;

SELECT 'rls_forzada_062' AS check, count(*) AS found, 3 AS expected
FROM pg_class
WHERE relname IN (
  'cash_difference_denomination_lines',
  'cash_difference_tolerance_policies',
  'cash_difference_events'
) AND relrowsecurity = true AND relforcerowsecurity = true;

SELECT 'separacion_funciones_062' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'cash_difference_reviewer_not_responsible_062';

SELECT 'aprobacion_adicional_062' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'cash_difference_additional_approval_062';

SELECT 'una_politica_activa_062' AS check, count(*) AS found, 1 AS expected
FROM pg_indexes WHERE indexname = 'cash_tolerance_one_active_062';

-- Ninguna diferencia existente quedó sin origen, moneda ni fecha operativa.
DO $verify$
DECLARE
  organization_record record;
  incomplete integer := 0;
  value integer;
BEGIN
  FOR organization_record IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    SELECT count(*) INTO value
    FROM cash_reconciliation_differences
    WHERE origin IS NULL OR currency IS NULL OR operational_date IS NULL;
    incomplete := incomplete + value;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RAISE NOTICE 'diferencias_incompletas_062 | % | 0', incomplete;
  IF incomplete <> 0 THEN
    RAISE EXCEPTION 'Hay % diferencias sin contexto completo.', incomplete;
  END IF;
END
$verify$;
