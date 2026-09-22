-- AlgoCredito 097: precios en dólares, cupos por plan y catálogo de módulos ampliado.
--
-- Tres cambios que van juntos porque describen una sola decisión comercial:
--
-- 1. El precio pasa a dólares y gana una modalidad anual. La columna guarda
--    el total del año, no el mensual equivalente: el equivalente es una
--    división y calcularlo en la pantalla evita que dos números guardados se
--    contradigan entre sí.
--
-- 2. Los cupos dejan de ser exclusivos del período de prueba. Hasta ahora el
--    plan solo limitaba usuarios y préstamos activos; clientes y productos de
--    préstamo no tenían techo en ningún plan de pago, así que la diferencia
--    entre Profesional y Empresarial era casi solo el precio.
--
-- 3. El catálogo de módulos crece de cuatro a seis. `portfolio` y `cash`
--    estaban dentro del núcleo y el plan no podía distinguirlos.
--
-- El plan gratuito desaparece como plan: la prueba es un estado de la
-- suscripción (TRIALING), no una tarifa de cero. Lo que era «Inicial» pasa a
-- ser «Emprendedor», el primer plan de pago.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- Columnas nuevas
-- ---------------------------------------------------------------------------

ALTER TABLE plans
  ADD COLUMN IF NOT EXISTS price_yearly numeric(12,2),
  ADD COLUMN IF NOT EXISTS currency char(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS max_clients integer,
  ADD COLUMN IF NOT EXISTS max_loan_products integer;

COMMENT ON COLUMN plans.price_yearly IS
  'Precio total de un año pagado por adelantado, en la moneda del plan. '
  'NULL significa que el plan no ofrece modalidad anual.';
COMMENT ON COLUMN plans.currency IS
  'Moneda del precio del plan (ISO 4217). No es la moneda de la cartera del '
  'inquilino, que vive en organizations.currency.';
COMMENT ON COLUMN plans.max_clients IS
  'Clientes registrados que admite el plan. NULL es sin límite.';
COMMENT ON COLUMN plans.max_loan_products IS
  'Productos de préstamo que admite el plan. NULL es sin límite.';
COMMENT ON COLUMN plans.max_active_loans IS
  'Préstamos ACTIVOS que admite el plan, no préstamos creados: un préstamo '
  'liquidado libera su cupo. NULL es sin límite.';

-- Ningún cupo puede ser negativo, y cero significaría un plan que no deja
-- hacer nada: eso es no tener plan, no tener un plan con cupo cero.
ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_quotas_positive_097;
ALTER TABLE plans
  ADD CONSTRAINT plans_quotas_positive_097 CHECK (
    (max_users IS NULL OR max_users > 0)
    AND (max_active_loans IS NULL OR max_active_loans > 0)
    AND (max_clients IS NULL OR max_clients > 0)
    AND (max_loan_products IS NULL OR max_loan_products > 0)
  );

-- Pagar el año no puede salir más caro que pagar doce meses sueltos: si eso
-- pasara, la pantalla ofrecería un «ahorro» negativo.
ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_yearly_not_worse_097;
ALTER TABLE plans
  ADD CONSTRAINT plans_yearly_not_worse_097 CHECK (
    price_yearly IS NULL
    OR (price_yearly > 0 AND price_yearly <= price_monthly * 12)
  );

-- ---------------------------------------------------------------------------
-- Catálogo de módulos: de cuatro a seis
-- ---------------------------------------------------------------------------

ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_included_modules_valid_096;
ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_included_modules_valid_097;
ALTER TABLE plans
  ADD CONSTRAINT plans_included_modules_valid_097
  CHECK (included_modules <@ ARRAY[
    'accounting', 'payroll', 'employees', 'collections', 'portfolio', 'cash'
  ]::text[]);

COMMENT ON COLUMN plans.included_modules IS
  'Módulos que habilita el plan: accounting, payroll, employees, collections, '
  'portfolio (gestión de cartera y traspasos) y cash (caja y conciliación). '
  'Vacío significa solo el núcleo: clientes, préstamos, pagos, recibos, '
  'reportes y análisis de cartera.';

-- ---------------------------------------------------------------------------
-- Los tres planes
-- ---------------------------------------------------------------------------

UPDATE plans SET
  name = 'Emprendedor',
  currency = 'USD',
  price_monthly = 12.00,
  price_yearly = 120.00,
  max_users = 2,
  max_active_loans = 100,
  max_clients = 100,
  max_loan_products = 3,
  included_modules = '{}'::text[],
  features = jsonb_build_array(
    '7 días de prueba incluidos',
    '100 préstamos activos y 100 clientes',
    '2 usuarios y 3 productos de préstamo',
    'Clientes, préstamos, pagos y recibos',
    'Reportes y análisis de cartera'
  )
WHERE code = 'STARTER';

UPDATE plans SET
  name = 'Profesional',
  currency = 'USD',
  price_monthly = 20.00,
  price_yearly = 180.00,
  max_users = 3,
  max_active_loans = 500,
  max_clients = 500,
  max_loan_products = 10,
  included_modules = ARRAY[
    'accounting', 'payroll', 'employees', 'collections', 'portfolio', 'cash'
  ]::text[],
  features = jsonb_build_array(
    'Todo lo del plan Emprendedor',
    '500 préstamos activos y 500 clientes',
    '3 usuarios y 10 productos de préstamo',
    'Mora, cobranza, condonaciones y metas de cobro',
    'Gestión de cartera, caja, contabilidad, empleados y nómina'
  )
WHERE code = 'PRO';

UPDATE plans SET
  name = 'Empresarial',
  currency = 'USD',
  price_monthly = 35.00,
  price_yearly = 300.00,
  max_users = NULL,
  max_active_loans = NULL,
  max_clients = NULL,
  max_loan_products = NULL,
  included_modules = ARRAY[
    'accounting', 'payroll', 'employees', 'collections', 'portfolio', 'cash'
  ]::text[],
  features = jsonb_build_array(
    'Todo lo del plan Profesional',
    'Usuarios, préstamos y clientes ilimitados',
    'Productos de préstamo ilimitados',
    'API e integraciones',
    'Soporte dedicado'
  )
WHERE code = 'BUSINESS';

/*
 * Un plan fuera de este catálogo conserva lo que tuviera. Recortarle cupos o
 * módulos a alguien que ya paga no es una migración: es una decisión que tiene
 * que tomar una persona, caso por caso.
 */
UPDATE plans
SET included_modules = ARRAY[
      'accounting', 'payroll', 'employees', 'collections', 'portfolio', 'cash'
    ]::text[]
WHERE code NOT IN ('STARTER', 'PRO', 'BUSINESS')
  AND price_monthly > 0
  AND 'collections' = ANY(included_modules);

-- ---------------------------------------------------------------------------
-- Cupos del período de prueba
-- ---------------------------------------------------------------------------

ALTER TABLE subscriptions ALTER COLUMN trial_loan_limit SET DEFAULT 5;
ALTER TABLE subscriptions ALTER COLUMN trial_client_limit SET DEFAULT 5;
ALTER TABLE subscriptions ALTER COLUMN trial_branch_limit SET DEFAULT 1;
ALTER TABLE subscriptions ALTER COLUMN trial_user_limit SET DEFAULT 1;

/*
 * Las pruebas en curso bajan al cupo nuevo solo si eso no las deja por encima.
 *
 * Recortar el cupo por debajo de lo que una empresa ya tiene la dejaría en una
 * situación que ella no provocó: sin poder crear nada y sin haber hecho nada
 * mal. Quien ya pasó de cinco conserva su número y lo agota como estaba
 * previsto; el cupo nuevo rige para las pruebas que empiecen desde ahora.
 *
 * Va empresa por empresa, y no por gusto. `subscriptions`, `loans` y `clients`
 * llevan RLS forzada, así que también se le aplica al rol migrador, que no
 * tiene BYPASSRLS. Sin `app.tenant_id` fijado, un `UPDATE subscriptions` no
 * falla: no encuentra ninguna fila y termina en silencio. Fijar el contexto
 * dentro del bucle es lo que hace que la sentencia vea algo, y de paso deja
 * cada cuenta contra su propia empresa. `set_config(..., true)` limita el
 * ajuste a esta transacción: al terminar no queda contexto colgando.
 */
DO $$
DECLARE
  empresa uuid;
BEGIN
  FOR empresa IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', empresa::text, true);

    UPDATE subscriptions s SET trial_loan_limit = 5
    WHERE s.tenant_id = empresa
      AND s.status = 'TRIALING'
      AND s.trial_loan_limit > 5
      AND (
        SELECT COUNT(*) FROM loans l
        WHERE l.tenant_id = empresa
          AND l.status::text IN ('DISBURSED', 'ACTIVE')
      ) <= 5;

    UPDATE subscriptions s SET trial_client_limit = 5
    WHERE s.tenant_id = empresa
      AND s.status = 'TRIALING'
      AND s.trial_client_limit > 5
      AND (
        SELECT COUNT(*) FROM clients c WHERE c.tenant_id = empresa
      ) <= 5;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (97, 'plan_pricing_quotas_and_modules')
ON CONFLICT (version) DO NOTHING;

COMMIT;
