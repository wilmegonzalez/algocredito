-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 059: la moneda vive en la sucursal.
\set ON_ERROR_STOP on

SELECT 'migracion_059' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 59;

SELECT 'columna_moneda_059' AS check, count(*) AS found, 1 AS expected
FROM information_schema.columns
WHERE table_name = 'branches' AND column_name = 'currency'
  AND is_nullable = 'NO';

SELECT 'check_formato_moneda_059' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'branches_currency_valid_059';

SELECT 'funciones_059' AS check, count(*) AS found, 2 AS expected
FROM pg_proc
WHERE proname IN ('branch_currency_default_059', 'assert_branch_currency_059');

SELECT 'triggers_coherencia_059' AS check, count(*) AS found, 3 AS expected
FROM pg_trigger
WHERE tgname IN (
  'branch_currency_default_059',
  'cash_registers_branch_currency_059',
  'cash_branch_vaults_branch_currency_059'
) AND NOT tgisinternal;

-- Ninguna sucursal quedó sin moneda tras el respaldo, y ninguna caja o bóveda
-- opera en una moneda distinta a la de su sucursal.
DO $verify$
DECLARE
  organization_record record;
  missing integer := 0;
  mismatched integer := 0;
  value integer;
BEGIN
  FOR organization_record IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);

    SELECT count(*) INTO value FROM branches WHERE currency IS NULL;
    missing := missing + value;

    SELECT count(*) INTO value
    FROM cash_registers AS register
    JOIN branches AS branch
      ON branch.tenant_id = register.tenant_id AND branch.id = register.branch_id
    WHERE register.currency <> branch.currency;
    mismatched := mismatched + value;

    SELECT count(*) INTO value
    FROM cash_branch_vaults AS vault
    JOIN branches AS branch
      ON branch.tenant_id = vault.tenant_id AND branch.id = vault.branch_id
    WHERE vault.currency <> branch.currency;
    mismatched := mismatched + value;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);

  RAISE NOTICE 'sucursales_sin_moneda_059 | % | 0', missing;
  RAISE NOTICE 'monedas_incoherentes_059 | % | 0', mismatched;
  IF missing <> 0 OR mismatched <> 0 THEN
    RAISE EXCEPTION 'Quedan % sucursales sin moneda y % monedas incoherentes.',
      missing, mismatched;
  END IF;
END
$verify$;
