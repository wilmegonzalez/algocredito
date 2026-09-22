-- PrestaFlow 054: entregas de fondos con doble control, libro de
-- denominaciones y cierre de custodia del oficial.
--
-- Modelo:
--   cash_fund_deliveries          movimiento de efectivo oficial<->cajero con
--                                 doble control (quien registra vs. quien
--                                 confirma). Una entrega rechazada es
--                                 terminal; la corrección es una entrega
--                                 nueva, nunca una edición.
--   cash_fund_delivery_lines      desglose por denominación de cada entrega.
--   cash_denomination_movements   libro mayor append-only del inventario
--                                 físico esperado por caja/cajero/sesión.
--   payment_denomination_lines    denominaciones recibidas y cambio entregado
--                                 en un pago en efectivo.
--   cash_movement_denomination_lines  denominaciones de un movimiento de caja.
--   cash_session_closure_denomination_lines  esperado/declarado por
--                                 denominación en el cuadre del cajero.
--   cash_officer_custody_closures(+lines)  cuadre final de la custodia del
--                                 oficial, mismo patrón versionado que el
--                                 cuadre del cajero.
--
-- cash_sessions gana el estado PENDING_FUNDING: una caja no opera hasta que
-- el cajero confirma la entrega inicial exactamente como fue registrada.
BEGIN;

-- ---------------------------------------------------------------------------
-- cash_sessions: nuevo estado previo a operar.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_sessions
  DROP CONSTRAINT IF EXISTS cash_sessions_status_valid_048;
ALTER TABLE cash_sessions
  ADD CONSTRAINT cash_sessions_status_valid_054 CHECK (
    status IN (
      'PENDING_FUNDING',
      'OPEN',
      'SUBMITTED',
      'UNDER_REVIEW',
      'APPROVED',
      'REJECTED',
      'REOPENED',
      'CLOSED',
      'CANCELLED'
    )
  );

DROP INDEX IF EXISTS cash_sessions_one_active_register_048;
CREATE UNIQUE INDEX cash_sessions_one_active_register_048
  ON cash_sessions (tenant_id, cash_register_id)
  WHERE status IN ('PENDING_FUNDING', 'OPEN', 'REOPENED');
DROP INDEX IF EXISTS cash_sessions_one_active_user_currency_048;
CREATE UNIQUE INDEX cash_sessions_one_active_user_currency_048
  ON cash_sessions (tenant_id, responsible_user_id, currency)
  WHERE status IN ('PENDING_FUNDING', 'OPEN', 'REOPENED');

-- ---------------------------------------------------------------------------
-- Entrega de fondos oficial<->cajero, con doble control.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_fund_deliveries (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  custody_id uuid NOT NULL,
  cash_session_id uuid NOT NULL,
  cash_register_id uuid NOT NULL,
  officer_user_id uuid NOT NULL,
  cashier_user_id uuid NOT NULL,
  currency char(3) NOT NULL,
  delivery_type varchar(20) NOT NULL,
  direction varchar(20) NOT NULL,
  amount numeric(18,2) NOT NULL,
  operational_date date NOT NULL,
  delivery_code varchar(40) NOT NULL,
  reason varchar(1000) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING_CONFIRMATION',
  registered_by uuid NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_by uuid,
  confirmed_at timestamptz,
  confirmed_amount numeric(18,2),
  cancelled_by uuid,
  cancelled_at timestamptz,
  rejection_reason varchar(1000),
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, branch_id),
  CONSTRAINT cash_fund_deliveries_idempotency_unique_054
    UNIQUE (tenant_id, custody_id, idempotency_key),
  CONSTRAINT cash_fund_deliveries_code_unique_054
    UNIQUE (tenant_id, delivery_code),
  CONSTRAINT cash_fund_deliveries_custody_fk_054
    FOREIGN KEY (tenant_id, custody_id)
    REFERENCES cash_officer_custodies(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_fund_deliveries_session_fk_054
    FOREIGN KEY (tenant_id, cash_session_id, branch_id, currency)
    REFERENCES cash_sessions(tenant_id, id, branch_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT cash_fund_deliveries_register_fk_054
    FOREIGN KEY (tenant_id, cash_register_id, branch_id, currency)
    REFERENCES cash_registers(tenant_id, id, branch_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT cash_fund_deliveries_officer_membership_fk_054
    FOREIGN KEY (tenant_id, officer_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_fund_deliveries_cashier_membership_fk_054
    FOREIGN KEY (tenant_id, cashier_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_fund_deliveries_registered_by_membership_fk_054
    FOREIGN KEY (tenant_id, registered_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_fund_deliveries_confirmed_by_membership_fk_054
    FOREIGN KEY (tenant_id, confirmed_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_fund_deliveries_cancelled_by_membership_fk_054
    FOREIGN KEY (tenant_id, cancelled_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_fund_deliveries_currency_valid_054 CHECK (
    currency ~ '^[A-Z]{3}$'
  ),
  CONSTRAINT cash_fund_deliveries_code_format_054 CHECK (
    delivery_code = upper(btrim(delivery_code))
    AND delivery_code ~ '^[A-Z0-9][A-Z0-9-]{3,39}$'
  ),
  CONSTRAINT cash_fund_deliveries_type_valid_054 CHECK (
    delivery_type IN ('OPENING', 'ADDITIONAL', 'RETURN')
  ),
  CONSTRAINT cash_fund_deliveries_direction_valid_054 CHECK (
    direction IN ('OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER')
  ),
  CONSTRAINT cash_fund_deliveries_direction_matches_type_054 CHECK (
    (delivery_type IN ('OPENING', 'ADDITIONAL') AND direction = 'OFFICER_TO_CASHIER')
    OR (delivery_type = 'RETURN' AND direction = 'CASHIER_TO_OFFICER')
  ),
  CONSTRAINT cash_fund_deliveries_amount_positive_054 CHECK (amount > 0),
  CONSTRAINT cash_fund_deliveries_reason_valid_054 CHECK (
    length(btrim(reason)) >= 5
  ),
  CONSTRAINT cash_fund_deliveries_status_valid_054 CHECK (
    status IN ('PENDING_CONFIRMATION', 'CONFIRMED', 'REJECTED', 'CANCELLED')
  ),
  CONSTRAINT cash_fund_deliveries_state_054 CHECK (
    (
      status = 'PENDING_CONFIRMATION'
      AND confirmed_by IS NULL AND confirmed_at IS NULL
      AND confirmed_amount IS NULL
      AND cancelled_by IS NULL AND cancelled_at IS NULL
      AND rejection_reason IS NULL
    )
    OR (
      status = 'CONFIRMED'
      AND confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL
      AND confirmed_amount = amount
      AND cancelled_by IS NULL AND cancelled_at IS NULL
      AND rejection_reason IS NULL
    )
    OR (
      status = 'REJECTED'
      AND confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL
      AND cancelled_by IS NULL AND cancelled_at IS NULL
      AND length(btrim(rejection_reason)) >= 5
    )
    OR (
      status = 'CANCELLED'
      AND confirmed_by IS NULL AND confirmed_at IS NULL
      AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL
    )
  )
);
CREATE INDEX IF NOT EXISTS cash_fund_deliveries_scope_054
  ON cash_fund_deliveries (
    tenant_id, branch_id, custody_id, operational_date DESC, status
  );
CREATE INDEX IF NOT EXISTS cash_fund_deliveries_session_054
  ON cash_fund_deliveries (tenant_id, cash_session_id, status);
CREATE INDEX IF NOT EXISTS cash_fund_deliveries_cashier_054
  ON cash_fund_deliveries (tenant_id, cashier_user_id, status);

CREATE TABLE IF NOT EXISTS cash_fund_delivery_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  quantity integer NOT NULL,
  subtotal numeric(18,2) NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT cash_fund_delivery_lines_delivery_fk_054
    FOREIGN KEY (tenant_id, delivery_id, branch_id)
    REFERENCES cash_fund_deliveries(tenant_id, id, branch_id)
    ON DELETE RESTRICT,
  CONSTRAINT cash_fund_delivery_lines_denomination_fk_054
    FOREIGN KEY (denomination_id, currency)
    REFERENCES currency_denominations(id, currency) ON DELETE RESTRICT,
  CONSTRAINT cash_fund_delivery_lines_unique_054
    UNIQUE (delivery_id, denomination_id),
  CONSTRAINT cash_fund_delivery_lines_quantity_positive_054 CHECK (
    quantity > 0
  ),
  CONSTRAINT cash_fund_delivery_lines_subtotal_positive_054 CHECK (
    subtotal > 0
  )
);
CREATE INDEX IF NOT EXISTS cash_fund_delivery_lines_scope_054
  ON cash_fund_delivery_lines (tenant_id, delivery_id);

-- Confirmación declarada por el cajero (su propio conteo independiente),
-- comparada contra lo registrado por el oficial para exigir coincidencia
-- exacta antes de aceptar la entrega.
CREATE TABLE IF NOT EXISTS cash_fund_delivery_confirmation_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  quantity integer NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT cash_fund_delivery_confirmation_lines_delivery_fk_054
    FOREIGN KEY (tenant_id, delivery_id, branch_id)
    REFERENCES cash_fund_deliveries(tenant_id, id, branch_id)
    ON DELETE RESTRICT,
  CONSTRAINT cash_fund_delivery_confirmation_lines_denomination_fk_054
    FOREIGN KEY (denomination_id, currency)
    REFERENCES currency_denominations(id, currency) ON DELETE RESTRICT,
  CONSTRAINT cash_fund_delivery_confirmation_lines_unique_054
    UNIQUE (delivery_id, denomination_id),
  CONSTRAINT cash_fund_delivery_confirmation_lines_quantity_054 CHECK (
    quantity > 0
  )
);

-- ---------------------------------------------------------------------------
-- Libro mayor append-only del inventario físico esperado por caja, cajero,
-- sesión, moneda y denominación.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_denomination_movements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  cash_register_id uuid NOT NULL,
  cash_session_id uuid NOT NULL,
  cashier_user_id uuid NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  direction varchar(10) NOT NULL,
  quantity integer NOT NULL,
  source_type varchar(30) NOT NULL,
  source_id uuid NOT NULL,
  operational_date date NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT cash_denomination_movements_session_fk_054
    FOREIGN KEY (tenant_id, cash_session_id, branch_id, currency)
    REFERENCES cash_sessions(tenant_id, id, branch_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT cash_denomination_movements_denomination_fk_054
    FOREIGN KEY (denomination_id, currency)
    REFERENCES currency_denominations(id, currency) ON DELETE RESTRICT,
  CONSTRAINT cash_denomination_movements_creator_membership_fk_054
    FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_denomination_movements_direction_valid_054 CHECK (
    direction IN ('IN', 'OUT')
  ),
  CONSTRAINT cash_denomination_movements_quantity_positive_054 CHECK (
    quantity > 0
  ),
  CONSTRAINT cash_denomination_movements_source_valid_054 CHECK (
    source_type IN (
      'FUND_DELIVERY', 'PAYMENT_RECEIVED', 'PAYMENT_CHANGE',
      'CASH_MOVEMENT', 'CASH_MOVEMENT_REVERSAL', 'CLOSURE_ADJUSTMENT'
    )
  )
);
CREATE INDEX IF NOT EXISTS cash_denomination_movements_session_054
  ON cash_denomination_movements (
    tenant_id, cash_session_id, denomination_id
  );
CREATE INDEX IF NOT EXISTS cash_denomination_movements_source_054
  ON cash_denomination_movements (tenant_id, source_type, source_id);
CREATE INDEX IF NOT EXISTS cash_denomination_movements_scope_054
  ON cash_denomination_movements (
    tenant_id, branch_id, operational_date, cashier_user_id
  );

ALTER TABLE cash_denomination_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_denomination_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cash_denomination_movements;
CREATE POLICY tenant_isolation ON cash_denomination_movements
USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS branch_scope_restriction_054 ON cash_denomination_movements;
CREATE POLICY branch_scope_restriction_054 ON cash_denomination_movements
AS RESTRICTIVE
USING (branch_scope_allows_043(branch_id))
WITH CHECK (branch_scope_allows_043(branch_id));

-- ---------------------------------------------------------------------------
-- Denominaciones de un pago en efectivo: recibidas y cambio entregado.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payment_denomination_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  line_type varchar(10) NOT NULL,
  quantity integer NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT payment_denomination_lines_payment_fk_054
    FOREIGN KEY (tenant_id, payment_id)
    REFERENCES payments(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payment_denomination_lines_denomination_fk_054
    FOREIGN KEY (denomination_id, currency)
    REFERENCES currency_denominations(id, currency) ON DELETE RESTRICT,
  CONSTRAINT payment_denomination_lines_unique_054
    UNIQUE (payment_id, denomination_id, line_type),
  CONSTRAINT payment_denomination_lines_type_valid_054 CHECK (
    line_type IN ('RECEIVED', 'CHANGE')
  ),
  CONSTRAINT payment_denomination_lines_quantity_positive_054 CHECK (
    quantity > 0
  )
);
CREATE INDEX IF NOT EXISTS payment_denomination_lines_scope_054
  ON payment_denomination_lines (tenant_id, payment_id);

-- ---------------------------------------------------------------------------
-- Denominaciones de un movimiento de caja (fondo adicional, retiro, gasto,
-- depósito, ajuste formal).
-- ---------------------------------------------------------------------------
ALTER TABLE cash_movements
  DROP CONSTRAINT IF EXISTS cash_movements_tenant_id_branch_unique_054;
ALTER TABLE cash_movements
  ADD CONSTRAINT cash_movements_tenant_id_branch_unique_054
  UNIQUE (tenant_id, id, branch_id);

CREATE TABLE IF NOT EXISTS cash_movement_denomination_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  movement_id uuid NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  quantity integer NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT cash_movement_denomination_lines_movement_fk_054
    FOREIGN KEY (tenant_id, movement_id, branch_id)
    REFERENCES cash_movements(tenant_id, id, branch_id)
    ON DELETE RESTRICT,
  CONSTRAINT cash_movement_denomination_lines_denomination_fk_054
    FOREIGN KEY (denomination_id, currency)
    REFERENCES currency_denominations(id, currency) ON DELETE RESTRICT,
  CONSTRAINT cash_movement_denomination_lines_unique_054
    UNIQUE (movement_id, denomination_id),
  CONSTRAINT cash_movement_denomination_lines_quantity_positive_054 CHECK (
    quantity > 0
  )
);
CREATE INDEX IF NOT EXISTS cash_movement_denomination_lines_scope_054
  ON cash_movement_denomination_lines (tenant_id, movement_id);

-- ---------------------------------------------------------------------------
-- Cuadre del cajero por denominación.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_session_closure_denomination_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  closure_id uuid NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  expected_quantity integer NOT NULL,
  declared_quantity integer NOT NULL,
  difference_quantity integer NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT cash_session_closure_denomination_lines_closure_fk_054
    FOREIGN KEY (tenant_id, closure_id, branch_id)
    REFERENCES cash_session_closures(tenant_id, id, branch_id)
    ON DELETE RESTRICT,
  CONSTRAINT cash_session_closure_denomination_lines_denomination_fk_054
    FOREIGN KEY (denomination_id, currency)
    REFERENCES currency_denominations(id, currency) ON DELETE RESTRICT,
  CONSTRAINT cash_session_closure_denomination_lines_unique_054
    UNIQUE (closure_id, denomination_id),
  CONSTRAINT cash_session_closure_denomination_lines_nonneg_054 CHECK (
    expected_quantity >= 0 AND declared_quantity >= 0
  ),
  CONSTRAINT cash_session_closure_denomination_lines_diff_054 CHECK (
    difference_quantity = declared_quantity - expected_quantity
  )
);
CREATE INDEX IF NOT EXISTS cash_session_closure_denomination_lines_scope_054
  ON cash_session_closure_denomination_lines (tenant_id, closure_id);

-- ---------------------------------------------------------------------------
-- Cierre final de la custodia del oficial (mismo patrón versionado que el
-- cuadre del cajero).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_officer_custody_closures (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  custody_id uuid NOT NULL,
  revision integer NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'SUBMITTED',
  expected_total numeric(18,2) NOT NULL,
  declared_total numeric(18,2) NOT NULL,
  difference_total numeric(18,2) NOT NULL,
  submitted_by uuid NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_reason varchar(1000),
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, branch_id),
  CONSTRAINT cash_officer_custody_closures_revision_unique_054
    UNIQUE (tenant_id, custody_id, revision),
  CONSTRAINT cash_officer_custody_closures_custody_fk_054
    FOREIGN KEY (tenant_id, custody_id)
    REFERENCES cash_officer_custodies(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_custody_closures_submitted_by_membership_fk_054
    FOREIGN KEY (tenant_id, submitted_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_custody_closures_reviewed_by_membership_fk_054
    FOREIGN KEY (tenant_id, reviewed_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_custody_closures_status_valid_054 CHECK (
    status IN (
      'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED',
      'SUPERSEDED', 'CLOSED_DIRECT'
    )
  )
);
CREATE INDEX IF NOT EXISTS cash_officer_custody_closures_scope_054
  ON cash_officer_custody_closures (tenant_id, branch_id, custody_id);

CREATE TABLE IF NOT EXISTS cash_officer_custody_closure_denomination_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  closure_id uuid NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  expected_quantity integer NOT NULL,
  declared_quantity integer NOT NULL,
  difference_quantity integer NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT cash_officer_custody_closure_denomination_lines_fk_054
    FOREIGN KEY (tenant_id, closure_id, branch_id)
    REFERENCES cash_officer_custody_closures(tenant_id, id, branch_id)
    ON DELETE RESTRICT,
  CONSTRAINT cash_officer_custody_closure_denomination_lines_denom_fk_054
    FOREIGN KEY (denomination_id, currency)
    REFERENCES currency_denominations(id, currency) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_custody_closure_denomination_lines_unique_054
    UNIQUE (closure_id, denomination_id),
  CONSTRAINT cash_officer_custody_closure_denomination_lines_nonneg_054 CHECK (
    expected_quantity >= 0 AND declared_quantity >= 0
  ),
  CONSTRAINT cash_officer_custody_closure_denomination_lines_diff_054 CHECK (
    difference_quantity = declared_quantity - expected_quantity
  )
);

-- ---------------------------------------------------------------------------
-- RLS para las tablas nuevas restantes.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'cash_fund_deliveries',
    'cash_fund_delivery_lines',
    'cash_fund_delivery_confirmation_lines',
    'payment_denomination_lines',
    'cash_movement_denomination_lines',
    'cash_session_closure_denomination_lines',
    'cash_officer_custody_closures',
    'cash_officer_custody_closure_denomination_lines'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', relation_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (
         tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
       )
       WITH CHECK (
         tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
       )',
      relation_name
    );
  END LOOP;
END
$$;

DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'cash_fund_deliveries',
    'cash_fund_delivery_lines',
    'cash_fund_delivery_confirmation_lines',
    'cash_movement_denomination_lines',
    'cash_session_closure_denomination_lines',
    'cash_officer_custody_closures',
    'cash_officer_custody_closure_denomination_lines'
  ]
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS branch_scope_restriction_054 ON %I',
      relation_name
    );
    EXECUTE format(
      'CREATE POLICY branch_scope_restriction_054 ON %I
       AS RESTRICTIVE
       USING (branch_scope_allows_043(branch_id))
       WITH CHECK (branch_scope_allows_043(branch_id))',
      relation_name
    );
  END LOOP;
END
$$;

INSERT INTO schema_migrations (version, name)
VALUES (54, 'fund_deliveries_denominations_and_custody_closures')
ON CONFLICT (version) DO NOTHING;

COMMIT;
