-- Cuentas de Clientes, fase 2B: depósitos en efectivo.
--
-- Un depósito es un solo hecho que confirma, en la misma transacción, la
-- entrada física en Caja (movimiento, denominaciones y CJ), su hecho contable
-- y asiento (débito caja del cajero, crédito pasivo de depósitos de clientes),
-- el crédito CASH_DEPOSIT del subledger, el comprobante y la auditoría. La
-- base exige que las piezas existan juntas y se apunten entre sí: un depósito
-- parcial no llega al COMMIT.
--
-- Ampliaciones protegidas autorizadas por el propietario (2026-10-18): solo se
-- añaden valores a restricciones existentes (mismo nombre, para que sus
-- verificaciones históricas sigan reconociéndolas) y un rol de pasivo a la
-- compatibilidad de roles. Ningún valor existente cambia. El tipo DEPOSIT de
-- Caja (remesa a banco) no se reutiliza. Préstamos, pagos, allocations, mora,
-- amortización, cierres y recibos no cambian. Las migraciones 120–162 no se
-- editan.
\set ON_ERROR_STOP on
BEGIN;

-- 1. Caja: tipo y origen propios del depósito de cliente (entrada).
ALTER TABLE cash_movements DROP CONSTRAINT IF EXISTS cash_movements_type_valid_116;
ALTER TABLE cash_movements ADD CONSTRAINT cash_movements_type_valid_116 CHECK (movement_type IN (
  'ADDITIONAL_FUND', 'WITHDRAWAL', 'AUTHORIZED_EXPENSE', 'DEPOSIT', 'FORMAL_ADJUSTMENT', 'LOAN_DISBURSEMENT', 'OTHER',
  'CUSTOMER_ACCOUNT_DEPOSIT'));
ALTER TABLE cash_movements DROP CONSTRAINT IF EXISTS cash_movements_source_valid_118;
ALTER TABLE cash_movements ADD CONSTRAINT cash_movements_source_valid_118 CHECK (source_type IS NULL OR source_type IN (
  'loan_disbursement', 'loan_disbursement_reversal', 'cash_reconciliation_difference', 'cash_transfer_return',
  'customer_account_deposit'));
-- El tipo y su origen van siempre juntos y el depósito siempre entra.
ALTER TABLE cash_movements DROP CONSTRAINT IF EXISTS cash_movements_account_deposit_link_163;
ALTER TABLE cash_movements ADD CONSTRAINT cash_movements_account_deposit_link_163 CHECK (
  (movement_type = 'CUSTOMER_ACCOUNT_DEPOSIT') = (source_type IS NOT DISTINCT FROM 'customer_account_deposit')
  AND (movement_type <> 'CUSTOMER_ACCOUNT_DEPOSIT' OR (direction = 'INFLOW' AND source_id IS NOT NULL)));
ALTER TABLE cash_denomination_movements DROP CONSTRAINT IF EXISTS cash_denomination_movements_source_valid_118;
ALTER TABLE cash_denomination_movements ADD CONSTRAINT cash_denomination_movements_source_valid_118 CHECK (source_type IN (
  'FUND_DELIVERY', 'PAYMENT_RECEIVED', 'PAYMENT_CHANGE', 'PAYMENT_VOID', 'CASH_MOVEMENT', 'CASH_MOVEMENT_REVERSAL',
  'CLOSURE_ADJUSTMENT', 'LOAN_DISBURSEMENT', 'LOAN_DISBURSEMENT_REVERSAL', 'CASH_TRANSFER', 'CASH_TRANSFER_RETURN',
  'DIFFERENCE_COMPENSATION', 'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_DEPOSIT_CHANGE'));

-- 2. Contabilidad: la operación se asienta con cuentas resueltas por rol (no
--    por mapeo) y su origen es el movimiento de Caja, que ya admite cuentas
--    controladas por Caja. El pasivo de depósitos es un rol nuevo.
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
  'CUSTOMER_ACCOUNT_DEPOSIT'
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
  'CUSTOMER_ACCOUNT_DEPOSIT'
));
ALTER TABLE accounting_account_roles DROP CONSTRAINT IF EXISTS accounting_role_code_valid_140;
ALTER TABLE accounting_account_roles ADD CONSTRAINT accounting_role_code_valid_140 CHECK (role_code IN (
  'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_INCOME', 'LATE_FEE_INCOME', 'OTHER_CHARGE_INCOME',
  'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL', 'PAYMENT_CARD_CONTROL',
  'WORKOUT_CAPITALIZATION', 'WORKOUT_PRINCIPAL_WRITEDOWN',
  'PAYROLL_EXPENSE', 'PAYROLL_NET_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE', 'EMPLOYEE_ADVANCES_RECEIVABLE',
  'VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL', 'OFFICER_CASH_CONTROL',
  'CASH_IN_TRANSIT_CONTROL', 'LEGACY_CASH_OPENING',
  'INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE', 'LOAN_FEE_INCOME',
  'LOAN_FEE_DEFERRED_INCOME', 'LOAN_FEE_PASS_THROUGH_PAYABLE', 'LOAN_FEE_TAX_PAYABLE',
  'LOAN_FEE_COST_RECOVERY', 'CREDIT_LOSS_EXPENSE', 'CREDIT_LOSS_ALLOWANCE',
  'CHARGE_OFF_LOSS_EXPENSE', 'CHARGED_OFF_RECOVERY_INCOME',
  'CUSTOMER_DEPOSITS_LIABILITY'
));

-- Misma firma y mismas reglas; se añade el pasivo de depósitos (pasivo de
-- naturaleza acreedora, nunca ingreso).
CREATE OR REPLACE FUNCTION accounting_role_account_compatible_140(p_role text, p_account_type text, p_normal_balance text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN p_role IN (
      'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE',
      'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL', 'PAYMENT_CARD_CONTROL',
      'VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL', 'OFFICER_CASH_CONTROL',
      'CASH_IN_TRANSIT_CONTROL', 'LEGACY_CASH_OPENING', 'EMPLOYEE_ADVANCES_RECEIVABLE'
    ) THEN p_account_type = 'ASSET' AND p_normal_balance = 'DEBIT'
    WHEN p_role IN ('CREDIT_LOSS_ALLOWANCE') THEN p_account_type = 'ASSET' AND p_normal_balance = 'CREDIT'
    WHEN p_role IN ('LOAN_FEE_DEFERRED_INCOME', 'WORKOUT_CAPITALIZATION')
      THEN (p_account_type = 'ASSET' AND p_normal_balance = 'CREDIT') OR p_account_type = 'LIABILITY'
    WHEN p_role IN (
      'INTEREST_INCOME', 'LATE_FEE_INCOME', 'OTHER_CHARGE_INCOME', 'LOAN_FEE_INCOME',
      'CHARGED_OFF_RECOVERY_INCOME'
    ) THEN p_account_type = 'INCOME'
    WHEN p_role IN (
      'CREDIT_LOSS_EXPENSE', 'CHARGE_OFF_LOSS_EXPENSE', 'WORKOUT_PRINCIPAL_WRITEDOWN',
      'PAYROLL_EXPENSE', 'LOAN_FEE_COST_RECOVERY'
    ) THEN p_account_type = 'EXPENSE'
    WHEN p_role IN (
      'LOAN_FEE_PASS_THROUGH_PAYABLE', 'LOAN_FEE_TAX_PAYABLE', 'PAYROLL_NET_PAYABLE',
      'PAYROLL_DEDUCTIONS_PAYABLE'
    ) THEN p_account_type = 'LIABILITY'
    WHEN p_role = 'CUSTOMER_DEPOSITS_LIABILITY' THEN p_account_type = 'LIABILITY' AND p_normal_balance = 'CREDIT'
    ELSE false
  END;
$function$;

-- 3. Numeración del comprobante de cuenta (serie propia, MOV por defecto).
ALTER TABLE commercial_numbering_formats DROP CONSTRAINT IF EXISTS commercial_numbering_formats_module_check;
ALTER TABLE commercial_numbering_formats ADD CONSTRAINT commercial_numbering_formats_module_check
 CHECK(module IN ('LOANS','CONTRACTS','RECEIPTS','EMPLOYEES','PAYROLL','CASH_INCOME','CASH_EGRESS',
   'ACCOUNT_SAVINGS','ACCOUNT_BALANCE','ACCOUNT_CURRENT','ACCOUNT_TERM','ACCOUNT_INTERNAL','ACCOUNT_VOUCHER'));
ALTER TABLE commercial_numbering_issues DROP CONSTRAINT IF EXISTS commercial_numbering_issues_module_check;
ALTER TABLE commercial_numbering_issues ADD CONSTRAINT commercial_numbering_issues_module_check
 CHECK(module IN ('LOANS','CONTRACTS','RECEIPTS','EMPLOYEES','PAYROLL','CASH_INCOME','CASH_EGRESS',
   'ACCOUNT_SAVINGS','ACCOUNT_BALANCE','ACCOUNT_CURRENT','ACCOUNT_TERM','ACCOUNT_INTERNAL','ACCOUNT_VOUCHER'));

-- 4. El depósito: une las cinco piezas. No guarda saldo.
CREATE TABLE IF NOT EXISTS customer_account_deposits (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  client_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  received_amount numeric(18,2) NOT NULL,
  change_amount numeric(18,2) NOT NULL CHECK (change_amount >= 0),
  operational_date date NOT NULL,
  cash_session_id uuid NOT NULL,
  cash_register_id uuid NOT NULL,
  custodian_user_id uuid NOT NULL REFERENCES users(id),
  cash_movement_id uuid NOT NULL,
  cash_sequence_code varchar(50) NOT NULL CHECK (length(btrim(cash_sequence_code)) > 0),
  accounting_event_id uuid NOT NULL,
  journal_entry_id uuid NOT NULL,
  account_movement_id uuid NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED')),
  description varchar(500),
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (received_amount - change_amount = amount),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, cash_movement_id),
  UNIQUE (tenant_id, accounting_event_id),
  UNIQUE (tenant_id, journal_entry_id),
  UNIQUE (tenant_id, account_movement_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_sessions(tenant_id, id),
  FOREIGN KEY (tenant_id, cash_register_id) REFERENCES cash_registers(tenant_id, id),
  FOREIGN KEY (tenant_id, cash_movement_id) REFERENCES cash_movements(tenant_id, id),
  FOREIGN KEY (tenant_id, accounting_event_id) REFERENCES accounting_events(tenant_id, id),
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES accounting_journal_entries(tenant_id, id),
  FOREIGN KEY (tenant_id, account_movement_id) REFERENCES customer_account_movements(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS customer_account_deposits_account_163
  ON customer_account_deposits (tenant_id, account_id, operational_date);
CREATE INDEX IF NOT EXISTS customer_account_deposits_session_163
  ON customer_account_deposits (tenant_id, cash_session_id);
COMMENT ON TABLE customer_account_deposits IS
  'Depósitos en efectivo a cuentas de clientes (163): une movimiento de Caja, CJ, hecho contable, asiento, crédito del subledger y comprobante. Inmutable.';

-- 5. Comprobante: copia inmutable de lo emitido; la reimpresión la lee tal cual.
CREATE TABLE IF NOT EXISTS customer_account_vouchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  deposit_id uuid NOT NULL,
  document_type varchar(20) NOT NULL DEFAULT 'ACCOUNT_DEPOSIT' CHECK (document_type IN ('ACCOUNT_DEPOSIT')),
  voucher_number varchar(32) NOT NULL CHECK (length(btrim(voucher_number)) > 0),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256 char(64) NOT NULL,
  issued_by uuid NOT NULL REFERENCES users(id),
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, deposit_id),
  UNIQUE (tenant_id, voucher_number),
  FOREIGN KEY (tenant_id, deposit_id) REFERENCES customer_account_deposits(tenant_id, id)
);
COMMENT ON TABLE customer_account_vouchers IS
  'Comprobantes de operaciones de cuentas de clientes (163). La reimpresión devuelve el snapshot original.';

-- 6. Guardas.
CREATE OR REPLACE FUNCTION customer_account_deposit_immutable_163() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'ACCOUNT_DEPOSIT_IMMUTABLE';
END $$;

-- Cada pieza debe existir, ser coherente y apuntar al depósito. Corre como el
-- llamador: tenant y RLS aplican.
CREATE OR REPLACE FUNCTION customer_account_deposit_guard_163() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account record;
  session record;
  movement record;
  event record;
  entry record;
  credit record;
  lines record;
  denominations record;
BEGIN
  NEW.status := 'POSTED';
  NEW.created_at := CURRENT_TIMESTAMP;
  SELECT a.id, a.status, a.currency, a.branch_id, t.regulatory_class INTO account
    FROM public.customer_accounts a JOIN public.account_product_types t ON t.code = a.product_type
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id;
  IF account.id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF account.currency <> NEW.currency THEN RAISE EXCEPTION 'ACCOUNT_DEPOSIT_CURRENCY_MISMATCH'; END IF;
  -- Solo el titular vigente deposita en 2B; terceros quedan para una fase posterior.
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_parties p
                  WHERE p.tenant_id = NEW.tenant_id AND p.account_id = NEW.account_id AND p.client_id = NEW.client_id
                    AND p.role = 'PRIMARY_HOLDER' AND p.valid_until IS NULL) THEN
    RAISE EXCEPTION 'ACCOUNT_DEPOSIT_DEPOSITOR_NOT_HOLDER';
  END IF;
  IF NOT public.account_class_authorized_161(NEW.tenant_id, account.regulatory_class) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REQUIRED';
  END IF;
  -- Quien registra: declaración vigente y sin conflicto con la cuenta (sin excepción OWNER).
  IF NOT public.user_conflict_declaration_current_161(NEW.tenant_id, NEW.created_by) THEN
    RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED';
  END IF;
  IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.created_by) THEN
    RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
  END IF;

  -- Caja: jornada, movimiento de entrada y billetes del propio depósito.
  SELECT s.id, s.branch_id, s.currency, s.cash_register_id, s.responsible_user_id, s.operational_date INTO session
    FROM public.cash_sessions s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.cash_session_id;
  IF session.id IS NULL OR session.branch_id <> NEW.branch_id OR session.currency <> NEW.currency
     OR session.cash_register_id <> NEW.cash_register_id OR session.responsible_user_id <> NEW.custodian_user_id
     OR session.operational_date <> NEW.operational_date THEN
    RAISE EXCEPTION 'ACCOUNT_DEPOSIT_CASH_MISMATCH';
  END IF;
  SELECT m.* INTO movement FROM public.cash_movements m WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.cash_movement_id;
  IF movement.id IS NULL OR movement.movement_type <> 'CUSTOMER_ACCOUNT_DEPOSIT' OR movement.direction <> 'INFLOW'
     OR movement.status <> 'POSTED' OR movement.source_id <> NEW.id OR movement.cash_session_id <> NEW.cash_session_id
     OR movement.amount <> NEW.amount OR movement.currency <> NEW.currency OR movement.operational_date <> NEW.operational_date
     OR movement.sequence_code IS DISTINCT FROM NEW.cash_sequence_code THEN
    RAISE EXCEPTION 'ACCOUNT_DEPOSIT_CASH_MISMATCH';
  END IF;
  SELECT coalesce(sum(CASE WHEN d.source_type = 'CUSTOMER_ACCOUNT_DEPOSIT' AND d.direction = 'IN' THEN d.quantity * c.face_value END), 0) AS received,
         coalesce(sum(CASE WHEN d.source_type = 'CUSTOMER_DEPOSIT_CHANGE' AND d.direction = 'OUT' THEN d.quantity * c.face_value END), 0) AS change,
         count(*) FILTER (WHERE d.cash_session_id <> NEW.cash_session_id OR d.currency <> NEW.currency
                            OR (d.source_type = 'CUSTOMER_ACCOUNT_DEPOSIT' AND d.direction <> 'IN')
                            OR (d.source_type = 'CUSTOMER_DEPOSIT_CHANGE' AND d.direction <> 'OUT')) AS foreign_lines
    INTO denominations
    FROM public.cash_denomination_movements d JOIN public.currency_denominations c ON c.id = d.denomination_id
   WHERE d.tenant_id = NEW.tenant_id AND d.source_id = NEW.id
     AND d.source_type IN ('CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_DEPOSIT_CHANGE');
  IF denominations.foreign_lines > 0 OR denominations.received <> NEW.received_amount
     OR denominations.change <> NEW.change_amount THEN
    RAISE EXCEPTION 'ACCOUNT_DEPOSIT_DENOMINATION_MISMATCH';
  END IF;

  -- Contabilidad: hecho asentado y un asiento de exactamente dos lados.
  SELECT e.* INTO event FROM public.accounting_events e WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.accounting_event_id;
  IF event.id IS NULL OR event.operation_type <> 'CUSTOMER_ACCOUNT_DEPOSIT' OR event.source_type <> 'cash_movement'
     OR event.source_id <> NEW.cash_movement_id OR event.status <> 'POSTED' OR event.reversal_of_event_id IS NOT NULL
     OR event.amount <> NEW.amount OR event.currency <> NEW.currency OR event.business_date <> NEW.operational_date
     OR event.journal_entry_id IS DISTINCT FROM NEW.journal_entry_id THEN
    RAISE EXCEPTION 'ACCOUNT_DEPOSIT_ACCOUNTING_MISMATCH';
  END IF;
  SELECT j.* INTO entry FROM public.accounting_journal_entries j WHERE j.tenant_id = NEW.tenant_id AND j.id = NEW.journal_entry_id;
  IF entry.id IS NULL OR entry.status <> 'POSTED' OR entry.event_id <> NEW.accounting_event_id OR entry.amount <> NEW.amount THEN
    RAISE EXCEPTION 'ACCOUNT_DEPOSIT_ACCOUNTING_MISMATCH';
  END IF;
  SELECT count(*) AS total,
         count(*) FILTER (WHERE l.direction = 'DEBIT' AND l.amount = NEW.amount AND l.branch_id = NEW.branch_id
           AND EXISTS (SELECT 1 FROM public.accounting_account_roles r
                        WHERE r.tenant_id = l.tenant_id AND r.account_id = l.account_id AND r.status = 'ACTIVE'
                          AND r.role_code = 'CASHIER_CASH_CONTROL' AND r.currency = NEW.currency
                          AND (r.branch_id IS NULL OR r.branch_id = NEW.branch_id))) AS cash_debits,
         count(*) FILTER (WHERE l.direction = 'CREDIT' AND l.amount = NEW.amount AND l.branch_id = account.branch_id
           AND EXISTS (SELECT 1 FROM public.accounting_account_roles r
                         JOIN public.accounting_chart_of_accounts c ON c.tenant_id = r.tenant_id AND c.id = r.account_id
                        WHERE r.tenant_id = l.tenant_id AND r.account_id = l.account_id AND r.status = 'ACTIVE'
                          AND r.role_code = 'CUSTOMER_DEPOSITS_LIABILITY' AND r.currency = NEW.currency
                          AND c.account_type = 'LIABILITY'
                          AND (r.branch_id IS NULL OR r.branch_id = account.branch_id))) AS liability_credits
    INTO lines
    FROM public.accounting_journal_lines l WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.journal_entry_id;
  IF lines.total <> 2 OR lines.cash_debits <> 1 OR lines.liability_credits <> 1 THEN
    RAISE EXCEPTION 'ACCOUNT_DEPOSIT_ACCOUNTING_MISMATCH';
  END IF;

  -- Subledger: el crédito CASH_DEPOSIT del mismo importe y hecho contable.
  SELECT m.* INTO credit FROM public.customer_account_movements m
   WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.account_movement_id;
  IF credit.id IS NULL OR credit.account_id <> NEW.account_id OR credit.movement_type <> 'CASH_DEPOSIT'
     OR credit.direction <> 'CREDIT' OR credit.amount <> NEW.amount OR credit.currency <> NEW.currency
     OR credit.accounting_event_id IS DISTINCT FROM NEW.accounting_event_id OR credit.reversal_of IS NOT NULL
     OR credit.source_type <> 'customer_account_deposit' OR credit.source_id IS DISTINCT FROM NEW.id
     OR credit.operational_date <> NEW.operational_date OR credit.created_by <> NEW.created_by THEN
    RAISE EXCEPTION 'ACCOUNT_DEPOSIT_SUBLEDGER_MISMATCH';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_deposit_guard_163 ON customer_account_deposits;
CREATE TRIGGER customer_account_deposit_guard_163 BEFORE INSERT ON customer_account_deposits
  FOR EACH ROW EXECUTE FUNCTION customer_account_deposit_guard_163();
DROP TRIGGER IF EXISTS customer_account_deposits_immutable_163 ON customer_account_deposits;
CREATE TRIGGER customer_account_deposits_immutable_163 BEFORE UPDATE OR DELETE ON customer_account_deposits
  FOR EACH ROW EXECUTE FUNCTION customer_account_deposit_immutable_163();
DROP TRIGGER IF EXISTS customer_account_deposits_no_truncate_163 ON customer_account_deposits;
CREATE TRIGGER customer_account_deposits_no_truncate_163 BEFORE TRUNCATE ON customer_account_deposits
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_deposit_immutable_163();

CREATE OR REPLACE FUNCTION customer_account_voucher_guard_163() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_deposits d WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.deposit_id) THEN
    RAISE EXCEPTION 'ACCOUNT_VOUCHER_SOURCE_NOT_FOUND';
  END IF;
  NEW.snapshot_sha256 := encode(sha256(convert_to(NEW.snapshot::text, 'UTF8')), 'hex');
  NEW.issued_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_voucher_guard_163 ON customer_account_vouchers;
CREATE TRIGGER customer_account_voucher_guard_163 BEFORE INSERT ON customer_account_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_voucher_guard_163();
DROP TRIGGER IF EXISTS customer_account_vouchers_immutable_163 ON customer_account_vouchers;
CREATE TRIGGER customer_account_vouchers_immutable_163 BEFORE UPDATE OR DELETE ON customer_account_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_deposit_immutable_163();
DROP TRIGGER IF EXISTS customer_account_vouchers_no_truncate_163 ON customer_account_vouchers;
CREATE TRIGGER customer_account_vouchers_no_truncate_163 BEFORE TRUNCATE ON customer_account_vouchers
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_deposit_immutable_163();

-- Al COMMIT: ninguna pieza de un depósito existe sin el depósito y su
-- comprobante. Un fallo intermedio que se intentara confirmar aborta todo.
CREATE OR REPLACE FUNCTION customer_account_deposit_complete_163() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF TG_TABLE_NAME = 'cash_movements' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_deposits d
                    WHERE d.tenant_id = NEW.tenant_id AND d.cash_movement_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_DEPOSIT_INCOMPLETE';
    END IF;
  ELSIF TG_TABLE_NAME = 'customer_account_movements' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_deposits d
                    WHERE d.tenant_id = NEW.tenant_id AND d.account_movement_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_DEPOSIT_INCOMPLETE';
    END IF;
  ELSIF TG_TABLE_NAME = 'accounting_events' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_deposits d
                    WHERE d.tenant_id = NEW.tenant_id AND d.accounting_event_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_DEPOSIT_INCOMPLETE';
    END IF;
  ELSIF TG_TABLE_NAME = 'customer_account_deposits' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_vouchers v
                    WHERE v.tenant_id = NEW.tenant_id AND v.deposit_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_DEPOSIT_INCOMPLETE';
    END IF;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_deposit_cash_complete_163 ON cash_movements;
CREATE CONSTRAINT TRIGGER customer_account_deposit_cash_complete_163 AFTER INSERT ON cash_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type = 'CUSTOMER_ACCOUNT_DEPOSIT')
  EXECUTE FUNCTION customer_account_deposit_complete_163();
DROP TRIGGER IF EXISTS customer_account_deposit_credit_complete_163 ON customer_account_movements;
CREATE CONSTRAINT TRIGGER customer_account_deposit_credit_complete_163 AFTER INSERT ON customer_account_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type = 'CASH_DEPOSIT' AND NEW.reversal_of IS NULL)
  EXECUTE FUNCTION customer_account_deposit_complete_163();
DROP TRIGGER IF EXISTS customer_account_deposit_event_complete_163 ON accounting_events;
CREATE CONSTRAINT TRIGGER customer_account_deposit_event_complete_163 AFTER INSERT ON accounting_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.operation_type = 'CUSTOMER_ACCOUNT_DEPOSIT' AND NEW.reversal_of_event_id IS NULL)
  EXECUTE FUNCTION customer_account_deposit_complete_163();
DROP TRIGGER IF EXISTS customer_account_deposit_voucher_complete_163 ON customer_account_deposits;
CREATE CONSTRAINT TRIGGER customer_account_deposit_voucher_complete_163 AFTER INSERT ON customer_account_deposits
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_deposit_complete_163();

-- 7. El depósito en efectivo queda operable (sigue exigiendo hecho contable).
--    Retiros, transferencias, intereses y comisiones siguen RESERVED.
UPDATE account_movement_types SET status = 'ENABLED' WHERE code = 'CASH_DEPOSIT' AND status = 'RESERVED';
COMMENT ON TABLE account_movement_types IS
  'Tipos de movimiento del subledger de Cuentas de Clientes (162). Solo CASH_DEPOSIT está ENABLED (163, integrado con Caja y Contabilidad); el resto RESERVED hasta su fase autorizada.';

-- 8. RLS por empresa; el alcance de sucursal se aplica a través de la cuenta.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['customer_account_deposits','customer_account_vouchers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))', t);
  END LOOP;
END $$;

INSERT INTO schema_migrations(version,name) VALUES(163,'customer_accounts_deposits') ON CONFLICT(version) DO NOTHING;
COMMIT;
