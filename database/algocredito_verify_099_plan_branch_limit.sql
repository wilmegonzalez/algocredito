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
      ('STARTER', 1), ('PRO', 3), ('BUSINESS', NULL)
    ) AS esperado(code, sucursales)
  LOOP
    EXIT WHEN superseded;
    IF NOT EXISTS (
      SELECT 1 FROM plans
      WHERE code = fila.code AND max_branches IS NOT DISTINCT FROM fila.sucursales
    ) THEN
      RAISE EXCEPTION
        'FALLO 099: el plan % no admite las sucursales previstas', fila.code;
    END IF;
  END LOOP;

  /*
   * Empresarial no lleva ningún techo. Es la promesa de su tarjeta, y basta
   * con que una migración futura rellene una columna «por coherencia» para
   * romperla sin que nadie se entere.
   */
  IF NOT superseded AND EXISTS (
    SELECT 1 FROM plans
    WHERE code = 'BUSINESS'
      AND (max_users IS NOT NULL OR max_active_loans IS NOT NULL
           OR max_clients IS NOT NULL OR max_loan_products IS NOT NULL
           OR max_branches IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'FALLO 099: el plan Empresarial tiene algún cupo puesto';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'plans'::regclass AND conname = 'plans_quotas_positive_099'
  ) THEN
    RAISE EXCEPTION 'FALLO 099: falta la restricción de cupos positivos';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 99) THEN
    RAISE EXCEPTION 'FALLO 099: la migración no quedó registrada';
  END IF;
END $$;

/*
 * Y la prueba nunca puede permitir más sucursales que el plan que la contiene.
 * `subscriptions` lleva RLS forzada: sin fijar `app.tenant_id` el SELECT
 * devuelve cero filas y la comprobación pasaría en vacío.
 */
DO $$
DECLARE
  empresa uuid;
  cupo_prueba integer;
  cupo_plan integer;
BEGIN
  FOR empresa IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', empresa::text, true);
    SELECT s.trial_branch_limit, p.max_branches INTO cupo_prueba, cupo_plan
    FROM subscriptions s JOIN plans p ON p.id = s.plan_id
    WHERE s.tenant_id = empresa AND s.status = 'TRIALING';
    CONTINUE WHEN cupo_prueba IS NULL;
    IF cupo_plan IS NOT NULL AND cupo_prueba > cupo_plan THEN
      RAISE EXCEPTION
        'FALLO 099: la prueba de % permite % sucursales y su plan solo %',
        empresa, cupo_prueba, cupo_plan;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
SELECT 'OK: cupo de sucursales por plan' AS resultado;
