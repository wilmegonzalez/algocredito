-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  tabla text;
  columna text;
BEGIN
  IF EXISTS (SELECT 1 FROM schema_migrations WHERE version = 109) THEN
    IF to_regclass('public.billing_payment_methods') IS NOT NULL
       OR to_regclass('public.billing_invoices') IS NOT NULL
       OR to_regclass('public.billing_charge_attempts') IS NOT NULL THEN
      RAISE EXCEPTION 'FALLO 101/109: quedaron tablas del motor web retirado';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 101) THEN
      RAISE EXCEPTION 'FALLO 101: falta historial de la migración original';
    END IF;
    RAISE NOTICE 'OK 101/109: historia conservada y estructuras retiradas explícitamente';
    RETURN;
  END IF;
  /*
   * Lo primero y lo más importante: que no haya dónde guardar una tarjeta.
   *
   * Esta comprobación no mira si el código escribe un PAN, mira si existe
   * sitio donde escribirlo. Es la única forma de que la garantía sobreviva a
   * quien añada una columna dentro de dos años sin leer esta migración.
   */
  FOR columna IN
    SELECT c.table_name || '.' || c.column_name
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name LIKE 'billing_%'
      AND (
        -- El paréntesis no es adorno: `||` y `~*` tienen la misma precedencia
        -- y sin él PostgreSQL concatena el resultado booleano con el texto
        -- siguiente en vez de comparar contra el patrón completo.
        c.column_name ~* (
          '(^|_)(pan|cvv|cvc|cvv2|card_number|cardnumber|'
          || 'security_code|pin|track1|track2|magstripe|'
          || 'cardholder|holder_name)($|_)'
        )
        OR c.column_name ~* 'full_card'
      )
  LOOP
    RAISE EXCEPTION
      'FALLO 101: % puede almacenar datos sensibles de tarjeta', columna;
  END LOOP;

  FOREACH tabla IN ARRAY ARRAY[
    'billing_payment_methods', 'billing_invoices', 'billing_charge_attempts'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class
      WHERE relname = tabla AND relrowsecurity AND relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'FALLO 101: % no tiene RLS forzada', tabla;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE tablename = tabla AND policyname = 'tenant_isolation'
    ) THEN
      RAISE EXCEPTION 'FALLO 101: % no aísla por empresa', tabla;
    END IF;
  END LOOP;

  -- El token del proveedor solo existe cifrado: si apareciera una columna en
  -- claro, el cifrado sería decorativo.
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'billing_payment_methods'
      AND column_name IN (
        'provider_payment_method_id', 'provider_payment_method_token'
      )
  ) THEN
    RAISE EXCEPTION 'FALLO 101: el token del proveedor quedó en claro';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'billing_payment_methods'
      AND column_name = 'provider_payment_method_ciphertext'
  ) THEN
    RAISE EXCEPTION 'FALLO 101: falta el token cifrado del proveedor';
  END IF;

  -- Una sola tarjeta predeterminada por empresa, garantizado por el índice y
  -- no por el orden en que lleguen dos peticiones.
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE indexname = 'billing_payment_methods_one_default_101'
  ) THEN
    RAISE EXCEPTION 'FALLO 101: falta la unicidad de tarjeta predeterminada';
  END IF;

  -- Una factura por período: es la barrera contra la deuda duplicada.
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE indexname = 'billing_invoices_one_per_period_101'
  ) THEN
    RAISE EXCEPTION 'FALLO 101: falta la unicidad de factura por período';
  END IF;

  -- Y las tres del cobro doble.
  FOR columna IN
    SELECT nombre FROM unnest(ARRAY[
      'billing_charge_attempts_idempotency_101',
      'billing_charge_attempts_provider_charge_101',
      'billing_charge_attempts_live_101'
    ]) AS candidato(nombre)
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_indexes WHERE indexname = candidato.nombre
    )
  LOOP
    RAISE EXCEPTION 'FALLO 101: falta el índice %', columna;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'subscriptions' AND column_name = 'renewal_anchor_day'
  ) THEN
    RAISE EXCEPTION 'FALLO 101: falta el ancla de renovación';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 101) THEN
    RAISE EXCEPTION 'FALLO 101: la migración no quedó registrada';
  END IF;
END $$;
SELECT 'OK: cobro con tarjeta tokenizada, sin datos sensibles' AS resultado;
