-- AlgoCredito 110: cuatro planes definitivos y transición segura de catálogo.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO plans (
  code,name,currency,price_monthly,price_yearly,
  max_users,max_active_loans,max_clients,max_branches,max_loan_products,
  included_modules,is_active,is_listed,features
) VALUES
  ('ESSENTIAL','Esencial','USD',12.00,120.00,2,500,500,1,3,
   '{}'::text[],true,true,jsonb_build_array(
     '500 préstamos activos y 500 clientes','2 usuarios y 1 sucursal',
     '3 productos de préstamo','Clientes, préstamos, pagos, recibos y reportes'
   )),
  ('PROFESSIONAL','Profesional','USD',24.00,240.00,8,5000,5000,5,15,
   ARRAY['collections','portfolio','cash']::text[],true,true,jsonb_build_array(
     '5,000 préstamos activos y 5,000 clientes','8 usuarios y 5 sucursales',
     '15 productos de préstamo','Mora, cobranza, cartera, caja y conciliación'
   )),
  ('ADVANCED','Avanzado','USD',39.00,390.00,20,15000,15000,12,40,
   ARRAY['collections','portfolio','cash','accounting','employees','payroll']::text[],
   true,true,jsonb_build_array(
     '15,000 préstamos activos y 15,000 clientes','20 usuarios y 12 sucursales',
     '40 productos de préstamo','Contabilidad, empleados y nómina'
   )),
  ('ENTERPRISE','Empresarial','USD',69.00,690.00,NULL,NULL,NULL,NULL,NULL,
   ARRAY['collections','portfolio','cash','accounting','employees','payroll']::text[],
   true,true,jsonb_build_array(
     'Usuarios, clientes y préstamos activos ilimitados',
     'Sucursales y productos de préstamo ilimitados',
     'Todos los módulos comerciales disponibles'
   ))
ON CONFLICT(code) DO UPDATE SET
  name=EXCLUDED.name,currency=EXCLUDED.currency,
  price_monthly=EXCLUDED.price_monthly,price_yearly=EXCLUDED.price_yearly,
  max_users=EXCLUDED.max_users,max_active_loans=EXCLUDED.max_active_loans,
  max_clients=EXCLUDED.max_clients,max_branches=EXCLUDED.max_branches,
  max_loan_products=EXCLUDED.max_loan_products,
  included_modules=EXCLUDED.included_modules,is_active=true,is_listed=true,
  features=EXCLUDED.features;

UPDATE plans SET is_active=false,is_listed=false
 WHERE code IN ('STARTER','PRO','BUSINESS');

-- Trial sigue siendo producto técnico separado, no oferta comercial.
UPDATE plans SET
  name='Prueba gratuita',currency='USD',price_monthly=0,price_yearly=NULL,
  max_users=1,max_active_loans=5,max_clients=5,max_branches=1,max_loan_products=3,
  included_modules='{}'::text[],is_active=true,is_listed=false,
  features=jsonb_build_array(
    '7 días para probar funciones principales',
    '1 usuario, 5 préstamos activos y 5 clientes',
    'Una sucursal y 3 productos de préstamo',
    'Clientes, préstamos, pagos, recibos y reportes'
  )
 WHERE code='TRIAL';

ALTER TABLE algoback_plan_catalog
  DROP CONSTRAINT IF EXISTS algoback_plan_catalog_code_107,
  DROP CONSTRAINT IF EXISTS algoback_plan_catalog_code_110;
ALTER TABLE algoback_plan_catalog ADD CONSTRAINT algoback_plan_catalog_code_110 CHECK (
  external_plan_code IN ('emprendedor','esencial','profesional','avanzado','empresarial')
);

ALTER TABLE algoback_plan_mappings
  DROP CONSTRAINT IF EXISTS algoback_plan_mappings_code_107,
  DROP CONSTRAINT IF EXISTS algoback_plan_mappings_code_110;
ALTER TABLE algoback_plan_mappings ADD CONSTRAINT algoback_plan_mappings_code_110 CHECK (
  external_plan_code IN ('emprendedor','esencial','profesional','avanzado','empresarial')
);

ALTER TABLE subscription_entitlement_snapshots
  DROP CONSTRAINT IF EXISTS subscription_entitlement_snapshots_plan_code_107,
  DROP CONSTRAINT IF EXISTS subscription_entitlement_snapshots_plan_code_110;
ALTER TABLE subscription_entitlement_snapshots
  ADD CONSTRAINT subscription_entitlement_snapshots_plan_code_110 CHECK (
    external_plan_code IN ('emprendedor','esencial','profesional','avanzado','empresarial')
  );

ALTER TABLE algoback_subscription_links
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_plan_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_pending_108,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_plan_110,
  DROP CONSTRAINT IF EXISTS algoback_subscription_links_pending_110;
ALTER TABLE algoback_subscription_links
  ADD CONSTRAINT algoback_subscription_links_plan_110 CHECK (
    requested_plan IS NULL OR requested_plan IN (
      'emprendedor','esencial','profesional','avanzado','empresarial'
    )
  ),
  ADD CONSTRAINT algoback_subscription_links_pending_110 CHECK (
    (pending_plan IS NULL AND pending_cycle IS NULL AND pending_apply IS NULL)
    OR (pending_plan IN ('emprendedor','esencial','profesional','avanzado','empresarial')
        AND pending_cycle IN ('mensual','anual')
        AND pending_apply IN ('inmediato','proximo_ciclo'))
  );

-- Historia permanece; solo mappings runtime anteriores dejan de ser activos.
UPDATE algoback_plan_mappings
   SET status='REVOKED',revoked_at=CURRENT_TIMESTAMP
 WHERE status='ACTIVE'
   AND external_plan_code IN ('emprendedor','profesional','empresarial');

INSERT INTO algoback_plan_mappings(
  local_plan_id,external_plan_code,status,mapping_reason
)
SELECT plan.id,mapping.external_code,'ACTIVE',
       'Mapping contractual definitivo de planes AlgoBack, schema 110.'
  FROM plans plan
  JOIN (VALUES
    ('ESSENTIAL','esencial'),
    ('PROFESSIONAL','profesional'),
    ('ADVANCED','avanzado'),
    ('ENTERPRISE','empresarial')
  ) mapping(local_code,external_code) ON mapping.local_code=plan.code
ON CONFLICT DO NOTHING;

-- Caché histórica retirada queda inactiva; próxima sincronización la conserva
-- como historia pero solo reactiva códigos presentes en #17.
UPDATE algoback_plan_catalog SET is_active=false
 WHERE external_plan_code='emprendedor';

INSERT INTO schema_migrations(version,name)
VALUES(110,'definitive_plans') ON CONFLICT(version) DO NOTHING;
COMMIT;
