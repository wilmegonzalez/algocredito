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

\echo 'AlgoCredito 040 - verificación de ubicaciones nombradas'

DO $$
DECLARE
  migration_exists boolean;
  label_exists boolean;
  old_index_exists boolean;
  named_index_exists boolean;
  unnamed_count integer;
  organization_record record;
  tenant_unnamed_count integer;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM schema_migrations WHERE version = 40
  ) INTO migration_exists;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'geolocation_records'
      AND column_name = 'location_label'
      AND is_nullable = 'NO'
  ) INTO label_exists;

  SELECT to_regclass('public.geolocation_current_client_type_key') IS NOT NULL
  INTO old_index_exists;

  SELECT to_regclass('public.geolocation_current_client_label_key') IS NOT NULL
  INTO named_index_exists;

  unnamed_count := 0;
  FOR organization_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_record.id::text,
      true
    );
    SELECT COUNT(*)
    INTO tenant_unnamed_count
    FROM geolocation_records
    WHERE tenant_id = organization_record.id
      AND length(btrim(location_label)) < 2;
    unnamed_count := unnamed_count + tenant_unnamed_count;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);

  IF NOT migration_exists
     OR NOT label_exists
     OR old_index_exists
     OR NOT named_index_exists
     OR unnamed_count <> 0 THEN
    RAISE EXCEPTION
      'Verificación 040 falló: migration=%, label=%, old_index=%, named_index=%, unnamed=%',
      migration_exists, label_exists, old_index_exists, named_index_exists,
      unnamed_count;
  END IF;
END
$$;

\echo 'OK: nombres, historial e índice de múltiples ubicaciones verificados.'
