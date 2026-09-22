-- PrestaFlow 060: transferencias formales de efectivo dentro de Caja, con
-- doble control de extremo a extremo.
--
-- Cubre bóveda↔oficial, oficial↔cajero, bóveda↔bóveda entre sucursales y las
-- extraordinarias autorizadas. El dinero nunca se considera disponible para
-- quien recibe hasta que confirma monto y denominaciones exactos: los
-- movimientos de bóveda y el inventario del cajero solo se escriben en la
-- confirmación, nunca al despachar.
--
-- No sustituye a cash_fund_deliveries, que sigue siendo el circuito de fondeo
-- del cajero con su propia doble confirmación; esta tabla formaliza el resto
-- de traslados y los deja bajo un mismo estado, secuencia y auditoría.
BEGIN;

CREATE TABLE IF NOT EXISTS cash_transfers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transfer_code varchar(40) NOT NULL,
  transfer_type varchar(30) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'REQUESTED',

  source_branch_id uuid NOT NULL,
  destination_branch_id uuid NOT NULL,
  source_vault_id uuid,
  destination_vault_id uuid,
  sender_user_id uuid,
  receiver_user_id uuid,
  cash_register_id uuid,
  cash_session_id uuid,

  currency char(3) NOT NULL,
  amount numeric(18,2) NOT NULL,
  confirmed_amount numeric(18,2),
  operational_date date NOT NULL,
  sequence_code varchar(60),
  reason varchar(1000) NOT NULL,
  evidence_urls uuid[] NOT NULL DEFAULT '{}',

  -- Una transferencia extraordinaria rompe el circuito habitual (por ejemplo
  -- entre cajeros) y solo existe con autorización explícita y auditada.
  is_extraordinary boolean NOT NULL DEFAULT false,
  extraordinary_reason varchar(1000),
  requires_approval boolean NOT NULL DEFAULT false,

  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_by uuid,
  approved_at timestamptz,
  approval_reason varchar(1000),
  dispatched_by uuid,
  dispatched_at timestamptz,
  received_by uuid,
  received_at timestamptz,
  reconciled_by uuid,
  reconciled_at timestamptz,
  rejected_by uuid,
  rejected_at timestamptz,
  rejection_reason varchar(1000),
  cancelled_by uuid,
  cancelled_at timestamptz,
  reversal_of_transfer_id uuid,
  reversed_by uuid,
  reversed_at timestamptz,
  reversal_reason varchar(1000),

  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_transfers_code_unique_060 UNIQUE (tenant_id, transfer_code),
  CONSTRAINT cash_transfers_idempotency_unique_060
    UNIQUE (tenant_id, requested_by, idempotency_key),

  CONSTRAINT cash_transfers_source_branch_fk_060
    FOREIGN KEY (tenant_id, source_branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_destination_branch_fk_060
    FOREIGN KEY (tenant_id, destination_branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_source_vault_fk_060
    FOREIGN KEY (tenant_id, source_vault_id)
    REFERENCES cash_branch_vaults(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_destination_vault_fk_060
    FOREIGN KEY (tenant_id, destination_vault_id)
    REFERENCES cash_branch_vaults(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_register_fk_060
    FOREIGN KEY (tenant_id, cash_register_id)
    REFERENCES cash_registers(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_session_fk_060
    FOREIGN KEY (tenant_id, cash_session_id)
    REFERENCES cash_sessions(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_sender_membership_fk_060
    FOREIGN KEY (tenant_id, sender_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_receiver_membership_fk_060
    FOREIGN KEY (tenant_id, receiver_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_requested_by_membership_fk_060
    FOREIGN KEY (tenant_id, requested_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_approved_by_membership_fk_060
    FOREIGN KEY (tenant_id, approved_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_dispatched_by_membership_fk_060
    FOREIGN KEY (tenant_id, dispatched_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_received_by_membership_fk_060
    FOREIGN KEY (tenant_id, received_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_reconciled_by_membership_fk_060
    FOREIGN KEY (tenant_id, reconciled_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfers_reversal_fk_060
    FOREIGN KEY (tenant_id, reversal_of_transfer_id)
    REFERENCES cash_transfers(tenant_id, id) ON DELETE RESTRICT,

  CONSTRAINT cash_transfers_type_valid_060 CHECK (
    transfer_type IN (
      'VAULT_TO_OFFICER', 'OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER',
      'OFFICER_TO_VAULT', 'VAULT_TO_VAULT', 'EXTRAORDINARY'
    )
  ),
  CONSTRAINT cash_transfers_status_valid_060 CHECK (
    status IN (
      'REQUESTED', 'APPROVED', 'DISPATCHED', 'RECEIVED', 'RECONCILED',
      'REJECTED', 'CANCELLED', 'REVERSED'
    )
  ),
  CONSTRAINT cash_transfers_currency_valid_060 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT cash_transfers_amount_positive_060 CHECK (amount > 0),
  CONSTRAINT cash_transfers_code_format_060 CHECK (
    transfer_code = upper(btrim(transfer_code))
    AND transfer_code ~ '^[A-Z0-9][A-Z0-9-]{3,39}$'
  ),
  CONSTRAINT cash_transfers_reason_valid_060 CHECK (
    length(btrim(reason)) >= 5
  ),
  CONSTRAINT cash_transfers_evidence_limit_060 CHECK (
    array_length(evidence_urls, 1) IS NULL OR array_length(evidence_urls, 1) <= 10
  ),

  -- Cada flujo declara exactamente los extremos que le corresponden, para que
  -- ninguna transferencia quede sin origen o sin destino identificable.
  CONSTRAINT cash_transfers_endpoints_valid_060 CHECK (
    (transfer_type = 'VAULT_TO_OFFICER'
      AND source_vault_id IS NOT NULL AND receiver_user_id IS NOT NULL
      AND destination_vault_id IS NULL)
    OR (transfer_type = 'OFFICER_TO_CASHIER'
      AND sender_user_id IS NOT NULL AND receiver_user_id IS NOT NULL
      AND cash_register_id IS NOT NULL)
    OR (transfer_type = 'CASHIER_TO_OFFICER'
      AND sender_user_id IS NOT NULL AND receiver_user_id IS NOT NULL
      AND cash_register_id IS NOT NULL)
    OR (transfer_type = 'OFFICER_TO_VAULT'
      AND sender_user_id IS NOT NULL AND destination_vault_id IS NOT NULL
      AND source_vault_id IS NULL)
    OR (transfer_type = 'VAULT_TO_VAULT'
      AND source_vault_id IS NOT NULL AND destination_vault_id IS NOT NULL
      AND source_vault_id <> destination_vault_id)
    OR (transfer_type = 'EXTRAORDINARY' AND is_extraordinary = true)
  ),
  -- Un traslado entre cajeros solo existe como extraordinaria autorizada.
  CONSTRAINT cash_transfers_extraordinary_shape_060 CHECK (
    is_extraordinary = false
    OR length(btrim(coalesce(extraordinary_reason, ''))) >= 5
  ),
  CONSTRAINT cash_transfers_approval_shape_060 CHECK (
    approved_by IS NULL
    OR (approved_at IS NOT NULL AND approved_by <> requested_by)
  ),
  CONSTRAINT cash_transfers_dispatch_shape_060 CHECK (
    (dispatched_by IS NULL AND dispatched_at IS NULL)
    OR (dispatched_by IS NOT NULL AND dispatched_at IS NOT NULL)
  ),
  -- Recibir exige declarar el monto confirmado; el sistema compara contra el
  -- despachado antes de dar el dinero por disponible.
  CONSTRAINT cash_transfers_receipt_shape_060 CHECK (
    (received_by IS NULL AND received_at IS NULL AND confirmed_amount IS NULL)
    OR (received_by IS NOT NULL AND received_at IS NOT NULL
        AND confirmed_amount IS NOT NULL AND confirmed_amount >= 0)
  ),
  CONSTRAINT cash_transfers_rejection_shape_060 CHECK (
    (rejected_by IS NULL AND rejected_at IS NULL)
    OR (rejected_by IS NOT NULL AND rejected_at IS NOT NULL
        AND length(btrim(coalesce(rejection_reason, ''))) >= 5)
  ),
  CONSTRAINT cash_transfers_reversal_shape_060 CHECK (
    (reversed_by IS NULL AND reversed_at IS NULL)
    OR (reversed_by IS NOT NULL AND reversed_at IS NOT NULL
        AND length(btrim(coalesce(reversal_reason, ''))) >= 5)
  ),
  CONSTRAINT cash_transfers_distinct_parties_060 CHECK (
    sender_user_id IS NULL OR receiver_user_id IS NULL
    OR sender_user_id <> receiver_user_id
  )
);

CREATE INDEX IF NOT EXISTS cash_transfers_scope_060
  ON cash_transfers (
    tenant_id, source_branch_id, destination_branch_id, status, operational_date
  );
CREATE INDEX IF NOT EXISTS cash_transfers_parties_060
  ON cash_transfers (tenant_id, sender_user_id, receiver_user_id, status);
-- Un reverso compensa exactamente una transferencia, nunca dos veces.
CREATE UNIQUE INDEX IF NOT EXISTS cash_transfers_one_reversal_060
  ON cash_transfers (tenant_id, reversal_of_transfer_id)
  WHERE reversal_of_transfer_id IS NOT NULL;

DROP TRIGGER IF EXISTS cash_transfers_updated_at ON cash_transfers;
CREATE TRIGGER cash_transfers_updated_at
BEFORE UPDATE ON cash_transfers
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Denominaciones declaradas al despachar y al confirmar. El doble control
-- compara ambas listas: si no coinciden exactamente, no hay recepción válida.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_transfer_denomination_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transfer_id uuid NOT NULL,
  line_type varchar(20) NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  quantity integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_transfer_lines_unique_060
    UNIQUE (tenant_id, transfer_id, line_type, denomination_id),
  CONSTRAINT cash_transfer_lines_transfer_fk_060
    FOREIGN KEY (tenant_id, transfer_id)
    REFERENCES cash_transfers(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfer_lines_denomination_fk_060
    FOREIGN KEY (denomination_id)
    REFERENCES currency_denominations(id) ON DELETE RESTRICT,
  CONSTRAINT cash_transfer_lines_type_valid_060 CHECK (
    line_type IN ('DISPATCHED', 'CONFIRMED')
  ),
  CONSTRAINT cash_transfer_lines_quantity_positive_060 CHECK (quantity > 0),
  CONSTRAINT cash_transfer_lines_currency_valid_060 CHECK (
    currency ~ '^[A-Z]{3}$'
  )
);

CREATE INDEX IF NOT EXISTS cash_transfer_lines_by_transfer_060
  ON cash_transfer_denomination_lines (tenant_id, transfer_id, line_type);

-- ---------------------------------------------------------------------------
-- Guardas de estado. Los hechos económicos nunca se reescriben y el avance de
-- estado solo ocurre en el orden previsto.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_transfer_guard_060() RETURNS trigger AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.transfer_type <> OLD.transfer_type
     OR NEW.currency <> OLD.currency
     OR NEW.amount <> OLD.amount
     OR NEW.source_branch_id <> OLD.source_branch_id
     OR NEW.destination_branch_id <> OLD.destination_branch_id
     OR NEW.source_vault_id IS DISTINCT FROM OLD.source_vault_id
     OR NEW.destination_vault_id IS DISTINCT FROM OLD.destination_vault_id
     OR NEW.sender_user_id IS DISTINCT FROM OLD.sender_user_id
     OR NEW.receiver_user_id IS DISTINCT FROM OLD.receiver_user_id
     OR NEW.operational_date <> OLD.operational_date
     OR NEW.requested_by <> OLD.requested_by THEN
    RAISE EXCEPTION 'CASH_TRANSFER_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status <> NEW.status THEN
    IF OLD.status = 'REQUESTED'
       AND NEW.status NOT IN ('APPROVED', 'DISPATCHED', 'REJECTED', 'CANCELLED') THEN
      RAISE EXCEPTION 'CASH_TRANSFER_INVALID_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status = 'APPROVED'
       AND NEW.status NOT IN ('DISPATCHED', 'REJECTED', 'CANCELLED') THEN
      RAISE EXCEPTION 'CASH_TRANSFER_INVALID_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status = 'DISPATCHED'
       AND NEW.status NOT IN ('RECEIVED', 'REJECTED') THEN
      RAISE EXCEPTION 'CASH_TRANSFER_INVALID_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status = 'RECEIVED'
       AND NEW.status NOT IN ('RECONCILED', 'REVERSED') THEN
      RAISE EXCEPTION 'CASH_TRANSFER_INVALID_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status = 'RECONCILED' AND NEW.status <> 'REVERSED' THEN
      RAISE EXCEPTION 'CASH_TRANSFER_INVALID_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status IN ('REJECTED', 'CANCELLED', 'REVERSED') THEN
      RAISE EXCEPTION 'CASH_TRANSFER_ALREADY_CLOSED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_transfer_guard_060 ON cash_transfers;
CREATE TRIGGER cash_transfer_guard_060
BEFORE UPDATE ON cash_transfers
FOR EACH ROW EXECUTE FUNCTION cash_transfer_guard_060();

/**
 * Un traslado directo entre cajeros solo existe como extraordinaria
 * autorizada. Se valida en PostgreSQL para que no dependa de que la capa de
 * aplicación lo recuerde.
 */
CREATE OR REPLACE FUNCTION cash_transfer_no_cashier_to_cashier_060()
RETURNS trigger AS $$
DECLARE
  sender_type varchar(20);
  receiver_type varchar(20);
BEGIN
  IF NEW.sender_user_id IS NULL OR NEW.receiver_user_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.is_extraordinary THEN
    RETURN NEW;
  END IF;

  SELECT operational_type INTO sender_type FROM memberships
  WHERE tenant_id = NEW.tenant_id AND user_id = NEW.sender_user_id;
  SELECT operational_type INTO receiver_type FROM memberships
  WHERE tenant_id = NEW.tenant_id AND user_id = NEW.receiver_user_id;

  IF sender_type = 'CASHIER' AND receiver_type = 'CASHIER' THEN
    RAISE EXCEPTION 'CASH_TRANSFER_CASHIER_TO_CASHIER_DENIED'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_transfer_no_cashier_to_cashier_060 ON cash_transfers;
CREATE TRIGGER cash_transfer_no_cashier_to_cashier_060
BEFORE INSERT ON cash_transfers
FOR EACH ROW EXECUTE FUNCTION cash_transfer_no_cashier_to_cashier_060();

-- ---------------------------------------------------------------------------
-- RLS: tenant y sucursal. Una transferencia es visible desde su sucursal de
-- origen o la de destino, porque ambas participan.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_transfers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cash_transfers;
CREATE POLICY tenant_isolation ON cash_transfers
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS branch_scope_restriction_060 ON cash_transfers;
CREATE POLICY branch_scope_restriction_060 ON cash_transfers
  AS RESTRICTIVE
  USING (
    branch_scope_allows_043(source_branch_id)
    OR branch_scope_allows_043(destination_branch_id)
  )
  WITH CHECK (
    branch_scope_allows_043(source_branch_id)
    OR branch_scope_allows_043(destination_branch_id)
  );

ALTER TABLE cash_transfer_denomination_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_transfer_denomination_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cash_transfer_denomination_lines;
CREATE POLICY tenant_isolation ON cash_transfer_denomination_lines
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO schema_migrations (version, name)
VALUES (60, 'cash_transfers')
ON CONFLICT (version) DO NOTHING;

COMMIT;
