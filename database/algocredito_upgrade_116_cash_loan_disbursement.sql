-- AlgoCrédito 116: el desembolso en efectivo existe y sale de una caja.
--
-- Hasta aquí `loan_disbursements` no tenía método, ni importe, ni moneda, ni
-- vínculo con caja: confirmar un desembolso generaba el asiento contable y
-- nada más. Entregar RD$ 200,000 en billetes dejaba la gaveta intacta en el
-- libro, y al cajero solo le quedaba reflejarlo como una salida genérica —el
-- ajuste comodín que hace que una caja «cuadre» sin que nadie sepa por qué—.
--
-- Desde aquí un desembolso en efectivo es una sola operación: el desembolso,
-- la salida de caja con sus billetes y el asiento, en la misma transacción y
-- apuntándose entre sí. Ni el préstamo queda desembolsado si falla la caja,
-- ni existe una salida de caja de desembolso sin desembolso que la explique.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- Origen de cada movimiento de caja.
--
-- El libro de billetes del cajero ya llevaba source_type/source_id; el libro
-- de dinero no. Sin él, la salida de un desembolso es indistinguible de un
-- gasto autorizado salvo por el texto del motivo.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_movements
  ADD COLUMN IF NOT EXISTS source_type varchar(40),
  ADD COLUMN IF NOT EXISTS source_id uuid;

ALTER TABLE cash_movements
  DROP CONSTRAINT IF EXISTS cash_movements_type_valid_048,
  DROP CONSTRAINT IF EXISTS cash_movements_type_valid_116;
ALTER TABLE cash_movements
  ADD CONSTRAINT cash_movements_type_valid_116 CHECK (
    movement_type IN (
      'ADDITIONAL_FUND',
      'WITHDRAWAL',
      'AUTHORIZED_EXPENSE',
      'DEPOSIT',
      'FORMAL_ADJUSTMENT',
      'LOAN_DISBURSEMENT',
      'OTHER'
    )
  );

ALTER TABLE cash_movements DROP CONSTRAINT IF EXISTS cash_movements_source_valid_116;
ALTER TABLE cash_movements
  ADD CONSTRAINT cash_movements_source_valid_116 CHECK (
    source_type IS NULL OR source_type IN (
      'loan_disbursement',
      'loan_disbursement_reversal'
    )
  );

-- Un desembolso solo sale de caja hacia afuera, y solo con su origen delante.
-- Su reverso entra, y también lo dice.
ALTER TABLE cash_movements DROP CONSTRAINT IF EXISTS cash_movements_disbursement_link_116;
ALTER TABLE cash_movements
  ADD CONSTRAINT cash_movements_disbursement_link_116 CHECK (
    movement_type <> 'LOAN_DISBURSEMENT'
    OR (
      source_id IS NOT NULL
      AND (
        (source_type = 'loan_disbursement' AND direction = 'OUTFLOW')
        OR (source_type = 'loan_disbursement_reversal' AND direction = 'INFLOW')
      )
    )
  );

-- Un desembolso produce como mucho una salida y como mucho un reverso: el
-- doble clic y el reintento no pueden vaciar la caja dos veces.
CREATE UNIQUE INDEX IF NOT EXISTS cash_movements_one_per_source_116
  ON cash_movements (tenant_id, source_type, source_id)
  WHERE source_type IS NOT NULL;

CREATE INDEX IF NOT EXISTS cash_movements_source_116
  ON cash_movements (tenant_id, source_type, source_id);

-- ---------------------------------------------------------------------------
-- El desembolso: método, importe y, cuando es efectivo, de qué caja salió.
-- ---------------------------------------------------------------------------
ALTER TABLE loan_disbursements
  ADD COLUMN IF NOT EXISTS method varchar(12) NOT NULL DEFAULT 'TRANSFER',
  ADD COLUMN IF NOT EXISTS amount numeric(18,2),
  ADD COLUMN IF NOT EXISTS currency char(3),
  ADD COLUMN IF NOT EXISTS branch_id uuid,
  ADD COLUMN IF NOT EXISTS cash_session_id uuid,
  ADD COLUMN IF NOT EXISTS cash_register_id uuid,
  ADD COLUMN IF NOT EXISTS cash_movement_id uuid;

-- Los desembolsos anteriores no tenían importe registrado: se toma el que
-- siempre tuvieron, el capital del préstamo. No se inventa nada ni se altera
-- ninguna decisión pasada; se escribe lo que ya era cierto.
UPDATE loan_disbursements disbursement
   SET amount = loan.principal,
       currency = loan.currency,
       branch_id = coalesce(loan.servicing_branch_id, loan.origin_branch_id)
  FROM loans loan
 WHERE loan.tenant_id = disbursement.tenant_id
   AND loan.id = disbursement.loan_id
   AND disbursement.amount IS NULL;

ALTER TABLE loan_disbursements
  DROP CONSTRAINT IF EXISTS loan_disbursements_method_valid_116,
  DROP CONSTRAINT IF EXISTS loan_disbursements_cash_link_116,
  DROP CONSTRAINT IF EXISTS loan_disbursements_amount_positive_116,
  DROP CONSTRAINT IF EXISTS loan_disbursements_session_fk_116,
  DROP CONSTRAINT IF EXISTS loan_disbursements_register_fk_116,
  DROP CONSTRAINT IF EXISTS loan_disbursements_movement_fk_116,
  DROP CONSTRAINT IF EXISTS loan_disbursements_branch_fk_116;

ALTER TABLE loan_disbursements
  ADD CONSTRAINT loan_disbursements_method_valid_116 CHECK (
    method IN ('CASH', 'TRANSFER', 'CHECK')
  ),
  ADD CONSTRAINT loan_disbursements_amount_positive_116 CHECK (
    amount IS NULL OR amount > 0
  ),
  /*
   * Lo que se sabe al escribir la fila.
   *
   * La caja y el movimiento todavía no: el movimiento necesita el
   * identificador del desembolso como origen, así que el desembolso se escribe
   * primero y se completa después, dentro de la misma transacción. Que esté
   * completo al final lo exige la guarda diferida de más abajo, que es el
   * único sitio desde el que se puede comprobar.
   *
   * Por el otro lado sí es inmediato: un desembolso que no es en efectivo no
   * puede llevar caja ni movimiento, para que nadie los use como adorno.
   */
  ADD CONSTRAINT loan_disbursements_cash_link_116 CHECK (
    (
      method = 'CASH'
      AND branch_id IS NOT NULL
      AND amount IS NOT NULL
      AND currency IS NOT NULL
    )
    OR (
      method <> 'CASH'
      AND cash_session_id IS NULL
      AND cash_register_id IS NULL
      AND cash_movement_id IS NULL
    )
  ),
  ADD CONSTRAINT loan_disbursements_branch_fk_116
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT loan_disbursements_session_fk_116
    FOREIGN KEY (tenant_id, cash_session_id)
    REFERENCES cash_sessions(tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT loan_disbursements_register_fk_116
    FOREIGN KEY (tenant_id, cash_register_id)
    REFERENCES cash_registers(tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT loan_disbursements_movement_fk_116
    FOREIGN KEY (tenant_id, cash_movement_id)
    REFERENCES cash_movements(tenant_id, id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS loan_disbursements_cash_session_116
  ON loan_disbursements (tenant_id, cash_session_id)
  WHERE cash_session_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- El desembolso en efectivo termina con su movimiento de caja, o no termina.
--
-- Diferido: el desembolso se escribe antes que el movimiento, porque el
-- movimiento necesita su identificador como origen. Al cerrar la transacción
-- la fila tiene que estar completa; si el movimiento falló, el desembolso
-- entero se deshace y el préstamo no queda DISBURSED.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION loan_disbursement_cash_complete_116() RETURNS trigger AS $$
DECLARE
  fila loan_disbursements%ROWTYPE;
BEGIN
  /*
   * Se relee la fila, no se usa NEW.
   *
   * Un disparador diferido conserva la imagen del momento en que ocurrió el
   * evento, y en ese momento el desembolso todavía no tiene su movimiento: se
   * escribe primero para que el movimiento pueda apuntarlo como origen, y se
   * completa después. Mirar NEW haría fallar siempre la inserción y volvería
   * imposible la única secuencia que puede funcionar. Lo que hay que
   * comprobar al cerrar la transacción es cómo quedó la fila, no cómo nació.
   */
  SELECT * INTO fila FROM loan_disbursements
   WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  IF NOT FOUND THEN
    -- Se deshizo dentro de la misma transacción: no hay nada que exigir.
    RETURN NULL;
  END IF;

  IF fila.method <> 'CASH' OR fila.status <> 'CONFIRMED' THEN
    RETURN NULL;
  END IF;
  IF fila.cash_movement_id IS NULL
     OR fila.cash_session_id IS NULL
     OR fila.cash_register_id IS NULL THEN
    RAISE EXCEPTION 'LOAN_DISBURSEMENT_CASH_MOVEMENT_MISSING' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM cash_movements movement
     WHERE movement.tenant_id = fila.tenant_id
       AND movement.id = fila.cash_movement_id
       AND movement.movement_type = 'LOAN_DISBURSEMENT'
       AND movement.direction = 'OUTFLOW'
       AND movement.source_type = 'loan_disbursement'
       AND movement.source_id = fila.id
       AND movement.cash_session_id = fila.cash_session_id
       AND movement.amount = fila.amount
  ) THEN
    RAISE EXCEPTION 'LOAN_DISBURSEMENT_CASH_MOVEMENT_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS loan_disbursement_cash_complete_116 ON loan_disbursements;
CREATE CONSTRAINT TRIGGER loan_disbursement_cash_complete_116
AFTER INSERT OR UPDATE ON loan_disbursements
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION loan_disbursement_cash_complete_116();

-- ---------------------------------------------------------------------------
-- Denominaciones del desembolso en el libro de billetes del cajero.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_denomination_movements
  DROP CONSTRAINT IF EXISTS cash_denomination_movements_source_valid_054;
ALTER TABLE cash_denomination_movements
  DROP CONSTRAINT IF EXISTS cash_denomination_movements_source_valid_116;
ALTER TABLE cash_denomination_movements
  ADD CONSTRAINT cash_denomination_movements_source_valid_116 CHECK (
    source_type IN (
      'FUND_DELIVERY',
      'PAYMENT_RECEIVED',
      'PAYMENT_CHANGE',
      'CASH_MOVEMENT',
      'CASH_MOVEMENT_REVERSAL',
      'CLOSURE_ADJUSTMENT',
      'LOAN_DISBURSEMENT',
      'LOAN_DISBURSEMENT_REVERSAL'
    )
  );

INSERT INTO schema_migrations(version,name)
VALUES(116,'cash_loan_disbursement') ON CONFLICT(version) DO NOTHING;
COMMIT;
