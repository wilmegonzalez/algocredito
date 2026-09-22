-- PrestaFlow 093: límites del período de prueba.
--
-- La prueba pasa a ser una muestra acotada del producto, no el producto
-- entero durante dos semanas: siete días, un solo usuario en uso (el
-- propietario), veinte préstamos, veinte clientes, una sucursal, y sin
-- contabilidad, nómina, empleados ni mora y cobranza.
--
-- Los límites viven en la suscripción, no en el código, por la misma razón
-- que `trial_loan_limit` ya vivía aquí: la plataforma interna puede ampliar
-- una prueba concreta sin desplegar una versión nueva.
--
-- Sobre los datos existentes:
--   * No se borra ni se desactiva nada. Una empresa que ya creó más de
--     veinte clientes o más de un usuario los conserva; lo único que deja
--     de poder hacer mientras esté en prueba es crear más.
--   * `trial_ends_at` de las pruebas en curso NO se toca. Recortar hoy la
--     prueba de alguien que empezó ayer con catorce días la dejaría sin
--     acceso de escritura de un día para otro. Los siete días aplican a las
--     pruebas que empiecen desde esta versión.
\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS trial_client_limit integer NOT NULL DEFAULT 20,
  ADD COLUMN IF NOT EXISTS trial_branch_limit integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS trial_user_limit integer NOT NULL DEFAULT 1;

ALTER TABLE subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_trial_client_limit_valid;
ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_trial_client_limit_valid
  CHECK (trial_client_limit >= 1 AND trial_client_limit <= 100000);

ALTER TABLE subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_trial_branch_limit_valid;
ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_trial_branch_limit_valid
  CHECK (trial_branch_limit >= 1 AND trial_branch_limit <= 1000);

ALTER TABLE subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_trial_user_limit_valid;
ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_trial_user_limit_valid
  CHECK (trial_user_limit >= 1 AND trial_user_limit <= 1000);

-- El valor por defecto pasa de 100 a 20 para toda prueba futura.
ALTER TABLE subscriptions
  ALTER COLUMN trial_loan_limit SET DEFAULT 20;

/*
 * Las pruebas en curso adoptan el límite nuevo de préstamos. Es un cambio de
 * política, no de contabilidad: no altera préstamos, pagos ni balances, y
 * quien ya superó veinte conserva todo lo creado.
 */
UPDATE subscriptions
SET trial_loan_limit = 20
WHERE status = 'TRIALING'
  AND trial_loan_limit > 20;

COMMENT ON COLUMN subscriptions.trial_loan_limit IS
  'Préstamos totales que la empresa puede crear durante la prueba.';
COMMENT ON COLUMN subscriptions.trial_client_limit IS
  'Clientes que la empresa puede registrar durante la prueba.';
COMMENT ON COLUMN subscriptions.trial_branch_limit IS
  'Sucursales que la empresa puede tener activas durante la prueba.';
COMMENT ON COLUMN subscriptions.trial_user_limit IS
  'Personas que pueden iniciar sesión a la vez durante la prueba. Con 1, '
  'solo el propietario entra; los demás miembros se conservan y vuelven a '
  'entrar en cuanto se contrata un plan.';

INSERT INTO schema_migrations (version, name)
VALUES (93, 'trial_plan_limits')
ON CONFLICT (version) DO NOTHING;

COMMIT;
