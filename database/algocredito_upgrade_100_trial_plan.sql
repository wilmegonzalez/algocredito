-- AlgoCredito 100: la prueba deja de disfrazarse de Emprendedor.
--
-- Hasta ahora una empresa en período de prueba apuntaba al plan STARTER, y la
-- pantalla la anunciaba como «Emprendedor · TU PRUEBA». Los dos números no
-- coincidían y no podían coincidir: la prueba admite 1 usuario y 5 préstamos,
-- Emprendedor admite 2 y 100. La misma tarjeta decía las dos cosas.
--
-- La prueba pasa a ser su propio plan, con sus propios cupos. No se vende —no
-- aparece entre los planes disponibles— pero existe en la tabla, que es donde
-- viven los cupos y los módulos de todo lo demás.
--
-- Qué pasa a los siete días no cambia: la suscripción vence, la cuenta queda
-- en solo consulta y los datos se conservan hasta que se contrate un plan.
\set ON_ERROR_STOP on

BEGIN;

/*
 * `is_active` decía dos cosas a la vez: que el plan se puede tener y que se
 * puede comprar. Para la prueba hacen falta separadas: se tiene, no se compra.
 */
ALTER TABLE plans
  ADD COLUMN IF NOT EXISTS is_listed boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN plans.is_listed IS
  'Si el plan se ofrece en la pantalla de suscripción. Un plan puede estar '
  'activo (se puede tener) sin estar listado (no se puede contratar): es el '
  'caso de la prueba gratuita.';

INSERT INTO plans (
  code, name, currency, price_monthly, price_yearly,
  max_users, max_active_loans, max_clients, max_branches, max_loan_products,
  included_modules, is_active, is_listed, features
)
VALUES (
  'TRIAL', 'Prueba gratuita', 'USD', 0, NULL,
  1, 5, 5, 1, 3,
  '{}'::text[], true, false,
  jsonb_build_array(
    '7 días para probar el sistema completo',
    '1 usuario, 5 préstamos activos y 5 clientes',
    'Una sucursal y 3 productos de préstamo',
    'Clientes, préstamos, pagos, recibos y reportes',
    'Aplicación móvil incluida'
  )
)
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  currency = EXCLUDED.currency,
  price_monthly = EXCLUDED.price_monthly,
  price_yearly = EXCLUDED.price_yearly,
  max_users = EXCLUDED.max_users,
  max_active_loans = EXCLUDED.max_active_loans,
  max_clients = EXCLUDED.max_clients,
  max_branches = EXCLUDED.max_branches,
  max_loan_products = EXCLUDED.max_loan_products,
  included_modules = EXCLUDED.included_modules,
  is_active = EXCLUDED.is_active,
  is_listed = EXCLUDED.is_listed,
  features = EXCLUDED.features;

/*
 * Las pruebas en curso se mudan al plan nuevo.
 *
 * No cambia lo que pueden hacer: sus cupos ya viven en `subscriptions` y son
 * los mismos que trae el plan. Lo que cambia es lo que dice la pantalla, que
 * hasta ahora leía «Emprendedor» de una empresa que no tenía Emprendedor.
 *
 * Va empresa por empresa porque `subscriptions` lleva RLS forzada y el rol
 * migrador no tiene BYPASSRLS: sin fijar `app.tenant_id`, el UPDATE no falla,
 * no encuentra ninguna fila y termina en silencio.
 */
DO $$
DECLARE
  empresa uuid;
  plan_prueba uuid;
BEGIN
  SELECT id INTO plan_prueba FROM plans WHERE code = 'TRIAL';
  FOR empresa IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', empresa::text, true);
    UPDATE subscriptions s
       SET plan_id = plan_prueba
     WHERE s.tenant_id = empresa
       AND s.status = 'TRIALING'
       AND s.plan_id <> plan_prueba;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

-- La aplicación móvil entra en todos los planes: no es un extra que se cobre
-- aparte, y no decirlo hacía pensar que sí.
UPDATE plans
SET features = jsonb_build_array(
  '7 días de prueba incluidos',
  '100 préstamos activos y 100 clientes',
  '2 usuarios, 1 sucursal y 3 productos de préstamo',
  'Clientes, préstamos, pagos y recibos',
  'Reportes, análisis de cartera y aplicación móvil'
)
WHERE code = 'STARTER';

UPDATE plans
SET features = jsonb_build_array(
  'Todo lo del plan Emprendedor',
  '500 préstamos activos y 500 clientes',
  '3 usuarios, 3 sucursales y 10 productos de préstamo',
  'Mora, cobranza, condonaciones y metas de cobro',
  'Caja, contabilidad, empleados, nómina y aplicación móvil'
)
WHERE code = 'PRO';

UPDATE plans
SET features = jsonb_build_array(
  'Todo lo del plan Profesional',
  'Usuarios, préstamos y clientes ilimitados',
  'Sucursales y productos de préstamo ilimitados',
  'API, integraciones y aplicación móvil',
  'Soporte dedicado'
)
WHERE code = 'BUSINESS';

INSERT INTO schema_migrations (version, name)
VALUES (100, 'trial_plan_of_its_own')
ON CONFLICT (version) DO NOTHING;

COMMIT;
