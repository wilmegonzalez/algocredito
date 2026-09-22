-- AlgoCredito 099: cuántas sucursales admite cada plan.
--
-- Hasta ahora el techo de sucursales solo existía durante el período de
-- prueba (`subscriptions.trial_branch_limit`). Cualquier plan de pago abría
-- sucursales sin límite, así que Emprendedor y Empresarial se parecían más de
-- lo que anuncia la tarjeta de precios.
--
-- Emprendedor: una. Profesional: tres. Empresarial: sin límite, como el resto
-- de sus cupos.
\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE plans
  ADD COLUMN IF NOT EXISTS max_branches integer;

COMMENT ON COLUMN plans.max_branches IS
  'Sucursales activas que admite el plan. NULL es sin límite. Cuenta las no '
  'archivadas: archivar una libera su cupo.';

-- La restricción de cupos de la 097 no conocía esta columna. Se rehace entera
-- en vez de añadir una segunda: dos restricciones que dicen «los cupos son
-- positivos» obligan a leer las dos para saber qué se comprueba.
ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_quotas_positive_097;
ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_quotas_positive_099;
ALTER TABLE plans
  ADD CONSTRAINT plans_quotas_positive_099 CHECK (
    (max_users IS NULL OR max_users > 0)
    AND (max_active_loans IS NULL OR max_active_loans > 0)
    AND (max_clients IS NULL OR max_clients > 0)
    AND (max_loan_products IS NULL OR max_loan_products > 0)
    AND (max_branches IS NULL OR max_branches > 0)
  );

UPDATE plans SET max_branches = 1 WHERE code = 'STARTER';
UPDATE plans SET max_branches = 3 WHERE code = 'PRO';
UPDATE plans SET max_branches = NULL WHERE code = 'BUSINESS';

UPDATE plans
SET features = jsonb_build_array(
  '7 días de prueba incluidos',
  '100 préstamos activos y 100 clientes',
  '2 usuarios, 1 sucursal y 3 productos de préstamo',
  'Clientes, préstamos, pagos y recibos',
  'Reportes y análisis de cartera'
)
WHERE code = 'STARTER';

UPDATE plans
SET features = jsonb_build_array(
  'Todo lo del plan Emprendedor',
  '500 préstamos activos y 500 clientes',
  '3 usuarios, 3 sucursales y 10 productos de préstamo',
  'Mora, cobranza, condonaciones y metas de cobro',
  'Gestión de cartera, caja, contabilidad, empleados y nómina'
)
WHERE code = 'PRO';

UPDATE plans
SET features = jsonb_build_array(
  'Todo lo del plan Profesional',
  'Usuarios, préstamos y clientes ilimitados',
  'Sucursales y productos de préstamo ilimitados',
  'API e integraciones',
  'Soporte dedicado'
)
WHERE code = 'BUSINESS';

/*
 * Un plan fuera de este catálogo conserva lo que tuviera: sin límite. Ponerle
 * un techo a quien ya paga y ya abrió sucursales no es una migración, es una
 * decisión comercial que tiene que tomar una persona caso por caso.
 */

INSERT INTO schema_migrations (version, name)
VALUES (99, 'plan_branch_limit')
ON CONFLICT (version) DO NOTHING;

COMMIT;
