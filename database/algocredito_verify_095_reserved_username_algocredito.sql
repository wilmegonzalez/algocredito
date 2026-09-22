-- verify-mode: read-only
\set ON_ERROR_STOP on

DO $$
DECLARE
  definicion text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO definicion
  FROM pg_constraint
  WHERE conrelid = 'users'::regclass AND conname = 'users_username_reserved_095';

  IF definicion IS NULL THEN
    RAISE EXCEPTION 'FALLO 095: falta users_username_reserved_095';
  END IF;

  -- Los dos nombres de la aplicación, el actual y el anterior.
  IF definicion NOT LIKE '%algocredito%' OR definicion NOT LIKE '%prestaflow%' THEN
    RAISE EXCEPTION 'FALLO 095: la restricción no reserva ambos nombres: %', definicion;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'users'::regclass AND conname = 'users_username_reserved_024'
  ) THEN
    RAISE EXCEPTION 'FALLO 095: la restricción anterior sigue presente';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 95) THEN
    RAISE EXCEPTION 'FALLO 095: la migración no quedó registrada';
  END IF;
END $$;

SELECT 'OK: nombre de aplicación reservado' AS resultado;
