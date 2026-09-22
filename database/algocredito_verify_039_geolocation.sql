-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\set ON_ERROR_STOP on
\pset pager off

\echo 'AlgoCredito 039 - verificación de geolocalización segura'

DO $$
DECLARE
  migration_count integer;
  policy_count integer;
  protected_table_count integer;
  composite_session_fk_count integer;
  coordinate_check_count integer;
  organization_id uuid;
  setting_count integer;
  eligible_role_count integer;
  updated_role_count integer;
BEGIN
  SELECT count(*) INTO migration_count
  FROM schema_migrations
  WHERE version = 39
    AND name = 'secure_optional_geolocation_foundation';
  IF migration_count <> 1 THEN
    RAISE EXCEPTION 'Falta registrar la migración 039.';
  END IF;

  SELECT count(*) INTO protected_table_count
  FROM pg_class
  WHERE oid IN (
    'tenant_geolocation_settings'::regclass,
    'geolocation_records'::regclass
  )
    AND relrowsecurity
    AND relforcerowsecurity;
  IF protected_table_count <> 2 THEN
    RAISE EXCEPTION 'Las tablas de geolocalización no tienen RLS forzado.';
  END IF;

  SELECT count(*) INTO policy_count
  FROM pg_policy
  WHERE polrelid IN (
    'tenant_geolocation_settings'::regclass,
    'geolocation_records'::regclass
  )
    AND polname = 'tenant_isolation';
  IF policy_count <> 2 THEN
    RAISE EXCEPTION 'Faltan políticas tenant_isolation.';
  END IF;

  SELECT count(*) INTO composite_session_fk_count
  FROM pg_constraint
  WHERE conrelid = 'geolocation_records'::regclass
    AND contype = 'f'
    AND pg_get_constraintdef(oid)
      LIKE 'FOREIGN KEY (tenant_id, auth_session_id)%';
  IF composite_session_fk_count <> 1 THEN
    RAISE EXCEPTION 'La sesión de captura no está vinculada al tenant.';
  END IF;

  SELECT count(*) INTO coordinate_check_count
  FROM pg_constraint
  WHERE conrelid = 'geolocation_records'::regclass
    AND contype = 'c'
    AND (
      pg_get_constraintdef(oid) ILIKE '%latitude%90%'
      OR pg_get_constraintdef(oid) ILIKE '%longitude%180%'
    );
  IF coordinate_check_count < 2 THEN
    RAISE EXCEPTION 'Faltan límites PostgreSQL para coordenadas.';
  END IF;

  FOR organization_id IN SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);

    SELECT count(*) INTO setting_count
    FROM tenant_geolocation_settings
    WHERE tenant_id = organization_id
      AND is_enabled = false;
    IF setting_count <> 1 THEN
      RAISE EXCEPTION
        'La empresa % no tiene configuración deshabilitada por defecto.',
        organization_id;
    END IF;

    SELECT count(*) INTO eligible_role_count
    FROM roles
    WHERE tenant_id = organization_id
      AND is_system
      AND code IN ('ADMIN', 'COLLECTOR');

    SELECT count(*) INTO updated_role_count
    FROM roles
    WHERE tenant_id = organization_id
      AND is_system
      AND code IN ('ADMIN', 'COLLECTOR')
      AND permissions @> ARRAY[
        'geolocation.view',
        'geolocation.capture'
      ]::text[];

    IF updated_role_count <> eligible_role_count THEN
      RAISE EXCEPTION
        'Permisos base incompletos en la empresa %.',
        organization_id;
    END IF;
  END LOOP;
END
$$;

\echo 'OK: migración, RLS, tenant, coordenadas, sesión y permisos verificados.'
