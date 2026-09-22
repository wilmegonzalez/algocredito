-- verify-mode: read-only
\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 133) THEN
    RAISE EXCEPTION 'FALLO 133: migración no registrada';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'organizations'
       AND column_name = 'identity_declared_at'
  ) THEN
    RAISE EXCEPTION 'FALLO 133: falta identity_declared_at';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'organizations'::regclass
       AND conname = 'organizations_identity_declared_coherent_133'
  ) THEN
    RAISE EXCEPTION 'FALLO 133: falta la invariante tipo↔documento';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'organizations'
       AND indexname = 'organizations_declared_identity_unique_133'
  ) THEN
    RAISE EXCEPTION 'FALLO 133: falta la unicidad de identidad declarada';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'organizations'::regclass
       AND tgname = 'organizations_identity_lock_133'
  ) THEN
    RAISE EXCEPTION 'FALLO 133: falta el bloqueo de identidad provisionada';
  END IF;

  -- Toda identidad declarada cumple la regla; las no declaradas no se tocan.
  IF EXISTS (
    SELECT 1 FROM organizations
     WHERE identity_declared_at IS NOT NULL
       AND NOT (
         (entity_type = 'PERSON' AND tax_id_type = 'CEDULA')
         OR (entity_type = 'COMPANY' AND tax_id_type = 'RNC')
       )
  ) THEN
    RAISE EXCEPTION 'FALLO 133: identidad declarada incoherente';
  END IF;
END $$;

SELECT 'VERIFY 133 OK' AS resultado;
