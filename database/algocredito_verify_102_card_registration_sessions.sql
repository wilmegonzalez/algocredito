-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  columna text;
BEGIN
  IF EXISTS (SELECT 1 FROM schema_migrations WHERE version = 109) THEN
    IF to_regclass('public.billing_card_registrations') IS NOT NULL THEN
      RAISE EXCEPTION 'FALLO 102/109: quedó la tabla de registro de tarjetas';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 102) THEN
      RAISE EXCEPTION 'FALLO 102: falta historial de la migración original';
    END IF;
    RAISE NOTICE 'OK 102/109: historia conservada y registro local retirado';
    RETURN;
  END IF;
  -- Lo mismo que la 101: aquí tampoco puede haber sitio para una tarjeta.
  FOR columna IN
    SELECT c.column_name
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = 'billing_card_registrations'
      AND (
        c.column_name ~* (
          '(^|_)(pan|cvv|cvc|card_number|cardnumber|security_code|'
          || 'cardholder|holder_name|token)($|_)'
        )
        OR c.column_name ~* 'full_card'
      )
  LOOP
    RAISE EXCEPTION
      'FALLO 102: billing_card_registrations.% guarda algo que no debe', columna;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE relname = 'billing_card_registrations'
      AND relrowsecurity AND relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'FALLO 102: la tabla no tiene RLS forzada';
  END IF;

  /*
   * El número de orden es único en toda la instalación. El retorno de la
   * pasarela llega sin sesión y sin empresa: si el número se repitiera entre
   * dos empresas, el token acabaría en la equivocada.
   */
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE indexname = 'billing_card_registrations_order_102'
  ) THEN
    RAISE EXCEPTION 'FALLO 102: el número de orden no es único';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE indexname = 'billing_card_registrations_one_open_102'
  ) THEN
    RAISE EXCEPTION 'FALLO 102: falta el límite de una sesión viva por empresa';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'billing_card_registrations'::regclass
      AND conname = 'billing_card_registrations_outcome_102'
  ) THEN
    RAISE EXCEPTION 'FALLO 102: una sesión puede quedar sin desenlace coherente';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 102) THEN
    RAISE EXCEPTION 'FALLO 102: la migración no quedó registrada';
  END IF;
END $$;
SELECT 'OK: sesiones de registro de tarjeta' AS resultado;
