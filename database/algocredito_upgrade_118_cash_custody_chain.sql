-- AlgoCrédito 118: una sola cadena de custodia y libros que no mienten.
--
-- La auditoría adversarial posterior a la 117 encontró estados que el esquema
-- permitía y que ningún libro puede explicar:
--
--   * un faltante del cajero «compensado» sacando dinero del libro de bóveda,
--     donde ningún billete se movió, y acreditando 1100 en vez de 1105;
--   * un desembolso en efectivo contabilizado contra Bancos;
--   * el movimiento de caja de un desembolso marcado REVERSED por el reverso
--     genérico mientras el préstamo seguía DISBURSED;
--   * movimientos posteados en una fecha cuyo día de bóveda ya estaba cerrado;
--   * el oficial custodiando efectivo por dos circuitos (entregas y traspasos)
--     que no se veían entre sí, y sin libro de billetes propio;
--   * insumos del «esperado» —fondo inicial de la jornada, asignación de la
--     custodia, inventario de billetes del cajero— editables o borrables por
--     el rol de la aplicación.
--
-- Esta migración cierra lo que se puede cerrar en la base: tipos de operación
-- contable por origen y por método, libro de billetes del oficial, guardas
-- sobre los insumos, el candado del día cerrado y la clase de custodia de cada
-- diferencia. Lo que decide el servicio (qué libro compensa cada diferencia,
-- qué cuenta usa cada método) se apoya en estas piezas.
--
-- No toca datos operativos salvo para clasificar diferencias ya existentes y
-- para dar a cada empresa los mapeos nuevos sobre cuentas que ya tiene.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Tipos de operación contable por origen y por método.
--
-- Las cuentas ya existen (1100 bóveda, 1105 cajero, 1108 oficial, 1120
-- bancos, 1200 cartera, 4900 sobrantes, 5900 faltantes). Lo que faltaba era
-- distinguir en qué manos ocurre cada hecho. SHORTAGE/OVERAGE siguen siendo
-- los de bóveda; los de cajero y oficial son nuevos. LOAN_PAYMENT es el cobro
-- en efectivo; el bancario y el de tarjeta van aparte. LOAN_DISBURSEMENT es
-- el desembolso bancario; el de efectivo sale de la gaveta.
--
-- LOAN_PAYMENT_CARD no recibe mapeo por defecto: el plan no tiene cuenta de
-- compensación de tarjetas y no se inventa. Hasta que el contable la
-- configure, un cobro con tarjeta queda como operación sin mapear.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_operation_mappings
  DROP CONSTRAINT IF EXISTS accounting_mapping_operation_valid_063;
ALTER TABLE accounting_operation_mappings
  DROP CONSTRAINT IF EXISTS accounting_mapping_operation_valid_118;
ALTER TABLE accounting_operation_mappings
  ADD CONSTRAINT accounting_mapping_operation_valid_118 CHECK (
    operation_type IN (
      'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
      'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT',
      'LOAN_DISBURSEMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER',
      'OVERAGE', 'SHORTAGE', 'BANK_DEPOSIT', 'BANK_WITHDRAWAL',
      'CASHIER_SHORTAGE', 'CASHIER_OVERAGE', 'OFFICER_SHORTAGE', 'OFFICER_OVERAGE',
      'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD', 'LOAN_DISBURSEMENT_CASH'
    )
  );

ALTER TABLE accounting_journal_entries
  DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_063;
ALTER TABLE accounting_journal_entries
  DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_118;
ALTER TABLE accounting_journal_entries
  ADD CONSTRAINT accounting_entry_operation_valid_118 CHECK (
    operation_type IN (
      'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
      'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT',
      'LOAN_DISBURSEMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER',
      'OVERAGE', 'SHORTAGE', 'BANK_DEPOSIT', 'BANK_WITHDRAWAL',
      'CASHIER_CLOSURE', 'VAULT_CLOSURE',
      'CASHIER_SHORTAGE', 'CASHIER_OVERAGE', 'OFFICER_SHORTAGE', 'OFFICER_OVERAGE',
      'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD', 'LOAN_DISBURSEMENT_CASH'
    )
  );

-- Mapeos por defecto para las empresas que ya tienen plan de cuentas, sobre
-- sus propias cuentas. Una empresa sin plan no recibe nada: no lo tenía.
INSERT INTO accounting_operation_mappings (
  tenant_id, branch_id, operation_type, currency,
  debit_account_id, credit_account_id, change_reason, created_by
)
SELECT
  nuevo.tenant_id, NULL, nuevo.operation_type, nuevo.currency,
  nuevo.debit_account_id, nuevo.credit_account_id,
  'Mapeo por defecto instalado con la migración 118 (origen y método).',
  nuevo.created_by
FROM (
  SELECT
    plan.tenant_id,
    moneda.currency,
    regla.operation_type,
    (SELECT id FROM accounting_chart_of_accounts c
      WHERE c.tenant_id = plan.tenant_id AND c.code = regla.debit_code) AS debit_account_id,
    (SELECT id FROM accounting_chart_of_accounts c
      WHERE c.tenant_id = plan.tenant_id AND c.code = regla.credit_code) AS credit_account_id,
    (SELECT created_by FROM accounting_chart_of_accounts c
      WHERE c.tenant_id = plan.tenant_id ORDER BY c.created_at LIMIT 1) AS created_by
  FROM (SELECT DISTINCT tenant_id FROM accounting_chart_of_accounts) AS plan
  CROSS JOIN (VALUES
    ('CASHIER_SHORTAGE',       '5900', '1105'),
    ('CASHIER_OVERAGE',        '1105', '4900'),
    ('OFFICER_SHORTAGE',       '5900', '1108'),
    ('OFFICER_OVERAGE',        '1108', '4900'),
    ('LOAN_PAYMENT_BANK',      '1120', '1200'),
    ('LOAN_DISBURSEMENT_CASH', '1200', '1105')
  ) AS regla(operation_type, debit_code, credit_code)
  CROSS JOIN LATERAL (
    SELECT DISTINCT b.currency FROM branches b WHERE b.tenant_id = plan.tenant_id
    UNION
    SELECT o.currency FROM organizations o WHERE o.id = plan.tenant_id
  ) AS moneda
) AS nuevo
WHERE nuevo.debit_account_id IS NOT NULL
  AND nuevo.credit_account_id IS NOT NULL
  AND nuevo.created_by IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM accounting_operation_mappings m
     WHERE m.tenant_id = nuevo.tenant_id AND m.branch_id IS NULL
       AND m.operation_type = nuevo.operation_type
       AND m.currency = nuevo.currency
  );

-- ---------------------------------------------------------------------------
-- 2. Movimientos de caja: el compensatorio de una diferencia de cajero es un
--    movimiento de la propia jornada, y un movimiento atado a un hecho de
--    negocio nunca se marca REVERSED: se compensa desde su propio flujo.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_movements
  DROP CONSTRAINT IF EXISTS cash_movements_source_valid_116;
ALTER TABLE cash_movements
  DROP CONSTRAINT IF EXISTS cash_movements_source_valid_118;
ALTER TABLE cash_movements
  ADD CONSTRAINT cash_movements_source_valid_118 CHECK (
    source_type IS NULL OR source_type IN (
      'loan_disbursement', 'loan_disbursement_reversal',
      'cash_reconciliation_difference', 'cash_transfer_return'
    )
  );

CREATE OR REPLACE FUNCTION cash_movement_source_reversal_118() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'REVERSED' AND OLD.status <> 'REVERSED'
     AND OLD.source_type IS NOT NULL THEN
    RAISE EXCEPTION 'CASH_MOVEMENT_SOURCE_BOUND'
      USING ERRCODE = 'P0001',
            DETAIL = 'El movimiento pertenece a un hecho de negocio y solo se compensa desde su flujo.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_movement_source_reversal_118 ON cash_movements;
CREATE TRIGGER cash_movement_source_reversal_118
BEFORE UPDATE OF status ON cash_movements
FOR EACH ROW EXECUTE FUNCTION cash_movement_source_reversal_118();

-- ---------------------------------------------------------------------------
-- 3. Libro de billetes del cajero: nuevos orígenes y solo añadir.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_denomination_movements
  DROP CONSTRAINT IF EXISTS cash_denomination_movements_source_valid_116;
ALTER TABLE cash_denomination_movements
  DROP CONSTRAINT IF EXISTS cash_denomination_movements_source_valid_118;
ALTER TABLE cash_denomination_movements
  ADD CONSTRAINT cash_denomination_movements_source_valid_118 CHECK (
    source_type IN (
      'FUND_DELIVERY', 'PAYMENT_RECEIVED', 'PAYMENT_CHANGE', 'PAYMENT_VOID',
      'CASH_MOVEMENT', 'CASH_MOVEMENT_REVERSAL', 'CLOSURE_ADJUSTMENT',
      'LOAN_DISBURSEMENT', 'LOAN_DISBURSEMENT_REVERSAL',
      'CASH_TRANSFER', 'CASH_TRANSFER_RETURN', 'DIFFERENCE_COMPENSATION'
    )
  );

CREATE OR REPLACE FUNCTION cash_denomination_movement_guard_118() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_DENOMINATION_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'CASH_DENOMINATION_IMMUTABLE' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_denomination_movement_guard_118 ON cash_denomination_movements;
CREATE TRIGGER cash_denomination_movement_guard_118
BEFORE UPDATE OR DELETE ON cash_denomination_movements
FOR EACH ROW EXECUTE FUNCTION cash_denomination_movement_guard_118();

-- ---------------------------------------------------------------------------
-- 4. Libro de billetes del oficial.
--
-- El oficial también custodia efectivo físico y hasta aquí su «esperado» por
-- denominación era lo que él acababa de declarar. Este libro se alimenta de
-- la asignación de la bóveda, de cada entrega y devolución confirmada, de los
-- traspasos y de la devolución final; el cierre de custodia compara contra
-- él, no contra la declaración.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_officer_denomination_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  custody_id uuid NOT NULL,
  officer_user_id uuid NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  direction varchar(10) NOT NULL,
  quantity integer NOT NULL,
  source_type varchar(30) NOT NULL,
  source_id uuid NOT NULL,
  operational_date date NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT cash_officer_denomination_direction_118 CHECK (direction IN ('IN', 'OUT')),
  CONSTRAINT cash_officer_denomination_quantity_118 CHECK (quantity > 0),
  CONSTRAINT cash_officer_denomination_source_118 CHECK (
    source_type IN (
      'OFFICER_ALLOCATION', 'FUND_DELIVERY', 'FUND_RETURN',
      'CASH_TRANSFER', 'CASH_TRANSFER_RETURN', 'OFFICER_RETURN'
    )
  ),
  CONSTRAINT cash_officer_denomination_custody_fk_118
    FOREIGN KEY (tenant_id, custody_id)
    REFERENCES cash_officer_custodies (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_denomination_denomination_fk_118
    FOREIGN KEY (denomination_id) REFERENCES currency_denominations (id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_denomination_unique_118
    UNIQUE (tenant_id, custody_id, source_type, source_id, denomination_id)
);

CREATE INDEX IF NOT EXISTS cash_officer_denomination_custody_118
  ON cash_officer_denomination_movements (tenant_id, custody_id, denomination_id);

ALTER TABLE cash_officer_denomination_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_officer_denomination_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cash_officer_denomination_movements_tenant_118
  ON cash_officer_denomination_movements;
CREATE POLICY cash_officer_denomination_movements_tenant_118
  ON cash_officer_denomination_movements
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

CREATE OR REPLACE FUNCTION cash_officer_denomination_guard_118() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_OFFICER_DENOMINATION_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'CASH_OFFICER_DENOMINATION_IMMUTABLE' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_officer_denomination_guard_118
  ON cash_officer_denomination_movements;
CREATE TRIGGER cash_officer_denomination_guard_118
BEFORE UPDATE OR DELETE ON cash_officer_denomination_movements
FOR EACH ROW EXECUTE FUNCTION cash_officer_denomination_guard_118();

-- ---------------------------------------------------------------------------
-- 5. Insumos del esperado: lo que entra en el cálculo no se reescribe.
--
-- El fondo inicial de la jornada solo cambia mientras la jornada espera su
-- entrega (PENDING_FUNDING → OPEN al confirmarla). La asignación de la
-- custodia, su bóveda, su oficial y su moneda nacen con ella. Ninguna de las
-- dos se borra: la historia financiera se compensa, no se elimina.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_session_guard_118() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_SESSION_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.opening_amount <> OLD.opening_amount AND OLD.status <> 'PENDING_FUNDING' THEN
    RAISE EXCEPTION 'CASH_SESSION_OPENING_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.cash_register_id <> OLD.cash_register_id
     OR NEW.currency <> OLD.currency
     OR NEW.operational_date <> OLD.operational_date
     OR NEW.responsible_user_id <> OLD.responsible_user_id
     OR NEW.opened_by <> OLD.opened_by
     OR NEW.idempotency_key <> OLD.idempotency_key THEN
    RAISE EXCEPTION 'CASH_SESSION_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_session_guard_118 ON cash_sessions;
CREATE TRIGGER cash_session_guard_118
BEFORE UPDATE OR DELETE ON cash_sessions
FOR EACH ROW EXECUTE FUNCTION cash_session_guard_118();

CREATE OR REPLACE FUNCTION cash_officer_custody_guard_118() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_CUSTODY_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.vault_id <> OLD.vault_id
     OR NEW.officer_user_id <> OLD.officer_user_id
     OR NEW.currency <> OLD.currency
     OR NEW.operational_date <> OLD.operational_date
     OR NEW.vault_balance_at_open <> OLD.vault_balance_at_open
     OR NEW.allocation_percent <> OLD.allocation_percent
     OR NEW.allocated_amount <> OLD.allocated_amount
     OR NEW.policy_version_id <> OLD.policy_version_id
     OR NEW.opened_by <> OLD.opened_by
     OR NEW.idempotency_key <> OLD.idempotency_key THEN
    RAISE EXCEPTION 'CASH_CUSTODY_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_officer_custody_guard_118 ON cash_officer_custodies;
CREATE TRIGGER cash_officer_custody_guard_118
BEFORE UPDATE OR DELETE ON cash_officer_custodies
FOR EACH ROW EXECUTE FUNCTION cash_officer_custody_guard_118();

-- ---------------------------------------------------------------------------
-- 6. El día cerrado no recibe movimientos.
--
-- Un día de bóveda CLOSED es un conteo aceptado; una fecha operativa cerrada
-- (067) es un corte de la empresa. Ninguno de los dos admite un movimiento de
-- caja, de bóveda ni una entrega con esa fecha, venga de donde venga: la
-- reapertura de una jornada, un compensatorio o un reintento tardío.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_assert_business_day_open_118(
  p_tenant_id uuid, p_branch_id uuid, p_currency char(3), p_date date
) RETURNS void AS $$
DECLARE
  dia_cerrado boolean;
BEGIN
  IF operational_day_is_closed_067(p_tenant_id, p_date) THEN
    RAISE EXCEPTION 'CASH_OPERATIONAL_DAY_CLOSED'
      USING ERRCODE = 'P0001', CONSTRAINT = 'operational_day_closed_067',
            DETAIL = 'La fecha operativa ' || p_date || ' está cerrada.';
  END IF;
  SELECT EXISTS (
    SELECT 1
      FROM cash_vault_days dia
      JOIN cash_branch_vaults boveda
        ON boveda.tenant_id = dia.tenant_id AND boveda.id = dia.vault_id
     WHERE dia.tenant_id = p_tenant_id
       AND boveda.branch_id = p_branch_id
       AND boveda.currency = p_currency
       AND dia.business_date = p_date
       AND dia.status = 'CLOSED'
  ) INTO dia_cerrado;
  IF dia_cerrado THEN
    RAISE EXCEPTION 'CASH_VAULT_DAY_CLOSED'
      USING ERRCODE = 'P0001', CONSTRAINT = 'cash_vault_day_closed_118',
            DETAIL = 'El día de bóveda ' || p_date || ' ya fue cerrado.';
  END IF;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION cash_movement_business_day_118() RETURNS trigger AS $$
BEGIN
  PERFORM cash_assert_business_day_open_118(
    NEW.tenant_id, NEW.branch_id, NEW.currency, NEW.operational_date
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_movement_business_day_118 ON cash_movements;
CREATE TRIGGER cash_movement_business_day_118
BEFORE INSERT ON cash_movements
FOR EACH ROW EXECUTE FUNCTION cash_movement_business_day_118();

DROP TRIGGER IF EXISTS cash_fund_delivery_business_day_118 ON cash_fund_deliveries;
CREATE TRIGGER cash_fund_delivery_business_day_118
BEFORE INSERT ON cash_fund_deliveries
FOR EACH ROW EXECUTE FUNCTION cash_movement_business_day_118();

CREATE OR REPLACE FUNCTION cash_vault_movement_business_day_118() RETURNS trigger AS $$
DECLARE
  boveda record;
BEGIN
  SELECT branch_id, currency INTO boveda
    FROM cash_branch_vaults
   WHERE tenant_id = NEW.tenant_id AND id = NEW.vault_id;
  IF boveda.branch_id IS NOT NULL THEN
    PERFORM cash_assert_business_day_open_118(
      NEW.tenant_id, boveda.branch_id, boveda.currency, NEW.operational_date
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_vault_movement_business_day_118 ON cash_vault_movements;
CREATE TRIGGER cash_vault_movement_business_day_118
BEFORE INSERT ON cash_vault_movements
FOR EACH ROW EXECUTE FUNCTION cash_vault_movement_business_day_118();

-- ---------------------------------------------------------------------------
-- 7. Cada diferencia sabe en qué manos ocurrió.
--
-- custody_kind decide qué libro compensa: VAULT mueve la bóveda con sus
-- billetes; CASHIER ajusta la propia jornada; OFFICER solo asienta; TRANSIT
-- (recepción rechazada de un traspaso) se resuelve devolviendo el traspaso;
-- HANDOFF (entrega rechazada) deja constancia sin mover nada.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_reconciliation_differences
  ADD COLUMN IF NOT EXISTS custody_kind varchar(20),
  ADD COLUMN IF NOT EXISTS delivery_id uuid;

UPDATE cash_reconciliation_differences AS diferencia
   SET custody_kind = CASE diferencia.origin
     WHEN 'CASHIER_CLOSURE' THEN 'CASHIER'
     WHEN 'OFFICER_CLOSURE' THEN 'OFFICER'
     WHEN 'VAULT_CLOSURE' THEN 'VAULT'
     WHEN 'DENOMINATION_COUNT' THEN 'VAULT'
     WHEN 'CASH_TRANSFER' THEN 'TRANSIT'
     WHEN 'SURPRISE_AUDIT' THEN coalesce((
       SELECT CASE arqueo.audit_type
                WHEN 'CASHIER' THEN 'CASHIER'
                WHEN 'OFFICER' THEN 'OFFICER'
                ELSE 'VAULT'
              END
         FROM cash_audits arqueo
        WHERE arqueo.tenant_id = diferencia.tenant_id
          AND arqueo.id = diferencia.audit_id
     ), 'VAULT')
     ELSE 'VAULT'
   END
 WHERE diferencia.custody_kind IS NULL;

ALTER TABLE cash_reconciliation_differences
  ALTER COLUMN custody_kind SET NOT NULL;

-- Quien inserte una diferencia sin decir en qué manos ocurrió recibe la clase
-- que dicta su origen; un arqueo la toma del tipo de arqueo. Así ningún
-- camino antiguo deja el expediente sin libro que lo compense.
CREATE OR REPLACE FUNCTION cash_difference_custody_kind_118() RETURNS trigger AS $$
BEGIN
  IF NEW.custody_kind IS NULL THEN
    NEW.custody_kind := CASE NEW.origin
      WHEN 'CASHIER_CLOSURE' THEN 'CASHIER'
      WHEN 'OFFICER_CLOSURE' THEN 'OFFICER'
      WHEN 'CASH_TRANSFER' THEN 'TRANSIT'
      WHEN 'FUND_DELIVERY' THEN 'HANDOFF'
      WHEN 'SURPRISE_AUDIT' THEN coalesce((
        SELECT CASE arqueo.audit_type
                 WHEN 'CASHIER' THEN 'CASHIER'
                 WHEN 'OFFICER' THEN 'OFFICER'
                 ELSE 'VAULT'
               END
          FROM cash_audits arqueo
         WHERE arqueo.tenant_id = NEW.tenant_id AND arqueo.id = NEW.audit_id
      ), 'VAULT')
      ELSE 'VAULT'
    END;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_difference_custody_kind_118 ON cash_reconciliation_differences;
CREATE TRIGGER cash_difference_custody_kind_118
BEFORE INSERT ON cash_reconciliation_differences
FOR EACH ROW EXECUTE FUNCTION cash_difference_custody_kind_118();

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_custody_kind_118;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_custody_kind_118 CHECK (
    custody_kind IN ('VAULT', 'CASHIER', 'OFFICER', 'TRANSIT', 'HANDOFF')
  );

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_delivery_fk_118;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_delivery_fk_118
  FOREIGN KEY (tenant_id, delivery_id)
  REFERENCES cash_fund_deliveries (tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_origin_kind_valid_062;
ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_origin_kind_valid_118;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_origin_kind_valid_118 CHECK (
    origin IN (
      'CASHIER_CLOSURE', 'OFFICER_CLOSURE', 'VAULT_CLOSURE', 'SURPRISE_AUDIT',
      'CASH_TRANSFER', 'DENOMINATION_COUNT', 'FUND_DELIVERY'
    )
  );

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_reconciliation_origin_valid_061;
ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_reconciliation_origin_valid_118;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_reconciliation_origin_valid_118 CHECK (
    CASE origin
      WHEN 'CASHIER_CLOSURE' THEN closure_id IS NOT NULL AND closure_line_id IS NOT NULL
      WHEN 'SURPRISE_AUDIT' THEN audit_id IS NOT NULL
      WHEN 'CASH_TRANSFER' THEN transfer_id IS NOT NULL
      WHEN 'OFFICER_CLOSURE' THEN vault_id IS NOT NULL
      WHEN 'VAULT_CLOSURE' THEN vault_id IS NOT NULL
      WHEN 'FUND_DELIVERY' THEN delivery_id IS NOT NULL
      ELSE true
    END
  );

CREATE INDEX IF NOT EXISTS cash_differences_branch_open_118
  ON cash_reconciliation_differences (tenant_id, branch_id, status);

-- ---------------------------------------------------------------------------
-- 8. Un traspaso que sale de un oficial o le llega pertenece a su custodia.
--
-- Sin este vínculo, la disponibilidad del oficial no veía los traspasos y el
-- mismo efectivo podía entregarse dos veces: una por entrega y otra por
-- traspaso. La custodia se fija al solicitar (oficial que envía) o al recibir
-- (oficial que recibe) y desde entonces entra en su disponibilidad.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_transfers
  ADD COLUMN IF NOT EXISTS custody_id uuid;
ALTER TABLE cash_transfers
  DROP CONSTRAINT IF EXISTS cash_transfers_custody_fk_118;
ALTER TABLE cash_transfers
  ADD CONSTRAINT cash_transfers_custody_fk_118
  FOREIGN KEY (tenant_id, custody_id)
  REFERENCES cash_officer_custodies (tenant_id, id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS cash_transfers_custody_118
  ON cash_transfers (tenant_id, custody_id) WHERE custody_id IS NOT NULL;

INSERT INTO schema_migrations(version,name)
VALUES(118,'cash_custody_chain') ON CONFLICT(version) DO NOTHING;
COMMIT;
