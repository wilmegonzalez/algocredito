-- PrestaFlow 087: rango de tasa en el producto y cambio de tasa en préstamos vivos.
--
-- Hasta ahora un producto tenía una sola tasa y el préstamo la copiaba sin
-- posibilidad de matizarla: `loanSchema` aceptaba `annualInterestRate` pero el
-- servicio lo descartaba y usaba siempre `product.annual_interest_rate`. Esta
-- migración abre tres cosas, y las tres son aditivas.
--
--   1. El producto puede declarar un rango. Quien registra el préstamo elige
--      dentro de él.
--   2. Un préstamo puede salirse del rango, y entonces queda anotado quién lo
--      autorizó y por qué.
--   3. Un préstamo ya desembolsado puede cambiar de tasa desde una fecha, sin
--      tocar lo ya devengado.
--
-- Nada de esto altera un solo dato existente. Las columnas nuevas nacen NULL,
-- y NULL significa exactamente la conducta de hoy: tasa fija del producto,
-- préstamo sin autorización especial. Un producto que nunca se edite se
-- comporta igual que antes de aplicar esto.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. El rango de tasa del producto
--
-- `annual_interest_rate` se queda donde está y con el mismo significado para
-- quien no use rangos. Cuando hay rango, pasa a ser además la tasa sugerida:
-- la que se propone por defecto al registrar. Por eso el CHECK exige que caiga
-- dentro; si no, la sugerencia contradiría al propio rango.
--
-- Las dos columnas van juntas o no van: un mínimo sin máximo no es un rango,
-- es un tope a medias, y a medio plazo alguien lo interpretaría al revés.
-- ---------------------------------------------------------------------------
ALTER TABLE loan_products
  ADD COLUMN IF NOT EXISTS minimum_interest_rate numeric(7,4),
  ADD COLUMN IF NOT EXISTS maximum_interest_rate numeric(7,4);

COMMENT ON COLUMN loan_products.minimum_interest_rate IS
  'Tasa anual mínima que admite el producto. NULL junto con la máxima '
  'significa tasa fija: se usa annual_interest_rate y no se puede elegir.';
COMMENT ON COLUMN loan_products.maximum_interest_rate IS
  'Tasa anual máxima que admite el producto. NULL junto con la mínima '
  'significa tasa fija.';

ALTER TABLE loan_products
  DROP CONSTRAINT IF EXISTS loan_products_interest_range_087;
ALTER TABLE loan_products
  ADD CONSTRAINT loan_products_interest_range_087 CHECK (
    (minimum_interest_rate IS NULL) = (maximum_interest_rate IS NULL)
    AND (
      minimum_interest_rate IS NULL
      OR (
        minimum_interest_rate >= 0
        AND maximum_interest_rate <= 500
        AND minimum_interest_rate <= maximum_interest_rate
        AND annual_interest_rate BETWEEN minimum_interest_rate AND maximum_interest_rate
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 2. De dónde salió la tasa de cada préstamo
--
-- Sin esto, un préstamo al 42% cuando su producto dice 24% es indistinguible
-- de un error de captura. Con esto se sabe si fue una elección dentro del
-- rango o una autorización, y en el segundo caso quién la firmó.
--
-- NULL es la respuesta correcta para todo lo ya registrado: salió del
-- producto, que era la única forma posible. El backend lee NULL como
-- 'PRODUCT' y por eso esta migración no reescribe ninguna fila.
-- ---------------------------------------------------------------------------
ALTER TABLE loans
  ADD COLUMN IF NOT EXISTS interest_rate_source varchar(20),
  ADD COLUMN IF NOT EXISTS interest_rate_authorized_by uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS interest_rate_override_reason varchar(1000);

COMMENT ON COLUMN loans.interest_rate_source IS
  'PRODUCT = la tasa del producto. RANGE = elegida dentro del rango. '
  'OVERRIDE = fuera del rango, con autorización. NULL = préstamo anterior a '
  'la 087, equivale a PRODUCT.';

ALTER TABLE loans
  DROP CONSTRAINT IF EXISTS loans_interest_rate_source_087;
ALTER TABLE loans
  ADD CONSTRAINT loans_interest_rate_source_087 CHECK (
    interest_rate_source IS NULL
    OR interest_rate_source IN ('PRODUCT', 'RANGE', 'OVERRIDE')
  );

-- Una tasa fuera de rango sin quién la autorizó ni por qué no es una
-- autorización: es un dato suelto que nadie puede revisar después.
ALTER TABLE loans
  DROP CONSTRAINT IF EXISTS loans_interest_rate_override_087;
ALTER TABLE loans
  ADD CONSTRAINT loans_interest_rate_override_087 CHECK (
    interest_rate_source IS DISTINCT FROM 'OVERRIDE'
    OR (
      interest_rate_authorized_by IS NOT NULL
      AND interest_rate_override_reason IS NOT NULL
      AND length(btrim(interest_rate_override_reason)) >= 10
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Cambios de tasa sobre préstamos ya desembolsados
--
-- Un cambio de tasa aquí es hacia adelante: rige desde `effective_from` y no
-- toca lo ya devengado. Las cuotas anteriores a esa fecha se quedan como
-- están —cobradas o no— y las posteriores se regeneran con el saldo real.
--
-- Se guardan los dos calendarios, el de antes y el de después, junto al saldo
-- que sirvió de base. Sin el calendario anterior no hay forma de explicarle a
-- un cliente por qué su cuota cambió, ni de rehacer el cálculo si alguien lo
-- discute. Es el mismo criterio que ya sigue `loan_workouts`.
--
-- No hay UPDATE ni DELETE sobre esta tabla en la aplicación: un cambio de
-- tasa mal hecho se corrige con otro cambio de tasa, no borrando el rastro.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS loan_interest_rate_changes (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  previous_rate numeric(7,4) NOT NULL CHECK (previous_rate >= 0 AND previous_rate <= 500),
  new_rate numeric(7,4) NOT NULL CHECK (new_rate >= 0 AND new_rate <= 500),
  effective_from date NOT NULL,
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) >= 10),
  -- El saldo de capital sobre el que se recalculó. Se guarda porque depende
  -- de los pagos confirmados en ese momento y mañana ya no será el mismo.
  outstanding_principal numeric(18,2) NOT NULL CHECK (outstanding_principal >= 0),
  previous_schedule jsonb NOT NULL CHECK (jsonb_typeof(previous_schedule) = 'array'),
  new_schedule jsonb NOT NULL CHECK (jsonb_typeof(new_schedule) = 'array'),
  -- Cuántas cuotas se reemplazaron. Cero significa que no quedaba nada por
  -- vencer y el cambio no tuvo efecto práctico; conviene poder distinguirlo.
  replaced_installments integer NOT NULL CHECK (replaced_installments >= 0),
  applied_by uuid NOT NULL REFERENCES users(id),
  applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- La misma clave no puede aplicar dos veces el mismo cambio.
  idempotency_key uuid NOT NULL,
  CONSTRAINT loan_interest_rate_changes_pkey PRIMARY KEY (id),
  CONSTRAINT loan_interest_rate_changes_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT loan_interest_rate_changes_loan_fkey
    FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  CONSTRAINT loan_interest_rate_changes_idempotency_key
    UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_loan_interest_rate_changes_loan_087
  ON loan_interest_rate_changes (tenant_id, loan_id, applied_at DESC);

COMMENT ON TABLE loan_interest_rate_changes IS
  'Historial de cambios de tasa sobre préstamos vivos. Cada fila guarda el '
  'calendario anterior y el nuevo para poder explicar y rehacer el cálculo.';

ALTER TABLE loan_interest_rate_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE loan_interest_rate_changes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON loan_interest_rate_changes;
CREATE POLICY tenant_isolation ON loan_interest_rate_changes
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO schema_migrations (version, name)
VALUES (87, 'interest_rate_range_and_changes')
ON CONFLICT (version) DO NOTHING;

COMMIT;
