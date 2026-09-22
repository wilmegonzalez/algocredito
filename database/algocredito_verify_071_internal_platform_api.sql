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
DECLARE
  missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 71) THEN
    RAISE EXCEPTION 'Falta schema_migrations versión 71';
  END IF;

  SELECT string_agg(required.name, ', ')
  INTO missing
  FROM (VALUES
    ('subscription_trial_periods'),
    ('internal_platform_nonces'),
    ('internal_platform_idempotency'),
    ('internal_platform_audit_log')
  ) AS required(name)
  WHERE to_regclass('public.' || required.name) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Faltan tablas API interna: %', missing;
  END IF;

  IF (
    SELECT count(*)
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'organizations'
      AND column_name IN (
        'platform_suspended_at', 'platform_suspended_by',
        'platform_suspension_reason'
      )
  ) <> 3 THEN
    RAISE EXCEPTION 'Faltan columnas de suspensión administrativa';
  END IF;

  IF EXISTS (
    SELECT tenant_id
    FROM subscription_trial_periods
    WHERE closed_at IS NULL
    GROUP BY tenant_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Existen dos trials abiertos para un tenant';
  END IF;

  IF (
    SELECT count(*)
    FROM pg_class relation
    JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'public'
      AND relation.relname IN (
        'subscription_trial_periods', 'internal_platform_idempotency'
      )
      AND relation.relrowsecurity
      AND relation.relforcerowsecurity
  ) <> 2 THEN
    RAISE EXCEPTION 'RLS interno no está forzado';
  END IF;

  IF (
    SELECT count(*)
    FROM unnest(ARRAY['client_id','tenant_id','idempotency_key']) required(column_name)
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_constraint constraint_row
      JOIN unnest(constraint_row.conkey) WITH ORDINALITY key(attnum,position)
        ON true
      JOIN pg_attribute attribute
        ON attribute.attrelid=constraint_row.conrelid
       AND attribute.attnum=key.attnum
      WHERE constraint_row.conrelid='internal_platform_idempotency'::regclass
        AND constraint_row.contype='p'
        AND attribute.attname=required.column_name
    )
  ) > 0 THEN
    RAISE EXCEPTION 'Clave idempotente no está aislada por tenant';
  END IF;
END $$;
