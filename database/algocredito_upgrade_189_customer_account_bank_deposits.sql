-- migration-window: maintenance
-- Cuentas de Clientes: depósitos por transferencia bancaria y por cheque (189).
--
-- Autorización del propietario (2026-11-10): fases 1–4 del diseño de depósitos no en efectivo, en una sola
-- migración, ampliando el Financial Core solo con lo necesario (tipos de movimiento BANK_TRANSFER_IN y
-- CHECK_DEPOSIT, operación contable con débito al banco receptor, ampliación de las guardas del pasivo y del
-- banco). Decisiones D1–D13 aprobadas: se acredita solo cuando otra persona confirma en el banco; lo pendiente no
-- es saldo ni disponible; cheques sin disponibilidad anticipada; banco de la misma sucursal y moneda; fecha de la
-- confirmación (la fecha valor es informativa); rechazo, devolución y vencimiento sin efecto financiero; reverso
-- posterior aprobado por otra persona, con incidencia sin sobregiro si no hay fondos.
--
-- Diseño:
--   * Un registro por instrucción (transferencia o cheque) con estados RECEIVED → PROCESSING → CREDITED, o
--     REJECTED / RETURNED (solo cheques) / EXPIRED sin efecto financiero.
--   * La acreditación, en una transacción: hecho contable (débito hoja del banco receptor, crédito pasivo de
--     depósitos), crédito BANK_TRANSFER_IN o CHECK_DEPOSIT, comprobante MOV y auditoría. Sin Caja.
--   * Duplicados: una referencia por banco receptor y un cheque (banco, cuenta, número) entre los vivos; un cheque
--     devuelto solo se vuelve a presentar enlazado al anterior.
--   * Reverso posterior: reserva de fondos al pedirlo y aprobación de otra persona; sin fondos nace como incidencia
--     REVIEW_REQUIRED sin dinero.
\set ON_ERROR_STOP on
BEGIN;

DO $upgrade$ BEGIN
  IF EXISTS (SELECT 1 FROM schema_migrations WHERE version = 189) THEN RETURN; END IF;

-- Normaliza referencias bancarias para comparar duplicados: solo letras y números, en mayúsculas.
CREATE FUNCTION account_bank_ref_norm_189(p_value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT nullif(upper(regexp_replace(coalesce(p_value, ''), '[^A-Za-z0-9]', '', 'g')), '')
$fn$;

-- Familias existentes (la restricción de 170 no cambia, así su SQL sigue siendo repetible): una transferencia
-- bancaria recibida es TRANSFER y un cheque depositado, como el efectivo, CASH. La familia solo clasifica.
INSERT INTO account_movement_types(code, label, direction, family, status, requires_accounting_event) VALUES
  ('BANK_TRANSFER_IN', 'Transferencia bancaria recibida', 'CREDIT', 'TRANSFER', 'RESERVED', true),
  ('CHECK_DEPOSIT', 'Depósito de cheque', 'CREDIT', 'CASH', 'RESERVED', true)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE customer_account_bank_deposits (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  client_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL,
  channel varchar(8) NOT NULL CHECK (channel IN ('TRANSFER','CHECK')),
  bank_account_id uuid NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  bank_reference varchar(60),
  reference_key varchar(60) GENERATED ALWAYS AS (account_bank_ref_norm_189(bank_reference)) STORED,
  value_date date NOT NULL,
  payer_name varchar(160) NOT NULL CHECK (length(btrim(payer_name)) >= 2),
  payer_document varchar(30),
  payer_bank varchar(80),
  check_account varchar(40),
  check_number varchar(30),
  check_key varchar(160) GENERATED ALWAYS AS (CASE WHEN channel = 'CHECK' THEN account_bank_ref_norm_189(payer_bank) || ':'
    || account_bank_ref_norm_189(check_account) || ':' || account_bank_ref_norm_189(check_number) END) STORED,
  registration_note varchar(1000),
  represented_of uuid,
  status varchar(12) NOT NULL DEFAULT 'RECEIVED'
    CHECK (status IN ('RECEIVED','PROCESSING','CREDITED','REJECTED','RETURNED','EXPIRED','REVERSED')),
  expires_at timestamptz NOT NULL,
  registered_by uuid NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_by uuid,
  confirmed_at timestamptz,
  bank_confirmation varchar(1000),
  closed_by uuid,
  closed_at timestamptz,
  close_reason varchar(1000),
  operational_date date,
  movement_id uuid,
  accounting_event_id uuid,
  journal_entry_id uuid,
  voucher_number varchar(32),
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  -- El banco receptor es de la misma sucursal y moneda que la cuenta (D10).
  FOREIGN KEY (tenant_id, bank_account_id, branch_id, currency) REFERENCES accounting_bank_accounts(tenant_id, id, branch_id, currency),
  FOREIGN KEY (tenant_id, represented_of) REFERENCES customer_account_bank_deposits(tenant_id, id),
  FOREIGN KEY (tenant_id, registered_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, closed_by) REFERENCES memberships(tenant_id, user_id),
  CHECK ((channel = 'TRANSFER' AND account_bank_ref_norm_189(bank_reference) IS NOT NULL
          AND check_account IS NULL AND check_number IS NULL AND represented_of IS NULL)
      OR (channel = 'CHECK' AND account_bank_ref_norm_189(payer_bank) IS NOT NULL
          AND account_bank_ref_norm_189(check_account) IS NOT NULL AND account_bank_ref_norm_189(check_number) IS NOT NULL)),
  -- Quien registra no confirma (D2), sin excepción OWNER.
  CHECK (confirmed_by IS NULL OR confirmed_by <> registered_by),
  CHECK ((status IN ('PROCESSING','CREDITED','REVERSED')) = (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL
         AND length(btrim(coalesce(bank_confirmation, ''))) >= 5)),
  CHECK ((status IN ('CREDITED','REVERSED')) = (movement_id IS NOT NULL AND accounting_event_id IS NOT NULL
         AND journal_entry_id IS NOT NULL AND voucher_number IS NOT NULL AND operational_date IS NOT NULL)),
  CHECK ((status IN ('REJECTED','RETURNED')) = (closed_by IS NOT NULL)),
  CHECK ((status IN ('REJECTED','RETURNED','EXPIRED')) = (closed_at IS NOT NULL)),
  CHECK (status NOT IN ('REJECTED','RETURNED') OR length(btrim(coalesce(close_reason, ''))) >= 3),
  CHECK (status <> 'RETURNED' OR channel = 'CHECK')
);
-- Una referencia por banco receptor y un cheque entre los registros vivos (un rechazo o vencimiento la libera).
CREATE UNIQUE INDEX customer_account_bank_deposits_reference_189 ON customer_account_bank_deposits (tenant_id, bank_account_id, reference_key)
  WHERE channel = 'TRANSFER' AND status IN ('RECEIVED','PROCESSING','CREDITED','REVERSED');
CREATE UNIQUE INDEX customer_account_bank_deposits_check_189 ON customer_account_bank_deposits (tenant_id, check_key)
  WHERE channel = 'CHECK' AND status IN ('RECEIVED','PROCESSING','CREDITED','REVERSED');
CREATE UNIQUE INDEX customer_account_bank_deposits_representation_189 ON customer_account_bank_deposits (tenant_id, represented_of)
  WHERE represented_of IS NOT NULL AND status IN ('RECEIVED','PROCESSING','CREDITED','REVERSED');
CREATE INDEX customer_account_bank_deposits_pending_189 ON customer_account_bank_deposits (tenant_id, registered_at) WHERE status = 'RECEIVED';
CREATE INDEX customer_account_bank_deposits_account_189 ON customer_account_bank_deposits (tenant_id, account_id, registered_at DESC);
CREATE INDEX customer_account_bank_deposits_returned_189 ON customer_account_bank_deposits (tenant_id, check_key) WHERE status = 'RETURNED';

CREATE TABLE customer_account_bank_deposit_reversals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  deposit_id uuid NOT NULL,
  account_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  status varchar(16) NOT NULL CHECK (status IN ('PENDING','PROCESSING','EXECUTED','REJECTED','CANCELLED','EXPIRED','REVIEW_REQUIRED')),
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) >= 3),
  evidence varchar(2000) NOT NULL CHECK (length(btrim(evidence)) >= 5),
  review_reason varchar(500),
  hold_id uuid,
  expires_at timestamptz NOT NULL,
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by uuid,
  decided_at timestamptz,
  decision_reason varchar(1000),
  closed_by uuid,
  closed_at timestamptz,
  close_reason varchar(1000),
  operational_date date,
  movement_id uuid,
  accounting_event_id uuid,
  journal_entry_id uuid,
  voucher_number varchar(32),
  idempotency_key uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, deposit_id) REFERENCES customer_account_bank_deposits(tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, hold_id) REFERENCES customer_account_holds(tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, closed_by) REFERENCES memberships(tenant_id, user_id),
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK ((status IN ('PROCESSING','EXECUTED','REJECTED')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK ((status = 'EXECUTED') = (movement_id IS NOT NULL AND accounting_event_id IS NOT NULL AND journal_entry_id IS NOT NULL
         AND voucher_number IS NOT NULL AND operational_date IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (closed_by IS NOT NULL)),
  CHECK ((status IN ('CANCELLED','EXPIRED')) = (closed_at IS NOT NULL)),
  CHECK (status <> 'REJECTED' OR length(btrim(coalesce(decision_reason, ''))) >= 3),
  CHECK (status NOT IN ('PENDING','PROCESSING','EXECUTED') OR hold_id IS NOT NULL),
  CHECK ((review_reason IS NOT NULL) = (status = 'REVIEW_REQUIRED' OR (status = 'CANCELLED' AND hold_id IS NULL))),
  CHECK (review_reason IS NULL OR hold_id IS NULL)
);
-- Un reverso vivo, ejecutado o en incidencia por depósito.
CREATE UNIQUE INDEX customer_account_bank_deposit_reversals_live_189 ON customer_account_bank_deposit_reversals (tenant_id, deposit_id)
  WHERE status IN ('PENDING','PROCESSING','EXECUTED','REVIEW_REQUIRED');
CREATE INDEX customer_account_bank_deposit_reversals_pending_189 ON customer_account_bank_deposit_reversals (tenant_id, requested_at)
  WHERE status IN ('PENDING','REVIEW_REQUIRED');

CREATE TABLE customer_account_bank_deposit_vouchers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  deposit_id uuid NOT NULL,
  reversal_id uuid,
  document_type varchar(32) NOT NULL CHECK (document_type IN ('ACCOUNT_BANK_DEPOSIT','ACCOUNT_BANK_DEPOSIT_REVERSAL')),
  voucher_number varchar(32) NOT NULL,
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256 char(64) NOT NULL,
  issued_by uuid NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, voucher_number),
  FOREIGN KEY (tenant_id, deposit_id) REFERENCES customer_account_bank_deposits(tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_id) REFERENCES customer_account_bank_deposit_reversals(tenant_id, id),
  CHECK ((document_type = 'ACCOUNT_BANK_DEPOSIT_REVERSAL') = (reversal_id IS NOT NULL))
);
CREATE UNIQUE INDEX customer_account_bank_deposit_vouchers_deposit_189 ON customer_account_bank_deposit_vouchers (tenant_id, deposit_id)
  WHERE document_type = 'ACCOUNT_BANK_DEPOSIT';
CREATE UNIQUE INDEX customer_account_bank_deposit_vouchers_reversal_189 ON customer_account_bank_deposit_vouchers (tenant_id, reversal_id)
  WHERE reversal_id IS NOT NULL;

INSERT INTO schema_migrations(version, name) VALUES (189, 'Customer account bank transfer and check deposits');
END $upgrade$;

-- 1. Contabilidad: una operación y un origen nuevos (mismos nombres, todos los valores previos).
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
  'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_ACCOUNT_WITHDRAWAL', 'CUSTOMER_ACCOUNT_TRANSFER',
  'LOAN_PAYMENT_ACCOUNT', 'ACCOUNT_INTEREST_ACCRUAL', 'ACCOUNT_INTEREST_CREDIT',
  'ACCOUNT_FEE_CHARGE', 'CUSTOMER_ACCOUNT_BANK_DEPOSIT'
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
  'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_ACCOUNT_WITHDRAWAL', 'CUSTOMER_ACCOUNT_TRANSFER',
  'LOAN_PAYMENT_ACCOUNT', 'ACCOUNT_INTEREST_ACCRUAL', 'ACCOUNT_INTEREST_CREDIT',
  'ACCOUNT_FEE_CHARGE', 'CUSTOMER_ACCOUNT_BANK_DEPOSIT'
));
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_140;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement', 'cash_fund_delivery',
  'cash_transfer', 'cash_reconciliation_difference', 'loan_workout', 'payroll_period',
  'loan_branch_transfer', 'cash_legacy_regularization', 'accounting_manual_entry',
  'loan_accounting_adjustment', 'loan_charge_off', 'operational_expense', 'operational_expense_payment',
  'payroll_payment', 'accounting_year_close', 'accounting_adoption', 'customer_account_transfer',
  'customer_account_interest_accrual', 'customer_account_interest_posting', 'customer_account_fee_charge',
  'customer_account_bank_deposit'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_140;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'cash_session_closure', 'cash_vault_day', 'cash_officer_custody',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization',
  'accounting_manual_entry', 'loan_accounting_adjustment', 'loan_charge_off',
  'operational_expense', 'operational_expense_payment', 'payroll_payment',
  'accounting_year_close', 'accounting_adoption', 'customer_account_transfer',
  'customer_account_interest_accrual', 'customer_account_interest_posting', 'customer_account_fee_charge',
  'customer_account_bank_deposit'
));
-- Un hecho de comisión-- El débito compensatorio de un reverso de depósito bancario consume su reserva (mismo nombre, todos los casos previos).
ALTER TABLE customer_account_movements DROP CONSTRAINT IF EXISTS account_reversal_reserve_link_165;
ALTER TABLE customer_account_movements ADD CONSTRAINT account_reversal_reserve_link_165 CHECK(
 reversal_of IS NULL OR consumed_hold_id IS NULL
 OR (source_type='account_cash_reversal' AND movement_type='CASH_DEPOSIT' AND direction='DEBIT')
 OR (source_type='customer_account_transfer_reversal' AND movement_type='TRANSFER_IN' AND direction='DEBIT')
 OR (source_type='customer_account_bank_deposit_reversal' AND movement_type IN ('BANK_TRANSFER_IN','CHECK_DEPOSIT') AND direction='DEBIT'));
-- Un hecho de depósito bancario nace de su depósito y con su operación; nunca de otro.
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_account_bank_deposit_189;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_account_bank_deposit_189 CHECK (
  ((operation_type = 'CUSTOMER_ACCOUNT_BANK_DEPOSIT') = (source_type = 'customer_account_bank_deposit'))
  AND (operation_type <> 'CUSTOMER_ACCOUNT_BANK_DEPOSIT' OR control_role IS NULL)
);

-- 2. Depósitos bancarios: registro sin efecto financiero; solo otra persona confirma; la acreditación y el reverso
--    avanzan por transiciones guardadas. Sin excepción OWNER.
CREATE OR REPLACE FUNCTION customer_account_bank_deposit_guard_189() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE acc record; prev record; bank record; today date;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_IMMUTABLE'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'RECEIVED' OR NEW.version <> 1 OR NEW.confirmed_by IS NOT NULL OR NEW.closed_by IS NOT NULL
       OR NEW.movement_id IS NOT NULL OR NEW.operational_date IS NOT NULL OR NEW.bank_confirmation IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INVALID';
    END IF;
    SELECT a.status, a.restriction, a.branch_id, a.currency, p.client_id AS holder INTO acc
      FROM public.customer_accounts a
      LEFT JOIN public.customer_account_parties p ON p.tenant_id = a.tenant_id AND p.account_id = a.id
       AND p.role = 'PRIMARY_HOLDER' AND p.valid_until IS NULL
     WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id;
    IF acc.branch_id IS NULL OR acc.branch_id <> NEW.branch_id OR acc.currency <> NEW.currency
       OR acc.holder IS DISTINCT FROM NEW.client_id THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INVALID';
    END IF;
    IF acc.status <> 'ACTIVE' THEN RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE'; END IF;
    IF acc.restriction IN ('NO_CREDITS','TOTAL') THEN RAISE EXCEPTION 'ACCOUNT_RESTRICTED'; END IF;
    SELECT b.is_active INTO bank FROM public.accounting_bank_accounts b WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.bank_account_id;
    IF bank.is_active IS DISTINCT FROM true THEN RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_BANK_INVALID'; END IF;
    today := public.account_interest_today_173(NEW.tenant_id);
    IF NEW.value_date > today THEN RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_VALUE_DATE_INVALID'; END IF;
    IF NEW.expires_at <= CURRENT_TIMESTAMP THEN RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INVALID'; END IF;
    IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.registered_by) THEN
      RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
    END IF;
    IF NEW.channel = 'CHECK' THEN
      -- Un cheque devuelto solo se vuelve a presentar enlazado al último registro devuelto.
      SELECT d.id, d.account_id INTO prev FROM public.customer_account_bank_deposits d
       WHERE d.tenant_id = NEW.tenant_id AND d.status = 'RETURNED'
         AND d.check_key = public.account_bank_ref_norm_189(NEW.payer_bank) || ':' || public.account_bank_ref_norm_189(NEW.check_account)
                           || ':' || public.account_bank_ref_norm_189(NEW.check_number)
       ORDER BY d.closed_at DESC, d.id DESC LIMIT 1;
      IF prev.id IS NOT NULL AND NEW.represented_of IS DISTINCT FROM prev.id THEN
        RAISE EXCEPTION 'ACCOUNT_BANK_CHECK_REPRESENTATION_REQUIRED';
      END IF;
      IF NEW.represented_of IS NOT NULL AND (prev.id IS NULL OR prev.account_id <> NEW.account_id) THEN
        RAISE EXCEPTION 'ACCOUNT_BANK_CHECK_REPRESENTATION_INVALID';
      END IF;
    END IF;
    NEW.registered_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.account_id, NEW.client_id, NEW.branch_id, NEW.currency, NEW.channel, NEW.bank_account_id,
      NEW.amount, NEW.bank_reference, NEW.value_date, NEW.payer_name, NEW.payer_document, NEW.payer_bank, NEW.check_account,
      NEW.check_number, NEW.registration_note, NEW.represented_of, NEW.expires_at, NEW.registered_by, NEW.registered_at,
      NEW.idempotency_key, NEW.request_fingerprint)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.account_id, OLD.client_id, OLD.branch_id, OLD.currency, OLD.channel, OLD.bank_account_id,
      OLD.amount, OLD.bank_reference, OLD.value_date, OLD.payer_name, OLD.payer_document, OLD.payer_bank, OLD.check_account,
      OLD.check_number, OLD.registration_note, OLD.represented_of, OLD.expires_at, OLD.registered_by, OLD.registered_at,
      OLD.idempotency_key, OLD.request_fingerprint)
     OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_IMMUTABLE';
  END IF;
  IF OLD.status = 'RECEIVED' AND NEW.status = 'PROCESSING' THEN
    IF (NEW.closed_by, NEW.closed_at, NEW.close_reason, NEW.movement_id, NEW.operational_date)
       IS DISTINCT FROM (OLD.closed_by, OLD.closed_at, OLD.close_reason, OLD.movement_id, OLD.operational_date) THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_TRANSITION_INVALID';
    END IF;
    IF OLD.expires_at <= CURRENT_TIMESTAMP THEN RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_EXPIRED'; END IF;
    IF NOT public.user_conflict_declaration_current_161(NEW.tenant_id, NEW.confirmed_by) THEN
      RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED';
    END IF;
    IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.confirmed_by) THEN
      RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
    END IF;
    IF NOT public.account_class_authorized_161(NEW.tenant_id, (SELECT t.regulatory_class FROM public.customer_accounts a
         JOIN public.account_product_types t ON t.code = a.product_type WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id)) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REQUIRED';
    END IF;
    NEW.confirmed_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF OLD.status = 'RECEIVED' AND NEW.status IN ('REJECTED','RETURNED','EXPIRED') THEN
    IF (NEW.confirmed_by, NEW.confirmed_at, NEW.bank_confirmation, NEW.movement_id, NEW.operational_date)
       IS DISTINCT FROM (OLD.confirmed_by, OLD.confirmed_at, OLD.bank_confirmation, OLD.movement_id, OLD.operational_date) THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_TRANSITION_INVALID';
    END IF;
    IF NEW.status = 'EXPIRED' AND (OLD.expires_at > CURRENT_TIMESTAMP OR NEW.closed_by IS NOT NULL) THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_TRANSITION_INVALID';
    END IF;
    NEW.closed_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF OLD.status = 'PROCESSING' AND NEW.status = 'CREDITED' THEN
    IF (NEW.confirmed_by, NEW.confirmed_at, NEW.bank_confirmation, NEW.closed_by, NEW.closed_at)
       IS DISTINCT FROM (OLD.confirmed_by, OLD.confirmed_at, OLD.bank_confirmation, OLD.closed_by, OLD.closed_at)
       OR NEW.operational_date <> public.account_interest_today_173(NEW.tenant_id) THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_TRANSITION_INVALID';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'CREDITED' AND NEW.status = 'REVERSED' THEN
    IF (NEW.confirmed_by, NEW.confirmed_at, NEW.bank_confirmation, NEW.closed_by, NEW.closed_at, NEW.operational_date,
        NEW.movement_id, NEW.accounting_event_id, NEW.journal_entry_id, NEW.voucher_number)
       IS DISTINCT FROM (OLD.confirmed_by, OLD.confirmed_at, OLD.bank_confirmation, OLD.closed_by, OLD.closed_at, OLD.operational_date,
        OLD.movement_id, OLD.accounting_event_id, OLD.journal_entry_id, OLD.voucher_number)
       OR NOT EXISTS (SELECT 1 FROM public.customer_account_bank_deposit_reversals r WHERE r.tenant_id = NEW.tenant_id
                       AND r.deposit_id = NEW.id AND r.status = 'PROCESSING') THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_TRANSITION_INVALID';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_TRANSITION_INVALID';
END $$;
DROP TRIGGER IF EXISTS customer_account_bank_deposit_guard_189 ON customer_account_bank_deposits;
CREATE TRIGGER customer_account_bank_deposit_guard_189 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_bank_deposits
  FOR EACH ROW EXECUTE FUNCTION customer_account_bank_deposit_guard_189();
DROP TRIGGER IF EXISTS customer_account_bank_deposits_no_truncate_189 ON customer_account_bank_deposits;
CREATE TRIGGER customer_account_bank_deposits_no_truncate_189 BEFORE TRUNCATE ON customer_account_bank_deposits
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- 3. Reverso posterior a la acreditación (D8): lo pide una persona con la reserva de fondos; lo decide otra.
--    Sin fondos nace como incidencia REVIEW_REQUIRED, sin reserva ni dinero, y solo se cancela.
CREATE OR REPLACE FUNCTION customer_account_bank_deposit_reversal_guard_189() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE d record; h record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_REVERSAL_IMMUTABLE'; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT x.* INTO d FROM public.customer_account_bank_deposits x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.deposit_id;
    IF d.id IS NULL OR d.status <> 'CREDITED' OR d.account_id <> NEW.account_id OR d.branch_id <> NEW.branch_id
       OR d.currency <> NEW.currency OR d.amount <> NEW.amount OR NEW.version <> 1 OR NEW.decided_by IS NOT NULL
       OR NEW.closed_by IS NOT NULL OR NEW.movement_id IS NOT NULL OR NEW.status NOT IN ('PENDING','REVIEW_REQUIRED')
       OR NEW.expires_at <= CURRENT_TIMESTAMP THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_REVERSAL_INVALID';
    END IF;
    IF NEW.status = 'PENDING' THEN
      SELECT x.* INTO h FROM public.customer_account_holds x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.hold_id;
      IF h.id IS NULL OR h.kind <> 'OPERATIONAL' OR h.status <> 'ACTIVE' OR h.account_id <> NEW.account_id OR h.amount <> NEW.amount
         OR h.source_type <> 'customer_account_bank_deposit_reversal' OR h.source_id IS DISTINCT FROM NEW.id
         OR h.expires_at IS DISTINCT FROM NEW.expires_at THEN
        RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_REVERSAL_INVALID';
      END IF;
    END IF;
    IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.requested_by) THEN
      RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
    END IF;
    NEW.requested_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.deposit_id, NEW.account_id, NEW.branch_id, NEW.currency, NEW.amount, NEW.reason, NEW.evidence,
      NEW.review_reason, NEW.hold_id, NEW.expires_at, NEW.requested_by, NEW.requested_at, NEW.idempotency_key)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.deposit_id, OLD.account_id, OLD.branch_id, OLD.currency, OLD.amount, OLD.reason,
      OLD.evidence, OLD.review_reason, OLD.hold_id, OLD.expires_at, OLD.requested_by, OLD.requested_at, OLD.idempotency_key)
     OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_REVERSAL_IMMUTABLE';
  END IF;
  IF NOT ((OLD.status = 'PENDING' AND NEW.status IN ('PROCESSING','REJECTED','CANCELLED','EXPIRED'))
       OR (OLD.status = 'REVIEW_REQUIRED' AND NEW.status = 'CANCELLED')
       OR (OLD.status = 'PROCESSING' AND NEW.status = 'EXECUTED')) THEN
    RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_REVERSAL_TRANSITION_INVALID';
  END IF;
  IF OLD.status = 'PROCESSING' AND NEW.decided_by IS DISTINCT FROM OLD.decided_by THEN
    RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_REVERSAL_IMMUTABLE';
  END IF;
  IF NEW.status IN ('PROCESSING','REJECTED') THEN
    IF OLD.expires_at <= CURRENT_TIMESTAMP THEN RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_REVERSAL_EXPIRED'; END IF;
    IF NOT public.user_conflict_declaration_current_161(NEW.tenant_id, NEW.decided_by) THEN
      RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED';
    END IF;
    IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.decided_by) THEN
      RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
    END IF;
    NEW.decided_at := CURRENT_TIMESTAMP;
  ELSIF NEW.status = 'CANCELLED' THEN
    IF OLD.status = 'PENDING' AND NEW.closed_by IS DISTINCT FROM OLD.requested_by THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_REVERSAL_TRANSITION_INVALID';
    END IF;
    NEW.closed_at := CURRENT_TIMESTAMP;
  ELSIF NEW.status = 'EXPIRED' THEN
    IF OLD.expires_at > CURRENT_TIMESTAMP OR NEW.closed_by IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_REVERSAL_TRANSITION_INVALID';
    END IF;
    NEW.closed_at := CURRENT_TIMESTAMP;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_bank_deposit_reversal_guard_189 ON customer_account_bank_deposit_reversals;
CREATE TRIGGER customer_account_bank_deposit_reversal_guard_189 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_bank_deposit_reversals
  FOR EACH ROW EXECUTE FUNCTION customer_account_bank_deposit_reversal_guard_189();
DROP TRIGGER IF EXISTS customer_account_bank_deposit_reversals_no_truncate_189 ON customer_account_bank_deposit_reversals;
CREATE TRIGGER customer_account_bank_deposit_reversals_no_truncate_189 BEFORE TRUNCATE ON customer_account_bank_deposit_reversals
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- 4. Comprobantes: inmutables; la serie MOV es común con el resto de Cuentas.
CREATE OR REPLACE FUNCTION customer_account_bank_deposit_voucher_guard_189() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_VOUCHER_IMMUTABLE'; END IF;
  NEW.snapshot_sha256 := encode(sha256(convert_to(NEW.snapshot::text, 'UTF8')), 'hex');
  NEW.issued_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_bank_deposit_voucher_guard_189 ON customer_account_bank_deposit_vouchers;
CREATE TRIGGER customer_account_bank_deposit_voucher_guard_189 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_bank_deposit_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_bank_deposit_voucher_guard_189();
DROP TRIGGER IF EXISTS customer_account_bank_deposit_vouchers_no_truncate_189 ON customer_account_bank_deposit_vouchers;
CREATE TRIGGER customer_account_bank_deposit_vouchers_no_truncate_189 BEFORE TRUNCATE ON customer_account_bank_deposit_vouchers
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- 5. Subledger: BANK_TRANSFER_IN y CHECK_DEPOSIT nacen solo de su confirmación (crédito) o de su reverso aprobado
--    (compensación que consume la reserva).
CREATE OR REPLACE FUNCTION customer_account_movement_bank_deposit_189() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE d record; r record;
BEGIN
  IF NEW.reversal_of IS NULL THEN
    SELECT x.* INTO d FROM public.customer_account_bank_deposits x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.source_id;
    IF NEW.source_type <> 'customer_account_bank_deposit' OR NEW.source_module <> 'accounts' OR d.id IS NULL
       OR d.status <> 'PROCESSING' OR d.account_id <> NEW.account_id OR d.amount <> NEW.amount OR d.currency <> NEW.currency
       OR d.confirmed_by <> NEW.created_by OR NEW.direction <> 'CREDIT' OR NEW.consumed_hold_id IS NOT NULL
       OR NEW.movement_type <> (CASE d.channel WHEN 'TRANSFER' THEN 'BANK_TRANSFER_IN' ELSE 'CHECK_DEPOSIT' END) THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_MOVEMENT_INVALID';
    END IF;
  ELSE
    SELECT x.* INTO r FROM public.customer_account_bank_deposit_reversals x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.source_id;
    SELECT x.* INTO d FROM public.customer_account_bank_deposits x WHERE x.tenant_id = r.tenant_id AND x.id = r.deposit_id;
    IF NEW.source_type <> 'customer_account_bank_deposit_reversal' OR NEW.source_module <> 'accounts' OR r.id IS NULL
       OR r.status <> 'PROCESSING' OR d.movement_id IS DISTINCT FROM NEW.reversal_of OR r.amount <> NEW.amount
       OR r.decided_by <> NEW.created_by OR NEW.direction <> 'DEBIT' OR NEW.consumed_hold_id IS DISTINCT FROM r.hold_id THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_MOVEMENT_INVALID';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_movement_bank_deposit_189 ON customer_account_movements;
CREATE TRIGGER customer_account_movement_bank_deposit_189 BEFORE INSERT ON customer_account_movements
  FOR EACH ROW WHEN (NEW.movement_type IN ('BANK_TRANSFER_IN','CHECK_DEPOSIT')) EXECUTE FUNCTION customer_account_movement_bank_deposit_189();

-- 6. Contabilidad exacta: dos líneas, la hoja del banco receptor y el pasivo de depósitos.
CREATE OR REPLACE FUNCTION account_bank_deposit_entry_exact_189(p_tenant uuid, p_entry uuid, p_amount numeric, p_currency text,
  p_bank_gl uuid, p_reversal boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT count(*) = 2
     AND count(*) FILTER (WHERE x.account_id = p_bank_gl AND x.amount = p_amount
                            AND x.direction = (CASE WHEN p_reversal THEN 'CREDIT' ELSE 'DEBIT' END)) = 1
     AND count(*) FILTER (WHERE x.liability AND x.amount = p_amount
                            AND x.direction = (CASE WHEN p_reversal THEN 'DEBIT' ELSE 'CREDIT' END)) = 1
    FROM (SELECT l.account_id, l.direction, l.amount,
                 EXISTS (SELECT 1 FROM public.accounting_account_roles r WHERE r.tenant_id = l.tenant_id AND r.account_id = l.account_id
                          AND r.role_code = 'CUSTOMER_DEPOSITS_LIABILITY' AND r.currency = p_currency) AS liability
            FROM public.accounting_journal_lines l WHERE l.tenant_id = p_tenant AND l.entry_id = p_entry) x
$$;

-- 7. Al COMMIT ninguna pieza existe sola.
CREATE OR REPLACE FUNCTION customer_account_bank_deposit_complete_189() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE d record; r record; ev record; inv record; mv record; gl uuid; h record;
BEGIN
  IF TG_TABLE_NAME = 'customer_account_bank_deposits' THEN
    SELECT * INTO d FROM public.customer_account_bank_deposits WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
    IF d.status = 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INCOMPLETE'; END IF;
    IF d.status IN ('CREDITED','REVERSED') THEN
      SELECT b.gl_account_id INTO gl FROM public.accounting_bank_accounts b WHERE b.tenant_id = d.tenant_id AND b.id = d.bank_account_id;
      SELECT e.* INTO ev FROM public.accounting_events e WHERE e.tenant_id = d.tenant_id AND e.id = d.accounting_event_id;
      SELECT m.* INTO mv FROM public.customer_account_movements m WHERE m.tenant_id = d.tenant_id AND m.id = d.movement_id;
      IF ev.id IS NULL OR ev.operation_type <> 'CUSTOMER_ACCOUNT_BANK_DEPOSIT' OR ev.source_id <> d.id OR ev.amount <> d.amount
         OR ev.currency <> d.currency OR ev.status <> (CASE WHEN d.status = 'REVERSED' THEN 'REVERSED' ELSE 'POSTED' END)
         OR ev.journal_entry_id IS DISTINCT FROM d.journal_entry_id OR ev.business_date <> d.operational_date
         OR NOT public.account_bank_deposit_entry_exact_189(d.tenant_id, d.journal_entry_id, d.amount, d.currency, gl, false)
         OR mv.id IS NULL OR mv.direction <> 'CREDIT' OR mv.amount <> d.amount OR mv.account_id <> d.account_id
         OR mv.accounting_event_id <> ev.id OR mv.reversal_of IS NOT NULL OR mv.source_id <> d.id
         OR NOT EXISTS (SELECT 1 FROM public.customer_account_bank_deposit_vouchers v WHERE v.tenant_id = d.tenant_id
                         AND v.deposit_id = d.id AND v.document_type = 'ACCOUNT_BANK_DEPOSIT' AND v.voucher_number = d.voucher_number) THEN
        RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INCOMPLETE';
      END IF;
    END IF;
    RETURN NULL;
  ELSIF TG_TABLE_NAME = 'customer_account_bank_deposit_reversals' THEN
    SELECT * INTO r FROM public.customer_account_bank_deposit_reversals WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
    IF r.status = 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INCOMPLETE'; END IF;
    IF r.hold_id IS NOT NULL THEN
      SELECT x.* INTO h FROM public.customer_account_holds x WHERE x.tenant_id = r.tenant_id AND x.id = r.hold_id;
    END IF;
    IF r.status = 'EXECUTED' THEN
      SELECT x.* INTO d FROM public.customer_account_bank_deposits x WHERE x.tenant_id = r.tenant_id AND x.id = r.deposit_id;
      SELECT b.gl_account_id INTO gl FROM public.accounting_bank_accounts b WHERE b.tenant_id = d.tenant_id AND b.id = d.bank_account_id;
      SELECT e.* INTO inv FROM public.accounting_events e WHERE e.tenant_id = r.tenant_id AND e.id = r.accounting_event_id;
      SELECT m.* INTO mv FROM public.customer_account_movements m WHERE m.tenant_id = r.tenant_id AND m.id = r.movement_id;
      IF d.status <> 'REVERSED' OR inv.id IS NULL OR inv.reversal_of_event_id IS DISTINCT FROM d.accounting_event_id
         OR inv.status <> 'POSTED' OR inv.journal_entry_id IS DISTINCT FROM r.journal_entry_id
         OR NOT public.account_bank_deposit_entry_exact_189(r.tenant_id, r.journal_entry_id, r.amount, r.currency, gl, true)
         OR mv.id IS NULL OR mv.reversal_of IS DISTINCT FROM d.movement_id OR mv.accounting_event_id <> inv.id
         OR mv.amount <> r.amount OR mv.direction <> 'DEBIT'
         OR h.id IS NULL OR h.status <> 'CONSUMED' OR h.consumed_movement_id IS DISTINCT FROM mv.id
         OR NOT EXISTS (SELECT 1 FROM public.customer_account_bank_deposit_vouchers v WHERE v.tenant_id = r.tenant_id
                         AND v.reversal_id = r.id AND v.document_type = 'ACCOUNT_BANK_DEPOSIT_REVERSAL' AND v.voucher_number = r.voucher_number) THEN
        RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INCOMPLETE';
      END IF;
    ELSIF r.status IN ('REJECTED','CANCELLED') AND r.hold_id IS NOT NULL AND h.status = 'ACTIVE' THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INCOMPLETE';
    END IF;
    RETURN NULL;
  ELSIF TG_TABLE_NAME = 'customer_account_movements' THEN
    IF NEW.reversal_of IS NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.customer_account_bank_deposits x WHERE x.tenant_id = NEW.tenant_id
                      AND x.movement_id = NEW.id AND x.status IN ('CREDITED','REVERSED')) THEN
        RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INCOMPLETE';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_bank_deposit_reversals x WHERE x.tenant_id = NEW.tenant_id
                       AND x.movement_id = NEW.id AND x.status = 'EXECUTED') THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INCOMPLETE';
    END IF;
    RETURN NULL;
  END IF;
  -- accounting_events: un hecho de depósito bancario solo existe con su acreditación o su reverso.
  IF NEW.reversal_of_event_id IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_bank_deposits x WHERE x.tenant_id = NEW.tenant_id
                    AND x.accounting_event_id = NEW.id AND x.status IN ('CREDITED','REVERSED')) THEN
      RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INCOMPLETE';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_bank_deposit_reversals x WHERE x.tenant_id = NEW.tenant_id
                     AND x.accounting_event_id = NEW.id AND x.status = 'EXECUTED') THEN
    RAISE EXCEPTION 'ACCOUNT_BANK_DEPOSIT_INCOMPLETE';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_bank_deposit_complete_189 ON customer_account_bank_deposits;
CREATE CONSTRAINT TRIGGER customer_account_bank_deposit_complete_189 AFTER INSERT OR UPDATE ON customer_account_bank_deposits
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_bank_deposit_complete_189();
DROP TRIGGER IF EXISTS customer_account_bank_deposit_reversal_complete_189 ON customer_account_bank_deposit_reversals;
CREATE CONSTRAINT TRIGGER customer_account_bank_deposit_reversal_complete_189 AFTER INSERT OR UPDATE ON customer_account_bank_deposit_reversals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_bank_deposit_complete_189();
DROP TRIGGER IF EXISTS customer_account_bank_deposit_movement_complete_189 ON customer_account_movements;
CREATE CONSTRAINT TRIGGER customer_account_bank_deposit_movement_complete_189 AFTER INSERT ON customer_account_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type IN ('BANK_TRANSFER_IN','CHECK_DEPOSIT'))
  EXECUTE FUNCTION customer_account_bank_deposit_complete_189();
DROP TRIGGER IF EXISTS customer_account_bank_deposit_event_complete_189 ON accounting_events;
CREATE CONSTRAINT TRIGGER customer_account_bank_deposit_event_complete_189 AFTER INSERT ON accounting_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.operation_type = 'CUSTOMER_ACCOUNT_BANK_DEPOSIT')
  EXECUTE FUNCTION customer_account_bank_deposit_complete_189();

-- 8. Vencimientos (D11): lo pendiente vence sin efecto financiero; el reverso libera su reserva.
CREATE OR REPLACE FUNCTION customer_account_bank_deposits_expire_189(p_tenant uuid, p_limit integer DEFAULT 100) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT id, account_id FROM public.customer_account_bank_deposits WHERE tenant_id = p_tenant
            AND status = 'RECEIVED' AND expires_at <= CURRENT_TIMESTAMP ORDER BY expires_at, id
            LIMIT least(greatest(p_limit, 1), 500) FOR UPDATE SKIP LOCKED LOOP
    UPDATE public.customer_account_bank_deposits SET status = 'EXPIRED', version = version + 1 WHERE tenant_id = p_tenant AND id = r.id;
    INSERT INTO public.audit_logs(tenant_id, user_id, action, entity_type, entity_id, metadata)
    VALUES (p_tenant, NULL, 'ACCOUNT_BANK_DEPOSIT_EXPIRED', 'customer-account', r.account_id,
            jsonb_build_object('depositId', r.id, 'worker', 'account-operations'));
    n := n + 1;
  END LOOP;
  FOR r IN SELECT id, account_id, hold_id FROM public.customer_account_bank_deposit_reversals
            WHERE tenant_id = p_tenant AND status = 'PENDING' AND expires_at <= CURRENT_TIMESTAMP
            ORDER BY expires_at, id LIMIT least(greatest(p_limit, 1), 500) FOR UPDATE SKIP LOCKED LOOP
    PERFORM 1 FROM public.customer_accounts WHERE tenant_id = p_tenant AND id = r.account_id FOR UPDATE;
    UPDATE public.customer_account_holds SET status = 'EXPIRED', version = version + 1
     WHERE tenant_id = p_tenant AND id = r.hold_id AND status = 'ACTIVE';
    UPDATE public.customer_account_bank_deposit_reversals SET status = 'EXPIRED', version = version + 1
     WHERE tenant_id = p_tenant AND id = r.id;
    INSERT INTO public.audit_logs(tenant_id, user_id, action, entity_type, entity_id, metadata)
    VALUES (p_tenant, NULL, 'ACCOUNT_BANK_DEPOSIT_REVERSAL_EXPIRED', 'customer-account', r.account_id,
            jsonb_build_object('reversalId', r.id, 'worker', 'account-operations'));
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- 9. Componentes protegidos extendidos. Cada función conserva su texto vigente (188) con un único
--    cambio señalado «189».
CREATE OR REPLACE FUNCTION accounting_source_exists_124(p_tenant_id uuid, p_source_type text, p_source_id uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
  IF p_source_id IS NULL THEN RETURN false; END IF;
  RETURN CASE p_source_type
    WHEN 'payment' THEN EXISTS (SELECT 1 FROM public.payments WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_disbursement' THEN EXISTS (SELECT 1 FROM public.loan_disbursements WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_workout' THEN EXISTS (SELECT 1 FROM public.loan_workouts WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_branch_transfer' THEN EXISTS (SELECT 1 FROM public.loan_branch_transfers WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_movement' THEN EXISTS (SELECT 1 FROM public.cash_movements WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_vault_movement' THEN EXISTS (SELECT 1 FROM public.cash_vault_movements WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_fund_delivery' THEN EXISTS (SELECT 1 FROM public.cash_fund_deliveries WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_transfer' THEN EXISTS (SELECT 1 FROM public.cash_transfers WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_reconciliation_difference' THEN EXISTS (SELECT 1 FROM public.cash_reconciliation_differences WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'payroll_period' THEN EXISTS (SELECT 1 FROM public.payroll_periods WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_session_closure' THEN EXISTS (SELECT 1 FROM public.cash_session_closures WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_vault_day' THEN EXISTS (SELECT 1 FROM public.cash_vault_days WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_officer_custody' THEN EXISTS (SELECT 1 FROM public.cash_officer_custodies WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_legacy_regularization' THEN EXISTS (SELECT 1 FROM public.cash_legacy_regularizations WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'accounting_manual_entry' THEN EXISTS (SELECT 1 FROM public.accounting_manual_entries WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_accounting_adjustment' THEN EXISTS (SELECT 1 FROM public.loan_accounting_adjustments WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_charge_off' THEN EXISTS (SELECT 1 FROM public.loan_charge_offs WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'operational_expense' THEN EXISTS (SELECT 1 FROM public.accounting_operational_expenses WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'operational_expense_payment' THEN EXISTS (SELECT 1 FROM public.accounting_operational_expense_payments WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'payroll_payment' THEN EXISTS (SELECT 1 FROM public.accounting_payroll_payments WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'accounting_year_close' THEN EXISTS (SELECT 1 FROM public.accounting_fiscal_year_closes WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'accounting_adoption' THEN EXISTS (SELECT 1 FROM public.accounting_adoptions WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'customer_account_transfer' THEN EXISTS (SELECT 1 FROM public.customer_account_transfers WHERE tenant_id = p_tenant_id AND id = p_source_id)
    -- 173: devengo y acreditación de intereses de ahorro.
    WHEN 'customer_account_interest_accrual' THEN EXISTS (SELECT 1 FROM public.customer_account_interest_accruals WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'customer_account_interest_posting' THEN EXISTS (SELECT 1 FROM public.customer_account_interest_postings WHERE tenant_id = p_tenant_id AND id = p_source_id)
    -- 188: cobro de comisión de mantenimiento (su devolución conserva el origen).
    WHEN 'customer_account_fee_charge' THEN EXISTS (SELECT 1 FROM public.customer_account_fee_charges WHERE tenant_id = p_tenant_id AND id = p_source_id)
    -- 189: depósito por transferencia bancaria o cheque (su reverso conserva el origen).
    WHEN 'customer_account_bank_deposit' THEN EXISTS (SELECT 1 FROM public.customer_account_bank_deposits WHERE tenant_id = p_tenant_id AND id = p_source_id)
    ELSE false
  END;
END;
$$;

CREATE OR REPLACE FUNCTION accounting_line_guard_124() RETURNS trigger AS $$
DECLARE
  cuenta record;
  origen varchar(60);
  operacion varchar(30);
BEGIN
  SELECT is_active, allows_posting, controlled_by, code INTO cuenta
    FROM public.accounting_chart_of_accounts
   WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id;
  IF cuenta.code IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_INVALID' USING ERRCODE = 'P0001';
  END IF;
  IF NOT cuenta.is_active THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_INACTIVE'
      USING ERRCODE = 'P0001', DETAIL = 'La cuenta ' || cuenta.code || ' está inactiva.';
  END IF;
  IF NOT cuenta.allows_posting THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_NOT_POSTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'La cuenta ' || cuenta.code || ' no admite líneas.';
  END IF;
  IF public.account_liability_controlled_165(NEW.tenant_id,NEW.account_id) THEN
    SELECT source_type, operation_type INTO origen, operacion FROM public.accounting_journal_entries
      WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id;
    -- 169: además del depósito y el retiro (origen Caja), solo la transferencia interna.
    -- 170: y el cobro de préstamo desde cuenta (origen el pago, operación propia).
    -- 173: y la acreditación de intereses (su reverso conserva origen y operación).
    IF NOT coalesce((origen = 'cash_movement' AND operacion IN ('CUSTOMER_ACCOUNT_DEPOSIT','CUSTOMER_ACCOUNT_WITHDRAWAL'))
                    OR (origen = 'customer_account_transfer' AND operacion = 'CUSTOMER_ACCOUNT_TRANSFER')
                    OR (origen = 'payment' AND operacion = 'LOAN_PAYMENT_ACCOUNT')
                    OR (origen = 'customer_account_interest_posting' AND operacion = 'ACCOUNT_INTEREST_CREDIT')
                    -- 188: y el cobro de comisión de mantenimiento (su devolución conserva origen y operación).
                    OR (origen = 'customer_account_fee_charge' AND operacion = 'ACCOUNT_FEE_CHARGE')
                    -- 189: y el depósito bancario confirmado (su reverso conserva origen y operación).
                    OR (origen = 'customer_account_bank_deposit' AND operacion = 'CUSTOMER_ACCOUNT_BANK_DEPOSIT'), false) THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED';
    END IF;
  END IF;
  -- 173: la cuenta de intereses por pagar de ahorro solo la mueven los hechos de intereses.
  IF public.account_interest_payable_controlled_173(NEW.tenant_id, NEW.account_id) THEN
    SELECT source_type, operation_type INTO origen, operacion FROM public.accounting_journal_entries
      WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id;
    IF NOT coalesce((origen = 'customer_account_interest_accrual' AND operacion = 'ACCOUNT_INTEREST_ACCRUAL')
                    OR (origen = 'customer_account_interest_posting' AND operacion = 'ACCOUNT_INTEREST_CREDIT'), false) THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED';
    END IF;
  END IF;
  IF cuenta.controlled_by IS NOT NULL THEN
    SELECT source_type, operation_type INTO origen, operacion
      FROM public.accounting_journal_entries
     WHERE tenant_id = NEW.tenant_id AND id = NEW.entry_id;
    IF (cuenta.controlled_by = 'CASH' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'cash_fund_delivery', 'cash_transfer',
          'cash_reconciliation_difference', 'payment', 'loan_disbursement',
          'cash_legacy_regularization', 'operational_expense_payment', 'accounting_adoption'))
       OR (cuenta.controlled_by = 'LOANS' AND origen NOT IN (
          'payment', 'loan_disbursement', 'loan_workout', 'loan_branch_transfer', 'loan_charge_off', 'accounting_adoption'))
       OR (cuenta.controlled_by = 'BANK' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'payment', 'loan_disbursement',
          'operational_expense', 'operational_expense_payment', 'payroll_payment', 'accounting_adoption',
          -- 189: depósito bancario a una cuenta de cliente.
          'customer_account_bank_deposit')
          AND NOT (origen = 'accounting_manual_entry' AND operacion = 'OPENING_BALANCE')) THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || cuenta.code || ' la administra el subledger '
                       || cuenta.controlled_by || ': solo sus hechos la mueven.';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM accounting_bank_accounts b
             WHERE b.tenant_id=NEW.tenant_id AND b.gl_account_id=NEW.account_id) THEN
    IF origen IS NULL THEN
      SELECT source_type,operation_type INTO origen,operacion FROM accounting_journal_entries
       WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id;
    END IF;
    IF origen NOT IN ('cash_vault_movement','cash_movement','payment','loan_disbursement',
                     'operational_expense','operational_expense_payment','payroll_payment','accounting_adoption',
                     -- 189: depósito bancario a una cuenta de cliente.
                     'customer_account_bank_deposit')
       AND NOT (origen='accounting_manual_entry' AND operacion='OPENING_BALANCE') THEN
      RAISE EXCEPTION 'ACCOUNTING_BANK_ACCOUNT_CONTROLLED' USING ERRCODE='P0001';
    END IF;
    IF origen='cash_movement' AND EXISTS (
      SELECT 1 FROM cash_movements m JOIN accounting_bank_accounts b
        ON b.tenant_id=m.tenant_id AND b.id=m.bank_account_id
      WHERE m.tenant_id=NEW.tenant_id AND m.id=(SELECT source_id FROM accounting_journal_entries
        WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id)
        AND b.gl_account_id<>NEW.account_id) THEN
      RAISE EXCEPTION 'ACCOUNTING_BANK_SOURCE_MISMATCH' USING ERRCODE='P0001';
    END IF;
    -- 189: un depósito bancario solo mueve la hoja de su banco receptor.
    IF origen='customer_account_bank_deposit' AND EXISTS (
      SELECT 1 FROM customer_account_bank_deposits d JOIN accounting_bank_accounts b
        ON b.tenant_id=d.tenant_id AND b.id=d.bank_account_id
      WHERE d.tenant_id=NEW.tenant_id AND d.id=(SELECT source_id FROM accounting_journal_entries
        WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id)
        AND b.gl_account_id<>NEW.account_id) THEN
      RAISE EXCEPTION 'ACCOUNTING_BANK_SOURCE_MISMATCH' USING ERRCODE='P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

CREATE OR REPLACE FUNCTION account_liability_entry_valid_165(p_tenant uuid,p_entry uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.accounting_journal_entries j
 JOIN public.accounting_events e ON e.tenant_id=j.tenant_id AND e.id=j.event_id AND e.journal_entry_id=j.id
 WHERE j.tenant_id=p_tenant AND j.id=p_entry AND ((j.source_type='cash_movement' AND (
 (e.reversal_of_event_id IS NULL AND (
 EXISTS(SELECT 1 FROM public.customer_account_deposits d JOIN public.customer_account_movements m
   ON m.tenant_id=d.tenant_id AND m.id=d.account_movement_id
   JOIN public.cash_movements c ON c.tenant_id=d.tenant_id AND c.id=d.cash_movement_id
   WHERE d.tenant_id=e.tenant_id AND d.accounting_event_id=e.id AND d.journal_entry_id=j.id
   AND e.source_id=c.id AND e.amount=d.amount AND e.currency=d.currency AND m.accounting_event_id=e.id
   AND m.account_id=d.account_id AND m.amount=d.amount AND c.source_id=d.id AND c.amount=d.amount)
 OR EXISTS(SELECT 1 FROM public.customer_account_withdrawals w JOIN public.customer_account_movements m
   ON m.tenant_id=w.tenant_id AND m.id=w.account_movement_id
   JOIN public.cash_movements c ON c.tenant_id=w.tenant_id AND c.id=w.cash_movement_id
   WHERE w.tenant_id=e.tenant_id AND w.status='EXECUTED' AND w.accounting_event_id=e.id AND w.journal_entry_id=j.id
   AND e.source_id=c.id AND e.amount=w.amount AND e.currency=w.currency AND m.accounting_event_id=e.id
   AND m.account_id=w.account_id AND m.amount=w.amount AND c.source_id=w.id AND c.amount=w.amount)))
 OR (e.reversal_of_event_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.customer_account_operations o
   JOIN public.customer_account_movements m ON m.tenant_id=o.tenant_id AND m.id=o.account_movement_id
   JOIN public.cash_movements c ON c.tenant_id=o.tenant_id AND c.id=o.cash_movement_id
   WHERE o.tenant_id=e.tenant_id AND o.status='EXECUTED' AND o.kind IN ('DEPOSIT_REVERSAL','WITHDRAWAL_REVERSAL')
   AND o.accounting_event_id=e.id AND m.accounting_event_id=e.id AND m.reversal_of IS NOT NULL
   AND c.source_id=o.id AND c.source_type='account_cash_reversal' AND c.amount=o.amount))))
 -- 169: transferencia interna (pasivo a pasivo) y su reverso, con ambos movimientos del par.
 OR (j.source_type='customer_account_transfer' AND (
 (e.reversal_of_event_id IS NULL AND EXISTS(SELECT 1 FROM public.customer_account_transfers t
   JOIN public.customer_account_movements dm ON dm.tenant_id=t.tenant_id AND dm.id=t.debit_movement_id
   JOIN public.customer_account_movements cm ON cm.tenant_id=t.tenant_id AND cm.id=t.credit_movement_id
   WHERE t.tenant_id=e.tenant_id AND t.status='EXECUTED' AND t.accounting_event_id=e.id AND t.journal_entry_id=j.id
   AND e.source_id=t.id AND e.amount=t.amount AND e.currency=t.currency
   AND dm.accounting_event_id=e.id AND cm.accounting_event_id=e.id AND dm.account_id=t.origin_account_id
   AND cm.account_id=t.destination_account_id AND dm.amount=t.amount AND cm.amount=t.amount))
 OR (e.reversal_of_event_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.customer_account_transfer_reversals r
   JOIN public.customer_account_movements dd ON dd.tenant_id=r.tenant_id AND dd.id=r.debit_movement_id
   JOIN public.customer_account_movements oc ON oc.tenant_id=r.tenant_id AND oc.id=r.credit_movement_id
   WHERE r.tenant_id=e.tenant_id AND r.status='EXECUTED' AND r.accounting_event_id=e.id AND r.journal_entry_id=j.id
   AND e.source_id=r.transfer_id AND e.amount=r.amount AND e.currency=r.currency
   AND dd.accounting_event_id=e.id AND oc.accounting_event_id=e.id AND dd.account_id=r.destination_account_id
   AND oc.account_id=r.origin_account_id AND dd.reversal_of IS NOT NULL AND oc.reversal_of IS NOT NULL))))
 -- 170: cobro de préstamo desde cuenta (débito del pasivo) y su anulación, con el
 -- débito de la cuenta del titular respaldado por el mismo hecho.
 OR (j.source_type='payment' AND e.operation_type='LOAN_PAYMENT_ACCOUNT' AND (
 (e.reversal_of_event_id IS NULL AND EXISTS(SELECT 1 FROM public.customer_account_loan_payments r
   JOIN public.customer_account_movements m ON m.tenant_id=r.tenant_id AND m.id=r.account_movement_id
   JOIN public.payments p ON p.tenant_id=r.tenant_id AND p.id=r.payment_id
   WHERE r.tenant_id=e.tenant_id AND r.status IN ('EXECUTED','REVERSED') AND r.accounting_event_id=e.id
   AND e.source_id=p.id AND e.amount=r.amount AND e.currency=r.currency AND p.amount=r.amount
   AND p.method::text='CUSTOMER_ACCOUNT' AND m.accounting_event_id=e.id AND m.account_id=r.account_id
   AND m.amount=r.amount AND m.reversal_of IS NULL))
 OR (e.reversal_of_event_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.customer_account_loan_payments r
   JOIN public.customer_account_movements m ON m.tenant_id=r.tenant_id AND m.id=r.reversal_movement_id
   WHERE r.tenant_id=e.tenant_id AND r.status='REVERSED' AND r.reversal_event_id=e.id
   AND e.reversal_of_event_id=r.accounting_event_id AND e.source_id=r.payment_id AND e.amount=r.amount
   AND m.accounting_event_id=e.id AND m.account_id=r.account_id AND m.reversal_of=r.account_movement_id))))
 -- 173: acreditación de intereses (crédito del pasivo) y su reverso aprobado, con el movimiento
 -- INTEREST_CREDIT de la cuenta (o su compensación) respaldado por el mismo hecho.
 OR (j.source_type='customer_account_interest_posting' AND e.operation_type='ACCOUNT_INTEREST_CREDIT' AND (
 (e.reversal_of_event_id IS NULL AND EXISTS(SELECT 1 FROM public.customer_account_interest_postings p
   JOIN public.customer_account_movements m ON m.tenant_id=p.tenant_id AND m.id=p.movement_id
   WHERE p.tenant_id=e.tenant_id AND p.status IN ('CREDITED','REVERSED') AND p.accounting_event_id=e.id AND p.journal_entry_id=j.id
   AND e.source_id=p.id AND e.amount=p.amount AND e.currency=p.currency AND m.accounting_event_id=e.id
   AND m.account_id=p.account_id AND m.amount=p.amount AND m.reversal_of IS NULL))
 OR (e.reversal_of_event_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.customer_account_interest_reversals r
   JOIN public.customer_account_interest_postings p ON p.tenant_id=r.tenant_id AND p.id=r.posting_id
   JOIN public.customer_account_movements m ON m.tenant_id=r.tenant_id AND m.id=r.movement_id
   WHERE r.tenant_id=e.tenant_id AND r.status='EXECUTED' AND r.accounting_event_id=e.id AND r.journal_entry_id=j.id
   AND e.reversal_of_event_id=p.accounting_event_id AND e.source_id=p.id AND e.amount=r.amount
   AND m.accounting_event_id=e.id AND m.account_id=r.account_id AND m.reversal_of=p.movement_id))))
 -- 188: cobro de comisión de mantenimiento (débito del pasivo) y su devolución aprobada, con el
 -- movimiento FEE_DEBIT de la cuenta (o su compensación) respaldado por el mismo hecho.
 OR (j.source_type='customer_account_fee_charge' AND e.operation_type='ACCOUNT_FEE_CHARGE' AND (
 (e.reversal_of_event_id IS NULL AND EXISTS(SELECT 1 FROM public.customer_account_fee_charges c
   JOIN public.customer_account_movements m ON m.tenant_id=c.tenant_id AND m.id=c.movement_id
   WHERE c.tenant_id=e.tenant_id AND c.status IN ('CHARGED','REVERSED') AND c.accounting_event_id=e.id AND c.journal_entry_id=j.id
   AND e.source_id=c.id AND e.amount=c.amount AND e.currency=c.currency AND m.accounting_event_id=e.id
   AND m.account_id=c.account_id AND m.amount=c.amount AND m.reversal_of IS NULL))
 OR (e.reversal_of_event_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.customer_account_fee_refunds r
   JOIN public.customer_account_fee_charges c ON c.tenant_id=r.tenant_id AND c.id=r.charge_id
   JOIN public.customer_account_movements m ON m.tenant_id=r.tenant_id AND m.id=r.movement_id
   WHERE r.tenant_id=e.tenant_id AND r.status='EXECUTED' AND r.accounting_event_id=e.id AND r.journal_entry_id=j.id
   AND e.reversal_of_event_id=c.accounting_event_id AND e.source_id=c.id AND e.amount=r.amount
   AND m.accounting_event_id=e.id AND m.account_id=r.account_id AND m.reversal_of=c.movement_id))))
 -- 189: depósito bancario confirmado (crédito del pasivo) y su reverso aprobado, con el movimiento
 -- BANK_TRANSFER_IN o CHECK_DEPOSIT de la cuenta (o su compensación) respaldado por el mismo hecho.
 OR (j.source_type='customer_account_bank_deposit' AND e.operation_type='CUSTOMER_ACCOUNT_BANK_DEPOSIT' AND (
 (e.reversal_of_event_id IS NULL AND EXISTS(SELECT 1 FROM public.customer_account_bank_deposits d
   JOIN public.customer_account_movements m ON m.tenant_id=d.tenant_id AND m.id=d.movement_id
   WHERE d.tenant_id=e.tenant_id AND d.status IN ('CREDITED','REVERSED') AND d.accounting_event_id=e.id AND d.journal_entry_id=j.id
   AND e.source_id=d.id AND e.amount=d.amount AND e.currency=d.currency AND m.accounting_event_id=e.id
   AND m.account_id=d.account_id AND m.amount=d.amount AND m.reversal_of IS NULL))
 OR (e.reversal_of_event_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.customer_account_bank_deposit_reversals r
   JOIN public.customer_account_bank_deposits d ON d.tenant_id=r.tenant_id AND d.id=r.deposit_id
   JOIN public.customer_account_movements m ON m.tenant_id=r.tenant_id AND m.id=r.movement_id
   WHERE r.tenant_id=e.tenant_id AND r.status='EXECUTED' AND r.accounting_event_id=e.id AND r.journal_entry_id=j.id
   AND e.reversal_of_event_id=d.accounting_event_id AND e.source_id=d.id AND e.amount=r.amount
   AND m.accounting_event_id=e.id AND m.account_id=r.account_id AND m.reversal_of=d.movement_id))))))
$$;

CREATE OR REPLACE FUNCTION account_voucher_number_unique_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text || ':' || NEW.voucher_number, 165));
  IF EXISTS (SELECT 1 FROM public.customer_account_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     OR EXISTS (SELECT 1 FROM public.customer_account_withdrawal_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     OR EXISTS (SELECT 1 FROM public.customer_account_operation_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     OR EXISTS (SELECT 1 FROM public.customer_account_transfer_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     -- 170: también los comprobantes de pagos de préstamos desde cuentas.
     OR EXISTS (SELECT 1 FROM public.customer_account_loan_payment_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     -- 173: y los de intereses (acreditación y reverso).
     OR EXISTS (SELECT 1 FROM public.customer_account_interest_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     -- 188: y los de comisiones (cobro y devolución).
     OR EXISTS (SELECT 1 FROM public.customer_account_fee_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     -- 189: y los de depósitos bancarios (acreditación y reverso).
     OR EXISTS (SELECT 1 FROM public.customer_account_bank_deposit_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number) THEN
    RAISE EXCEPTION 'ACCOUNT_VOUCHER_DUPLICATE';
  END IF;
  RETURN NEW;
END $$;
-- Nombre propio: el contrato de 170 cuenta exactamente sus cinco tablas; la función es la misma.
DROP TRIGGER IF EXISTS zz_account_voucher_number_unique_189 ON customer_account_bank_deposit_vouchers;
CREATE TRIGGER zz_account_voucher_number_unique_189 BEFORE INSERT ON customer_account_bank_deposit_vouchers
  FOR EACH ROW EXECUTE FUNCTION account_voucher_number_unique_169();

-- 10. Aislamiento por empresa y, para lo que es de una cuenta, por su sucursal.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['customer_account_bank_deposits','customer_account_bank_deposit_reversals',
                           'customer_account_bank_deposit_vouchers'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['customer_account_bank_deposits','customer_account_bank_deposit_reversals'] LOOP
    EXECUTE format($d$DROP POLICY IF EXISTS branch_scope_restriction_189 ON public.%I$d$, t);
    EXECUTE format($p$CREATE POLICY branch_scope_restriction_189 ON public.%I AS RESTRICTIVE
      USING ((SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
          OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
          OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[]))
      WITH CHECK ((SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
          OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
          OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[]))$p$, t);
  END LOOP;
END $$;

-- 11. Los tipos nuevos quedan habilitados: solo un depósito bancario confirmado los usa.
UPDATE account_movement_types SET status = 'ENABLED' WHERE code IN ('BANK_TRANSFER_IN','CHECK_DEPOSIT') AND status = 'RESERVED';

-- 12. El contrato 173 (que llaman el arranque del API y los de 174/176/177/188) admite los tipos bancarios
--     habilitados solo con su estructura de depósitos. Mismo texto vigente (188) con un único cambio señalado «189».
CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_173() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ DECLARE t text; BEGIN
  -- 170 (con INTEREST_CREDIT entre los tipos habilitados), 171 y 172 sin cambios; el contrato 170 deja
  -- de cumplirse en 173 por ese tipo, como el de 169 dejó de cumplirse en 170.
  FOREACH t IN ARRAY ARRAY['customer_account_operations','customer_account_operation_events','customer_account_operation_vouchers',
                           'customer_account_transfers','customer_account_transfer_reversals','customer_account_transfer_events',
                           'customer_account_transfer_vouchers','customer_account_loan_payments',
                           'customer_account_loan_payment_events','customer_account_loan_payment_vouchers'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = to_regclass('public.' || t) AND c.relrowsecurity AND c.relforcerowsecurity)
       OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'Missing FORCE RLS: %', t;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'account_liability_line_complete_165' AND tgenabled = 'O' AND tgdeferrable AND tginitdeferred)
  THEN RAISE EXCEPTION 'Missing deferred liability source guard'; END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('account_operation_complete_165','account_reversal_cash_complete_165',
        'account_reversal_movement_complete_165','account_reversal_event_complete_165','account_reversal_hold_complete_165',
        'account_deposit_approval_complete_165','account_reversal_denominations_complete_165',
        'customer_account_transfer_complete_169','customer_account_transfer_reversal_complete_169',
        'customer_account_transfer_movement_complete_169','customer_account_transfer_event_complete_169',
        'customer_account_transfer_hold_complete_169',
        'customer_account_loan_payment_complete_170','customer_account_loan_payment_payment_complete_170',
        'customer_account_loan_payment_movement_complete_170','customer_account_loan_payment_event_complete_170',
        'customer_account_loan_payment_hold_complete_170')
      AND tgenabled = 'O' AND tgdeferrable AND tginitdeferred) <> 17 THEN
    RAISE EXCEPTION 'Incomplete financial guard inventory';
  END IF;
  IF position('account_liability_controlled_165' IN pg_get_functiondef('public.accounting_line_guard_124()'::regprocedure)) = 0
     OR position('CUSTOMER_ACCOUNT_TRANSFER' IN pg_get_functiondef('public.accounting_line_guard_124()'::regprocedure)) = 0
     OR position('LOAN_PAYMENT_ACCOUNT' IN pg_get_functiondef('public.accounting_line_guard_124()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Missing liability protection';
  END IF;
  IF position('customer_account_transfer_reversals' IN pg_get_functiondef('public.account_liability_entry_valid_165(uuid,uuid)'::regprocedure)) = 0
     OR position('customer_account_loan_payments' IN pg_get_functiondef('public.account_liability_entry_valid_165(uuid,uuid)'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'Missing liability provenance'; END IF;
  IF position('customer_account_transfer_reversal' IN pg_get_functiondef('public.customer_account_movement_guard_162()'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'Missing transfer reversal funds rule'; END IF;
  IF to_regclass('public.customer_account_movements_accounting_event_162') IS NOT NULL
     OR to_regclass('public.customer_account_movements_accounting_event_169') IS NULL
     OR to_regclass('public.customer_account_movements_transfer_event_169') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'customer_account_movement_shared_event_169' AND tgenabled = 'O')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'customer_account_movement_loan_payment_170' AND tgenabled = 'O')
  THEN RAISE EXCEPTION 'Movement accounting uniqueness incomplete'; END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgname = 'zz_account_voucher_number_unique_169' AND tgenabled = 'O') <> 5
     OR position('customer_account_loan_payment_vouchers' IN pg_get_functiondef('public.account_voucher_number_unique_169()'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'Voucher series uniqueness incomplete'; END IF;
  IF EXISTS (SELECT 1 FROM public.account_movement_types
              WHERE code NOT IN ('CASH_DEPOSIT','CASH_WITHDRAWAL','TRANSFER_IN','TRANSFER_OUT','LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT',
                                 'INTEREST_CREDIT')
                -- 188: la comisión de mantenimiento, solo con su estructura de cobros.
                AND NOT (code = 'FEE_DEBIT' AND to_regclass('public.customer_account_fee_charges') IS NOT NULL)
                -- 189: depósitos por transferencia bancaria y cheque, solo con su estructura de depósitos.
                AND NOT (code IN ('BANK_TRANSFER_IN','CHECK_DEPOSIT') AND to_regclass('public.customer_account_bank_deposits') IS NOT NULL)
                AND status = 'ENABLED' AND code NOT LIKE 'TEST\_%') THEN
    RAISE EXCEPTION 'Unexpected monetary feature enabled';
  END IF;
  IF position('reversal_of IS NOT NULL' IN pg_get_triggerdef((SELECT oid FROM pg_trigger WHERE tgname = 'account_reversal_movement_complete_165'))) = 0
  THEN RAISE EXCEPTION 'Missing compensating movement completeness'; END IF;
  IF position('cashOperationCode' IN pg_get_functiondef('public.account_operation_voucher_guard_165()'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'Missing voucher consistency'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_account_debit_170' AND conrelid = 'public.payments'::regclass)
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounting_event_account_payment_170')
  THEN RAISE EXCEPTION 'Missing account payment shape'; END IF;
  -- Préstamos independientes: ninguna tabla de préstamos o cobros referencia cuentas.
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name IN ('loans','payments','payment_allocations','loan_installments','loan_disbursements','installments')
               AND column_name = 'account_id') THEN
    RAISE EXCEPTION 'Loans must not reference customer accounts';
  END IF;
  -- 171
  FOREACH t IN ARRAY ARRAY['customer_account_autodebit_settings','customer_account_autodebit_mandates',
                           'customer_account_autodebit_mandate_events','customer_account_autodebit_executions',
                           'customer_account_autodebit_attempts'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = to_regclass('public.' || t) AND c.relrowsecurity AND c.relforcerowsecurity)
       OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'Missing FORCE RLS: %', t;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('customer_account_autodebit_payment_complete_171',
        'customer_account_autodebit_execution_complete_171') AND tgenabled = 'O' AND tgdeferrable AND tginitdeferred) <> 2 THEN
    RAISE EXCEPTION 'Incomplete autodebit guard inventory';
  END IF;
  IF position('customer_account_autodebit_mandate_check_171' IN pg_get_functiondef('public.customer_account_loan_payment_guard_170()'::regprocedure)) = 0
     OR position('account_autodebit_executor_171' IN pg_get_functiondef('public.customer_account_loan_payment_guard_170()'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'Missing automatic origin guard'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_account_debit_170'
                   AND pg_get_constraintdef(oid) LIKE '%AUTO_DEBIT%')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_account_loan_payments_origin_171')
     OR to_regclass('public.customer_account_autodebit_mandates_live_loan_171') IS NULL
     OR to_regclass('public.customer_account_loan_payments_execution_171') IS NULL
  THEN RAISE EXCEPTION 'Missing automatic debit shape'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name IN ('loans','payments','payment_allocations','loan_disbursements','installments')
               AND column_name IN ('account_id','mandate_id')) THEN
    RAISE EXCEPTION 'Loans must not reference customer accounts or mandates';
  END IF;
  -- 172
  FOREACH t IN ARRAY ARRAY['customer_account_autodebit_alerts','customer_account_autodebit_alert_events'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = to_regclass('public.' || t) AND c.relrowsecurity AND c.relforcerowsecurity)
       OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'Missing FORCE RLS: %', t;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'customer_account_autodebit_alerts'
                   AND policyname = 'branch_scope_restriction_172' AND permissive = 'RESTRICTIVE') THEN
    RAISE EXCEPTION 'Missing branch scope: customer_account_autodebit_alerts';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'customer_account_autodebit_alert_guard_172','customer_account_autodebit_alerts_no_truncate_172',
        'customer_account_autodebit_alert_event_172','customer_account_autodebit_alert_event_guard_172',
        'customer_account_autodebit_alert_events_immutable_172','customer_account_autodebit_alert_events_no_truncate_172')) <> 6 THEN
    RAISE EXCEPTION 'Incomplete autodebit alert guard inventory';
  END IF;
  -- Las alertas no tocan dinero: ninguna tabla financiera las referencia.
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name IN ('loans','payments','payment_allocations','installments','customer_account_movements',
                                  'customer_account_loan_payments','customer_account_autodebit_executions')
               AND column_name LIKE '%alert%') THEN
    RAISE EXCEPTION 'Financial tables must not reference autodebit alerts';
  END IF;
  -- 173
  FOREACH t IN ARRAY ARRAY['account_product_interest_terms','customer_account_interest_accruals',
                           'customer_account_interest_postings','customer_account_interest_reversals',
                           'customer_account_interest_vouchers','customer_account_interest_runs'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = to_regclass('public.' || t) AND c.relrowsecurity AND c.relforcerowsecurity)
       OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'Missing FORCE RLS: %', t;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND policyname = 'branch_scope_restriction_173'
        AND permissive = 'RESTRICTIVE') <> 3 THEN
    RAISE EXCEPTION 'Missing branch scope: savings interest';
  END IF;
  IF (SELECT status FROM public.account_movement_types WHERE code = 'INTEREST_CREDIT') <> 'ENABLED' THEN
    RAISE EXCEPTION 'INTEREST_CREDIT must be enabled';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'account_product_interest_terms_guard_173','customer_account_interest_accrual_guard_173',
        'customer_account_interest_posting_guard_173','customer_account_interest_reversal_guard_173',
        'customer_account_interest_voucher_guard_173','customer_account_interest_run_guard_173',
        'customer_account_movement_interest_173','customer_account_interest_accrual_complete_173',
        'customer_account_interest_posting_complete_173','customer_account_interest_reversal_complete_173',
        'customer_account_interest_movement_complete_173','customer_account_interest_event_complete_173',
        'customer_account_interest_close_guard_173','account_interest_role_guard_173',
        'zz_account_voucher_number_unique_173')) <> 15
     OR position('customer_account_interest_vouchers' IN pg_get_functiondef('public.account_voucher_number_unique_169()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Incomplete savings interest guard inventory';
  END IF;
  -- Los intereses de ahorro no tocan préstamos: ninguna tabla de préstamos los referencia.
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name IN ('loans','payments','payment_allocations','installments','loan_disbursements')
               AND column_name LIKE '%interest_posting%') THEN
    RAISE EXCEPTION 'Loan tables must not reference savings interest';
  END IF;
END $$;

-- 13. Contrato de esquema 189.
CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_189() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ DECLARE t text; BEGIN
  PERFORM public.customer_accounts_schema_contract_188();
  FOREACH t IN ARRAY ARRAY['customer_account_bank_deposits','customer_account_bank_deposit_reversals',
                           'customer_account_bank_deposit_vouchers'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = to_regclass('public.' || t) AND c.relrowsecurity AND c.relforcerowsecurity)
       OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'Missing FORCE RLS: %', t;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND policyname = 'branch_scope_restriction_189'
        AND permissive = 'RESTRICTIVE') <> 2 THEN
    RAISE EXCEPTION 'Missing branch scope: bank deposits';
  END IF;
  IF (SELECT count(*) FROM public.account_movement_types WHERE code IN ('BANK_TRANSFER_IN','CHECK_DEPOSIT') AND status = 'ENABLED') <> 2 THEN
    RAISE EXCEPTION 'Bank deposit movement types must be enabled';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'customer_account_bank_deposit_guard_189','customer_account_bank_deposits_no_truncate_189',
        'customer_account_bank_deposit_reversal_guard_189','customer_account_bank_deposit_reversals_no_truncate_189',
        'customer_account_bank_deposit_voucher_guard_189','customer_account_bank_deposit_vouchers_no_truncate_189',
        'customer_account_movement_bank_deposit_189','zz_account_voucher_number_unique_189')) <> 8
     OR (SELECT count(*) FROM pg_trigger WHERE tgenabled = 'O' AND tgdeferrable AND tginitdeferred AND tgname IN (
        'customer_account_bank_deposit_complete_189','customer_account_bank_deposit_reversal_complete_189',
        'customer_account_bank_deposit_movement_complete_189','customer_account_bank_deposit_event_complete_189')) <> 4
     OR position('customer_account_bank_deposit' IN pg_get_functiondef('public.accounting_line_guard_124()'::regprocedure)) = 0
     OR position('customer_account_bank_deposit_reversals' IN pg_get_functiondef('public.account_liability_entry_valid_165(uuid,uuid)'::regprocedure)) = 0
     OR position('customer_account_bank_deposit_vouchers' IN pg_get_functiondef('public.account_voucher_number_unique_169()'::regprocedure)) = 0
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounting_event_account_bank_deposit_189')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_reversal_reserve_link_165'
                     AND pg_get_constraintdef(oid) LIKE '%customer_account_bank_deposit_reversal%'
                     AND pg_get_constraintdef(oid) LIKE '%customer_account_transfer_reversal%')
  THEN RAISE EXCEPTION 'Bank deposit integrity incomplete'; END IF;
  -- Préstamos independientes: ninguna tabla de préstamos referencia depósitos bancarios.
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name IN ('loans','payments','payment_allocations','installments','loan_disbursements')
               AND column_name LIKE '%bank_deposit%') THEN
    RAISE EXCEPTION 'Loan tables must not reference bank deposits';
  END IF;
END $$;
COMMIT;
