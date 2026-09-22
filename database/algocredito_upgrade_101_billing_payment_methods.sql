-- AlgoCredito 101: método de pago tokenizado, facturas y cobros.
--
-- LO QUE ESTA MIGRACIÓN NO CREA, Y ES LO MÁS IMPORTANTE DE ELLA
--
-- No hay ninguna columna para el número de tarjeta, el CVV, la banda, el PIN
-- ni el nombre del titular. No están «cifradas»: no existen. Una columna que
-- no existe no se llena por error, no se filtra en un volcado, no aparece en
-- un log y no hay que acordarse de purgarla. La tarjeta la tokeniza el
-- proveedor de pagos contra su propio dominio y aquí solo entra lo que hace
-- falta para reconocerla en pantalla: marca, últimos cuatro y vencimiento.
--
-- El identificador del método en el proveedor sí se guarda cifrado. Por sí
-- solo no cobra nada —hace falta además nuestra clave de API, que vive en el
-- entorno y nunca en la base— pero es la pieza que un volcado robado usaría
-- para intentarlo, y cifrarla cuesta poco.
--
-- TRES TABLAS Y POR QUÉ SON TRES
--
-- 1. `billing_payment_methods`: con qué se cobra.
-- 2. `billing_invoices`: qué se debe. Una por período, y esa unicidad es lo
--    que impide que un reintento genere una segunda deuda por lo mismo.
-- 3. `billing_charge_attempts`: cada intento contra el proveedor, con su
--    resultado y su motivo de fallo. Separar el intento de la factura es lo
--    que permite reintentar durante la gracia sin duplicar el cobro.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- El ancla de facturación
-- ---------------------------------------------------------------------------

ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS renewal_anchor_day smallint,
  ADD COLUMN IF NOT EXISTS current_period_starts_at timestamptz;

COMMENT ON COLUMN subscriptions.renewal_anchor_day IS
  'Día del mes al que quedó anclada la suscripción en su primer pago (1-31). '
  'No se deduce de la última fecha cobrada: quien empieza un 31 se cobra el 28 '
  'en febrero y vuelve al 31 en marzo, y eso solo es posible recordando el 31.';

ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_anchor_day_101;
ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_anchor_day_101 CHECK (
    renewal_anchor_day IS NULL
    OR (renewal_anchor_day BETWEEN 1 AND 31)
  );

-- ---------------------------------------------------------------------------
-- Métodos de pago
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS billing_payment_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider varchar(30) NOT NULL,
  provider_customer_id varchar(180) NOT NULL,
  -- Cifrado con AES-256-GCM. Ver `billing-token.crypto.ts`.
  provider_payment_method_ciphertext text NOT NULL,
  -- Huella del token en claro, solo para detectar que ya está registrado sin
  -- tener que descifrar todas las filas de la empresa.
  provider_payment_method_fingerprint char(64) NOT NULL,
  brand varchar(30) NOT NULL,
  last4 char(4) NOT NULL,
  expiration_month smallint NOT NULL,
  expiration_year smallint NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  is_default boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  removed_at timestamptz,
  removed_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id)
);

ALTER TABLE billing_payment_methods
  DROP CONSTRAINT IF EXISTS billing_payment_methods_last4_101;
ALTER TABLE billing_payment_methods
  ADD CONSTRAINT billing_payment_methods_last4_101
  CHECK (last4 ~ '^[0-9]{4}$');

ALTER TABLE billing_payment_methods
  DROP CONSTRAINT IF EXISTS billing_payment_methods_expiry_101;
ALTER TABLE billing_payment_methods
  ADD CONSTRAINT billing_payment_methods_expiry_101 CHECK (
    expiration_month BETWEEN 1 AND 12
    AND expiration_year BETWEEN 2000 AND 2100
  );

ALTER TABLE billing_payment_methods
  DROP CONSTRAINT IF EXISTS billing_payment_methods_status_101;
ALTER TABLE billing_payment_methods
  ADD CONSTRAINT billing_payment_methods_status_101 CHECK (
    status IN ('ACTIVE', 'EXPIRED', 'REQUIRES_ACTION', 'REMOVED')
  );

-- Una tarjeta retirada no puede seguir siendo la predeterminada, y una
-- retirada tiene que decir cuándo y quién.
ALTER TABLE billing_payment_methods
  DROP CONSTRAINT IF EXISTS billing_payment_methods_removed_101;
ALTER TABLE billing_payment_methods
  ADD CONSTRAINT billing_payment_methods_removed_101 CHECK (
    (status = 'REMOVED' AND removed_at IS NOT NULL AND removed_by IS NOT NULL
     AND is_default = false)
    OR (status <> 'REMOVED' AND removed_at IS NULL AND removed_by IS NULL)
  );

ALTER TABLE billing_payment_methods
  DROP CONSTRAINT IF EXISTS billing_payment_methods_fingerprint_101;
ALTER TABLE billing_payment_methods
  ADD CONSTRAINT billing_payment_methods_fingerprint_101
  CHECK (provider_payment_method_fingerprint ~ '^[a-f0-9]{64}$');

-- Una sola predeterminada por empresa. Es un índice parcial y no una columna
-- en `subscriptions` para que la exclusividad la garantice PostgreSQL y no el
-- orden en que se ejecuten dos peticiones a la vez.
CREATE UNIQUE INDEX IF NOT EXISTS billing_payment_methods_one_default_101
  ON billing_payment_methods (tenant_id) WHERE is_default = true;

-- La misma tarjeta no se registra dos veces mientras siga viva.
CREATE UNIQUE INDEX IF NOT EXISTS billing_payment_methods_unique_token_101
  ON billing_payment_methods (tenant_id, provider_payment_method_fingerprint)
  WHERE status <> 'REMOVED';

CREATE INDEX IF NOT EXISTS billing_payment_methods_tenant_101
  ON billing_payment_methods (tenant_id, status, created_at DESC);

COMMENT ON TABLE billing_payment_methods IS
  'Referencias a tarjetas tokenizadas por el proveedor de pagos. No contiene '
  'PAN, CVV ni ningún dato con el que se pueda reconstruir la tarjeta.';

-- ---------------------------------------------------------------------------
-- Facturas: una por período
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS billing_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL,
  plan_id uuid NOT NULL REFERENCES plans(id),
  billing_cycle varchar(10) NOT NULL,
  -- En unidades menores y como entero. El precio de un plan no admite errores
  -- de coma flotante ni siquiera de un centavo.
  amount_minor bigint NOT NULL,
  currency char(3) NOT NULL,
  period_starts_on date NOT NULL,
  period_ends_on date NOT NULL,
  grace_ends_on date NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'OPEN',
  paid_at timestamptz,
  paid_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  payment_method_id uuid,
  settlement varchar(20),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, subscription_id)
    REFERENCES subscriptions (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, payment_method_id)
    REFERENCES billing_payment_methods (tenant_id, id) ON DELETE RESTRICT
);

/*
 * Una factura por suscripción y período. Es la barrera principal contra el
 * cobro doble: un reintento durante la gracia vuelve a encontrar esta misma
 * fila en vez de crear una deuda nueva, y dos ejecuciones simultáneas del
 * trabajo de renovación chocan aquí en vez de cobrar dos veces.
 */
CREATE UNIQUE INDEX IF NOT EXISTS billing_invoices_one_per_period_101
  ON billing_invoices (tenant_id, subscription_id, period_starts_on);

ALTER TABLE billing_invoices DROP CONSTRAINT IF EXISTS billing_invoices_status_101;
ALTER TABLE billing_invoices
  ADD CONSTRAINT billing_invoices_status_101 CHECK (
    status IN ('OPEN', 'PAID', 'VOID', 'UNCOLLECTIBLE')
  );

ALTER TABLE billing_invoices DROP CONSTRAINT IF EXISTS billing_invoices_amount_101;
ALTER TABLE billing_invoices
  ADD CONSTRAINT billing_invoices_amount_101 CHECK (amount_minor > 0);

ALTER TABLE billing_invoices DROP CONSTRAINT IF EXISTS billing_invoices_dates_101;
ALTER TABLE billing_invoices
  ADD CONSTRAINT billing_invoices_dates_101 CHECK (
    period_ends_on > period_starts_on AND grace_ends_on >= period_ends_on
  );

-- Una factura pagada tiene que decir cuándo y con qué. Sin esto, marcar PAID
-- sin cobro deja una deuda saldada que nadie puede rastrear.
ALTER TABLE billing_invoices DROP CONSTRAINT IF EXISTS billing_invoices_paid_101;
ALTER TABLE billing_invoices
  ADD CONSTRAINT billing_invoices_paid_101 CHECK (
    (status = 'PAID' AND paid_at IS NOT NULL AND settlement IS NOT NULL)
    OR (status <> 'PAID' AND paid_at IS NULL AND settlement IS NULL)
  );

ALTER TABLE billing_invoices DROP CONSTRAINT IF EXISTS billing_invoices_settlement_101;
ALTER TABLE billing_invoices
  ADD CONSTRAINT billing_invoices_settlement_101 CHECK (
    settlement IS NULL OR settlement IN ('AUTOMATIC', 'MANUAL', 'EXTERNAL')
  );

CREATE INDEX IF NOT EXISTS billing_invoices_open_101
  ON billing_invoices (tenant_id, period_ends_on) WHERE status = 'OPEN';

-- ---------------------------------------------------------------------------
-- Intentos de cobro
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS billing_charge_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL,
  payment_method_id uuid,
  attempt_number integer NOT NULL,
  idempotency_key varchar(120) NOT NULL,
  provider varchar(30) NOT NULL,
  provider_charge_id varchar(220),
  status varchar(20) NOT NULL DEFAULT 'PENDING',
  failure_code varchar(60),
  failure_message varchar(400),
  attempted_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  settled_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id)
    REFERENCES billing_invoices (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, payment_method_id)
    REFERENCES billing_payment_methods (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE billing_charge_attempts
  DROP CONSTRAINT IF EXISTS billing_charge_attempts_status_101;
ALTER TABLE billing_charge_attempts
  ADD CONSTRAINT billing_charge_attempts_status_101 CHECK (
    status IN ('PENDING', 'SUCCEEDED', 'FAILED')
  );

-- Un fallo tiene que decir por qué. «Falló» sin motivo obliga a mirar los
-- registros del proveedor para atender a un cliente que llama enfadado.
ALTER TABLE billing_charge_attempts
  DROP CONSTRAINT IF EXISTS billing_charge_attempts_failure_101;
ALTER TABLE billing_charge_attempts
  ADD CONSTRAINT billing_charge_attempts_failure_101 CHECK (
    (status = 'FAILED' AND failure_code IS NOT NULL)
    OR (status <> 'FAILED' AND failure_code IS NULL)
  );

ALTER TABLE billing_charge_attempts
  DROP CONSTRAINT IF EXISTS billing_charge_attempts_number_101;
ALTER TABLE billing_charge_attempts
  ADD CONSTRAINT billing_charge_attempts_number_101 CHECK (attempt_number > 0);

/*
 * Tres barreras contra el cobro doble, y cada una tapa un agujero distinto:
 *
 * 1. La clave de idempotencia es única por empresa: si la misma petición llega
 *    dos veces, la segunda choca aquí.
 * 2. El identificador del cobro en el proveedor es único: si el proveedor
 *    devuelve el mismo cobro por dos caminos —respuesta y webhook— solo se
 *    registra una vez.
 * 3. Solo puede haber un intento vivo por factura: mientras uno esté PENDING
 *    o haya salido bien, no se abre otro.
 */
CREATE UNIQUE INDEX IF NOT EXISTS billing_charge_attempts_idempotency_101
  ON billing_charge_attempts (tenant_id, idempotency_key);

CREATE UNIQUE INDEX IF NOT EXISTS billing_charge_attempts_provider_charge_101
  ON billing_charge_attempts (provider, provider_charge_id)
  WHERE provider_charge_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS billing_charge_attempts_live_101
  ON billing_charge_attempts (invoice_id)
  WHERE status IN ('PENDING', 'SUCCEEDED');

CREATE INDEX IF NOT EXISTS billing_charge_attempts_history_101
  ON billing_charge_attempts (tenant_id, invoice_id, attempt_number);

-- ---------------------------------------------------------------------------
-- Aislamiento por empresa
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  tabla text;
BEGIN
  FOREACH tabla IN ARRAY ARRAY[
    'billing_payment_methods', 'billing_invoices', 'billing_charge_attempts'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tabla);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tabla);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tabla);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING '
      '(tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) '
      'WITH CHECK '
      '(tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tabla
    );
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (101, 'billing_payment_methods_invoices_and_charges')
ON CONFLICT (version) DO NOTHING;

COMMIT;
