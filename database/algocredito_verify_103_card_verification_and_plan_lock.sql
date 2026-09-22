-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM schema_migrations WHERE version = 109) THEN
    IF to_regclass('public.billing_card_registrations') IS NOT NULL THEN
      RAISE EXCEPTION 'FALLO 103/109: quedó la verificación local de tarjetas';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 103) THEN
      RAISE EXCEPTION 'FALLO 103: falta historial de la migración original';
    END IF;
    RAISE NOTICE 'OK 103/109: historia conservada y verificación local retirada';
    RETURN;
  END IF;
  /*
   * Lo que más importa: que no quede dinero retenido sin rastro.
   *
   * Una fila con cobro de verificación y sin reversa es dinero de un cliente
   * todavía en el banco. Puede ser legítimo —acaba de pasar— pero tiene que
   * poder encontrarse, y para eso hace falta el índice.
   */
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE indexname = 'billing_card_registrations_sin_reversar_103'
  ) THEN
    RAISE EXCEPTION
      'FALLO 103: no hay forma de encontrar las verificaciones sin devolver';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'billing_card_registrations'::regclass
      AND conname = 'billing_card_registrations_reversal_103'
  ) THEN
    RAISE EXCEPTION 'FALLO 103: una reversa fallida puede quedar sin anotar';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'subscriptions'::regclass
      AND conname = 'subscriptions_cancelled_103'
  ) THEN
    RAISE EXCEPTION 'FALLO 103: se puede cancelar sin dejar constancia de cuándo';
  END IF;

  -- Aquí tampoco puede aparecer sitio para una tarjeta.
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'billing_card_registrations'
      AND column_name ~* '(pan|cvv|cvc|card_number|security_code)'
  ) THEN
    RAISE EXCEPTION 'FALLO 103: apareció una columna con datos de tarjeta';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 103) THEN
    RAISE EXCEPTION 'FALLO 103: la migración no quedó registrada';
  END IF;
END $$;
SELECT 'OK: verificación con reversa y cancelación con días restantes' AS resultado;
