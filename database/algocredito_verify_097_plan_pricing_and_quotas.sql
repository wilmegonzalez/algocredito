-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  fila record;
  superseded boolean;
BEGIN
  /*
   * El catálogo que esta verificación describe dejó de ser el vigente con la
   * 110 (planes definitivos) y la 112 (retiro de los históricos): STARTER, PRO
   * y BUSINESS quedaron deslistados y sus cifras ya no son un contrato. Desde
   * esa versión, los planes los verifican la 110 y la 112; aquí solo quedan
   * las comprobaciones de estructura, que siguen valiendo.
   */
  superseded := EXISTS (SELECT 1 FROM schema_migrations WHERE version >= 110);
  FOR fila IN
    SELECT * FROM (VALUES
      ('STARTER',  'Emprendedor', 12.00, 120.00,   2,  100,  100,    3, false),
      ('PRO',      'Profesional', 20.00, 180.00,   3,  500,  500,   10, true),
      ('BUSINESS', 'Empresarial', 35.00, 300.00, NULL, NULL, NULL, NULL, true)
    ) AS esperado(code, name, mensual, anual, usuarios, prestamos,
                  clientes, productos, con_modulos)
  LOOP
    EXIT WHEN superseded;
    IF NOT EXISTS (
      SELECT 1 FROM plans p
      WHERE p.code = fila.code
        AND p.name = fila.name
        AND p.currency = 'USD'
        AND p.price_monthly = fila.mensual
        AND p.price_yearly = fila.anual
        AND p.max_users IS NOT DISTINCT FROM fila.usuarios
        AND p.max_active_loans IS NOT DISTINCT FROM fila.prestamos
        AND p.max_clients IS NOT DISTINCT FROM fila.clientes
        AND p.max_loan_products IS NOT DISTINCT FROM fila.productos
    ) THEN
      RAISE EXCEPTION 'FALLO 097: el plan % no tiene el precio o los cupos previstos', fila.code;
    END IF;

    IF fila.con_modulos AND NOT (
      SELECT included_modules @> ARRAY[
        'accounting', 'payroll', 'employees', 'collections', 'portfolio', 'cash'
      ]::text[] FROM plans WHERE code = fila.code
    ) THEN
      RAISE EXCEPTION 'FALLO 097: el plan % no incluye los seis módulos', fila.code;
    END IF;

    IF NOT fila.con_modulos AND (
      SELECT included_modules FROM plans WHERE code = fila.code
    ) <> '{}'::text[] THEN
      RAISE EXCEPTION 'FALLO 097: el plan % no debería incluir módulos de pago', fila.code;
    END IF;
  END LOOP;

  -- El ahorro anual que anuncia la pantalla sale de restar; si el anual fuera
  -- más caro, la resta daría negativo y el texto mentiría.
  IF EXISTS (
    SELECT 1 FROM plans
    WHERE price_yearly IS NOT NULL AND price_yearly > price_monthly * 12
  ) THEN
    RAISE EXCEPTION 'FALLO 097: hay un plan cuyo pago anual sale más caro que el mensual';
  END IF;

  IF EXISTS (
    SELECT 1 FROM plans
    WHERE NOT (included_modules <@ ARRAY[
      'accounting', 'payroll', 'employees', 'collections', 'portfolio', 'cash'
    ]::text[])
  ) THEN
    RAISE EXCEPTION 'FALLO 097: hay un plan con un módulo fuera del catálogo';
  END IF;

  -- La prueba nueva: cinco y cinco. Las que ya estaban en curso conservan el
  -- suyo si bajarlo las dejaría por encima del cupo, así que solo se exige
  -- que el valor por omisión sea el nuevo.
  IF (
    SELECT column_default FROM information_schema.columns
    WHERE table_name = 'subscriptions' AND column_name = 'trial_loan_limit'
  ) NOT LIKE '5%' THEN
    RAISE EXCEPTION 'FALLO 097: el cupo de préstamos de una prueba nueva no es 5';
  END IF;
  IF (
    SELECT column_default FROM information_schema.columns
    WHERE table_name = 'subscriptions' AND column_name = 'trial_client_limit'
  ) NOT LIKE '5%' THEN
    RAISE EXCEPTION 'FALLO 097: el cupo de clientes de una prueba nueva no es 5';
  END IF;
  IF (
    SELECT column_default FROM information_schema.columns
    WHERE table_name = 'subscriptions' AND column_name = 'trial_user_limit'
  ) NOT LIKE '1%' THEN
    RAISE EXCEPTION 'FALLO 097: la prueba debe permitir un solo usuario';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 97) THEN
    RAISE EXCEPTION 'FALLO 097: la migración no quedó registrada';
  END IF;
END $$;

/*
 * Y ahora las suscripciones, empresa por empresa.
 *
 * `subscriptions` lleva RLS forzada y el rol que verifica no tiene BYPASSRLS:
 * un SELECT sin `app.tenant_id` devuelve cero filas, y una comprobación sobre
 * cero filas pasa siempre. Un verify que no puede fallar no verifica nada, así
 * que hay que fijar el contexto para mirar de verdad.
 */
DO $$
DECLARE
  empresa uuid;
  cupo integer;
  activos integer;
BEGIN
  FOR empresa IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', empresa::text, true);

    SELECT s.trial_loan_limit INTO cupo
    FROM subscriptions s WHERE s.tenant_id = empresa AND s.status = 'TRIALING';
    CONTINUE WHEN cupo IS NULL;

    SELECT COUNT(*) INTO activos FROM loans l
    WHERE l.tenant_id = empresa AND l.status::text IN ('DISBURSED', 'ACTIVE');

    -- O bajó al cupo nuevo, o se quedó donde estaba porque bajarlo la habría
    -- dejado por encima. Cualquier otra combinación es un backfill a medias.
    IF cupo <> 5 AND activos <= 5 THEN
      RAISE EXCEPTION
        'FALLO 097: la prueba de % conserva un cupo de % con solo % préstamos activos',
        empresa, cupo, activos;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
SELECT 'OK: planes en dólares, cupos por plan y catálogo de módulos' AS resultado;
