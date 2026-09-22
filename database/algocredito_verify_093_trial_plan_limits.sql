-- verify-mode: read-only
--
-- Falla con excepción, no con un texto «FALLO»: el runner solo mira el
-- código de salida, así que un mensaje impreso pasaría por bueno.
\set ON_ERROR_STOP on

DO $$
DECLARE
  faltante text;
BEGIN
  FOR faltante IN
    SELECT columna
    FROM unnest(ARRAY[
      'trial_loan_limit', 'trial_client_limit',
      'trial_branch_limit', 'trial_user_limit'
    ]) AS columna
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'subscriptions'
        AND column_name = columna
    )
  LOOP
    RAISE EXCEPTION 'FALLO 093: falta subscriptions.%', faltante;
  END LOOP;

  /*
   * La 093 fijó el cupo en 20; la 097 lo bajó a 5 y es la dueña del número
   * exacto. Lo que la 093 estableció y sigue vigente es que el cupo existe y
   * es un tope real: sin valor por defecto, una prueba nueva nacería con NULL
   * y la comparación `usados < limite` no bloquearía nada.
   */
  IF COALESCE((
    SELECT split_part(column_default, ':', 1)::int
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'subscriptions'
      AND column_name = 'trial_loan_limit'
  ), 0) <= 0 THEN
    RAISE EXCEPTION
      'FALLO 093: trial_loan_limit no tiene un cupo por defecto positivo';
  END IF;

  FOR faltante IN
    SELECT restriccion
    FROM unnest(ARRAY[
      'subscriptions_trial_client_limit_valid',
      'subscriptions_trial_branch_limit_valid',
      'subscriptions_trial_user_limit_valid'
    ]) AS restriccion
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'subscriptions'::regclass
        AND conname = restriccion
    )
  LOOP
    RAISE EXCEPTION 'FALLO 093: falta la restricción %', faltante;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM subscriptions
    WHERE status = 'TRIALING' AND trial_loan_limit > 20
  ) THEN
    RAISE EXCEPTION
      'FALLO 093: quedan pruebas en curso con más de 20 préstamos permitidos';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 93) THEN
    RAISE EXCEPTION 'FALLO 093: la migración no quedó registrada';
  END IF;
END $$;

SELECT 'OK: límites de prueba aplicados' AS resultado;
