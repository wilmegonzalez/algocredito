-- verify-mode: read-only
\set ON_ERROR_STOP on

DO $$
DECLARE
  missing_columns text[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 123) THEN
    RAISE EXCEPTION 'FALLO 123: migración no registrada';
  END IF;

  SELECT array_agg(required.column_name)
    INTO missing_columns
    FROM (VALUES
      ('password_min_length'),
      ('password_require_lowercase'),
      ('password_require_uppercase'),
      ('password_require_number'),
      ('password_require_special')
    ) AS required(column_name)
   WHERE NOT EXISTS (
     SELECT 1 FROM information_schema.columns actual
      WHERE actual.table_schema = 'public'
        AND actual.table_name = 'organizations'
        AND actual.column_name = required.column_name
   );
  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 123: faltan columnas %', missing_columns;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'organizations'::regclass
       AND conname = 'organizations_password_min_length_123'
  ) THEN
    RAISE EXCEPTION 'FALLO 123: falta constraint de longitud';
  END IF;

  IF EXISTS (
    SELECT 1 FROM organizations
     WHERE password_min_length NOT BETWEEN 8 AND 72
        OR max_session_duration_minutes NOT BETWEEN 15 AND 1440
  ) THEN
    RAISE EXCEPTION 'FALLO 123: política de empresa inválida';
  END IF;
END $$;

SELECT 'VERIFY 123 OK' AS resultado;
