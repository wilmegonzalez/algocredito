-- AlgoCredito 102: sesiones de registro de tarjeta.
--
-- Azul no tokeniza en el navegador. Su Payment Page se abre en el dominio de
-- Azul, el cliente teclea la tarjeta allí y Azul vuelve a nosotros con un token
-- de DataVault. Entre la ida y la vuelta pasa por el navegador del cliente, así
-- que hace falta una fila nuestra que diga qué se pidió, para quién y si ya se
-- consumió.
--
-- La alternativa —confiar en lo que traiga el retorno— dejaría que cualquiera
-- que descubriera la URL registrara una tarjeta a nombre de otra empresa.
--
-- No se guarda nada de la tarjeta aquí tampoco: la fila solo relaciona un
-- número de orden con una empresa y un momento.
\set ON_ERROR_STOP on

BEGIN;

CREATE TABLE IF NOT EXISTS billing_card_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  provider varchar(30) NOT NULL,
  /*
   * El número de orden que viaja a la pasarela y vuelve con el retorno. Es lo
   * único que relaciona la respuesta con esta fila, así que es único y
   * aleatorio: uno correlativo dejaría adivinar el de otra empresa.
   */
  order_number varchar(60) NOT NULL,
  /*
   * Importe de la verificación, en unidades menores. Azul no admite guardar
   * una tarjeta sin una transacción, así que se hace una retención mínima que
   * se anula acto seguido. Cero significa que el perfil del comercio sí admite
   * verificación sin importe.
   */
  verification_amount_minor bigint NOT NULL DEFAULT 0,
  currency char(3) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING',
  payment_method_id uuid,
  failure_code varchar(60),
  failure_message varchar(400),
  /*
   * Vence pronto. Una sesión abierta es una puerta abierta, y nadie tarda
   * media hora en teclear una tarjeta.
   */
  expires_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP + interval '30 minutes',
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_method_id)
    REFERENCES billing_payment_methods (tenant_id, id) ON DELETE RESTRICT
);

/*
 * El número de orden es único en toda la instalación, no por empresa.
 *
 * El retorno de la pasarela llega sin sesión iniciada y sin saber de qué
 * empresa es: el número de orden es lo único que lo identifica, así que si se
 * repitiera entre dos empresas el token acabaría en la equivocada.
 */
CREATE UNIQUE INDEX IF NOT EXISTS billing_card_registrations_order_102
  ON billing_card_registrations (order_number);

ALTER TABLE billing_card_registrations
  DROP CONSTRAINT IF EXISTS billing_card_registrations_status_102;
ALTER TABLE billing_card_registrations
  ADD CONSTRAINT billing_card_registrations_status_102 CHECK (
    status IN ('PENDING', 'COMPLETED', 'FAILED', 'EXPIRED')
  );

-- Una sesión terminada dice cuándo, y una fallida dice por qué. «Falló» sin
-- motivo obliga a mirar los registros de la pasarela para atender a alguien
-- que llama porque no puede pagar.
ALTER TABLE billing_card_registrations
  DROP CONSTRAINT IF EXISTS billing_card_registrations_outcome_102;
ALTER TABLE billing_card_registrations
  ADD CONSTRAINT billing_card_registrations_outcome_102 CHECK (
    (status = 'PENDING' AND completed_at IS NULL
      AND payment_method_id IS NULL AND failure_code IS NULL)
    OR (status = 'COMPLETED' AND completed_at IS NOT NULL
      AND payment_method_id IS NOT NULL AND failure_code IS NULL)
    OR (status = 'FAILED' AND completed_at IS NOT NULL
      AND payment_method_id IS NULL AND failure_code IS NOT NULL)
    OR (status = 'EXPIRED' AND payment_method_id IS NULL)
  );

ALTER TABLE billing_card_registrations
  DROP CONSTRAINT IF EXISTS billing_card_registrations_amount_102;
ALTER TABLE billing_card_registrations
  ADD CONSTRAINT billing_card_registrations_amount_102
  CHECK (verification_amount_minor >= 0);

/*
 * Una sola sesión viva por empresa.
 *
 * Sin esto, pulsar dos veces «agregar tarjeta» abre dos sesiones y la segunda
 * respuesta de la pasarela llega sin sesión que la espere. Con el índice
 * parcial, el segundo intento reutiliza la que ya hay.
 */
CREATE UNIQUE INDEX IF NOT EXISTS billing_card_registrations_one_open_102
  ON billing_card_registrations (tenant_id) WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS billing_card_registrations_history_102
  ON billing_card_registrations (tenant_id, created_at DESC);

ALTER TABLE billing_card_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_card_registrations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON billing_card_registrations;
CREATE POLICY tenant_isolation ON billing_card_registrations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

/*
 * Resolver la empresa a partir del número de orden.
 *
 * El retorno de la pasarela llega sin sesión: no hay empresa fijada, y con RLS
 * forzada una consulta sin `app.tenant_id` no ve ninguna fila. Hay que poder
 * traducir número de orden a empresa ANTES de poder fijar el contexto.
 *
 * Es `SECURITY DEFINER` y está reducida a lo mínimo que hace falta: recibe un
 * número de orden y devuelve un identificador de empresa, nada más. No expone
 * ninguna otra columna, no acepta comodines y no sirve para enumerar: el
 * número de orden son 18 dígitos hexadecimales aleatorios y de un solo uso, así
 * que sin conocerlo no devuelve nada.
 *
 * `search_path` va fijado en la propia función. Sin eso, quien pudiera
 * anteponer un esquema propio haría que `billing_card_registrations` apuntara a
 * una tabla suya y la función devolvería lo que él quisiera, con los privilegios
 * del dueño.
 */
CREATE OR REPLACE FUNCTION billing_tenant_for_order_102(orden varchar(60))
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT tenant_id FROM billing_card_registrations
   WHERE order_number = orden AND status = 'PENDING'
   LIMIT 1;
$$;

COMMENT ON FUNCTION billing_tenant_for_order_102(varchar) IS
  'Traduce el número de orden de un registro de tarjeta a su empresa. Única '
  'vía para atender el retorno de la pasarela, que llega sin sesión. Devuelve '
  'solo el identificador de empresa y solo para sesiones aún abiertas.';

COMMENT ON TABLE billing_card_registrations IS
  'Sesiones de registro de tarjeta contra la página alojada de la pasarela. '
  'No contiene ningún dato de la tarjeta: solo el número de orden que permite '
  'reconocer el retorno y saber a qué empresa pertenece.';

INSERT INTO schema_migrations (version, name)
VALUES (102, 'card_registration_sessions')
ON CONFLICT (version) DO NOTHING;

COMMIT;
