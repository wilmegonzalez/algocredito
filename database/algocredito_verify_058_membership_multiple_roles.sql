-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 058: varios roles por usuario.
\set ON_ERROR_STOP on

SELECT 'migracion_058' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 58;

SELECT 'tabla_membership_roles_058' AS check, count(*) AS found, 1 AS expected
FROM information_schema.tables
WHERE table_schema = 'public' AND table_name = 'membership_roles';

SELECT 'rls_forzada_058' AS check, count(*) AS found, 1 AS expected
FROM pg_class
WHERE relname = 'membership_roles'
  AND relrowsecurity = true AND relforcerowsecurity = true;

SELECT 'politica_tenant_058' AS check, count(*) AS found, 1 AS expected
FROM pg_policies
WHERE tablename = 'membership_roles' AND policyname = 'tenant_isolation';

SELECT 'indice_un_rol_principal_058' AS check, count(*) AS found, 1 AS expected
FROM pg_indexes WHERE indexname = 'membership_roles_one_primary_058';

SELECT 'unicidad_rol_por_membresia_058' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint WHERE conname = 'membership_roles_unique_058';

SELECT 'funciones_058' AS check, count(*) AS found, 2 AS expected
FROM pg_proc
WHERE proname IN (
  'membership_effective_permissions_058',
  'sync_primary_membership_role_058'
);

SELECT 'trigger_rol_principal_058' AS check, count(*) AS found, 1 AS expected
FROM pg_trigger
WHERE tgname = 'sync_primary_membership_role_058' AND NOT tgisinternal;

-- Toda membresía existente conservó su rol actual como principal: nadie
-- perdió permisos con la migración. membership_roles está bajo RLS, así que
-- la comprobación recorre tenant por tenant fijando su contexto.
DO $verify$
DECLARE
  organization_record record;
  gaps integer := 0;
  total_gaps integer := 0;
BEGIN
  FOR organization_record IN SELECT DISTINCT tenant_id AS id FROM memberships LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    SELECT count(*) INTO gaps
    FROM memberships AS membership
    WHERE membership.tenant_id = organization_record.id
      AND membership.role_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM membership_roles AS link
        WHERE link.tenant_id = membership.tenant_id
          AND link.membership_id = membership.id
          AND link.role_id = membership.role_id
          AND link.is_primary = true
      );
    total_gaps := total_gaps + gaps;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RAISE NOTICE 'respaldo_rol_principal_058 | % | 0', total_gaps;
  IF total_gaps <> 0 THEN
    RAISE EXCEPTION 'Faltan % roles principales tras el respaldo.', total_gaps;
  END IF;
END
$verify$;

-- El tipo operativo sigue siendo independiente de los roles.
SELECT 'tipo_operativo_independiente_058' AS check, count(*) AS found, 0 AS expected
FROM memberships
WHERE operational_type NOT IN ('GENERAL', 'CASHIER', 'CASH_OFFICER');
