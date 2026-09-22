-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 061: arqueos sorpresa.
\set ON_ERROR_STOP on

SELECT 'migracion_061' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 61;

SELECT 'tablas_061' AS check, count(*) AS found, 3 AS expected
FROM information_schema.tables
WHERE table_schema = 'public' AND table_name IN (
  'cash_audits', 'cash_audit_denomination_lines', 'cash_audit_participants'
);

SELECT 'rls_forzada_061' AS check, count(*) AS found, 3 AS expected
FROM pg_class
WHERE relname IN (
  'cash_audits', 'cash_audit_denomination_lines', 'cash_audit_participants'
) AND relrowsecurity = true AND relforcerowsecurity = true;

SELECT 'politicas_rls_061' AS check, count(*) AS found, 4 AS expected
FROM pg_policies
WHERE tablename IN (
  'cash_audits', 'cash_audit_denomination_lines', 'cash_audit_participants'
) AND policyname IN ('tenant_isolation', 'branch_scope_restriction_061');

SELECT 'funciones_061' AS check, count(*) AS found, 3 AS expected
FROM pg_proc WHERE proname IN (
  'cash_audit_lock_active_061',
  'cash_audit_guard_061',
  'cash_audit_lines_immutable_061'
);

SELECT 'triggers_061' AS check, count(*) AS found, 3 AS expected
FROM pg_trigger
WHERE tgname IN (
  'cash_audit_guard_061', 'cash_audit_lines_immutable_061', 'cash_audits_updated_at'
) AND NOT tgisinternal;

-- Los tres objetivos y la separación de funciones.
SELECT 'tipos_arqueo_061' AS check, count(*) AS found, 3 AS expected
FROM (SELECT unnest(ARRAY['CASHIER','OFFICER','VAULT']) AS kind) AS kinds
WHERE pg_get_constraintdef((
  SELECT oid FROM pg_constraint WHERE conname = 'cash_audits_type_valid_061'
)) LIKE '%' || kind || '%';

SELECT 'separacion_funciones_061' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'cash_audits_separation_of_duties_061';

SELECT 'un_arqueo_abierto_por_objetivo_061' AS check, count(*) AS found, 3 AS expected
FROM pg_indexes WHERE indexname IN (
  'cash_audits_one_open_register_061',
  'cash_audits_one_open_vault_061',
  'cash_audits_one_open_custodian_061'
);

SELECT 'idempotencia_061' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'cash_audits_idempotency_unique_061';

-- Toda diferencia va al flujo de sobrantes y faltantes, con origen rastreable.
SELECT 'diferencia_enrutada_061' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'cash_audits_difference_routed_061';

SELECT 'origen_diferencia_061' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'cash_reconciliation_origin_valid_061';

-- Las diferencias de cierre existentes conservaron su origen intacto.
DO $verify$
DECLARE
  organization_record record;
  orphaned integer := 0;
  value integer;
BEGIN
  FOR organization_record IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    SELECT count(*) INTO value
    FROM cash_reconciliation_differences
    WHERE closure_id IS NULL AND audit_id IS NULL;
    orphaned := orphaned + value;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RAISE NOTICE 'diferencias_sin_origen_061 | % | 0', orphaned;
  IF orphaned <> 0 THEN
    RAISE EXCEPTION 'Hay % diferencias sin origen.', orphaned;
  END IF;
END
$verify$;
