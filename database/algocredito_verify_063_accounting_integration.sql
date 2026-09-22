-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 063: integración contable de Caja.
\set ON_ERROR_STOP on

SELECT 'migracion_063' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 63;

SELECT 'tablas_063' AS check, count(*) AS found, 7 AS expected
FROM information_schema.tables
WHERE table_schema = 'public' AND table_name IN (
  'accounting_chart_of_accounts',
  'accounting_periods',
  'accounting_operation_mappings',
  'accounting_journal_entries',
  'accounting_journal_lines',
  'accounting_unmapped_operations',
  'accounting_export_batches'
);

-- Cada evento contable registra tenant, sucursal, fecha operativa, moneda,
-- referencia de origen, cuentas, monto, descripción, estado, idempotencia.
SELECT 'campos_asiento_063' AS check, count(*) AS found, 13 AS expected
FROM information_schema.columns
WHERE table_name = 'accounting_journal_entries'
  AND column_name IN (
    'tenant_id', 'branch_id', 'operational_date', 'currency', 'source_type',
    'source_id', 'amount', 'description', 'status', 'idempotency_key',
    'operation_type', 'period_id', 'entry_kind'
  );

-- Los 15 tipos de operación contabilizados con asiento balanceado.
SELECT 'tipos_operacion_063' AS check, count(*) AS found, 15 AS expected
FROM (
  SELECT unnest(ARRAY[
    'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
    'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT',
    'LOAN_DISBURSEMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER',
    'OVERAGE', 'SHORTAGE', 'BANK_DEPOSIT', 'BANK_WITHDRAWAL'
  ]) AS operation_type
) AS types
WHERE pg_get_constraintdef((
  SELECT oid FROM pg_constraint WHERE conname = 'accounting_entry_operation_valid_063'
)) LIKE '%' || operation_type || '%';

-- Débito = crédito, verificado en PostgreSQL con una restricción diferida.
-- Desde la 120 el balance lo comprueba accounting_entry_balanced_120 (mínimo
-- dos líneas, no exactamente dos); cuenta cualquiera de las dos guardas.
SELECT 'trigger_balance_063' AS check, count(*) AS found, 1 AS expected
FROM pg_trigger WHERE tgname IN ('accounting_entry_balanced_063', 'accounting_entry_balanced_120');

-- Un asiento confirmado no se edita ni se borra.
SELECT 'triggers_inmutabilidad_063' AS check, count(*) AS found, 4 AS expected
FROM pg_trigger
WHERE tgname IN (
  'accounting_line_no_update_063', 'accounting_line_no_delete_063',
  'accounting_entry_guard_063', 'accounting_entry_no_delete_063'
);

-- Períodos abiertos y cerrados: un asiento no entra a un período cerrado.
-- La 122 sustituye la guarda por su versión con estados CLOSING/REOPENED.
SELECT 'trigger_periodo_063' AS check, count(*) AS found, 1 AS expected
FROM pg_trigger WHERE tgname IN ('accounting_entry_period_open_063', 'accounting_entry_period_open_122');

-- Prevención de duplicados: idempotencia única por tenant.
SELECT 'idempotencia_063' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint
WHERE conname = 'accounting_journal_entries_tenant_id_idempotency_key_key';

-- Solo una política de mapeo activa por tenant, sucursal, tipo y moneda.
SELECT 'mapeo_unico_activo_063' AS check, count(*) AS found, 1 AS expected
FROM pg_class WHERE relname = 'accounting_mapping_one_active_063';

-- RLS forzada en las siete tablas nuevas.
SELECT 'rls_forzada_063' AS check, count(*) AS found, 7 AS expected
FROM pg_class
WHERE relname IN (
  'accounting_chart_of_accounts', 'accounting_periods',
  'accounting_operation_mappings', 'accounting_journal_entries',
  'accounting_journal_lines', 'accounting_unmapped_operations',
  'accounting_export_batches'
)
AND relrowsecurity = true AND relforcerowsecurity = true;

SELECT 'branch_scope_063' AS check, count(*) AS found, 3 AS expected
FROM pg_policies
WHERE policyname = 'branch_scope_restriction_063'
  AND tablename IN (
    'accounting_operation_mappings', 'accounting_journal_entries',
    'accounting_unmapped_operations'
  );

-- Semilla: todo tenant con propietario recibe catálogo, mapeo y período.
DO $verify$
DECLARE
  organization_record record;
  owned_tenants integer := 0;
  seeded_tenants integer := 0;
  missing_accounts integer := 0;
  missing_mappings integer := 0;
  missing_period integer := 0;
  account_count integer;
  mapping_count integer;
  period_count integer;
BEGIN
  FOR organization_record IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);

    IF NOT EXISTS (
      SELECT 1 FROM memberships
      WHERE tenant_id = organization_record.id AND role = 'OWNER'
    ) THEN
      CONTINUE;
    END IF;
    owned_tenants := owned_tenants + 1;

    SELECT count(*) INTO account_count
    FROM accounting_chart_of_accounts WHERE tenant_id = organization_record.id;
    SELECT count(*) INTO mapping_count
    FROM accounting_operation_mappings
    WHERE tenant_id = organization_record.id AND status = 'ACTIVE';
    SELECT count(*) INTO period_count
    FROM accounting_periods
    WHERE tenant_id = organization_record.id AND status = 'OPEN';

    IF account_count >= 7 AND mapping_count >= 15 AND period_count >= 1 THEN
      seeded_tenants := seeded_tenants + 1;
    ELSE
      IF account_count < 7 THEN missing_accounts := missing_accounts + 1; END IF;
      IF mapping_count < 15 THEN missing_mappings := missing_mappings + 1; END IF;
      IF period_count < 1 THEN missing_period := missing_period + 1; END IF;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);

  RAISE NOTICE 'tenants_con_propietario_063 | % | %', owned_tenants, owned_tenants;
  RAISE NOTICE 'tenants_sembrados_063 | % | %', seeded_tenants, owned_tenants;
  IF seeded_tenants <> owned_tenants THEN
    RAISE EXCEPTION
      'Semilla incompleta: % tenants sin catálogo, % sin mapeo, % sin período abierto.',
      missing_accounts, missing_mappings, missing_period;
  END IF;
END
$verify$;
