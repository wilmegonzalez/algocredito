-- AlgoCredito 103: verificación de tarjeta con reversa, y la tarjeta atada al plan.
--
-- TRES REGLAS QUE ANTES NO ESTABAN
--
-- 1. Registrar una tarjeta hace un cobro de verificación que se anula acto
--    seguido. Hay que poder demostrar que se anuló: sin rastro, un cobro que
--    la reversa no alcanzó se convierte en dinero del cliente que nadie sabe
--    que hay que devolver.
--
-- 2. La tarjeta no se puede quitar mientras el plan siga vivo. Quitarla sería
--    dejar una suscripción que se renueva contra nada, y el cliente se entera
--    al perder el acceso.
--
-- 3. Cancelar el plan no corta el servicio: se termina el período ya pagado.
--    Lo que hace es abrir la puerta para quitar la tarjeta.
\set ON_ERROR_STOP on

BEGIN;

/*
 * El cobro de verificación y su reversa.
 *
 * Van en la sesión de registro y no en una tabla aparte porque son un solo
 * hecho: se cobró para comprobar que la tarjeta responde, y se devolvió. Fuera
 * de la sesión habría que relacionarlos otra vez.
 */
ALTER TABLE billing_card_registrations
  ADD COLUMN IF NOT EXISTS verification_charge_id varchar(220),
  ADD COLUMN IF NOT EXISTS verification_reversed_at timestamptz,
  ADD COLUMN IF NOT EXISTS verification_reversal_failure varchar(120);

COMMENT ON COLUMN billing_card_registrations.verification_charge_id IS
  'Identificador del cobro de verificación en la pasarela. Es lo que permite '
  'anularlo, y lo que permite encontrarlo si la anulación falló.';
COMMENT ON COLUMN billing_card_registrations.verification_reversed_at IS
  'Cuándo se devolvió el cobro de verificación. Nulo con un cobro hecho '
  'significa dinero del cliente todavía retenido.';

/*
 * Una reversa fallida no se puede confundir con una reversa pendiente.
 *
 * Si hubo cobro y no hubo reversa, o consta el motivo del fallo o es que
 * todavía no se ha intentado. Lo que no puede pasar es que un fallo quede sin
 * anotar: esa fila es la única pista de que hay diez pesos de alguien
 * retenidos en el banco.
 */
ALTER TABLE billing_card_registrations
  DROP CONSTRAINT IF EXISTS billing_card_registrations_reversal_103;
ALTER TABLE billing_card_registrations
  ADD CONSTRAINT billing_card_registrations_reversal_103 CHECK (
    verification_reversed_at IS NULL
    OR (verification_charge_id IS NOT NULL
        AND verification_reversal_failure IS NULL)
  );

CREATE INDEX IF NOT EXISTS billing_card_registrations_sin_reversar_103
  ON billing_card_registrations (tenant_id, created_at DESC)
  WHERE verification_charge_id IS NOT NULL
    AND verification_reversed_at IS NULL;

-- ---------------------------------------------------------------------------
-- Cancelar sin perder los días pagados
-- ---------------------------------------------------------------------------

ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid REFERENCES users(id) ON DELETE RESTRICT;

COMMENT ON COLUMN subscriptions.cancel_at_period_end IS
  'La empresa pidió no renovar. El servicio sigue funcionando hasta que '
  'termine el período ya pagado: se canceló la renovación, no el acceso.';
COMMENT ON COLUMN subscriptions.cancelled_at IS
  'Cuándo se pidió no renovar. Se conserva aunque después se reactive, para '
  'poder distinguir a quien nunca dudó de quien se lo pensó.';

ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_cancelled_103;
ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_cancelled_103 CHECK (
    (cancel_at_period_end = false)
    OR (cancel_at_period_end = true AND cancelled_at IS NOT NULL)
  );

INSERT INTO schema_migrations (version, name)
VALUES (103, 'card_verification_reversal_and_plan_lock')
ON CONFLICT (version) DO NOTHING;

COMMIT;
