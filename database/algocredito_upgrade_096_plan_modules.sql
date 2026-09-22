-- AlgoCredito 096: qué módulos incluye cada plan.
--
-- Hasta ahora los módulos se cerraban solo durante el período de prueba: en
-- cuanto había un plan de pago, cualquiera abría todo. No existía diferencia
-- entre Inicial, Profesional y Empresa más allá de los cupos, así que la
-- pantalla prometía «Contabilidad, nómina y empleados» y nadie lo aplicaba.
--
-- El catálogo vive en la tabla, no en el código: cambiar qué incluye un plan
-- es una decisión comercial y no debería necesitar un despliegue.
\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE plans
  ADD COLUMN IF NOT EXISTS included_modules text[] NOT NULL DEFAULT '{}'::text[];

COMMENT ON COLUMN plans.included_modules IS
  'Módulos opcionales que habilita el plan: accounting, payroll, employees, '
  'collections. Vacío significa solo el núcleo: clientes, préstamos, pagos y '
  'recibos.';

ALTER TABLE plans
  DROP CONSTRAINT IF EXISTS plans_included_modules_valid_096;
ALTER TABLE plans
  ADD CONSTRAINT plans_included_modules_valid_096
  CHECK (included_modules <@ ARRAY[
    'accounting', 'payroll', 'employees', 'collections'
  ]::text[]);

-- El plan gratuito es la prueba: solo el núcleo.
UPDATE plans SET included_modules = '{}'::text[] WHERE code = 'STARTER';

UPDATE plans
SET included_modules =
  ARRAY['accounting', 'payroll', 'employees', 'collections']::text[]
WHERE code IN ('PRO', 'BUSINESS');

/*
 * Un plan de pago fuera de este catálogo conserva todo. Quitarle módulos a
 * quien ya paga no es una migración: es una decisión comercial que tiene que
 * tomar alguien.
 */
UPDATE plans
SET included_modules =
  ARRAY['accounting', 'payroll', 'employees', 'collections']::text[]
WHERE price_monthly > 0
  AND code NOT IN ('STARTER', 'PRO', 'BUSINESS')
  AND included_modules = '{}'::text[];

INSERT INTO schema_migrations (version, name)
VALUES (96, 'plan_included_modules')
ON CONFLICT (version) DO NOTHING;

COMMIT;
