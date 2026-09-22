-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  cuantas integer;
BEGIN
  SELECT count(*) INTO cuantas
  FROM pg_constraint
  WHERE conrelid = 'clients'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%approval_status%'
    AND pg_get_constraintdef(oid) LIKE '%ACTIVE%';

  IF cuantas <> 1 THEN
    RAISE EXCEPTION
      'FALLO 098: la regla «activo exige aprobado» aparece % veces, debe ser 1',
      cuantas;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'clients'::regclass
      AND conname = 'clients_active_requires_approval'
  ) THEN
    RAISE EXCEPTION 'FALLO 098: falta clients_active_requires_approval';
  END IF;

  /*
   * Y sigue diciendo lo mismo. Comprobarlo insertando una fila prohibida sería
   * más directo, pero una verificación que escribe deja de poder correrse
   * contra producción, que es justo cuando más falta hace. Se lee la
   * definición, que es la que aplica PostgreSQL.
   */
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'clients'::regclass
      AND conname = 'clients_active_requires_approval'
      AND pg_get_constraintdef(oid) LIKE '%approval_status%APPROVED%'
      AND pg_get_constraintdef(oid) LIKE '%status%ACTIVE%'
  ) THEN
    RAISE EXCEPTION
      'FALLO 098: la restricción ya no comprueba «activo exige aprobado»';
  END IF;

  IF NOT (
    SELECT convalidated FROM pg_constraint
    WHERE conrelid = 'clients'::regclass
      AND conname = 'clients_active_requires_approval'
  ) THEN
    RAISE EXCEPTION 'FALLO 098: la restricción quedó sin validar (NOT VALID)';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 98) THEN
    RAISE EXCEPTION 'FALLO 098: la migración no quedó registrada';
  END IF;
END $$;
SELECT 'OK: una sola restricción de aprobación en clients' AS resultado;
