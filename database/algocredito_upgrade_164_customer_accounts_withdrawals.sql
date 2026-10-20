-- Cuentas de Clientes, fase 2C: retiros en efectivo.
--
-- Un retiro es la salida física de efectivo de la caja del cajero hacia el
-- titular de la cuenta. Se confirma completo o no se confirma: movimiento de
-- Caja de egreso (EG global, billetes con existencias), hecho contable y asiento
-- (débito pasivo de depósitos de clientes, crédito caja del cajero; nunca
-- gasto), débito CASH_WITHDRAWAL del subledger, comprobante MOV y auditoría, en
-- la misma transacción. La base exige que las piezas existan juntas.
--
-- Cuando el importe alcanza el umbral de doble control del producto, el retiro
-- es una solicitud: reserva operativa de los fondos (162), aprobación por otra
-- persona y ejecución posterior que consume la reserva exactamente una vez.
-- Mientras está pendiente no hay efectivo, EG, asiento ni débito.
--
-- Ampliaciones protegidas autorizadas por el propietario (2026-10-19): solo se
-- añaden valores a restricciones existentes (mismo nombre, para que sus
-- verificaciones históricas sigan reconociéndolas) y se habilita CASH_WITHDRAWAL.
-- Ningún valor existente cambia. accounting_line_guard_124, los roles contables,
-- préstamos, pagos, allocations, mora, amortización, cierres y recibos no
-- cambian. Las migraciones 120–163 no se editan.
\set ON_ERROR_STOP on
BEGIN;

-- 1. Caja: tipo y origen propios del retiro de cliente (salida).
ALTER TABLE cash_movements DROP CONSTRAINT IF EXISTS cash_movements_type_valid_116;
ALTER TABLE cash_movements ADD CONSTRAINT cash_movements_type_valid_116 CHECK (movement_type IN (
  'ADDITIONAL_FUND', 'WITHDRAWAL', 'AUTHORIZED_EXPENSE', 'DEPOSIT', 'FORMAL_ADJUSTMENT', 'LOAN_DISBURSEMENT', 'OTHER',
  'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_ACCOUNT_WITHDRAWAL'));
ALTER TABLE cash_movements DROP CONSTRAINT IF EXISTS cash_movements_source_valid_118;
ALTER TABLE cash_movements ADD CONSTRAINT cash_movements_source_valid_118 CHECK (source_type IS NULL OR source_type IN (
  'loan_disbursement', 'loan_disbursement_reversal', 'cash_reconciliation_difference', 'cash_transfer_return',
  'customer_account_deposit', 'customer_account_withdrawal'));
-- El tipo y su origen van siempre juntos y el retiro siempre sale.
ALTER TABLE cash_movements DROP CONSTRAINT IF EXISTS cash_movements_account_withdrawal_link_164;
ALTER TABLE cash_movements ADD CONSTRAINT cash_movements_account_withdrawal_link_164 CHECK (
  (movement_type = 'CUSTOMER_ACCOUNT_WITHDRAWAL') = (source_type IS NOT DISTINCT FROM 'customer_account_withdrawal')
  AND (movement_type <> 'CUSTOMER_ACCOUNT_WITHDRAWAL' OR (direction = 'OUTFLOW' AND source_id IS NOT NULL)));
ALTER TABLE cash_denomination_movements DROP CONSTRAINT IF EXISTS cash_denomination_movements_source_valid_118;
ALTER TABLE cash_denomination_movements ADD CONSTRAINT cash_denomination_movements_source_valid_118 CHECK (source_type IN (
  'FUND_DELIVERY', 'PAYMENT_RECEIVED', 'PAYMENT_CHANGE', 'PAYMENT_VOID', 'CASH_MOVEMENT', 'CASH_MOVEMENT_REVERSAL',
  'CLOSURE_ADJUSTMENT', 'LOAN_DISBURSEMENT', 'LOAN_DISBURSEMENT_REVERSAL', 'CASH_TRANSFER', 'CASH_TRANSFER_RETURN',
  'DIFFERENCE_COMPENSATION', 'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_DEPOSIT_CHANGE', 'CUSTOMER_ACCOUNT_WITHDRAWAL'));

-- 2. Contabilidad: la operación se asienta con cuentas resueltas por rol y su
--    origen es el movimiento de Caja, como el depósito.
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_140;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_operation_valid_140 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_SHORTAGE', 'CASHIER_OVERAGE',
  'OFFICER_SHORTAGE', 'OFFICER_OVERAGE', 'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD',
  'LOAN_DISBURSEMENT_CASH', 'LOAN_WORKOUT', 'PAYROLL_ACCRUAL',
  'LOAN_BRANCH_TRANSFER', 'LOAN_PAYMENT_RECLASSIFICATION',
  'CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT', 'LEGACY_CASH_REGULARIZATION',
  'MANUAL_JOURNAL', 'OPENING_BALANCE',
  'LOAN_INTEREST_ACCRUAL', 'LOAN_LATE_FEE_ACCRUAL', 'LOAN_FEE_RECOGNITION',
  'LOAN_FEE_AMORTIZATION', 'LOAN_CAPITALIZATION_REALIZATION', 'LOAN_CREDIT_LOSS_PROVISION',
  'LOAN_CHARGE_OFF', 'OPERATIONAL_EXPENSE', 'OPERATIONAL_EXPENSE_PAYMENT', 'PAYROLL_PAYMENT',
  'FISCAL_YEAR_CLOSE', 'FISCAL_YEAR_RESULT_TRANSFER', 'ADOPTION_OPENING',
  'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_ACCOUNT_WITHDRAWAL'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_140;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_operation_valid_140 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_CLOSURE', 'VAULT_CLOSURE',
  'CASHIER_SHORTAGE', 'CASHIER_OVERAGE', 'OFFICER_SHORTAGE', 'OFFICER_OVERAGE',
  'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD', 'LOAN_DISBURSEMENT_CASH',
  'LOAN_WORKOUT', 'PAYROLL_ACCRUAL', 'LOAN_BRANCH_TRANSFER', 'LOAN_PAYMENT_RECLASSIFICATION',
  'CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT', 'LEGACY_CASH_REGULARIZATION',
  'MANUAL_JOURNAL', 'OPENING_BALANCE',
  'LOAN_INTEREST_ACCRUAL', 'LOAN_LATE_FEE_ACCRUAL', 'LOAN_FEE_RECOGNITION',
  'LOAN_FEE_AMORTIZATION', 'LOAN_CAPITALIZATION_REALIZATION', 'LOAN_CREDIT_LOSS_PROVISION',
  'LOAN_CHARGE_OFF', 'OPERATIONAL_EXPENSE', 'OPERATIONAL_EXPENSE_PAYMENT', 'PAYROLL_PAYMENT',
  'FISCAL_YEAR_CLOSE', 'FISCAL_YEAR_RESULT_TRANSFER', 'ADOPTION_OPENING',
  'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_ACCOUNT_WITHDRAWAL'
));

-- 3. El retiro: solicitud (con aprobación) o retiro directo. Une las piezas de
--    su ejecución; no guarda saldo. Su estado solo avanza por las transiciones
--    que valida la guarda; una vez terminal no cambia.
CREATE TABLE IF NOT EXISTS customer_account_withdrawals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  client_id uuid NOT NULL,
  account_branch_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  requires_approval boolean NOT NULL,
  approval_threshold numeric(18,2) CHECK (approval_threshold IS NULL OR approval_threshold > 0),
  status varchar(20) NOT NULL CHECK (status IN ('PENDING_APPROVAL','APPROVED','REJECTED','EXPIRED','CANCELLED','EXECUTED')),
  hold_id uuid,
  expires_at timestamptz,
  description varchar(500),
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_reason varchar(1000),
  closed_by uuid REFERENCES users(id),
  closed_at timestamptz,
  close_reason varchar(1000),
  executed_by uuid REFERENCES users(id),
  executed_at timestamptz,
  cash_branch_id uuid,
  operational_date date,
  cash_session_id uuid,
  cash_register_id uuid,
  custodian_user_id uuid REFERENCES users(id),
  cash_movement_id uuid,
  cash_sequence_code varchar(50) CHECK (cash_sequence_code IS NULL OR length(btrim(cash_sequence_code)) > 0),
  accounting_event_id uuid,
  journal_entry_id uuid,
  account_movement_id uuid,
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  execution_key uuid,
  execution_fingerprint char(64) CHECK (execution_fingerprint IS NULL OR execution_fingerprint ~ '^[0-9a-f]{64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, execution_key),
  UNIQUE (tenant_id, hold_id),
  UNIQUE (tenant_id, cash_movement_id),
  UNIQUE (tenant_id, accounting_event_id),
  UNIQUE (tenant_id, journal_entry_id),
  UNIQUE (tenant_id, account_movement_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, account_branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, hold_id) REFERENCES customer_account_holds(tenant_id, id),
  FOREIGN KEY (tenant_id, cash_branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_sessions(tenant_id, id),
  FOREIGN KEY (tenant_id, cash_register_id) REFERENCES cash_registers(tenant_id, id),
  FOREIGN KEY (tenant_id, cash_movement_id) REFERENCES cash_movements(tenant_id, id),
  FOREIGN KEY (tenant_id, accounting_event_id) REFERENCES accounting_events(tenant_id, id),
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES accounting_journal_entries(tenant_id, id),
  FOREIGN KEY (tenant_id, account_movement_id) REFERENCES customer_account_movements(tenant_id, id),
  -- Con aprobación hay reserva y vencimiento; sin ella el retiro nace ejecutado.
  CHECK (requires_approval = (hold_id IS NOT NULL)),
  CHECK (requires_approval = (expires_at IS NOT NULL)),
  CHECK (requires_approval OR status = 'EXECUTED'),
  -- Las piezas de la ejecución existen todas juntas y solo en EXECUTED.
  CHECK (num_nulls(executed_by, executed_at, cash_branch_id, operational_date, cash_session_id, cash_register_id,
           custodian_user_id, cash_movement_id, cash_sequence_code, accounting_event_id, journal_entry_id,
           account_movement_id, execution_key, execution_fingerprint) IN (0, 14)),
  CHECK ((status = 'EXECUTED') = (cash_movement_id IS NOT NULL)),
  -- Segregación: quien aprueba no solicitó ni entrega el efectivo.
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK (decided_by IS NULL OR executed_by IS NULL OR decided_by <> executed_by),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (status <> 'APPROVED' OR decided_by IS NOT NULL),
  CHECK (status <> 'REJECTED' OR (decided_by IS NOT NULL AND length(btrim(coalesce(decision_reason, ''))) >= 3)),
  CHECK (status <> 'CANCELLED' OR (closed_by IS NOT NULL AND length(btrim(coalesce(close_reason, ''))) >= 3)),
  CHECK ((status IN ('CANCELLED','EXPIRED')) = (closed_at IS NOT NULL)),
  CHECK (status <> 'EXPIRED' OR closed_by IS NULL)
);
CREATE INDEX IF NOT EXISTS customer_account_withdrawals_account_164
  ON customer_account_withdrawals (tenant_id, account_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS customer_account_withdrawals_pending_164
  ON customer_account_withdrawals (tenant_id, status, expires_at) WHERE status IN ('PENDING_APPROVAL','APPROVED');
CREATE INDEX IF NOT EXISTS customer_account_withdrawals_day_164
  ON customer_account_withdrawals (tenant_id, account_id, operational_date) WHERE status = 'EXECUTED';
COMMENT ON TABLE customer_account_withdrawals IS
  'Retiros en efectivo de cuentas de clientes (164): solicitud con reserva y aprobación independiente, o retiro directo; la ejecución une movimiento de Caja, EG, hecho contable, asiento, débito del subledger y comprobante.';

-- 4. Comprobante del retiro: copia inmutable de lo emitido (serie MOV común).
CREATE TABLE IF NOT EXISTS customer_account_withdrawal_vouchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  withdrawal_id uuid NOT NULL,
  document_type varchar(20) NOT NULL DEFAULT 'ACCOUNT_WITHDRAWAL' CHECK (document_type IN ('ACCOUNT_WITHDRAWAL')),
  voucher_number varchar(32) NOT NULL CHECK (length(btrim(voucher_number)) > 0),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256 char(64) NOT NULL,
  issued_by uuid NOT NULL REFERENCES users(id),
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, withdrawal_id),
  UNIQUE (tenant_id, voucher_number),
  FOREIGN KEY (tenant_id, withdrawal_id) REFERENCES customer_account_withdrawals(tenant_id, id)
);
COMMENT ON TABLE customer_account_withdrawal_vouchers IS
  'Comprobantes de retiros de cuentas de clientes (164), serie MOV compartida con los depósitos. La reimpresión devuelve el snapshot original.';

-- 5. Guardas. Todas corren como el llamador: tenant y RLS aplican.
CREATE OR REPLACE FUNCTION customer_account_withdrawal_immutable_164() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_IMMUTABLE';
END $$;

-- Reglas que valen al solicitar, aprobar y ejecutar: cuenta, titular,
-- autorización regulatoria, declaración y conflicto del actor (sin excepción OWNER).
CREATE OR REPLACE FUNCTION customer_account_withdrawal_actor_check_164(p_tenant uuid, p_account uuid, p_client uuid, p_actor uuid)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account record;
BEGIN
  SELECT a.id, a.status, a.restriction, t.regulatory_class INTO account
    FROM public.customer_accounts a JOIN public.account_product_types t ON t.code = a.product_type
   WHERE a.tenant_id = p_tenant AND a.id = p_account;
  IF account.id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF account.status <> 'ACTIVE' THEN RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE'; END IF;
  IF account.restriction IN ('NO_DEBITS','TOTAL') THEN RAISE EXCEPTION 'ACCOUNT_RESTRICTED'; END IF;
  -- Solo el titular vigente retira en 2C; representantes y terceros, después.
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_parties p
                  WHERE p.tenant_id = p_tenant AND p.account_id = p_account AND p.client_id = p_client
                    AND p.role = 'PRIMARY_HOLDER' AND p.valid_until IS NULL) THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_NOT_HOLDER';
  END IF;
  -- Sin autorización vigente no hay retiro (fallo cerrado, también al vencer o revocarse).
  IF NOT public.account_class_authorized_161(p_tenant, account.regulatory_class) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REQUIRED';
  END IF;
  IF NOT public.user_conflict_declaration_current_161(p_tenant, p_actor) THEN
    RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED';
  END IF;
  IF public.account_actor_conflicted_161(p_tenant, p_account, p_actor) THEN
    RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
  END IF;
END $$;

-- Política del producto vigente: umbral de aprobación y tope por operación.
CREATE OR REPLACE FUNCTION customer_account_withdrawal_policy_164(p_tenant uuid, p_account uuid)
RETURNS TABLE (threshold numeric, per_operation numeric, per_day numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT v.dual_control_threshold, v.max_withdrawal_per_operation, v.max_withdrawal_per_day
    FROM public.customer_accounts a
    JOIN public.account_product_versions v ON v.tenant_id = a.tenant_id AND v.id = a.product_version_id
   WHERE a.tenant_id = p_tenant AND a.id = p_account;
$$;

-- La ejecución: cada pieza existe, es coherente y apunta al retiro.
CREATE OR REPLACE FUNCTION customer_account_withdrawal_execution_check_164(w public.customer_account_withdrawals)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  policy record;
  session record;
  movement record;
  event record;
  entry record;
  debit record;
  hold record;
  lines record;
  denominations record;
  executed_today numeric;
BEGIN
  PERFORM public.customer_account_withdrawal_actor_check_164(w.tenant_id, w.account_id, w.client_id, w.executed_by);
  SELECT * INTO policy FROM public.customer_account_withdrawal_policy_164(w.tenant_id, w.account_id);
  IF policy.per_operation IS NOT NULL AND w.amount > policy.per_operation THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_LIMIT_EXCEEDED';
  END IF;
  -- El tope diario cuenta lo ya entregado ese día operativo. La fila de la
  -- cuenta está bloqueada por el débito de esta transacción (guarda 162).
  IF policy.per_day IS NOT NULL THEN
    SELECT coalesce(sum(x.amount), 0) INTO executed_today FROM public.customer_account_withdrawals x
     WHERE x.tenant_id = w.tenant_id AND x.account_id = w.account_id AND x.status = 'EXECUTED'
       AND x.operational_date = w.operational_date AND x.id <> w.id;
    IF executed_today + w.amount > policy.per_day THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_DAILY_LIMIT_EXCEEDED';
    END IF;
  END IF;
  IF w.requires_approval THEN
    IF w.decided_by IS NULL OR w.decided_by = w.executed_by OR w.expires_at <= CURRENT_TIMESTAMP THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_APPROVAL_INVALID';
    END IF;
  ELSIF policy.threshold IS NOT NULL AND w.amount >= policy.threshold THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_APPROVAL_REQUIRED';
  END IF;

  -- Caja: jornada abierta del propio cajero, egreso EG y billetes entregados.
  SELECT s.id, s.status, s.branch_id, s.currency, s.cash_register_id, s.responsible_user_id, s.operational_date INTO session
    FROM public.cash_sessions s WHERE s.tenant_id = w.tenant_id AND s.id = w.cash_session_id;
  IF session.id IS NULL OR session.status NOT IN ('OPEN','REOPENED') OR session.branch_id <> w.cash_branch_id
     OR session.currency <> w.currency OR session.cash_register_id <> w.cash_register_id
     OR session.responsible_user_id <> w.custodian_user_id OR w.custodian_user_id <> w.executed_by
     OR session.operational_date <> w.operational_date THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_CASH_MISMATCH';
  END IF;
  SELECT m.* INTO movement FROM public.cash_movements m WHERE m.tenant_id = w.tenant_id AND m.id = w.cash_movement_id;
  IF movement.id IS NULL OR movement.movement_type <> 'CUSTOMER_ACCOUNT_WITHDRAWAL' OR movement.direction <> 'OUTFLOW'
     OR movement.status <> 'POSTED' OR movement.source_id <> w.id OR movement.cash_session_id <> w.cash_session_id
     OR movement.amount <> w.amount OR movement.currency <> w.currency OR movement.operational_date <> w.operational_date
     OR movement.sequence_code IS DISTINCT FROM w.cash_sequence_code THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_CASH_MISMATCH';
  END IF;
  -- El código es de la serie global de egresos (EG), nunca de ingresos.
  IF NOT EXISTS (SELECT 1 FROM public.commercial_numbering_issues i
                  WHERE i.tenant_id = w.tenant_id AND i.module = 'CASH_EGRESS' AND i.number = w.cash_sequence_code) THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_CASH_MISMATCH';
  END IF;
  SELECT coalesce(sum(d.quantity * c.face_value), 0) AS delivered,
         count(*) FILTER (WHERE d.cash_session_id <> w.cash_session_id OR d.currency <> w.currency
                            OR d.direction <> 'OUT') AS foreign_lines
    INTO denominations
    FROM public.cash_denomination_movements d JOIN public.currency_denominations c ON c.id = d.denomination_id
   WHERE d.tenant_id = w.tenant_id AND d.source_id = w.id AND d.source_type = 'CUSTOMER_ACCOUNT_WITHDRAWAL';
  IF denominations.foreign_lines > 0 OR denominations.delivered <> w.amount THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_DENOMINATION_MISMATCH';
  END IF;
  -- No se entregan billetes que la gaveta no tiene.
  IF EXISTS (SELECT 1 FROM public.cash_denomination_movements d
              WHERE d.tenant_id = w.tenant_id AND d.cash_session_id = w.cash_session_id
                AND d.denomination_id IN (SELECT x.denomination_id FROM public.cash_denomination_movements x
                                           WHERE x.tenant_id = w.tenant_id AND x.source_id = w.id
                                             AND x.source_type = 'CUSTOMER_ACCOUNT_WITHDRAWAL')
              GROUP BY d.denomination_id
             HAVING sum(CASE WHEN d.direction = 'IN' THEN d.quantity ELSE -d.quantity END) < 0) THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_DENOMINATION_MISMATCH';
  END IF;

  -- Contabilidad: hecho asentado y un asiento de exactamente dos lados.
  SELECT e.* INTO event FROM public.accounting_events e WHERE e.tenant_id = w.tenant_id AND e.id = w.accounting_event_id;
  IF event.id IS NULL OR event.operation_type <> 'CUSTOMER_ACCOUNT_WITHDRAWAL' OR event.source_type <> 'cash_movement'
     OR event.source_id <> w.cash_movement_id OR event.status <> 'POSTED' OR event.reversal_of_event_id IS NOT NULL
     OR event.amount <> w.amount OR event.currency <> w.currency OR event.business_date <> w.operational_date
     OR event.journal_entry_id IS DISTINCT FROM w.journal_entry_id THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_ACCOUNTING_MISMATCH';
  END IF;
  SELECT j.* INTO entry FROM public.accounting_journal_entries j WHERE j.tenant_id = w.tenant_id AND j.id = w.journal_entry_id;
  IF entry.id IS NULL OR entry.status <> 'POSTED' OR entry.event_id <> w.accounting_event_id OR entry.amount <> w.amount THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_ACCOUNTING_MISMATCH';
  END IF;
  SELECT count(*) AS total,
         count(*) FILTER (WHERE l.direction = 'DEBIT' AND l.amount = w.amount AND l.branch_id = w.account_branch_id
           AND EXISTS (SELECT 1 FROM public.accounting_account_roles r
                         JOIN public.accounting_chart_of_accounts c ON c.tenant_id = r.tenant_id AND c.id = r.account_id
                        WHERE r.tenant_id = l.tenant_id AND r.account_id = l.account_id AND r.status = 'ACTIVE'
                          AND r.role_code = 'CUSTOMER_DEPOSITS_LIABILITY' AND r.currency = w.currency
                          AND c.account_type = 'LIABILITY'
                          AND (r.branch_id IS NULL OR r.branch_id = w.account_branch_id))) AS liability_debits,
         count(*) FILTER (WHERE l.direction = 'CREDIT' AND l.amount = w.amount AND l.branch_id = w.cash_branch_id
           AND EXISTS (SELECT 1 FROM public.accounting_account_roles r
                        WHERE r.tenant_id = l.tenant_id AND r.account_id = l.account_id AND r.status = 'ACTIVE'
                          AND r.role_code = 'CASHIER_CASH_CONTROL' AND r.currency = w.currency
                          AND (r.branch_id IS NULL OR r.branch_id = w.cash_branch_id))) AS cash_credits
    INTO lines
    FROM public.accounting_journal_lines l WHERE l.tenant_id = w.tenant_id AND l.entry_id = w.journal_entry_id;
  IF lines.total <> 2 OR lines.liability_debits <> 1 OR lines.cash_credits <> 1 THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_ACCOUNTING_MISMATCH';
  END IF;

  -- Subledger: el débito CASH_WITHDRAWAL del mismo importe y hecho, que consume la reserva.
  SELECT m.* INTO debit FROM public.customer_account_movements m
   WHERE m.tenant_id = w.tenant_id AND m.id = w.account_movement_id;
  IF debit.id IS NULL OR debit.account_id <> w.account_id OR debit.movement_type <> 'CASH_WITHDRAWAL'
     OR debit.direction <> 'DEBIT' OR debit.amount <> w.amount OR debit.currency <> w.currency
     OR debit.accounting_event_id IS DISTINCT FROM w.accounting_event_id OR debit.reversal_of IS NOT NULL
     OR debit.source_type <> 'customer_account_withdrawal' OR debit.source_id IS DISTINCT FROM w.id
     OR debit.operational_date <> w.operational_date OR debit.created_by <> w.executed_by
     OR debit.consumed_hold_id IS DISTINCT FROM w.hold_id THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_SUBLEDGER_MISMATCH';
  END IF;
  IF w.hold_id IS NOT NULL THEN
    SELECT h.status, h.consumed_movement_id INTO hold FROM public.customer_account_holds h
     WHERE h.tenant_id = w.tenant_id AND h.id = w.hold_id;
    IF hold.status IS DISTINCT FROM 'CONSUMED' OR hold.consumed_movement_id IS DISTINCT FROM w.account_movement_id THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_SUBLEDGER_MISMATCH';
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION customer_account_withdrawal_insert_guard_164() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account record;
  policy record;
  hold record;
BEGIN
  NEW.version := 1;
  NEW.requested_at := CURRENT_TIMESTAMP;
  SELECT a.id, a.currency, a.branch_id INTO account FROM public.customer_accounts a
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id;
  IF account.id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF account.currency <> NEW.currency THEN RAISE EXCEPTION 'ACCOUNT_MOVEMENT_CURRENCY_MISMATCH'; END IF;
  IF account.branch_id <> NEW.account_branch_id THEN RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_CASH_MISMATCH'; END IF;
  PERFORM public.customer_account_withdrawal_actor_check_164(NEW.tenant_id, NEW.account_id, NEW.client_id, NEW.requested_by);
  SELECT * INTO policy FROM public.customer_account_withdrawal_policy_164(NEW.tenant_id, NEW.account_id);
  IF policy.per_operation IS NOT NULL AND NEW.amount > policy.per_operation THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_LIMIT_EXCEEDED';
  END IF;
  -- La aprobación la decide el producto: ni solicitudes innecesarias ni retiros
  -- directos por encima del umbral.
  IF NEW.requires_approval <> (policy.threshold IS NOT NULL AND NEW.amount >= policy.threshold)
     OR NEW.approval_threshold IS DISTINCT FROM (CASE WHEN NEW.requires_approval THEN policy.threshold END) THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_APPROVAL_REQUIRED';
  END IF;
  IF NEW.decided_by IS NOT NULL OR NEW.closed_by IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
  END IF;
  IF NEW.status = 'PENDING_APPROVAL' THEN
    IF NEW.expires_at <= CURRENT_TIMESTAMP OR NEW.executed_by IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
    END IF;
    -- La reserva operativa de este retiro: mismos fondos, mismo vencimiento.
    SELECT h.* INTO hold FROM public.customer_account_holds h WHERE h.tenant_id = NEW.tenant_id AND h.id = NEW.hold_id;
    IF hold.id IS NULL OR hold.kind <> 'OPERATIONAL' OR hold.status <> 'ACTIVE' OR hold.account_id <> NEW.account_id
       OR hold.amount <> NEW.amount OR hold.currency <> NEW.currency OR hold.source_type <> 'customer_account_withdrawal'
       OR hold.source_id IS DISTINCT FROM NEW.id OR hold.expires_at IS DISTINCT FROM NEW.expires_at
       OR hold.created_by <> NEW.requested_by THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_RESERVE_MISMATCH';
    END IF;
  ELSIF NEW.status = 'EXECUTED' THEN
    -- Retiro directo: quien lo registra es quien entrega el efectivo.
    IF NEW.requires_approval OR NEW.executed_by IS DISTINCT FROM NEW.requested_by THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
    END IF;
    NEW.executed_at := CURRENT_TIMESTAMP;
    PERFORM public.customer_account_withdrawal_execution_check_164(NEW);
  ELSE
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_withdrawal_insert_guard_164 ON customer_account_withdrawals;
CREATE TRIGGER customer_account_withdrawal_insert_guard_164 BEFORE INSERT ON customer_account_withdrawals
  FOR EACH ROW EXECUTE FUNCTION customer_account_withdrawal_insert_guard_164();

CREATE OR REPLACE FUNCTION customer_account_withdrawal_update_guard_164() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  hold record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_IMMUTABLE'; END IF;
  IF OLD.status IN ('REJECTED','EXPIRED','CANCELLED','EXECUTED') THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_IMMUTABLE';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.account_id, NEW.client_id, NEW.account_branch_id, NEW.currency, NEW.amount,
      NEW.requires_approval, NEW.approval_threshold, NEW.hold_id, NEW.expires_at, NEW.description, NEW.requested_by,
      NEW.requested_at, NEW.idempotency_key, NEW.request_fingerprint)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.account_id, OLD.client_id, OLD.account_branch_id, OLD.currency, OLD.amount,
      OLD.requires_approval, OLD.approval_threshold, OLD.hold_id, OLD.expires_at, OLD.description, OLD.requested_by,
      OLD.requested_at, OLD.idempotency_key, OLD.request_fingerprint) THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_IMMUTABLE';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID'; END IF;
  -- Una decisión tomada no se reescribe.
  IF OLD.status = 'APPROVED' AND (NEW.decided_by, NEW.decided_at, NEW.decision_reason)
       IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_reason) THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_IMMUTABLE';
  END IF;
  SELECT h.status, h.closed_by INTO hold FROM public.customer_account_holds h
   WHERE h.tenant_id = NEW.tenant_id AND h.id = NEW.hold_id;

  IF OLD.status = 'PENDING_APPROVAL' AND NEW.status IN ('APPROVED','REJECTED') THEN
    IF NEW.decided_by IS NULL OR NEW.decided_by = NEW.requested_by THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_SELF_APPROVAL';
    END IF;
    PERFORM public.customer_account_withdrawal_actor_check_164(NEW.tenant_id, NEW.account_id, NEW.client_id, NEW.decided_by);
    NEW.decided_at := CURRENT_TIMESTAMP;
    IF NEW.status = 'APPROVED' THEN
      IF OLD.expires_at <= CURRENT_TIMESTAMP OR hold.status IS DISTINCT FROM 'ACTIVE' THEN
        RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_EXPIRED';
      END IF;
    ELSIF hold.status IS DISTINCT FROM 'RELEASED' THEN
      -- El rechazo libera la reserva en la misma transacción.
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_RESERVE_MISMATCH';
    END IF;
  ELSIF OLD.status IN ('PENDING_APPROVAL','APPROVED') AND NEW.status = 'CANCELLED' THEN
    IF NEW.closed_by IS NULL OR hold.status IS DISTINCT FROM 'RELEASED' THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_RESERVE_MISMATCH';
    END IF;
    IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.closed_by) THEN
      RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
    END IF;
    NEW.closed_at := CURRENT_TIMESTAMP;
  ELSIF OLD.status IN ('PENDING_APPROVAL','APPROVED') AND NEW.status = 'EXPIRED' THEN
    IF OLD.expires_at > CURRENT_TIMESTAMP OR NEW.closed_by IS NOT NULL
       OR hold.status NOT IN ('EXPIRED','RELEASED') THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
    END IF;
    NEW.closed_at := CURRENT_TIMESTAMP;
  ELSIF OLD.status = 'APPROVED' AND NEW.status = 'EXECUTED' THEN
    NEW.executed_at := CURRENT_TIMESTAMP;
    PERFORM public.customer_account_withdrawal_execution_check_164(NEW);
  ELSE
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
  END IF;
  IF NEW.status <> 'EXECUTED' AND num_nonnulls(NEW.executed_by, NEW.cash_movement_id, NEW.execution_key) > 0 THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
  END IF;
  IF NEW.status NOT IN ('CANCELLED','EXPIRED') AND num_nonnulls(NEW.closed_by, NEW.close_reason) > 0 THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
  END IF;
  -- Sin decisión previa, cancelar o vencer no inventa una.
  IF OLD.status = 'PENDING_APPROVAL' AND NEW.status IN ('CANCELLED','EXPIRED')
     AND num_nonnulls(NEW.decided_by, NEW.decided_at, NEW.decision_reason) > 0 THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_withdrawal_update_guard_164 ON customer_account_withdrawals;
CREATE TRIGGER customer_account_withdrawal_update_guard_164 BEFORE UPDATE OR DELETE ON customer_account_withdrawals
  FOR EACH ROW EXECUTE FUNCTION customer_account_withdrawal_update_guard_164();
DROP TRIGGER IF EXISTS customer_account_withdrawals_no_truncate_164 ON customer_account_withdrawals;
CREATE TRIGGER customer_account_withdrawals_no_truncate_164 BEFORE TRUNCATE ON customer_account_withdrawals
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_withdrawal_immutable_164();

CREATE OR REPLACE FUNCTION customer_account_withdrawal_voucher_guard_164() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_withdrawals w
                  WHERE w.tenant_id = NEW.tenant_id AND w.id = NEW.withdrawal_id AND w.status = 'EXECUTED') THEN
    RAISE EXCEPTION 'ACCOUNT_VOUCHER_SOURCE_NOT_FOUND';
  END IF;
  -- La serie MOV es común con los depósitos: un número nunca se repite entre ambos.
  IF EXISTS (SELECT 1 FROM public.customer_account_vouchers v
              WHERE v.tenant_id = NEW.tenant_id AND v.voucher_number = NEW.voucher_number) THEN
    RAISE EXCEPTION 'ACCOUNT_VOUCHER_NUMBER_DUPLICATED';
  END IF;
  NEW.snapshot_sha256 := encode(sha256(convert_to(NEW.snapshot::text, 'UTF8')), 'hex');
  NEW.issued_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_withdrawal_voucher_guard_164 ON customer_account_withdrawal_vouchers;
CREATE TRIGGER customer_account_withdrawal_voucher_guard_164 BEFORE INSERT ON customer_account_withdrawal_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_withdrawal_voucher_guard_164();
DROP TRIGGER IF EXISTS customer_account_withdrawal_vouchers_immutable_164 ON customer_account_withdrawal_vouchers;
CREATE TRIGGER customer_account_withdrawal_vouchers_immutable_164 BEFORE UPDATE OR DELETE ON customer_account_withdrawal_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_withdrawal_immutable_164();
DROP TRIGGER IF EXISTS customer_account_withdrawal_vouchers_no_truncate_164 ON customer_account_withdrawal_vouchers;
CREATE TRIGGER customer_account_withdrawal_vouchers_no_truncate_164 BEFORE TRUNCATE ON customer_account_withdrawal_vouchers
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_withdrawal_immutable_164();

-- 6. Al COMMIT: ninguna pieza de un retiro existe sin el retiro ejecutado y su
--    comprobante, y ninguna reserva de retiro existe sin su solicitud.
CREATE OR REPLACE FUNCTION customer_account_withdrawal_complete_164() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF TG_TABLE_NAME = 'cash_movements' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_withdrawals w
                    WHERE w.tenant_id = NEW.tenant_id AND w.cash_movement_id = NEW.id AND w.status = 'EXECUTED') THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_INCOMPLETE';
    END IF;
  ELSIF TG_TABLE_NAME = 'customer_account_movements' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_withdrawals w
                    WHERE w.tenant_id = NEW.tenant_id AND w.account_movement_id = NEW.id AND w.status = 'EXECUTED') THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_INCOMPLETE';
    END IF;
  ELSIF TG_TABLE_NAME = 'accounting_events' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_withdrawals w
                    WHERE w.tenant_id = NEW.tenant_id AND w.accounting_event_id = NEW.id AND w.status = 'EXECUTED') THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_INCOMPLETE';
    END IF;
  ELSIF TG_TABLE_NAME = 'customer_account_holds' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_withdrawals w
                    WHERE w.tenant_id = NEW.tenant_id AND w.hold_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_INCOMPLETE';
    END IF;
  ELSIF TG_TABLE_NAME = 'customer_account_withdrawals' THEN
    IF NEW.status = 'EXECUTED' AND NOT EXISTS (SELECT 1 FROM public.customer_account_withdrawal_vouchers v
                    WHERE v.tenant_id = NEW.tenant_id AND v.withdrawal_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_INCOMPLETE';
    END IF;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_withdrawal_cash_complete_164 ON cash_movements;
CREATE CONSTRAINT TRIGGER customer_account_withdrawal_cash_complete_164 AFTER INSERT ON cash_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type = 'CUSTOMER_ACCOUNT_WITHDRAWAL')
  EXECUTE FUNCTION customer_account_withdrawal_complete_164();
DROP TRIGGER IF EXISTS customer_account_withdrawal_debit_complete_164 ON customer_account_movements;
CREATE CONSTRAINT TRIGGER customer_account_withdrawal_debit_complete_164 AFTER INSERT ON customer_account_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type = 'CASH_WITHDRAWAL' AND NEW.reversal_of IS NULL)
  EXECUTE FUNCTION customer_account_withdrawal_complete_164();
DROP TRIGGER IF EXISTS customer_account_withdrawal_event_complete_164 ON accounting_events;
CREATE CONSTRAINT TRIGGER customer_account_withdrawal_event_complete_164 AFTER INSERT ON accounting_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.operation_type = 'CUSTOMER_ACCOUNT_WITHDRAWAL' AND NEW.reversal_of_event_id IS NULL)
  EXECUTE FUNCTION customer_account_withdrawal_complete_164();
DROP TRIGGER IF EXISTS customer_account_withdrawal_reserve_complete_164 ON customer_account_holds;
CREATE CONSTRAINT TRIGGER customer_account_withdrawal_reserve_complete_164 AFTER INSERT ON customer_account_holds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.source_type = 'customer_account_withdrawal')
  EXECUTE FUNCTION customer_account_withdrawal_complete_164();
DROP TRIGGER IF EXISTS customer_account_withdrawal_voucher_complete_164 ON customer_account_withdrawals;
CREATE CONSTRAINT TRIGGER customer_account_withdrawal_voucher_complete_164 AFTER INSERT OR UPDATE ON customer_account_withdrawals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'EXECUTED')
  EXECUTE FUNCTION customer_account_withdrawal_complete_164();

-- 7. Vencimiento explícito: libera la reserva vencida y deja constancia en la
--    solicitud. Una reserva vencida ya no reduce el disponible aunque siga ACTIVE.
CREATE OR REPLACE FUNCTION customer_account_withdrawals_expire_164(p_tenant uuid)
RETURNS integer LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  changed integer;
BEGIN
  UPDATE public.customer_account_holds h SET status = 'EXPIRED', version = h.version + 1
    FROM public.customer_account_withdrawals w
   WHERE w.tenant_id = p_tenant AND w.status IN ('PENDING_APPROVAL','APPROVED') AND w.expires_at <= CURRENT_TIMESTAMP
     AND h.tenant_id = w.tenant_id AND h.id = w.hold_id AND h.status = 'ACTIVE';
  UPDATE public.customer_account_withdrawals SET status = 'EXPIRED', version = version + 1
   WHERE tenant_id = p_tenant AND status IN ('PENDING_APPROVAL','APPROVED') AND expires_at <= CURRENT_TIMESTAMP;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END $$;

-- 8. El retiro en efectivo queda operable (sigue exigiendo hecho contable).
--    Transferencias, intereses y comisiones siguen RESERVED.
UPDATE account_movement_types SET status = 'ENABLED' WHERE code = 'CASH_WITHDRAWAL' AND status = 'RESERVED';
COMMENT ON TABLE account_movement_types IS
  'Tipos de movimiento del subledger de Cuentas de Clientes (162). CASH_DEPOSIT (163) y CASH_WITHDRAWAL (164) están ENABLED, integrados con Caja y Contabilidad; el resto RESERVED hasta su fase autorizada.';

-- 9. RLS por empresa; el alcance de sucursal se aplica a través de la cuenta.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['customer_account_withdrawals','customer_account_withdrawal_vouchers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))', t);
  END LOOP;
END $$;

INSERT INTO schema_migrations(version,name) VALUES(164,'customer_accounts_withdrawals') ON CONFLICT(version) DO NOTHING;
COMMIT;
