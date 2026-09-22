-- AlgoCredito 113: el libro de efectivo deja de admitir reescritura.
--
-- Las transferencias, las diferencias y los asientos contables ya tenían
-- guardas en PostgreSQL: una fila confirmada no se edita ni se borra, y el
-- estado solo avanza por el camino previsto. Los dos libros que realmente
-- mueven el saldo —los movimientos de caja y los de bóveda— no las tenían.
-- El saldo de una bóveda es la suma de sus movimientos, así que un UPDATE
-- sobre el importe de una fila POSTED cambia el saldo sin dejar rastro, y un
-- DELETE lo cambia sin dejar ni la fila. Que la aplicación nunca lo haga no
-- es lo mismo que no poder hacerse: la corrección de un movimiento es un
-- reverso más un movimiento nuevo, y eso es lo que se fija aquí.
--
-- Las entregas de fondo y los cierres de jornada se blindan por lo mismo:
-- son la prueba de quién entregó, quién contó y qué se declaró.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- Movimientos de caja.
--
-- Lo único que puede cambiar en una fila ya escrita es pasar de POSTED a
-- REVERSED con su motivo, su autor y su fecha. Todo lo demás —importe,
-- dirección, sesión, fecha operativa— es el hecho económico.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_movement_guard_113() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_MOVEMENT_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.cash_session_id <> OLD.cash_session_id
     OR NEW.movement_type <> OLD.movement_type
     OR NEW.direction <> OLD.direction
     OR NEW.amount <> OLD.amount
     OR NEW.currency <> OLD.currency
     OR NEW.operational_date <> OLD.operational_date
     OR NEW.created_by <> OLD.created_by
     OR NEW.created_at <> OLD.created_at
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.original_movement_id IS DISTINCT FROM OLD.original_movement_id THEN
    RAISE EXCEPTION 'CASH_MOVEMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status <> NEW.status THEN
    IF OLD.status <> 'POSTED' OR NEW.status <> 'REVERSED' THEN
      RAISE EXCEPTION 'CASH_MOVEMENT_INVALID_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_movement_guard_113 ON cash_movements;
CREATE TRIGGER cash_movement_guard_113
BEFORE UPDATE OR DELETE ON cash_movements
FOR EACH ROW EXECUTE FUNCTION cash_movement_guard_113();

-- ---------------------------------------------------------------------------
-- Movimientos de bóveda: el libro del que sale el saldo de la custodia
-- central de la sucursal.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_vault_movement_guard_113() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_VAULT_MOVEMENT_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.vault_id <> OLD.vault_id
     OR NEW.currency <> OLD.currency
     OR NEW.movement_type <> OLD.movement_type
     OR NEW.direction <> OLD.direction
     OR NEW.amount <> OLD.amount
     OR NEW.operational_date <> OLD.operational_date
     OR NEW.created_by <> OLD.created_by
     OR NEW.created_at <> OLD.created_at
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.related_custody_id IS DISTINCT FROM OLD.related_custody_id
     OR NEW.original_movement_id IS DISTINCT FROM OLD.original_movement_id THEN
    RAISE EXCEPTION 'CASH_VAULT_MOVEMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status <> NEW.status THEN
    IF OLD.status <> 'POSTED' OR NEW.status <> 'REVERSED' THEN
      RAISE EXCEPTION 'CASH_VAULT_MOVEMENT_INVALID_TRANSITION'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_vault_movement_guard_113 ON cash_vault_movements;
CREATE TRIGGER cash_vault_movement_guard_113
BEFORE UPDATE OR DELETE ON cash_vault_movements
FOR EACH ROW EXECUTE FUNCTION cash_vault_movement_guard_113();

-- ---------------------------------------------------------------------------
-- Entregas de fondo: la cadena de custodia entre el oficial y el cajero.
--
-- Cambia el estado y quien lo cambia; nunca el monto, las partes ni la caja.
-- Una entrega confirmada, rechazada o cancelada ya no se mueve más.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_fund_delivery_guard_113() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_FUND_DELIVERY_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.custody_id <> OLD.custody_id
     OR NEW.cash_session_id <> OLD.cash_session_id
     OR NEW.cash_register_id <> OLD.cash_register_id
     OR NEW.officer_user_id <> OLD.officer_user_id
     OR NEW.cashier_user_id <> OLD.cashier_user_id
     OR NEW.currency <> OLD.currency
     OR NEW.delivery_type <> OLD.delivery_type
     OR NEW.direction <> OLD.direction
     OR NEW.amount <> OLD.amount
     OR NEW.operational_date <> OLD.operational_date
     OR NEW.delivery_code <> OLD.delivery_code
     OR NEW.registered_by <> OLD.registered_by
     OR NEW.idempotency_key <> OLD.idempotency_key THEN
    RAISE EXCEPTION 'CASH_FUND_DELIVERY_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status <> NEW.status THEN
    IF OLD.status <> 'PENDING_CONFIRMATION' THEN
      RAISE EXCEPTION 'CASH_FUND_DELIVERY_ALREADY_CLOSED' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status NOT IN ('CONFIRMED', 'REJECTED', 'CANCELLED') THEN
      RAISE EXCEPTION 'CASH_FUND_DELIVERY_INVALID_TRANSITION'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_fund_delivery_guard_113 ON cash_fund_deliveries;
CREATE TRIGGER cash_fund_delivery_guard_113
BEFORE UPDATE OR DELETE ON cash_fund_deliveries
FOR EACH ROW EXECUTE FUNCTION cash_fund_delivery_guard_113();

-- ---------------------------------------------------------------------------
-- Declaraciones de cierre: lo que el cajero contó y declaró.
--
-- Una declaración corregida no se edita: se envía otra revisión y la anterior
-- queda SUPERSEDED. Los importes de la revisión enviada son la prueba.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_session_closure_guard_113() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_CLOSURE_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.cash_session_id <> OLD.cash_session_id
     OR NEW.revision <> OLD.revision
     OR NEW.expected_total <> OLD.expected_total
     OR NEW.declared_total <> OLD.declared_total
     OR NEW.difference_total <> OLD.difference_total
     OR NEW.payment_count <> OLD.payment_count
     OR NEW.submitted_by <> OLD.submitted_by
     OR NEW.submitted_at <> OLD.submitted_at
     OR NEW.snapshot::text <> OLD.snapshot::text THEN
    RAISE EXCEPTION 'CASH_CLOSURE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  -- Una declaración rechazada todavía puede quedar SUPERSEDED cuando el
  -- cajero envía la revisión siguiente: ese es el circuito normal de
  -- corrección. Lo que ya no se mueve es lo aprobado o lo cerrado.
  IF OLD.status <> NEW.status THEN
    IF OLD.status IN ('APPROVED', 'SUPERSEDED', 'CLOSED_DIRECT') THEN
      RAISE EXCEPTION 'CASH_CLOSURE_ALREADY_CLOSED' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status = 'REJECTED' AND NEW.status <> 'SUPERSEDED' THEN
      RAISE EXCEPTION 'CASH_CLOSURE_ALREADY_CLOSED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_session_closure_guard_113 ON cash_session_closures;
CREATE TRIGGER cash_session_closure_guard_113
BEFORE UPDATE OR DELETE ON cash_session_closures
FOR EACH ROW EXECUTE FUNCTION cash_session_closure_guard_113();

INSERT INTO schema_migrations(version,name)
VALUES(113,'cash_ledger_immutability') ON CONFLICT(version) DO NOTHING;
COMMIT;
