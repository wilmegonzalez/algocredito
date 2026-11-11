-- migration-window: maintenance
-- Cuentas de Clientes: comisión de mantenimiento mensual (188).
--
-- Autorización del propietario (2026-11-10): ampliar el Financial Core solo con lo necesario para
-- cobrar, devolver y conciliar comisiones de mantenimiento (cuenta de ingreso, hecho contable,
-- guardas del subledger para FEE_DEBIT). Decisiones: solo mantenimiento mensual; sin fondos no se
-- cobra y queda anotado (sin deuda); exenta con respaldo declarado; cobro automático con tarifas
-- aprobadas por otra persona y devolución pedida por una persona y aprobada por otra; exención
-- opcional si el saldo contable al cierre del mes alcanza un monto.
--
-- Diseño:
--   * Tarifa por producto con vigencia desde el primer día de un mes, nunca retroactiva, aprobada
--     por otra persona (sin excepción OWNER), con el tratamiento fiscal exento y su respaldo.
--   * Un registro por cuenta y mes: cobrada, exenta por saldo o no cobrada (fondos o estado). El
--     cobro debita el pasivo de depósitos contra el ingreso por comisiones, con el movimiento
--     FEE_DEBIT y su comprobante MOV, en una transacción. Sin Caja.
--   * El subledger decide los fondos: nunca saldo negativo ni por debajo del mínimo.
--   * Devolución: asiento inverso canónico, compensación del movimiento y comprobante.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$ BEGIN
  IF EXISTS (SELECT 1 FROM schema_migrations WHERE version = 188) THEN RETURN; END IF;

CREATE TABLE account_product_fee_terms (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL,
  monthly_fee numeric(18,2) NOT NULL CHECK (monthly_fee >= 0),
  waiver_balance numeric(18,2) CHECK (waiver_balance IS NULL OR waiver_balance > 0),
  tax_treatment varchar(24) CHECK (tax_treatment IN ('EXEMPT_DOCUMENTED')),
  tax_basis varchar(500),
  effective_from date NOT NULL CHECK (extract(day FROM effective_from) = 1),
  status varchar(10) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  request_reason varchar(1000) NOT NULL CHECK (length(btrim(request_reason)) >= 3),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by uuid,
  decided_at timestamptz,
  decision_reason varchar(1000),
  cancelled_by uuid,
  cancelled_at timestamptz,
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, product_id) REFERENCES account_products(tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, cancelled_by) REFERENCES memberships(tenant_id, user_id),
  CHECK (monthly_fee = 0 OR (tax_treatment IS NOT NULL AND length(btrim(coalesce(tax_basis, ''))) >= 3)),
  CHECK (monthly_fee > 0 OR (waiver_balance IS NULL AND tax_treatment IS NULL AND tax_basis IS NULL)),
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK ((status IN ('APPROVED','REJECTED')) = (decided_by IS NOT NULL)),
  CHECK ((status IN ('APPROVED','REJECTED')) = (decided_at IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancelled_by IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL)),
  CHECK (status <> 'REJECTED' OR length(btrim(coalesce(decision_reason, ''))) >= 3)
);
CREATE UNIQUE INDEX account_product_fee_terms_pending_188 ON account_product_fee_terms (tenant_id, product_id) WHERE status = 'PENDING';
CREATE UNIQUE INDEX account_product_fee_terms_effective_188 ON account_product_fee_terms (tenant_id, product_id, effective_from)
  WHERE status = 'APPROVED';

CREATE TABLE customer_account_fee_charges (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  product_id uuid NOT NULL,
  terms_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL,
  period_start date NOT NULL CHECK (extract(day FROM period_start) = 1),
  period_end date NOT NULL,
  fee numeric(18,2) NOT NULL CHECK (fee > 0),
  closing_balance numeric(20,2) NOT NULL,
  status varchar(20) NOT NULL CHECK (status IN ('PROCESSING','CHARGED','WAIVED','NOT_CHARGED_FUNDS','NOT_CHARGED_STATUS','REVERSED')),
  amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  operational_date date NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  movement_id uuid,
  accounting_event_id uuid,
  journal_entry_id uuid,
  voucher_number varchar(32),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, account_id, period_start),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, terms_id) REFERENCES account_product_fee_terms(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  CHECK (period_end = (period_start + interval '1 month' - interval '1 day')::date),
  CHECK ((status IN ('PROCESSING','CHARGED','REVERSED')) = (amount = fee)),
  CHECK ((status IN ('CHARGED','REVERSED')) = (movement_id IS NOT NULL AND accounting_event_id IS NOT NULL
         AND journal_entry_id IS NOT NULL AND voucher_number IS NOT NULL))
);
CREATE INDEX customer_account_fee_charges_history_188 ON customer_account_fee_charges (tenant_id, account_id, period_start DESC);
CREATE INDEX customer_account_fee_charges_period_188 ON customer_account_fee_charges (tenant_id, period_start, status);

CREATE TABLE customer_account_fee_refunds (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  charge_id uuid NOT NULL,
  account_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  status varchar(12) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','EXECUTED','REJECTED','CANCELLED')),
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) >= 3),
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
  FOREIGN KEY (tenant_id, charge_id) REFERENCES customer_account_fee_charges(tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, closed_by) REFERENCES memberships(tenant_id, user_id),
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK ((status IN ('PROCESSING','EXECUTED','REJECTED')) = (decided_by IS NOT NULL)),
  CHECK ((status = 'EXECUTED') = (movement_id IS NOT NULL AND accounting_event_id IS NOT NULL
         AND journal_entry_id IS NOT NULL AND voucher_number IS NOT NULL AND operational_date IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (closed_by IS NOT NULL)),
  CHECK (status <> 'REJECTED' OR length(btrim(coalesce(decision_reason, ''))) >= 3)
);
-- Una devolución viva o ejecutada por cobro.
CREATE UNIQUE INDEX customer_account_fee_refunds_live_188 ON customer_account_fee_refunds (tenant_id, charge_id)
  WHERE status IN ('PENDING','PROCESSING','EXECUTED');
CREATE INDEX customer_account_fee_refunds_pending_188 ON customer_account_fee_refunds (tenant_id, requested_at) WHERE status = 'PENDING';

CREATE TABLE customer_account_fee_vouchers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  charge_id uuid NOT NULL,
  refund_id uuid,
  document_type varchar(20) NOT NULL CHECK (document_type IN ('ACCOUNT_FEE_CHARGE','ACCOUNT_FEE_REFUND')),
  voucher_number varchar(32) NOT NULL,
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256 char(64) NOT NULL,
  issued_by uuid NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, voucher_number),
  FOREIGN KEY (tenant_id, charge_id) REFERENCES customer_account_fee_charges(tenant_id, id),
  FOREIGN KEY (tenant_id, refund_id) REFERENCES customer_account_fee_refunds(tenant_id, id),
  CHECK ((document_type = 'ACCOUNT_FEE_REFUND') = (refund_id IS NOT NULL))
);
CREATE UNIQUE INDEX customer_account_fee_vouchers_charge_188 ON customer_account_fee_vouchers (tenant_id, charge_id)
  WHERE document_type = 'ACCOUNT_FEE_CHARGE';
CREATE UNIQUE INDEX customer_account_fee_vouchers_refund_188 ON customer_account_fee_vouchers (tenant_id, refund_id)
  WHERE refund_id IS NOT NULL;

INSERT INTO schema_migrations(version, name) VALUES (188, 'Customer account monthly maintenance fees');
END $upgrade$;

-- 1. Ejecutor técnico de las comisiones (mismo patrón que 171 y 173).
CREATE OR REPLACE FUNCTION account_fee_executor_188() RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$ SELECT 'a1880000-0000-4000-8000-000000000188'::uuid $$;

-- 2. Contabilidad: una operación, un origen y un rol nuevos (mismos nombres, todos los valores previos).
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
  'ACCOUNT_FEE_CHARGE'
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
  'ACCOUNT_FEE_CHARGE'
));
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_140;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement', 'cash_fund_delivery',
  'cash_transfer', 'cash_reconciliation_difference', 'loan_workout', 'payroll_period',
  'loan_branch_transfer', 'cash_legacy_regularization', 'accounting_manual_entry',
  'loan_accounting_adjustment', 'loan_charge_off', 'operational_expense', 'operational_expense_payment',
  'payroll_payment', 'accounting_year_close', 'accounting_adoption', 'customer_account_transfer',
  'customer_account_interest_accrual', 'customer_account_interest_posting', 'customer_account_fee_charge'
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
  'customer_account_interest_accrual', 'customer_account_interest_posting', 'customer_account_fee_charge'
));
-- Un hecho de comisión nace de su cobro y con su operación; nunca de otro.
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_account_fee_188;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_account_fee_188 CHECK (
  ((operation_type = 'ACCOUNT_FEE_CHARGE') = (source_type = 'customer_account_fee_charge'))
  AND (operation_type <> 'ACCOUNT_FEE_CHARGE' OR control_role IS NULL)
);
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
  'CUSTOMER_DEPOSITS_LIABILITY', 'CUSTOMER_SAVINGS_INTEREST_EXPENSE', 'CUSTOMER_SAVINGS_INTEREST_PAYABLE',
  'CUSTOMER_ACCOUNT_FEE_INCOME'
));

-- Misma firma y reglas; se añade el ingreso por comisiones de cuentas.
CREATE OR REPLACE FUNCTION accounting_role_account_compatible_140(p_role text, p_account_type text, p_normal_balance text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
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
    -- 173: gasto por intereses de ahorro (gasto) e intereses por pagar (pasivo acreedor).
    WHEN p_role = 'CUSTOMER_SAVINGS_INTEREST_EXPENSE' THEN p_account_type = 'EXPENSE'
    WHEN p_role = 'CUSTOMER_SAVINGS_INTEREST_PAYABLE' THEN p_account_type = 'LIABILITY' AND p_normal_balance = 'CREDIT'
    -- 188: ingreso por comisiones de cuentas de clientes.
    WHEN p_role = 'CUSTOMER_ACCOUNT_FEE_INCOME' THEN p_account_type = 'INCOME'
    ELSE false
  END;
$$;

-- La cuenta de ingreso por comisiones de cuentas no es el pasivo de depósitos ni una de intereses.
CREATE OR REPLACE FUNCTION account_fee_role_guard_188() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF NEW.role_code = 'CUSTOMER_ACCOUNT_FEE_INCOME' AND EXISTS (SELECT 1 FROM public.accounting_account_roles r
       WHERE r.tenant_id = NEW.tenant_id AND r.account_id = NEW.account_id AND r.id IS DISTINCT FROM NEW.id
         AND r.role_code IN ('CUSTOMER_DEPOSITS_LIABILITY','CUSTOMER_SAVINGS_INTEREST_PAYABLE','CUSTOMER_SAVINGS_INTEREST_EXPENSE')) THEN
    RAISE EXCEPTION 'ACCOUNT_FEE_ROLE_ACCOUNT_SHARED';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_fee_role_guard_188 ON accounting_account_roles;
CREATE TRIGGER account_fee_role_guard_188 BEFORE INSERT OR UPDATE ON accounting_account_roles
  FOR EACH ROW EXECUTE FUNCTION account_fee_role_guard_188();

-- 3. Tarifas: la pide una persona, la decide otra con su declaración vigente; nunca retroactivas.
CREATE OR REPLACE FUNCTION account_product_fee_terms_guard_188() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE today date;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_FEE_TERMS_IMMUTABLE'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.account_products p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.product_id) THEN
    RAISE EXCEPTION 'ACCOUNT_PRODUCT_NOT_FOUND';
  END IF;
  today := public.account_interest_today_173(NEW.tenant_id);
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL OR NEW.cancelled_by IS NOT NULL OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'ACCOUNT_FEE_TERMS_TRANSITION_INVALID';
    END IF;
    IF NEW.effective_from < today THEN RAISE EXCEPTION 'ACCOUNT_FEE_TERMS_RETROACTIVE'; END IF;
    NEW.requested_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.product_id, NEW.monthly_fee, NEW.waiver_balance, NEW.tax_treatment, NEW.tax_basis,
      NEW.effective_from, NEW.request_reason, NEW.requested_by, NEW.requested_at, NEW.idempotency_key, NEW.request_fingerprint)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.product_id, OLD.monthly_fee, OLD.waiver_balance, OLD.tax_treatment, OLD.tax_basis,
      OLD.effective_from, OLD.request_reason, OLD.requested_by, OLD.requested_at, OLD.idempotency_key, OLD.request_fingerprint) THEN
    RAISE EXCEPTION 'ACCOUNT_FEE_TERMS_IMMUTABLE';
  END IF;
  IF OLD.status <> 'PENDING' OR NEW.status NOT IN ('APPROVED','REJECTED','CANCELLED') OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_FEE_TERMS_TRANSITION_INVALID';
  END IF;
  IF NEW.status = 'CANCELLED' THEN
    IF NEW.cancelled_by IS DISTINCT FROM OLD.requested_by THEN RAISE EXCEPTION 'ACCOUNT_FEE_TERMS_TRANSITION_INVALID'; END IF;
    NEW.cancelled_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF NOT public.user_conflict_declaration_current_161(NEW.tenant_id, NEW.decided_by) THEN
    RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED';
  END IF;
  NEW.decided_at := CURRENT_TIMESTAMP;
  IF NEW.status = 'APPROVED' THEN
    IF NEW.effective_from < today THEN RAISE EXCEPTION 'ACCOUNT_FEE_TERMS_RETROACTIVE'; END IF;
    PERFORM 1 FROM public.account_products WHERE tenant_id = NEW.tenant_id AND id = NEW.product_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.account_product_fee_terms t WHERE t.tenant_id = NEW.tenant_id
                AND t.product_id = NEW.product_id AND t.status = 'APPROVED' AND t.effective_from >= NEW.effective_from) THEN
      RAISE EXCEPTION 'ACCOUNT_FEE_TERMS_OUT_OF_ORDER';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_product_fee_terms_guard_188 ON account_product_fee_terms;
CREATE TRIGGER account_product_fee_terms_guard_188 BEFORE INSERT OR UPDATE OR DELETE ON account_product_fee_terms
  FOR EACH ROW EXECUTE FUNCTION account_product_fee_terms_guard_188();
DROP TRIGGER IF EXISTS account_product_fee_terms_no_truncate_188 ON account_product_fee_terms;
CREATE TRIGGER account_product_fee_terms_no_truncate_188 BEFORE TRUNCATE ON account_product_fee_terms
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- Tarifa vigente de un producto para un mes: la última aprobada con vigencia hasta su primer día.
CREATE OR REPLACE FUNCTION account_fee_terms_on_188(p_tenant uuid, p_product uuid, p_month date)
RETURNS SETOF account_product_fee_terms LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT t.* FROM public.account_product_fee_terms t
   WHERE t.tenant_id = p_tenant AND t.product_id = p_product AND t.status = 'APPROVED' AND t.effective_from <= p_month
   ORDER BY t.effective_from DESC LIMIT 1
$$;

-- 4. Cobros: solo el ejecutor técnico los registra; la base recalcula tarifa, saldo al cierre y exención.
CREATE OR REPLACE FUNCTION customer_account_fee_charge_guard_188() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE account record; terms record; today date; closing numeric; waived boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_FEE_CHARGE_IMMUTABLE'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.created_by <> public.account_fee_executor_188() OR NEW.version <> 1 OR NEW.movement_id IS NOT NULL
       OR NEW.status NOT IN ('PROCESSING','WAIVED','NOT_CHARGED_FUNDS','NOT_CHARGED_STATUS') THEN
      RAISE EXCEPTION 'ACCOUNT_FEE_CHARGE_INVALID';
    END IF;
    SELECT a.product_id, a.branch_id, a.currency, a.activated_at, o.timezone INTO account
      FROM public.customer_accounts a JOIN public.organizations o ON o.id = a.tenant_id
     WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id FOR UPDATE OF a;
    IF account.product_id IS NULL OR account.product_id <> NEW.product_id OR account.branch_id <> NEW.branch_id
       OR account.currency <> NEW.currency OR account.activated_at IS NULL
       OR (account.activated_at AT TIME ZONE account.timezone)::date > NEW.period_end THEN
      RAISE EXCEPTION 'ACCOUNT_FEE_CHARGE_INVALID';
    END IF;
    today := public.account_interest_today_173(NEW.tenant_id);
    IF NEW.period_end >= today OR NEW.operational_date <> today THEN RAISE EXCEPTION 'ACCOUNT_FEE_CHARGE_PERIOD_OPEN'; END IF;
    SELECT * INTO terms FROM public.account_fee_terms_on_188(NEW.tenant_id, NEW.product_id, NEW.period_start);
    IF terms.id IS NULL OR terms.id <> NEW.terms_id OR terms.monthly_fee <> NEW.fee OR terms.monthly_fee = 0 THEN
      RAISE EXCEPTION 'ACCOUNT_FEE_CHARGE_TERMS_MISMATCH';
    END IF;
    closing := public.customer_account_ledger_balance_162(NEW.tenant_id, NEW.account_id, NEW.period_end);
    IF closing <> NEW.closing_balance THEN RAISE EXCEPTION 'ACCOUNT_FEE_CHARGE_BALANCE_MISMATCH'; END IF;
    waived := terms.waiver_balance IS NOT NULL AND closing >= terms.waiver_balance;
    IF waived <> (NEW.status = 'WAIVED') THEN RAISE EXCEPTION 'ACCOUNT_FEE_CHARGE_WAIVER_MISMATCH'; END IF;
    NEW.created_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.account_id, NEW.product_id, NEW.terms_id, NEW.branch_id, NEW.currency, NEW.period_start,
      NEW.period_end, NEW.fee, NEW.closing_balance, NEW.amount, NEW.operational_date, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.account_id, OLD.product_id, OLD.terms_id, OLD.branch_id, OLD.currency,
      OLD.period_start, OLD.period_end, OLD.fee, OLD.closing_balance, OLD.amount, OLD.operational_date, OLD.created_by, OLD.created_at)
     OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_FEE_CHARGE_IMMUTABLE';
  END IF;
  IF NOT ((OLD.status = 'PROCESSING' AND NEW.status = 'CHARGED')
       OR (OLD.status = 'CHARGED' AND NEW.status = 'REVERSED'
           AND (NEW.movement_id, NEW.accounting_event_id, NEW.journal_entry_id, NEW.voucher_number)
               IS NOT DISTINCT FROM (OLD.movement_id, OLD.accounting_event_id, OLD.journal_entry_id, OLD.voucher_number))) THEN
    RAISE EXCEPTION 'ACCOUNT_FEE_CHARGE_IMMUTABLE';
  END IF;
  IF NEW.status = 'REVERSED' AND NOT EXISTS (SELECT 1 FROM public.customer_account_fee_refunds r WHERE r.tenant_id = NEW.tenant_id
       AND r.charge_id = NEW.id AND r.status = 'PROCESSING') THEN
    RAISE EXCEPTION 'ACCOUNT_FEE_CHARGE_IMMUTABLE';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_fee_charge_guard_188 ON customer_account_fee_charges;
CREATE TRIGGER customer_account_fee_charge_guard_188 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_fee_charges
  FOR EACH ROW EXECUTE FUNCTION customer_account_fee_charge_guard_188();
DROP TRIGGER IF EXISTS customer_account_fee_charges_no_truncate_188 ON customer_account_fee_charges;
CREATE TRIGGER customer_account_fee_charges_no_truncate_188 BEFORE TRUNCATE ON customer_account_fee_charges
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- 5. Devoluciones: la pide una persona y la decide otra, con su declaración vigente; sin excepción OWNER.
CREATE OR REPLACE FUNCTION customer_account_fee_refund_guard_188() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE c record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_FEE_REFUND_IMMUTABLE'; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT x.* INTO c FROM public.customer_account_fee_charges x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.charge_id;
    IF c.id IS NULL OR c.status <> 'CHARGED' OR c.account_id <> NEW.account_id OR c.branch_id <> NEW.branch_id
       OR c.currency <> NEW.currency OR c.amount <> NEW.amount OR NEW.status <> 'PENDING' OR NEW.version <> 1
       OR NEW.decided_by IS NOT NULL OR NEW.movement_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_FEE_REFUND_INVALID';
    END IF;
    IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.requested_by) THEN
      RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
    END IF;
    NEW.requested_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.charge_id, NEW.account_id, NEW.branch_id, NEW.currency, NEW.amount, NEW.reason,
      NEW.requested_by, NEW.requested_at, NEW.idempotency_key)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.charge_id, OLD.account_id, OLD.branch_id, OLD.currency, OLD.amount, OLD.reason,
      OLD.requested_by, OLD.requested_at, OLD.idempotency_key) OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_FEE_REFUND_IMMUTABLE';
  END IF;
  IF NOT ((OLD.status = 'PENDING' AND NEW.status IN ('PROCESSING','REJECTED','CANCELLED'))
       OR (OLD.status = 'PROCESSING' AND NEW.status = 'EXECUTED')) THEN
    RAISE EXCEPTION 'ACCOUNT_FEE_REFUND_TRANSITION_INVALID';
  END IF;
  IF OLD.status = 'PROCESSING' AND NEW.decided_by IS DISTINCT FROM OLD.decided_by THEN
    RAISE EXCEPTION 'ACCOUNT_FEE_REFUND_IMMUTABLE';
  END IF;
  IF NEW.status IN ('PROCESSING','REJECTED') THEN
    IF NOT public.user_conflict_declaration_current_161(NEW.tenant_id, NEW.decided_by) THEN
      RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED';
    END IF;
    IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.decided_by) THEN
      RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
    END IF;
    NEW.decided_at := CURRENT_TIMESTAMP;
  ELSIF NEW.status = 'CANCELLED' THEN
    NEW.closed_at := CURRENT_TIMESTAMP;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_fee_refund_guard_188 ON customer_account_fee_refunds;
CREATE TRIGGER customer_account_fee_refund_guard_188 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_fee_refunds
  FOR EACH ROW EXECUTE FUNCTION customer_account_fee_refund_guard_188();
DROP TRIGGER IF EXISTS customer_account_fee_refunds_no_truncate_188 ON customer_account_fee_refunds;
CREATE TRIGGER customer_account_fee_refunds_no_truncate_188 BEFORE TRUNCATE ON customer_account_fee_refunds
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- 6. Comprobantes: inmutables; la serie MOV es común con el resto de Cuentas.
CREATE OR REPLACE FUNCTION customer_account_fee_voucher_guard_188() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'ACCOUNT_FEE_VOUCHER_IMMUTABLE'; END IF;
  NEW.snapshot_sha256 := encode(sha256(convert_to(NEW.snapshot::text, 'UTF8')), 'hex');
  NEW.issued_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_fee_voucher_guard_188 ON customer_account_fee_vouchers;
CREATE TRIGGER customer_account_fee_voucher_guard_188 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_fee_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_fee_voucher_guard_188();
DROP TRIGGER IF EXISTS customer_account_fee_vouchers_no_truncate_188 ON customer_account_fee_vouchers;
CREATE TRIGGER customer_account_fee_vouchers_no_truncate_188 BEFORE TRUNCATE ON customer_account_fee_vouchers
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- 7. Subledger: un FEE_DEBIT nace solo de su cobro (débito) o de su devolución aprobada (compensación).
CREATE OR REPLACE FUNCTION customer_account_movement_fee_188() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE c record; r record;
BEGIN
  IF NEW.reversal_of IS NULL THEN
    SELECT x.* INTO c FROM public.customer_account_fee_charges x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.source_id;
    IF NEW.source_type <> 'customer_account_fee_charge' OR NEW.source_module <> 'accounts' OR c.id IS NULL
       OR c.status <> 'PROCESSING' OR c.account_id <> NEW.account_id OR c.amount <> NEW.amount OR c.currency <> NEW.currency
       OR c.created_by <> NEW.created_by OR c.operational_date <> NEW.operational_date OR NEW.direction <> 'DEBIT' THEN
      RAISE EXCEPTION 'ACCOUNT_FEE_MOVEMENT_INVALID';
    END IF;
  ELSE
    SELECT x.* INTO r FROM public.customer_account_fee_refunds x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.source_id;
    SELECT x.* INTO c FROM public.customer_account_fee_charges x WHERE x.tenant_id = r.tenant_id AND x.id = r.charge_id;
    IF NEW.source_type <> 'customer_account_fee_refund' OR NEW.source_module <> 'accounts' OR r.id IS NULL
       OR r.status <> 'PROCESSING' OR c.movement_id IS DISTINCT FROM NEW.reversal_of OR r.amount <> NEW.amount
       OR r.decided_by <> NEW.created_by OR NEW.direction <> 'CREDIT' THEN
      RAISE EXCEPTION 'ACCOUNT_FEE_MOVEMENT_INVALID';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_movement_fee_188 ON customer_account_movements;
CREATE TRIGGER customer_account_movement_fee_188 BEFORE INSERT ON customer_account_movements
  FOR EACH ROW WHEN (NEW.movement_type = 'FEE_DEBIT') EXECUTE FUNCTION customer_account_movement_fee_188();

-- 8. Al COMMIT ninguna pieza existe sola.
CREATE OR REPLACE FUNCTION customer_account_fee_complete_188() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE c record; r record; ev record; inv record; mv record;
BEGIN
  IF TG_TABLE_NAME = 'customer_account_fee_charges' THEN
    SELECT * INTO c FROM public.customer_account_fee_charges WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
    IF c.status = 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_FEE_INCOMPLETE'; END IF;
    IF c.status IN ('CHARGED','REVERSED') THEN
      SELECT e.* INTO ev FROM public.accounting_events e WHERE e.tenant_id = c.tenant_id AND e.id = c.accounting_event_id;
      SELECT m.* INTO mv FROM public.customer_account_movements m WHERE m.tenant_id = c.tenant_id AND m.id = c.movement_id;
      IF ev.id IS NULL OR ev.operation_type <> 'ACCOUNT_FEE_CHARGE' OR ev.source_id <> c.id OR ev.amount <> c.amount
         OR ev.status <> (CASE WHEN c.status = 'REVERSED' THEN 'REVERSED' ELSE 'POSTED' END)
         OR ev.journal_entry_id IS DISTINCT FROM c.journal_entry_id OR ev.business_date <> c.operational_date
         OR NOT public.customer_account_interest_entry_exact_173(c.tenant_id, c.journal_entry_id, c.amount, c.currency,
              'CUSTOMER_DEPOSITS_LIABILITY', 'CUSTOMER_ACCOUNT_FEE_INCOME')
         OR mv.id IS NULL OR mv.movement_type <> 'FEE_DEBIT' OR mv.direction <> 'DEBIT' OR mv.amount <> c.amount
         OR mv.account_id <> c.account_id OR mv.accounting_event_id <> ev.id OR mv.reversal_of IS NOT NULL OR mv.source_id <> c.id
         OR NOT EXISTS (SELECT 1 FROM public.customer_account_fee_vouchers v WHERE v.tenant_id = c.tenant_id
                         AND v.charge_id = c.id AND v.document_type = 'ACCOUNT_FEE_CHARGE' AND v.voucher_number = c.voucher_number) THEN
        RAISE EXCEPTION 'ACCOUNT_FEE_INCOMPLETE';
      END IF;
    END IF;
    RETURN NULL;
  ELSIF TG_TABLE_NAME = 'customer_account_fee_refunds' THEN
    SELECT * INTO r FROM public.customer_account_fee_refunds WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
    IF r.status = 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_FEE_INCOMPLETE'; END IF;
    IF r.status = 'EXECUTED' THEN
      SELECT x.* INTO c FROM public.customer_account_fee_charges x WHERE x.tenant_id = r.tenant_id AND x.id = r.charge_id;
      SELECT e.* INTO inv FROM public.accounting_events e WHERE e.tenant_id = r.tenant_id AND e.id = r.accounting_event_id;
      SELECT m.* INTO mv FROM public.customer_account_movements m WHERE m.tenant_id = r.tenant_id AND m.id = r.movement_id;
      IF c.status <> 'REVERSED' OR inv.id IS NULL OR inv.reversal_of_event_id IS DISTINCT FROM c.accounting_event_id
         OR inv.status <> 'POSTED' OR inv.journal_entry_id IS DISTINCT FROM r.journal_entry_id
         OR mv.id IS NULL OR mv.reversal_of IS DISTINCT FROM c.movement_id OR mv.accounting_event_id <> inv.id
         OR mv.amount <> r.amount OR mv.direction <> 'CREDIT'
         OR NOT EXISTS (SELECT 1 FROM public.customer_account_fee_vouchers v WHERE v.tenant_id = r.tenant_id
                         AND v.refund_id = r.id AND v.document_type = 'ACCOUNT_FEE_REFUND' AND v.voucher_number = r.voucher_number) THEN
        RAISE EXCEPTION 'ACCOUNT_FEE_INCOMPLETE';
      END IF;
    END IF;
    RETURN NULL;
  ELSIF TG_TABLE_NAME = 'customer_account_movements' THEN
    IF NEW.reversal_of IS NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.customer_account_fee_charges x WHERE x.tenant_id = NEW.tenant_id
                      AND x.movement_id = NEW.id AND x.status IN ('CHARGED','REVERSED')) THEN
        RAISE EXCEPTION 'ACCOUNT_FEE_INCOMPLETE';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_fee_refunds x WHERE x.tenant_id = NEW.tenant_id
                       AND x.movement_id = NEW.id AND x.status = 'EXECUTED') THEN
      RAISE EXCEPTION 'ACCOUNT_FEE_INCOMPLETE';
    END IF;
    RETURN NULL;
  END IF;
  -- accounting_events: un hecho de comisión solo existe con su cobro o su devolución.
  IF NEW.reversal_of_event_id IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_fee_charges x WHERE x.tenant_id = NEW.tenant_id
                    AND x.accounting_event_id = NEW.id AND x.status IN ('CHARGED','REVERSED')) THEN
      RAISE EXCEPTION 'ACCOUNT_FEE_INCOMPLETE';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_fee_refunds x WHERE x.tenant_id = NEW.tenant_id
                     AND x.accounting_event_id = NEW.id AND x.status = 'EXECUTED') THEN
    RAISE EXCEPTION 'ACCOUNT_FEE_INCOMPLETE';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_fee_charge_complete_188 ON customer_account_fee_charges;
CREATE CONSTRAINT TRIGGER customer_account_fee_charge_complete_188 AFTER INSERT OR UPDATE ON customer_account_fee_charges
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_fee_complete_188();
DROP TRIGGER IF EXISTS customer_account_fee_refund_complete_188 ON customer_account_fee_refunds;
CREATE CONSTRAINT TRIGGER customer_account_fee_refund_complete_188 AFTER INSERT OR UPDATE ON customer_account_fee_refunds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_fee_complete_188();
DROP TRIGGER IF EXISTS customer_account_fee_movement_complete_188 ON customer_account_movements;
CREATE CONSTRAINT TRIGGER customer_account_fee_movement_complete_188 AFTER INSERT ON customer_account_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type = 'FEE_DEBIT') EXECUTE FUNCTION customer_account_fee_complete_188();
DROP TRIGGER IF EXISTS customer_account_fee_event_complete_188 ON accounting_events;
CREATE CONSTRAINT TRIGGER customer_account_fee_event_complete_188 AFTER INSERT ON accounting_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.operation_type = 'ACCOUNT_FEE_CHARGE')
  EXECUTE FUNCTION customer_account_fee_complete_188();

-- 9. Componentes protegidos extendidos. Cada función conserva su texto vigente (173) con un único
--    cambio señalado «188».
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
                    OR (origen = 'customer_account_fee_charge' AND operacion = 'ACCOUNT_FEE_CHARGE'), false) THEN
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
          'operational_expense', 'operational_expense_payment', 'payroll_payment', 'accounting_adoption')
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
                     'operational_expense','operational_expense_payment','payroll_payment','accounting_adoption')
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
   AND m.accounting_event_id=e.id AND m.account_id=r.account_id AND m.reversal_of=c.movement_id))))))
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
     OR EXISTS (SELECT 1 FROM public.customer_account_fee_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number) THEN
    RAISE EXCEPTION 'ACCOUNT_VOUCHER_DUPLICATE';
  END IF;
  RETURN NEW;
END $$;
-- Nombre propio: el contrato de 170 cuenta exactamente sus cinco tablas; la función es la misma.
DROP TRIGGER IF EXISTS zz_account_voucher_number_unique_188 ON customer_account_fee_vouchers;
CREATE TRIGGER zz_account_voucher_number_unique_188 BEFORE INSERT ON customer_account_fee_vouchers
  FOR EACH ROW EXECUTE FUNCTION account_voucher_number_unique_169();

-- 10. Aislamiento por empresa y, para lo que es de una cuenta, por su sucursal.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['account_product_fee_terms','customer_account_fee_charges','customer_account_fee_refunds',
                           'customer_account_fee_vouchers'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['customer_account_fee_charges','customer_account_fee_refunds'] LOOP
    EXECUTE format($d$DROP POLICY IF EXISTS branch_scope_restriction_188 ON public.%I$d$, t);
    EXECUTE format($p$CREATE POLICY branch_scope_restriction_188 ON public.%I AS RESTRICTIVE
      USING ((SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
          OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
          OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[]))
      WITH CHECK ((SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
          OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
          OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[]))$p$, t);
  END LOOP;
END $$;

-- 11. El tipo reservado desde 162 queda habilitado: solo un cobro de comisión lo usa.
UPDATE account_movement_types SET status = 'ENABLED' WHERE code = 'FEE_DEBIT' AND status = 'RESERVED';

-- 12. El contrato 173 (que llaman el arranque del API y los de 174/176/177) admite FEE_DEBIT habilitado
--     solo con su estructura de cobros. Mismo texto con un único cambio señalado «188».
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

-- 13. Contrato de esquema 188.
CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_188() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ DECLARE t text; BEGIN
  PERFORM public.customer_accounts_schema_contract_173();
  FOREACH t IN ARRAY ARRAY['account_product_fee_terms','customer_account_fee_charges','customer_account_fee_refunds',
                           'customer_account_fee_vouchers'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = to_regclass('public.' || t) AND c.relrowsecurity AND c.relforcerowsecurity)
       OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'Missing FORCE RLS: %', t;
    END IF;
  END LOOP;
  IF (SELECT status FROM public.account_movement_types WHERE code = 'FEE_DEBIT') <> 'ENABLED' THEN
    RAISE EXCEPTION 'FEE_DEBIT must be enabled';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'customer_account_fee_charge_complete_188' AND tgenabled = 'O'
                  AND tgdeferrable AND tginitdeferred)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'customer_account_movement_fee_188' AND tgenabled = 'O')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_account_voucher_number_unique_188' AND tgenabled = 'O')
     OR position('customer_account_fee_charge' IN pg_get_functiondef('public.accounting_line_guard_124()'::regprocedure)) = 0
     OR position('customer_account_fee_refunds' IN pg_get_functiondef('public.account_liability_entry_valid_165(uuid,uuid)'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'Fee integrity incomplete'; END IF;
END $$;
COMMIT;
