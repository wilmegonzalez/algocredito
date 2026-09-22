-- PrestaFlow 089: la mora pasa a ser cobrable.
--
-- Hasta ahora la mora se calculaba y se mostraba —en el cuadro de
-- amortización y en el análisis de cartera— pero no había forma de cobrarla:
-- `payment_allocations.late_fee_amount` se escribía siempre en cero y ningún
-- pago la tocaba. Un número en pantalla que nadie puede cobrar es peor que no
-- tenerlo: la cartera parecía valer más de lo que se podía recuperar.
--
-- Tres cosas cambian, y las tres se eligen a propósito por producto:
--
--   1. La mora puede correr **por día de atraso** en vez de ser un porcentaje
--      plano que da igual un día que trescientos.
--   2. Empieza a correr **después de los días de gracia** del producto, que ya
--      existían y solo se usaban para fijar la primera cuota.
--   3. Se puede **condonar**, con permiso propio, motivo y rastro.
--
-- Nada de esto altera un producto existente. `late_fee_mode` nace en NULL y
-- NULL significa la conducta de hoy: porcentaje plano, sin gracia. Un producto
-- que nadie edite sigue calculando exactamente lo mismo.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Cómo corre la mora
--
-- `late_fee_percent` cambia de significado según el modo, y por eso el modo es
-- explícito en vez de deducirse. En FLAT es un porcentaje del saldo vencido
-- que se cobra una vez; en DAILY es una tasa **anual** que se prorratea por
-- los días de atraso. Un 5 quiere decir cosas muy distintas en cada uno, así
-- que cambiar de modo sin revisar el número sería un error caro.
--
-- El divisor del día no se guarda aquí: sale de `loans.interest_rate_day_count`,
-- que ya distingue ACTUAL_365 de ACTUAL_360. Repetirlo en el producto abriría
-- la puerta a que la mora contara los días de una forma y el interés de otra.
-- ---------------------------------------------------------------------------
ALTER TABLE loan_products
  ADD COLUMN IF NOT EXISTS late_fee_mode varchar(10);

COMMENT ON COLUMN loan_products.late_fee_mode IS
  'FLAT = porcentaje del saldo vencido, una sola vez. DAILY = tasa anual '
  'prorrateada por día de atraso. NULL equivale a FLAT, que es como se '
  'comportaban todos los productos antes de la 089.';

ALTER TABLE loan_products
  DROP CONSTRAINT IF EXISTS loan_products_late_fee_mode_089;
ALTER TABLE loan_products
  ADD CONSTRAINT loan_products_late_fee_mode_089 CHECK (
    late_fee_mode IS NULL OR late_fee_mode IN ('FLAT', 'DAILY')
  );

-- ---------------------------------------------------------------------------
-- 2. La mora cobrada
--
-- La columna ya existía y siempre valía cero. Se le pone una restricción para
-- que no pueda volver a ser negativa por un reparto mal hecho.
-- ---------------------------------------------------------------------------
ALTER TABLE payment_allocations
  DROP CONSTRAINT IF EXISTS payment_allocations_late_fee_089;
ALTER TABLE payment_allocations
  ADD CONSTRAINT payment_allocations_late_fee_089 CHECK (late_fee_amount >= 0);

-- ---------------------------------------------------------------------------
-- 3. Condonaciones
--
-- Perdonar mora es una decisión comercial que mueve dinero, así que deja
-- rastro como cualquier otra: quién, cuánto, sobre qué cuota y por qué.
--
-- Se guarda por cuota y no por préstamo porque la mora se devenga por cuota:
-- condonar «la mora del préstamo» sin decir de cuál cuota haría imposible
-- recalcular nada después.
--
-- No hay UPDATE ni DELETE sobre esta tabla en la aplicación. Una condonación
-- equivocada se corrige con otra en sentido contrario, no borrando el rastro.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS loan_late_fee_waivers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  installment_id uuid NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) >= 10),
  -- Cuánta mora había devengada cuando se condonó. Sin esto no se puede
  -- juzgar después si la condonación fue parcial o total: la mora sigue
  -- corriendo y el número de hoy ya no es el de entonces.
  accrued_at_waiver numeric(18,2) NOT NULL CHECK (accrued_at_waiver >= 0),
  operational_date date NOT NULL,
  waived_by uuid NOT NULL REFERENCES users(id),
  waived_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key uuid NOT NULL,
  CONSTRAINT loan_late_fee_waivers_pkey PRIMARY KEY (id),
  CONSTRAINT loan_late_fee_waivers_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT loan_late_fee_waivers_loan_fkey
    FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  CONSTRAINT loan_late_fee_waivers_installment_fkey
    FOREIGN KEY (tenant_id, installment_id) REFERENCES installments(tenant_id, id),
  CONSTRAINT loan_late_fee_waivers_idempotency_key
    UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_late_fee_waivers_installment_089
  ON loan_late_fee_waivers (tenant_id, installment_id);
CREATE INDEX IF NOT EXISTS idx_late_fee_waivers_loan_089
  ON loan_late_fee_waivers (tenant_id, loan_id, waived_at DESC);

COMMENT ON TABLE loan_late_fee_waivers IS
  'Mora perdonada, por cuota. Se resta de la devengada al calcular lo que '
  'queda por cobrar. Inmutable: una condonación errónea se corrige con otra.';

ALTER TABLE loan_late_fee_waivers ENABLE ROW LEVEL SECURITY;
ALTER TABLE loan_late_fee_waivers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON loan_late_fee_waivers;
CREATE POLICY tenant_isolation ON loan_late_fee_waivers
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO schema_migrations (version, name)
VALUES (89, 'late_fee_collection')
ON CONFLICT (version) DO NOTHING;

COMMIT;
