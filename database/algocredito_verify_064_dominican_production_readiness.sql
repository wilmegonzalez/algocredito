-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 064: configuración dominicana y producción.
\set ON_ERROR_STOP on

SELECT 'migracion_064' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 64;

SELECT 'funciones_dominicanas_064' AS check, count(*) AS found, 3 AS expected
FROM pg_proc
WHERE proname IN (
  'is_valid_dominican_cedula_064',
  'is_valid_dominican_rnc_064',
  'is_valid_dominican_phone_064'
);

-- Datos de la empresa que aparecen en contratos, recibos y reportes.
SELECT 'columnas_empresa_064' AS check, count(*) AS found, 11 AS expected
FROM information_schema.columns
WHERE table_name = 'organizations'
  AND column_name IN (
    'tax_id_type', 'province', 'municipality', 'sector', 'logo_url',
    'receipt_footer', 'contract_footer', 'cash_module_enabled',
    'email_enabled', 'setup_completed_at', 'setup_completed_by'
  );

SELECT 'restricciones_identificacion_064' AS check, count(*) AS found, 3 AS expected
FROM pg_constraint
WHERE conname IN (
  'organizations_tax_id_type_valid_064',
  'organizations_tax_id_valid_064',
  'organizations_contact_phone_valid_064'
);

SELECT 'tabla_smtp_064' AS check, count(*) AS found, 1 AS expected
FROM information_schema.tables
WHERE table_schema = 'public' AND table_name = 'tenant_email_settings';

SELECT 'rls_smtp_064' AS check, count(*) AS found, 1 AS expected
FROM pg_class
WHERE relname = 'tenant_email_settings'
  AND relrowsecurity = true AND relforcerowsecurity = true;

-- Caja apagada nunca deja jornada obligatoria encendida.
SELECT 'triggers_modulo_caja_064' AS check, count(*) AS found, 2 AS expected
FROM pg_trigger
WHERE tgname IN (
  'cash_settings_follow_module_064',
  'organizations_cash_module_sync_064'
);

-- Las funciones de validación aceptan valores reales y rechazan inválidos.
DO $verify$
BEGIN
  IF NOT is_valid_dominican_rnc_064('130-86234-6') THEN
    RAISE EXCEPTION 'El RNC válido fue rechazado.';
  END IF;
  IF is_valid_dominican_rnc_064('130862345') THEN
    RAISE EXCEPTION 'Un RNC con dígito verificador incorrecto fue aceptado.';
  END IF;
  IF NOT is_valid_dominican_cedula_064('001-1234567-3') THEN
    RAISE EXCEPTION 'La cédula válida fue rechazada.';
  END IF;
  IF is_valid_dominican_cedula_064('001-1234567-4') THEN
    RAISE EXCEPTION 'Una cédula con dígito verificador incorrecto fue aceptada.';
  END IF;
  IF is_valid_dominican_cedula_064('11111111111') THEN
    RAISE EXCEPTION 'Una cédula de dígitos repetidos fue aceptada.';
  END IF;
  IF NOT is_valid_dominican_phone_064('809-555-1234') THEN
    RAISE EXCEPTION 'Un teléfono dominicano válido fue rechazado.';
  END IF;
  IF is_valid_dominican_phone_064('800-555-1234') THEN
    RAISE EXCEPTION 'Un teléfono con código de área no dominicano fue aceptado.';
  END IF;
  RAISE NOTICE 'validaciones_dominicanas_064 | 7 | 7';
END
$verify$;

-- Ninguna empresa con Caja apagada exige jornada de caja para cobrar.
DO $verify$
DECLARE
  organization_record record;
  inconsistent integer := 0;
  value integer;
BEGIN
  FOR organization_record IN
    SELECT id FROM organizations WHERE cash_module_enabled = false
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    SELECT count(*) INTO value
    FROM cash_settings
    WHERE tenant_id = organization_record.id
      AND require_session_for_non_privileged = true;
    inconsistent := inconsistent + value;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RAISE NOTICE 'caja_apagada_sin_jornada_obligatoria_064 | % | 0', inconsistent;
  IF inconsistent <> 0 THEN
    RAISE EXCEPTION
      'Hay % empresas con Caja apagada que aún exigen jornada.', inconsistent;
  END IF;
END
$verify$;
