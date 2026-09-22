-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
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
  IF NOT EXISTS (
    SELECT 1 FROM plans
    WHERE code = 'TRIAL' AND name = 'Prueba gratuita'
      AND price_monthly = 0 AND price_yearly IS NULL
      AND max_users = 1 AND max_active_loans = 5 AND max_clients = 5
      AND max_branches = 1 AND max_loan_products = 3
      AND included_modules = '{}'::text[]
      AND is_active = true AND is_listed = false
  ) THEN
    RAISE EXCEPTION 'FALLO 100: el plan de prueba no tiene los cupos previstos';
  END IF;

  /*
   * La prueba no se vende. Si apareciera entre los planes disponibles, alguien
   * intentaría contratar algo que ya tiene y que cuesta cero.
   */
  IF EXISTS (
    SELECT 1 FROM plans WHERE is_listed = true AND price_monthly <= 0
  ) THEN
    RAISE EXCEPTION 'FALLO 100: hay un plan sin precio ofrecido como contratable';
  END IF;

  IF NOT superseded AND (NOT EXISTS (
    SELECT 1 FROM plans WHERE code = 'STARTER' AND is_listed = true
  ) OR NOT EXISTS (
    SELECT 1 FROM plans WHERE code = 'PRO' AND is_listed = true
  ) OR NOT EXISTS (
    SELECT 1 FROM plans WHERE code = 'BUSINESS' AND is_listed = true
  )) THEN
    RAISE EXCEPTION 'FALLO 100: algún plan de pago dejó de ofrecerse';
  END IF;

  -- La aplicación móvil va en los cuatro: es parte del producto, no un extra.
  -- (Las tarjetas de la 110 se redactaron de nuevo y esta frase ya no forma
  -- parte del contrato de los planes definitivos.)
  IF NOT superseded AND EXISTS (
    SELECT 1 FROM plans p
    WHERE p.is_active = true
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(p.features) AS f(texto)
        WHERE texto ILIKE '%aplicación móvil%'
      )
  ) THEN
    RAISE EXCEPTION 'FALLO 100: hay un plan activo que no menciona la aplicación móvil';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 100) THEN
    RAISE EXCEPTION 'FALLO 100: la migración no quedó registrada';
  END IF;
END $$;

/*
 * Y ninguna prueba en curso sigue apuntando a un plan de pago. `subscriptions`
 * lleva RLS forzada: sin fijar `app.tenant_id` el SELECT devuelve cero filas y
 * la comprobación pasaría en vacío.
 */
DO $$
DECLARE
  empresa uuid;
  codigo text;
BEGIN
  FOR empresa IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', empresa::text, true);
    SELECT p.code INTO codigo
      FROM subscriptions s JOIN plans p ON p.id = s.plan_id
     WHERE s.tenant_id = empresa AND s.status = 'TRIALING';
    CONTINUE WHEN codigo IS NULL;
    IF codigo <> 'TRIAL' THEN
      RAISE EXCEPTION
        'FALLO 100: la prueba de % sigue apuntando al plan %', empresa, codigo;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
SELECT 'OK: la prueba es su propio plan' AS resultado;
