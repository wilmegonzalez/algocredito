-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 90) THEN
    RAISE EXCEPTION 'Falta migración 090.';
  END IF;
  IF to_regclass('public.agenda_tasks') IS NULL THEN
    RAISE EXCEPTION 'Falta agenda_tasks.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    WHERE c.oid = 'public.agenda_tasks'::regclass AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'agenda_tasks no tiene RLS.';
  END IF;
END $$;

DO $$
DECLARE
  organization_record record;
  missing_count integer;
BEGIN
  FOR organization_record IN
    SELECT organization.id FROM organizations AS organization ORDER BY organization.id
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    SELECT COUNT(*) INTO missing_count
    FROM roles
    WHERE tenant_id = organization_record.id AND is_system = true
      AND (
        (code = 'ADMIN' AND NOT (permissions @> ARRAY[
          'agenda.view', 'agenda.create', 'agenda.edit', 'agenda.complete', 'agenda.assign'
        ]::text[]))
        OR (code = 'COLLECTOR' AND NOT (permissions @> ARRAY[
          'agenda.view', 'agenda.create', 'agenda.edit', 'agenda.complete'
        ]::text[]))
        OR (code = 'VIEWER' AND NOT ('agenda.view' = ANY(permissions)))
      );
    IF missing_count > 0 THEN
      RAISE EXCEPTION 'Permisos Agenda incompletos para tenant %.', organization_record.id;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

SELECT 'upgrade 090 verified' AS result;
