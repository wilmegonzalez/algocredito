-- AlgoCrédito 141: banco conciliable y gastos operativos sin segundo mayor.
-- Solo agrega objetos y reemplaza guardas vigentes; la historia 001-140 es inmutable.
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE accounting_bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  name varchar(140) NOT NULL,
  currency char(3) NOT NULL,
  gl_account_id uuid NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, gl_account_id),
  UNIQUE (tenant_id, id, branch_id, currency),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, gl_account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_bank_currency_141 CHECK (currency ~ '^[A-Z]{3}$')
);

CREATE TABLE accounting_operational_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL,
  business_date date NOT NULL,
  description varchar(500) NOT NULL,
  expense_account_id uuid NOT NULL,
  tax_account_id uuid,
  withholding_account_id uuid,
  payable_account_id uuid,
  bank_account_id uuid,
  base_amount numeric(18,2) NOT NULL,
  tax_amount numeric(18,2) NOT NULL DEFAULT 0,
  withholding_amount numeric(18,2) NOT NULL DEFAULT 0,
  amount_due numeric(18,2) GENERATED ALWAYS AS (base_amount + tax_amount - withholding_amount) STORED,
  status varchar(12) NOT NULL DEFAULT 'PENDING',
  idempotency_key uuid NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, expense_account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, tax_account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, withholding_account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, payable_account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, bank_account_id, branch_id, currency)
    REFERENCES accounting_bank_accounts(tenant_id, id, branch_id, currency) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_operational_expense_amount_141 CHECK (
    base_amount > 0 AND tax_amount >= 0 AND withholding_amount >= 0
    AND base_amount + tax_amount > withholding_amount),
  CONSTRAINT accounting_operational_expense_shape_141 CHECK (
    (tax_amount = 0 OR tax_account_id IS NOT NULL)
    AND (withholding_amount = 0 OR withholding_account_id IS NOT NULL)
    AND ((bank_account_id IS NULL AND payable_account_id IS NOT NULL AND status IN ('PENDING','PAID'))
      OR (bank_account_id IS NOT NULL AND payable_account_id IS NULL AND status = 'PAID')))
);

CREATE TABLE accounting_operational_expense_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  expense_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL,
  business_date date NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  method varchar(10) NOT NULL CHECK (method IN ('CASH','BANK')),
  status varchar(10) NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','REVERSED')),
  cash_movement_id uuid,
  bank_account_id uuid,
  idempotency_key uuid NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, cash_movement_id),
  FOREIGN KEY (tenant_id, expense_id) REFERENCES accounting_operational_expenses(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, cash_movement_id) REFERENCES cash_movements(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, bank_account_id, branch_id, currency)
    REFERENCES accounting_bank_accounts(tenant_id, id, branch_id, currency) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_operational_payment_method_141 CHECK (
    (method = 'CASH' AND cash_movement_id IS NOT NULL AND bank_account_id IS NULL)
    OR (method = 'BANK' AND bank_account_id IS NOT NULL AND cash_movement_id IS NULL))
);
CREATE UNIQUE INDEX accounting_operational_expense_one_payment_141
  ON accounting_operational_expense_payments(tenant_id, expense_id) WHERE status = 'POSTED';

ALTER TABLE payroll_periods ADD CONSTRAINT payroll_period_tenant_id_unique_141 UNIQUE (tenant_id,id);

CREATE TABLE accounting_payroll_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  payroll_period_id uuid NOT NULL,
  bank_account_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL,
  business_date date NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  idempotency_key uuid NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,payroll_period_id),
  UNIQUE (tenant_id,idempotency_key),
  FOREIGN KEY (tenant_id,payroll_period_id) REFERENCES payroll_periods(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,bank_account_id,branch_id,currency)
    REFERENCES accounting_bank_accounts(tenant_id,id,branch_id,currency) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by) REFERENCES memberships(tenant_id,user_id) ON DELETE RESTRICT
);

CREATE FUNCTION accounting_payroll_paid_guard_141() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM accounting_payroll_payments
              WHERE tenant_id=OLD.tenant_id AND payroll_period_id=OLD.id)
     AND (NEW.status='CANCELED' OR NEW.total_net IS DISTINCT FROM OLD.total_net
          OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.branch_id IS DISTINCT FROM OLD.branch_id) THEN
    RAISE EXCEPTION 'PAYROLL_ALREADY_PAID' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp;
CREATE TRIGGER accounting_payroll_paid_guard_141 BEFORE UPDATE ON payroll_periods
  FOR EACH ROW EXECUTE FUNCTION accounting_payroll_paid_guard_141();

CREATE FUNCTION accounting_payroll_payment_guard_141() RETURNS trigger AS $$
DECLARE period_record record; advances numeric(18,2);
BEGIN
  SELECT status,currency,total_net,pay_date,
         coalesce(branch_id,(SELECT id FROM branches b WHERE b.tenant_id=p.tenant_id AND b.is_main
           ORDER BY created_at LIMIT 1)) AS branch_id
    INTO period_record FROM payroll_periods p
   WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.payroll_period_id FOR UPDATE;
  SELECT coalesce(sum(line.amount),0) INTO advances FROM payroll_item_lines line
    JOIN payroll_items item ON item.tenant_id=line.tenant_id AND item.id=line.item_id
   WHERE item.tenant_id=NEW.tenant_id AND item.period_id=NEW.payroll_period_id
     AND line.kind='DEDUCTION' AND line.advance_id IS NOT NULL;
  IF period_record.status NOT IN ('APPROVED','CLOSED') OR period_record.status IS NULL
     OR period_record.currency IS DISTINCT FROM NEW.currency
     OR period_record.branch_id IS DISTINCT FROM NEW.branch_id
     OR period_record.total_net IS DISTINCT FROM NEW.amount
     OR NEW.business_date<period_record.pay_date OR advances<>0
     OR NOT EXISTS (SELECT 1 FROM accounting_events e WHERE e.tenant_id=NEW.tenant_id
       AND e.source_type='payroll_period' AND e.source_id=NEW.payroll_period_id
       AND e.operation_type='PAYROLL_ACCRUAL' AND e.status='POSTED') THEN
    RAISE EXCEPTION 'ACCOUNTING_PAYROLL_PAYMENT_INVALID' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp;
CREATE TRIGGER accounting_payroll_payment_guard_141 BEFORE INSERT ON accounting_payroll_payments
  FOR EACH ROW EXECUTE FUNCTION accounting_payroll_payment_guard_141();

CREATE TABLE accounting_bank_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  bank_account_id uuid NOT NULL,
  statement_date date NOT NULL,
  statement_balance numeric(18,2) NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RECONCILED')),
  closed_at timestamptz,
  closed_by uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, bank_account_id, statement_date),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES accounting_bank_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, closed_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_bank_recon_closed_141 CHECK (
    (status = 'OPEN' AND closed_at IS NULL AND closed_by IS NULL)
    OR (status = 'RECONCILED' AND closed_at IS NOT NULL AND closed_by IS NOT NULL))
);

ALTER TABLE accounting_journal_lines
  ADD CONSTRAINT accounting_line_tenant_id_unique_141 UNIQUE (tenant_id,id);

CREATE TABLE accounting_bank_reconciliation_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  reconciliation_id uuid NOT NULL,
  journal_line_id uuid NOT NULL,
  bank_date date NOT NULL,
  bank_reference varchar(160) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, journal_line_id),
  FOREIGN KEY (tenant_id, reconciliation_id) REFERENCES accounting_bank_reconciliations(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, journal_line_id) REFERENCES accounting_journal_lines(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT
);

ALTER TABLE accounting_journal_lines ADD COLUMN cash_register_id uuid;
ALTER TABLE accounting_journal_lines ADD COLUMN bank_account_id uuid;
ALTER TABLE accounting_journal_lines ADD COLUMN officer_user_id uuid;
ALTER TABLE cash_movements ADD COLUMN bank_account_id uuid;
ALTER TABLE cash_movements ADD CONSTRAINT cash_movement_bank_account_fk_141
  FOREIGN KEY (tenant_id,bank_account_id,branch_id,currency)
  REFERENCES accounting_bank_accounts(tenant_id,id,branch_id,currency) ON DELETE RESTRICT;
ALTER TABLE accounting_journal_lines
  ADD CONSTRAINT accounting_line_cash_register_fk_141 FOREIGN KEY (tenant_id, cash_register_id)
    REFERENCES cash_registers(tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT accounting_line_bank_account_fk_141 FOREIGN KEY (tenant_id, bank_account_id)
    REFERENCES accounting_bank_accounts(tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT accounting_line_officer_fk_141 FOREIGN KEY (tenant_id, officer_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT;
CREATE INDEX accounting_line_bank_account_date_141 ON accounting_journal_lines(tenant_id, bank_account_id, entry_id)
  WHERE bank_account_id IS NOT NULL;

CREATE FUNCTION accounting_bank_account_guard_141() RETURNS trigger AS $$
DECLARE account_record record;
BEGIN
  IF TG_OP='UPDATE' AND (NEW.gl_account_id IS DISTINCT FROM OLD.gl_account_id
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN
    RAISE EXCEPTION 'ACCOUNTING_BANK_ACCOUNT_IMMUTABLE' USING ERRCODE='P0001';
  END IF;
  SELECT account_type, normal_balance, is_active, allows_posting, currency_restriction, controlled_by
    INTO account_record FROM accounting_chart_of_accounts
   WHERE tenant_id = NEW.tenant_id AND id = NEW.gl_account_id;
  IF account_record.account_type IS DISTINCT FROM 'ASSET'
     OR account_record.normal_balance IS DISTINCT FROM 'DEBIT'
     OR account_record.is_active IS DISTINCT FROM true
     OR account_record.allows_posting IS DISTINCT FROM true
     OR account_record.controlled_by IN ('CASH','LOANS')
     OR (account_record.currency_restriction IS NOT NULL
         AND account_record.currency_restriction <> NEW.currency)
     OR EXISTS (SELECT 1 FROM accounting_account_roles r WHERE r.tenant_id=NEW.tenant_id
       AND r.account_id=NEW.gl_account_id AND r.status='ACTIVE'
       AND r.role_code IN ('VAULT_CASH_CONTROL','CASHIER_CASH_CONTROL','OFFICER_CASH_CONTROL','PAYMENT_CASH_CONTROL')) THEN
    RAISE EXCEPTION 'ACCOUNTING_BANK_GL_ACCOUNT_INVALID' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE TRIGGER accounting_bank_account_guard_141 BEFORE INSERT OR UPDATE ON accounting_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION accounting_bank_account_guard_141();

CREATE FUNCTION accounting_operational_expense_guard_141() RETURNS trigger AS $$
DECLARE kind text;
BEGIN
  IF TG_OP='UPDATE' AND (
    NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.business_date IS DISTINCT FROM OLD.business_date OR NEW.description IS DISTINCT FROM OLD.description
    OR NEW.expense_account_id IS DISTINCT FROM OLD.expense_account_id
    OR NEW.tax_account_id IS DISTINCT FROM OLD.tax_account_id
    OR NEW.withholding_account_id IS DISTINCT FROM OLD.withholding_account_id
    OR NEW.payable_account_id IS DISTINCT FROM OLD.payable_account_id
    OR NEW.bank_account_id IS DISTINCT FROM OLD.bank_account_id
    OR NEW.base_amount IS DISTINCT FROM OLD.base_amount OR NEW.tax_amount IS DISTINCT FROM OLD.tax_amount
    OR NEW.withholding_amount IS DISTINCT FROM OLD.withholding_amount
    OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NOT ((OLD.status='PENDING' AND NEW.status='PAID')
      OR (OLD.status='PAID' AND NEW.status='PENDING' AND OLD.bank_account_id IS NULL))
  ) THEN
    RAISE EXCEPTION 'ACCOUNTING_EXPENSE_IMMUTABLE' USING ERRCODE='P0001';
  END IF;
  SELECT account_type INTO kind FROM accounting_chart_of_accounts
   WHERE tenant_id=NEW.tenant_id AND id=NEW.expense_account_id AND is_active AND allows_posting;
  IF kind NOT IN ('EXPENSE','ASSET') OR kind IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_EXPENSE_ACCOUNT_INVALID' USING ERRCODE='P0001';
  END IF;
  IF NEW.tax_account_id IS NOT NULL THEN
    SELECT account_type INTO kind FROM accounting_chart_of_accounts
     WHERE tenant_id=NEW.tenant_id AND id=NEW.tax_account_id AND is_active AND allows_posting;
    IF kind IS DISTINCT FROM 'ASSET' THEN
      RAISE EXCEPTION 'ACCOUNTING_TAX_ACCOUNT_INVALID' USING ERRCODE='P0001';
    END IF;
  END IF;
  IF NEW.withholding_account_id IS NOT NULL THEN
    SELECT account_type INTO kind FROM accounting_chart_of_accounts
     WHERE tenant_id=NEW.tenant_id AND id=NEW.withholding_account_id AND is_active AND allows_posting;
    IF kind IS DISTINCT FROM 'LIABILITY' THEN
      RAISE EXCEPTION 'ACCOUNTING_WITHHOLDING_ACCOUNT_INVALID' USING ERRCODE='P0001';
    END IF;
  END IF;
  IF NEW.payable_account_id IS NOT NULL THEN
    SELECT account_type INTO kind FROM accounting_chart_of_accounts
     WHERE tenant_id=NEW.tenant_id AND id=NEW.payable_account_id AND is_active AND allows_posting;
    IF kind IS DISTINCT FROM 'LIABILITY' THEN
      RAISE EXCEPTION 'ACCOUNTING_PAYABLE_ACCOUNT_INVALID' USING ERRCODE='P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE TRIGGER accounting_operational_expense_guard_141 BEFORE INSERT OR UPDATE ON accounting_operational_expenses
  FOR EACH ROW EXECUTE FUNCTION accounting_operational_expense_guard_141();

CREATE FUNCTION accounting_operational_payment_guard_141() RETURNS trigger AS $$
DECLARE expense_record record; movement_record record;
BEGIN
  SELECT branch_id,currency,amount_due,status,payable_account_id INTO expense_record
    FROM accounting_operational_expenses WHERE tenant_id=NEW.tenant_id AND id=NEW.expense_id;
  IF expense_record.status IS DISTINCT FROM 'PENDING' OR expense_record.payable_account_id IS NULL
     OR expense_record.branch_id IS DISTINCT FROM NEW.branch_id
     OR expense_record.currency IS DISTINCT FROM NEW.currency
     OR expense_record.amount_due IS DISTINCT FROM NEW.amount THEN
    RAISE EXCEPTION 'ACCOUNTING_EXPENSE_PAYMENT_MISMATCH' USING ERRCODE='P0001';
  END IF;
  IF NEW.method='CASH' THEN
    SELECT branch_id,currency,amount,movement_type,direction,status INTO movement_record
      FROM cash_movements WHERE tenant_id=NEW.tenant_id AND id=NEW.cash_movement_id;
    IF movement_record.branch_id IS DISTINCT FROM NEW.branch_id
       OR movement_record.currency IS DISTINCT FROM NEW.currency
       OR movement_record.amount IS DISTINCT FROM NEW.amount
       OR movement_record.movement_type IS DISTINCT FROM 'AUTHORIZED_EXPENSE'
       OR movement_record.direction IS DISTINCT FROM 'OUTFLOW'
       OR movement_record.status IS DISTINCT FROM 'POSTED' THEN
      RAISE EXCEPTION 'ACCOUNTING_CASH_EXPENSE_MOVEMENT_INVALID' USING ERRCODE='P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE TRIGGER accounting_operational_payment_guard_141 BEFORE INSERT ON accounting_operational_expense_payments
  FOR EACH ROW EXECUTE FUNCTION accounting_operational_payment_guard_141();

CREATE FUNCTION accounting_operational_payment_update_guard_141() RETURNS trigger AS $$
BEGIN
  IF TG_OP='DELETE' OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.id IS DISTINCT FROM OLD.id OR NEW.expense_id IS DISTINCT FROM OLD.expense_id
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.business_date IS DISTINCT FROM OLD.business_date OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.method IS DISTINCT FROM OLD.method OR NEW.cash_movement_id IS DISTINCT FROM OLD.cash_movement_id
     OR NEW.bank_account_id IS DISTINCT FROM OLD.bank_account_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR OLD.status<>'POSTED' OR NEW.status<>'REVERSED' OR OLD.method<>'CASH' THEN
    RAISE EXCEPTION 'ACCOUNTING_EXPENSE_PAYMENT_IMMUTABLE' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE TRIGGER accounting_operational_payment_update_guard_141
  BEFORE UPDATE OR DELETE ON accounting_operational_expense_payments
  FOR EACH ROW EXECUTE FUNCTION accounting_operational_payment_update_guard_141();

CREATE FUNCTION accounting_operational_fact_immutable_141() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ACCOUNTING_OPERATIONAL_FACT_IMMUTABLE' USING ERRCODE='P0001';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE TRIGGER accounting_payroll_payment_immutable_141 BEFORE UPDATE OR DELETE
  ON accounting_payroll_payments FOR EACH ROW EXECUTE FUNCTION accounting_operational_fact_immutable_141();

CREATE FUNCTION accounting_bank_recon_update_guard_141() RETURNS trigger AS $$
DECLARE gl_account uuid; ledger_balance numeric(18,2); unmatched integer;
BEGIN
  IF TG_OP='DELETE' OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.id IS DISTINCT FROM OLD.id OR NEW.bank_account_id IS DISTINCT FROM OLD.bank_account_id
     OR NEW.statement_date IS DISTINCT FROM OLD.statement_date
     OR NEW.statement_balance IS DISTINCT FROM OLD.statement_balance
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR OLD.status<>'OPEN' OR NEW.status<>'RECONCILED'
     OR NEW.closed_by IS NULL OR NEW.closed_at IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_BANK_RECON_IMMUTABLE' USING ERRCODE='P0001';
  END IF;
  SELECT gl_account_id INTO gl_account FROM accounting_bank_accounts
   WHERE tenant_id=NEW.tenant_id AND id=NEW.bank_account_id FOR UPDATE;
  SELECT coalesce(sum(l.debit-l.credit),0),count(*) FILTER (WHERE m.id IS NULL
      OR m.bank_date>NEW.statement_date OR r.statement_date>NEW.statement_date)
    INTO ledger_balance,unmatched
    FROM accounting_journal_lines l
    JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
    LEFT JOIN accounting_bank_reconciliation_lines m
      ON m.tenant_id=l.tenant_id AND m.journal_line_id=l.id
    LEFT JOIN accounting_bank_reconciliations r ON r.tenant_id=m.tenant_id AND r.id=m.reconciliation_id
   WHERE l.tenant_id=NEW.tenant_id AND l.account_id=gl_account
     AND e.entry_kind='POSTING' AND e.operational_date<=NEW.statement_date;
  IF ledger_balance<>NEW.statement_balance OR unmatched<>0 THEN
    RAISE EXCEPTION 'ACCOUNTING_BANK_RECON_DIFFERENCE' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE TRIGGER accounting_bank_recon_update_guard_141 BEFORE UPDATE OR DELETE
  ON accounting_bank_reconciliations FOR EACH ROW EXECUTE FUNCTION accounting_bank_recon_update_guard_141();

-- El hecho y su diario nacen en la misma transacción; al COMMIT ninguno
-- puede quedar aislado aunque una escritura evite el servicio HTTP.
CREATE FUNCTION accounting_operational_source_posted_141() RETURNS trigger AS $$
DECLARE source_name text; fact_id uuid; current_status text; fact_status text; payment_count integer;
BEGIN
  source_name := CASE TG_TABLE_NAME
    WHEN 'accounting_operational_expenses' THEN 'operational_expense'
    WHEN 'accounting_operational_expense_payments' THEN 'operational_expense_payment'
    ELSE 'payroll_payment' END;
  fact_id := NEW.id;
  IF TG_TABLE_NAME='accounting_operational_expenses' THEN
    SELECT status INTO fact_status FROM accounting_operational_expenses
     WHERE tenant_id=NEW.tenant_id AND id=fact_id;
  ELSIF TG_TABLE_NAME='accounting_operational_expense_payments' THEN
    SELECT status INTO fact_status FROM accounting_operational_expense_payments
     WHERE tenant_id=NEW.tenant_id AND id=fact_id;
  END IF;
  SELECT e.status INTO current_status FROM accounting_events e
   WHERE e.tenant_id=NEW.tenant_id AND e.source_type=source_name AND e.source_id=fact_id
     AND e.reversal_of_event_id IS NULL;
  IF current_status IS DISTINCT FROM
     (CASE WHEN TG_TABLE_NAME='accounting_operational_expense_payments' AND fact_status='REVERSED'
       THEN 'REVERSED' ELSE 'POSTED' END) THEN
    RAISE EXCEPTION 'ACCOUNTING_OPERATIONAL_SOURCE_UNPOSTED' USING ERRCODE='P0001';
  END IF;
  IF TG_TABLE_NAME='accounting_operational_expense_payments' AND EXISTS (
    SELECT 1 FROM accounting_operational_expense_payments p
      JOIN accounting_operational_expenses x ON x.tenant_id=p.tenant_id AND x.id=p.expense_id
     WHERE p.tenant_id=NEW.tenant_id AND p.id=fact_id
       AND (x.status='PAID') IS DISTINCT FROM (p.status='POSTED')
  ) THEN
    RAISE EXCEPTION 'ACCOUNTING_EXPENSE_PAYMENT_STATE_INVALID' USING ERRCODE='P0001';
  END IF;
  IF TG_TABLE_NAME='accounting_operational_expenses' THEN
    IF EXISTS (SELECT 1 FROM accounting_operational_expenses
       WHERE tenant_id=NEW.tenant_id AND id=fact_id AND payable_account_id IS NOT NULL) THEN
      SELECT count(*) FILTER (WHERE status='POSTED') INTO payment_count
        FROM accounting_operational_expense_payments
       WHERE tenant_id=NEW.tenant_id AND expense_id=fact_id;
      IF (fact_status='PAID') IS DISTINCT FROM (payment_count=1) THEN
        RAISE EXCEPTION 'ACCOUNTING_EXPENSE_PAYMENT_STATE_INVALID' USING ERRCODE='P0001';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE CONSTRAINT TRIGGER accounting_expense_source_posted_141 AFTER INSERT OR UPDATE
  ON accounting_operational_expenses DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION accounting_operational_source_posted_141();
CREATE CONSTRAINT TRIGGER accounting_expense_payment_source_posted_141 AFTER INSERT OR UPDATE
  ON accounting_operational_expense_payments DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION accounting_operational_source_posted_141();
CREATE CONSTRAINT TRIGGER accounting_payroll_payment_source_posted_141 AFTER INSERT
  ON accounting_payroll_payments DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION accounting_operational_source_posted_141();

CREATE FUNCTION accounting_bank_match_guard_141() RETURNS trigger AS $$
DECLARE recon record; line_record record;
BEGIN
  SELECT r.status,r.statement_date,b.gl_account_id INTO recon
    FROM accounting_bank_reconciliations r JOIN accounting_bank_accounts b
      ON b.tenant_id=r.tenant_id AND b.id=r.bank_account_id
   WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.reconciliation_id FOR UPDATE OF r;
  SELECT l.account_id,e.operational_date,e.entry_kind INTO line_record
    FROM accounting_journal_lines l JOIN accounting_journal_entries e
      ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
   WHERE l.tenant_id=NEW.tenant_id AND l.id=NEW.journal_line_id;
  IF recon.status IS DISTINCT FROM 'OPEN' OR line_record.account_id IS DISTINCT FROM recon.gl_account_id
     OR line_record.operational_date > recon.statement_date OR NEW.bank_date > recon.statement_date
     OR line_record.entry_kind IS DISTINCT FROM 'POSTING' THEN
    RAISE EXCEPTION 'ACCOUNTING_BANK_MATCH_INVALID' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE TRIGGER accounting_bank_match_guard_141 BEFORE INSERT ON accounting_bank_reconciliation_lines
  FOR EACH ROW EXECUTE FUNCTION accounting_bank_match_guard_141();

CREATE FUNCTION accounting_bank_match_immutable_141() RETURNS trigger AS $$
DECLARE match_status text;
BEGIN
  IF TG_OP='DELETE' THEN
    SELECT status INTO match_status FROM accounting_bank_reconciliations
     WHERE tenant_id=OLD.tenant_id AND id=OLD.reconciliation_id FOR UPDATE;
    IF match_status='OPEN' THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'ACCOUNTING_BANK_MATCH_IMMUTABLE' USING ERRCODE='P0001';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE TRIGGER accounting_bank_match_immutable_141 BEFORE UPDATE OR DELETE
  ON accounting_bank_reconciliation_lines FOR EACH ROW
  EXECUTE FUNCTION accounting_bank_match_immutable_141();

CREATE FUNCTION accounting_bank_posting_guard_141() RETURNS trigger AS $$
DECLARE bank_id uuid; posting_date date;
BEGIN
  SELECT id INTO bank_id FROM accounting_bank_accounts
   WHERE tenant_id=NEW.tenant_id AND gl_account_id=NEW.account_id FOR UPDATE;
  IF bank_id IS NULL THEN RETURN NEW; END IF;
  SELECT operational_date INTO posting_date FROM accounting_journal_entries
   WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id;
  IF EXISTS (SELECT 1 FROM accounting_bank_reconciliations
              WHERE tenant_id=NEW.tenant_id AND bank_account_id=bank_id
                AND status='RECONCILED' AND statement_date>=posting_date) THEN
    RAISE EXCEPTION 'ACCOUNTING_BANK_DATE_RECONCILED' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE TRIGGER accounting_line_y_bank_posting_guard_141 BEFORE INSERT ON accounting_journal_lines
  FOR EACH ROW EXECUTE FUNCTION accounting_bank_posting_guard_141();

-- Dimensiones derivadas de los hechos; nunca confían en un identificador enviado
-- por el navegador. Las líneas históricas se enriquecen sin cambiar importes.
CREATE FUNCTION accounting_line_operational_dimensions_141() RETURNS trigger AS $$
DECLARE source_record record;
BEGIN
  SELECT source_type,source_id INTO source_record FROM accounting_journal_entries
   WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id;
  IF source_record.source_type='cash_movement' THEN
    SELECT s.cash_register_id,s.responsible_user_id INTO NEW.cash_register_id,NEW.officer_user_id
      FROM cash_movements m JOIN cash_sessions s ON s.tenant_id=m.tenant_id AND s.id=m.cash_session_id
     WHERE m.tenant_id=NEW.tenant_id AND m.id=source_record.source_id;
  ELSIF source_record.source_type='operational_expense_payment' THEN
    SELECT s.cash_register_id,s.responsible_user_id INTO NEW.cash_register_id,NEW.officer_user_id
      FROM accounting_operational_expense_payments p
      JOIN cash_movements m ON m.tenant_id=p.tenant_id AND m.id=p.cash_movement_id
      JOIN cash_sessions s ON s.tenant_id=m.tenant_id AND s.id=m.cash_session_id
     WHERE p.tenant_id=NEW.tenant_id AND p.id=source_record.source_id;
  END IF;
  SELECT id INTO NEW.bank_account_id FROM accounting_bank_accounts
   WHERE tenant_id=NEW.tenant_id AND gl_account_id=NEW.account_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE TRIGGER accounting_line_z_operational_dimensions_141 BEFORE INSERT ON accounting_journal_lines
  FOR EACH ROW EXECUTE FUNCTION accounting_line_operational_dimensions_141();

UPDATE accounting_journal_lines l SET bank_account_id=b.id
  FROM accounting_bank_accounts b WHERE l.tenant_id=b.tenant_id AND l.account_id=b.gl_account_id;

DO $$ DECLARE relation_name text; BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'accounting_bank_accounts','accounting_operational_expenses',
    'accounting_operational_expense_payments','accounting_payroll_payments','accounting_bank_reconciliations',
    'accounting_bank_reconciliation_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))', relation_name);
  END LOOP;
END $$;


-- Vocabulario canónico 141 y orígenes válidos del diario.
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
  'LOAN_CHARGE_OFF', 'OPERATIONAL_EXPENSE', 'OPERATIONAL_EXPENSE_PAYMENT', 'PAYROLL_PAYMENT'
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
  'LOAN_CHARGE_OFF', 'OPERATIONAL_EXPENSE', 'OPERATIONAL_EXPENSE_PAYMENT', 'PAYROLL_PAYMENT'
));
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_140;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization',
  'accounting_manual_entry', 'loan_accounting_adjustment', 'loan_charge_off',
  'operational_expense', 'operational_expense_payment', 'payroll_payment'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_140;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'cash_session_closure', 'cash_vault_day', 'cash_officer_custody',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization',
  'accounting_manual_entry', 'loan_accounting_adjustment', 'loan_charge_off',
  'operational_expense', 'operational_expense_payment', 'payroll_payment'
));

CREATE OR REPLACE FUNCTION accounting_source_exists_124(p_tenant_id uuid, p_source_type text, p_source_id uuid)
RETURNS boolean AS $$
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
    ELSE false
  END;
END;
$$ LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp;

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
  IF cuenta.controlled_by IS NOT NULL THEN
    SELECT source_type, operation_type INTO origen, operacion
      FROM public.accounting_journal_entries
     WHERE tenant_id = NEW.tenant_id AND id = NEW.entry_id;
    IF (cuenta.controlled_by = 'CASH' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'cash_fund_delivery', 'cash_transfer',
          'cash_reconciliation_difference', 'payment', 'loan_disbursement',
          'cash_legacy_regularization', 'operational_expense_payment'))
       OR (cuenta.controlled_by = 'LOANS' AND origen NOT IN (
          'payment', 'loan_disbursement', 'loan_workout', 'loan_branch_transfer', 'loan_charge_off'))
       OR (cuenta.controlled_by = 'BANK' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'payment', 'loan_disbursement',
          'operational_expense', 'operational_expense_payment', 'payroll_payment')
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
                     'operational_expense','operational_expense_payment','payroll_payment')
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


-- Cobertura del cierre: el movimiento físico de un pago de gasto ya está
-- representado por su hecho contable; se exige gasto y pago por separado.
CREATE OR REPLACE FUNCTION accounting_period_blockers_124(p_tenant_id uuid, p_period_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  periodo accounting_periods%ROWTYPE;
  desde date;
  hasta date;
  bloqueadores jsonb := '[]'::jsonb;
  n integer;
  muestra text[];
  caja_activa boolean;
  alcance_previo text;
BEGIN
  SELECT * INTO periodo FROM accounting_periods WHERE tenant_id = p_tenant_id AND id = p_period_id;
  IF periodo.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  desde := periodo.period_start;
  hasta := periodo.period_end;
  alcance_previo := current_setting('app.branch_scope_enabled', true);
  PERFORM set_config('app.branch_scope_enabled', 'false', true);

  -- Hechos sin cuenta.
  SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra
    FROM accounting_events
   WHERE tenant_id = p_tenant_id AND status = 'UNMAPPED' AND business_date BETWEEN desde AND hasta;
  bloqueadores := bloqueadores || accounting_blocker_124('UNMAPPED_EVENTS', n, muestra);
  -- Hechos que no terminaron de asentarse.
  SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra
    FROM accounting_events
   WHERE tenant_id = p_tenant_id AND status IN ('PENDING', 'READY') AND business_date BETWEEN desde AND hasta;
  bloqueadores := bloqueadores || accounting_blocker_124('UNRESOLVED_EVENTS', n, muestra);
  -- Hechos contables sin hecho de negocio (H5).
  SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra
    FROM accounting_events evento
   WHERE evento.tenant_id = p_tenant_id AND evento.business_date BETWEEN desde AND hasta
     AND NOT accounting_source_exists_124(evento.tenant_id, evento.source_type, evento.source_id);
  bloqueadores := bloqueadores || accounting_blocker_124('ORPHAN_ACCOUNTING_EVENTS', n, muestra);
  -- Hechos de negocio sin hecho contable, o con un estado que no corresponde.
  WITH hechos AS (
    SELECT 'payment'::text AS source_type, pago.id AS source_id,
           CASE WHEN pago.status = 'CONFIRMED' THEN ARRAY['POSTED', 'UNMAPPED']::text[] ELSE ARRAY['REVERSED', 'CANCELED']::text[] END AS expected,
           (pago.status = 'CONFIRMED') AS event_required
      FROM payments pago
     WHERE pago.tenant_id = p_tenant_id AND pago.status IN ('CONFIRMED', 'VOIDED') AND pago.operational_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'loan_disbursement', desembolso.id,
           CASE WHEN desembolso.status = 'CONFIRMED' THEN ARRAY['POSTED', 'UNMAPPED'] ELSE ARRAY['REVERSED', 'CANCELED'] END,
           (desembolso.status = 'CONFIRMED')
      FROM loan_disbursements desembolso
     WHERE desembolso.tenant_id = p_tenant_id AND desembolso.origin = 'REAL_DISBURSEMENT' AND desembolso.operational_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'loan_workout', workout.id, ARRAY['POSTED', 'UNMAPPED', 'NO_GL_EFFECT'], true
      FROM loan_workouts workout
      JOIN loans resultante ON resultante.tenant_id = workout.tenant_id AND resultante.id = workout.resulting_loan_id
     WHERE workout.tenant_id = p_tenant_id AND workout.status = 'APPLIED'
       AND coalesce(resultante.disbursement_date, workout.applied_at::date) BETWEEN desde AND hasta
    UNION ALL
    SELECT 'loan_branch_transfer', traslado.id, ARRAY['POSTED', 'UNMAPPED', 'NO_GL_EFFECT'], true
      FROM loan_branch_transfers traslado
     WHERE traslado.tenant_id = p_tenant_id AND traslado.effective_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'payroll_period', periodo_nomina.id,
           CASE WHEN periodo_nomina.status IN ('APPROVED', 'CLOSED') THEN ARRAY['POSTED', 'UNMAPPED', 'NO_GL_EFFECT'] ELSE ARRAY['REVERSED', 'CANCELED', 'NO_GL_EFFECT'] END,
           (periodo_nomina.status IN ('APPROVED', 'CLOSED'))
      FROM payroll_periods periodo_nomina
     WHERE periodo_nomina.tenant_id = p_tenant_id
       AND (periodo_nomina.status IN ('APPROVED', 'CLOSED') OR (periodo_nomina.status = 'CANCELED' AND periodo_nomina.approved_at IS NOT NULL))
       AND periodo_nomina.pay_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'cash_movement', movimiento.id,
           CASE WHEN movimiento.status = 'POSTED' THEN ARRAY['POSTED', 'UNMAPPED'] ELSE ARRAY['REVERSED', 'CANCELED'] END,
           (movimiento.status = 'POSTED')
      FROM cash_movements movimiento
      JOIN cash_sessions sesion ON sesion.tenant_id = movimiento.tenant_id AND sesion.id = movimiento.cash_session_id
     WHERE movimiento.tenant_id = p_tenant_id AND movimiento.source_type IS NULL AND sesion.operational_date BETWEEN desde AND hasta
       AND NOT EXISTS (SELECT 1 FROM accounting_operational_expense_payments ep
                        WHERE ep.tenant_id=movimiento.tenant_id AND ep.cash_movement_id=movimiento.id)
    UNION ALL
    SELECT 'cash_vault_movement', movimiento.id, ARRAY['POSTED', 'UNMAPPED'], true
      FROM cash_vault_movements movimiento
     WHERE movimiento.tenant_id = p_tenant_id AND movimiento.status = 'POSTED'
       AND (movimiento.source_type IS NULL OR movimiento.source_type IN ('VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_ALLOCATION', 'OFFICER_RETURN'))
       AND movimiento.operational_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'cash_fund_delivery', entrega.id, ARRAY['POSTED', 'UNMAPPED'], true
      FROM cash_fund_deliveries entrega
     WHERE entrega.tenant_id = p_tenant_id AND entrega.status = 'CONFIRMED' AND entrega.operational_date BETWEEN desde AND hasta
    UNION ALL
    -- 131: un traspaso ya no se evalúa como un hecho suelto. Sus tramos
    -- obligatorios se exigen uno a uno más abajo, porque encontrarle «algún»
    -- hecho aceptable daba por cubierto un traspaso recibido al que le faltaba
    -- la recepción.
    SELECT 'cash_reconciliation_difference', diferencia.id, ARRAY['POSTED', 'UNMAPPED'], true
      FROM cash_reconciliation_differences diferencia
     WHERE diferencia.tenant_id = p_tenant_id AND diferencia.status = 'CLOSED'
       AND (diferencia.compensation_movement_id IS NOT NULL OR diferencia.compensation_vault_movement_id IS NOT NULL OR diferencia.custody_kind = 'OFFICER')
       AND diferencia.operational_date BETWEEN desde AND hasta
    UNION ALL
    -- 130 (M-1). El reconocimiento de un saldo histórico es un hecho de
    -- negocio como cualquier otro: si existe la fila, tiene que existir su
    -- hecho contable. Sin esto, la fila apagaba `PENDING_LEGACY_CASH` desde el
    -- momento en que se escribía, aunque el asiento no llegara nunca.
    SELECT 'cash_legacy_regularization', reconocimiento.id, ARRAY['POSTED', 'UNMAPPED'], true
      FROM cash_legacy_regularizations reconocimiento
     WHERE reconocimiento.tenant_id = p_tenant_id AND reconocimiento.status = 'POSTED'
       AND reconocimiento.operational_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'operational_expense', gasto.id, ARRAY['POSTED'], true
      FROM accounting_operational_expenses gasto
     WHERE gasto.tenant_id=p_tenant_id AND gasto.business_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'operational_expense_payment', pago.id,
           CASE WHEN pago.status='POSTED' THEN ARRAY['POSTED'] ELSE ARRAY['REVERSED'] END,
           (pago.status='POSTED')
      FROM accounting_operational_expense_payments pago
     WHERE pago.tenant_id=p_tenant_id AND pago.business_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'payroll_payment', pago.id, ARRAY['POSTED'], true
      FROM accounting_payroll_payments pago
     WHERE pago.tenant_id=p_tenant_id AND pago.business_date BETWEEN desde AND hasta
  ),
  evaluados AS (
    SELECT hecho.*, evento.id AS event_id, evento.status AS event_status
      FROM hechos hecho
      LEFT JOIN accounting_events evento
        ON evento.tenant_id = p_tenant_id AND evento.source_type = hecho.source_type
       AND evento.source_id = hecho.source_id AND evento.reversal_of_event_id IS NULL
       AND evento.operation_type <> 'LOAN_PAYMENT_RECLASSIFICATION'
       -- 130 (H-1). Un hecho anulado antes de asentarse no movió ninguna
       -- cuenta y ya no es el hecho vivo de ese origen: la 129 lo sacó del
       -- índice de unicidad por tramo y aquí sale de la cobertura por la
       -- misma razón. Si el origen se queda sin ningún otro hecho, la línea
       -- de abajo lo sigue reclamando; y un anulado que sí llegó a tener
       -- asiento no se oculta, porque solo salen los que no lo tienen.
       AND NOT (evento.status = 'CANCELED' AND evento.journal_entry_id IS NULL)
  )
  SELECT count(*), (array_agg(source_type || ':' || source_id::text ORDER BY source_type, source_id))[1:5] INTO n, muestra
    FROM evaluados
   WHERE (event_id IS NULL AND event_required) OR (event_id IS NOT NULL AND NOT (event_status = ANY(expected)));
  bloqueadores := bloqueadores || accounting_blocker_124('MISSING_ACCOUNTING_EVENTS', n, muestra);

  -- 131 (clase 3). Los tramos de cada traspaso, uno a uno. Un traspaso que
  -- salió debe su despacho; uno que además entró debe su recepción; uno que se
  -- deshizo debe los reversos de los tramos que llegó a tener. Se cuenta el
  -- tramo, no el traspaso: así la falta de uno no la tapa la presencia de otro,
  -- ni aquí ni en otro traspaso.
  WITH tramos AS (
    SELECT traspaso.id AS transfer_id, traspaso.transfer_code, exigido.leg, exigido.must_be_reversed
      FROM cash_transfers traspaso
      CROSS JOIN LATERAL cash_transfer_required_legs_131(p_tenant_id, traspaso.id) AS exigido
     WHERE traspaso.tenant_id = p_tenant_id AND traspaso.operational_date BETWEEN desde AND hasta
  ),
  evaluados_tramo AS (
    SELECT tramo.*, estado.event_id, estado.event_status, estado.reversed
      FROM tramos tramo
      LEFT JOIN LATERAL cash_transfer_leg_state_131(p_tenant_id, tramo.transfer_id, tramo.leg) AS estado ON true
  )
  SELECT count(*), (array_agg(transfer_code || ' ' || leg || ': ' ||
                              CASE WHEN event_id IS NULL THEN 'sin hecho contable'
                                   WHEN must_be_reversed AND NOT reversed THEN 'deshecho sin reversar'
                                   ELSE 'hecho ' || coalesce(event_status, 'ausente') END
                              ORDER BY transfer_code, leg))[1:5]
    INTO n, muestra
    FROM evaluados_tramo
   WHERE event_id IS NULL
      OR event_status NOT IN ('POSTED', 'UNMAPPED')
      OR (must_be_reversed AND NOT reversed);
  bloqueadores := bloqueadores || accounting_blocker_124('MISSING_TRANSFER_LEGS', n, muestra);

  -- 131 (clase 3, sobrantes). Un tramo contabilizado que el estado del traspaso
  -- no pide: un despacho sin despachar, una recepción sin recibir.
  SELECT count(*), (array_agg(traspaso.transfer_code || ' ' || accounting_event_leg_128(evento.operation_type)
                              ORDER BY traspaso.transfer_code))[1:5]
    INTO n, muestra
    FROM accounting_events evento
    JOIN cash_transfers traspaso
      ON traspaso.tenant_id = evento.tenant_id AND traspaso.id = evento.source_id
   WHERE evento.tenant_id = p_tenant_id AND evento.source_type = 'cash_transfer'
     AND evento.reversal_of_event_id IS NULL AND evento.status <> 'CANCELED'
     AND traspaso.operational_date BETWEEN desde AND hasta
     AND NOT EXISTS (
       SELECT 1 FROM cash_transfer_required_legs_131(p_tenant_id, traspaso.id) exigido
        WHERE exigido.leg = accounting_event_leg_128(evento.operation_type));
  bloqueadores := bloqueadores || accounting_blocker_124('UNEXPECTED_TRANSFER_LEGS', n, muestra);

  -- 131 (clase 2). La salida física que sostiene un despacho contabilizado
  -- sigue en pie: ni anulada, ni reasignada, ni ausente. Vale también para lo
  -- que ya estuviera escrito antes de esta migración.
  SELECT count(*), (array_agg(traspaso.transfer_code ORDER BY traspaso.transfer_code))[1:5]
    INTO n, muestra
    FROM accounting_events evento
    JOIN cash_transfers traspaso
      ON traspaso.tenant_id = evento.tenant_id AND traspaso.id = evento.source_id
   WHERE evento.tenant_id = p_tenant_id AND evento.source_type = 'cash_transfer'
     AND evento.operation_type = 'CASH_TRANSFER_DISPATCH' AND evento.reversal_of_event_id IS NULL
     AND evento.status IN ('POSTED', 'READY', 'UNMAPPED')
     AND traspaso.operational_date BETWEEN desde AND hasta
     AND NOT cash_transfer_dispatch_evidence_130(p_tenant_id, traspaso.id);
  bloqueadores := bloqueadores || accounting_blocker_124('TRANSFER_EVIDENCE_INVALID', n, muestra);

  -- 131 (clase 5). Un hecho contable y su asiento, vistos desde los dos lados.
  SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra
    FROM accounting_events evento
   WHERE evento.tenant_id = p_tenant_id AND evento.business_date BETWEEN desde AND hasta
     AND (
       (evento.status = 'POSTED' AND evento.journal_entry_id IS NULL)
       OR (evento.journal_entry_id IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM accounting_journal_entries asiento
              WHERE asiento.tenant_id = evento.tenant_id AND asiento.id = evento.journal_entry_id
                AND asiento.event_id = evento.id))
       OR EXISTS (
             SELECT 1 FROM accounting_journal_entries asiento
              WHERE asiento.tenant_id = evento.tenant_id AND asiento.event_id = evento.id
                AND evento.journal_entry_id IS DISTINCT FROM asiento.id
                AND asiento.status <> 'REVERSED'));
  bloqueadores := bloqueadores || accounting_blocker_124('EVENT_ENTRY_INCONSISTENT', n, muestra);
  -- Reversos inconsistentes.
  SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra FROM (
    SELECT original.id FROM accounting_journal_entries original
     WHERE original.tenant_id = p_tenant_id AND original.operational_date BETWEEN desde AND hasta AND original.status = 'REVERSED'
       AND NOT EXISTS (
         SELECT 1 FROM accounting_journal_entries reverso
          WHERE reverso.tenant_id = original.tenant_id AND reverso.id = original.reversed_by_entry_id
            AND reverso.reversal_of_entry_id = original.id AND reverso.status = 'POSTED')
    UNION
    SELECT reverso.id FROM accounting_journal_entries reverso
     WHERE reverso.tenant_id = p_tenant_id AND reverso.operational_date BETWEEN desde AND hasta AND reverso.reversal_of_entry_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM accounting_journal_entries original
          WHERE original.tenant_id = reverso.tenant_id AND original.id = reverso.reversal_of_entry_id
            AND original.status = 'REVERSED' AND original.reversed_by_entry_id = reverso.id)
  ) t;
  bloqueadores := bloqueadores || accounting_blocker_124('INCONSISTENT_REVERSALS', n, muestra);
  -- Asientos inválidos.
  SELECT count(*), (array_agg(asiento.id::text ORDER BY asiento.id))[1:5] INTO n, muestra
    FROM accounting_journal_entries asiento
   WHERE asiento.tenant_id = p_tenant_id AND asiento.entry_kind = 'POSTING' AND asiento.operational_date BETWEEN desde AND hasta
     AND (
       (SELECT count(*) FROM accounting_journal_lines l WHERE l.tenant_id = asiento.tenant_id AND l.entry_id = asiento.id) < 2
       OR (SELECT coalesce(sum(CASE WHEN l.direction = 'DEBIT' THEN l.amount ELSE 0 END), 0) FROM accounting_journal_lines l WHERE l.tenant_id = asiento.tenant_id AND l.entry_id = asiento.id) <> asiento.amount
       OR (SELECT coalesce(sum(CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE 0 END), 0) FROM accounting_journal_lines l WHERE l.tenant_id = asiento.tenant_id AND l.entry_id = asiento.id) <> asiento.amount
       OR asiento.event_id IS NULL
       OR asiento.operational_date NOT BETWEEN (SELECT p.period_start FROM accounting_periods p WHERE p.tenant_id = asiento.tenant_id AND p.id = asiento.period_id)
                                          AND (SELECT p.period_end FROM accounting_periods p WHERE p.tenant_id = asiento.tenant_id AND p.id = asiento.period_id)
     );
  bloqueadores := bloqueadores || accounting_blocker_124('INVALID_JOURNALS', n, muestra);
  -- Nóminas aprobadas sin devengo.
  SELECT count(*), (array_agg(periodo_nomina.id::text ORDER BY periodo_nomina.id))[1:5] INTO n, muestra
    FROM payroll_periods periodo_nomina
   WHERE periodo_nomina.tenant_id = p_tenant_id AND periodo_nomina.status IN ('APPROVED', 'CLOSED') AND periodo_nomina.pay_date BETWEEN desde AND hasta
     AND NOT EXISTS (
       SELECT 1 FROM accounting_events evento
        WHERE evento.tenant_id = periodo_nomina.tenant_id AND evento.source_type = 'payroll_period' AND evento.source_id = periodo_nomina.id
          AND evento.reversal_of_event_id IS NULL AND evento.status IN ('POSTED', 'NO_GL_EFFECT'));
  bloqueadores := bloqueadores || accounting_blocker_124('PENDING_PAYROLL_ACCOUNTING', n, muestra);
  -- Cartera: total por moneda (subledger vs mayor por el rol de cartera).
  WITH cuentas_cartera AS (
    SELECT DISTINCT rol.account_id FROM accounting_account_roles rol
     WHERE rol.tenant_id = p_tenant_id AND rol.role_code = 'LOAN_PRINCIPAL_RECEIVABLE' AND rol.status = 'ACTIVE'
  ),
  ambitos AS (
    SELECT DISTINCT prestamo.servicing_branch_id AS branch_id, prestamo.currency
      FROM loans prestamo
     WHERE prestamo.tenant_id = p_tenant_id AND prestamo.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')
    UNION
    SELECT rol.branch_id, rol.currency FROM accounting_account_roles rol
     WHERE rol.tenant_id = p_tenant_id AND rol.role_code = 'LOAN_PRINCIPAL_RECEIVABLE' AND rol.status = 'ACTIVE' AND rol.branch_id IS NOT NULL
    UNION
    SELECT DISTINCT linea.branch_id, asiento.currency
      FROM accounting_journal_lines linea
      JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
     WHERE linea.tenant_id = p_tenant_id AND asiento.entry_kind = 'POSTING' AND linea.account_id IN (SELECT account_id FROM cuentas_cartera)
  ),
  cuentas AS (
    SELECT ambito.branch_id, ambito.currency,
           (SELECT rol.account_id FROM accounting_account_roles rol
              JOIN accounting_chart_of_accounts cuenta ON cuenta.tenant_id = rol.tenant_id AND cuenta.id = rol.account_id
             WHERE rol.tenant_id = p_tenant_id AND rol.role_code = 'LOAN_PRINCIPAL_RECEIVABLE' AND rol.currency = ambito.currency
               AND rol.status = 'ACTIVE' AND (rol.branch_id = ambito.branch_id OR rol.branch_id IS NULL)
             ORDER BY (rol.branch_id IS NOT NULL) DESC LIMIT 1) AS account_id
      FROM ambitos ambito
  ),
  saldos AS (
    SELECT cuenta.currency, cuenta.account_id,
           coalesce((SELECT sum(prestamo.principal - coalesce((
                       SELECT sum(reparto.principal_amount) FROM payment_allocations reparto
                         JOIN payments pago ON pago.tenant_id = reparto.tenant_id AND pago.id = reparto.payment_id
                        WHERE pago.tenant_id = prestamo.tenant_id AND pago.loan_id = prestamo.id AND pago.status = 'CONFIRMED'), 0))
                       FROM loans prestamo
                      WHERE prestamo.tenant_id = p_tenant_id AND prestamo.servicing_branch_id = cuenta.branch_id
                        AND prestamo.currency = cuenta.currency AND prestamo.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')
                        -- 140: un préstamo castigado ya no está en la cartera del mayor.
                        AND NOT loan_is_charged_off_140(prestamo.tenant_id, prestamo.id)), 0) AS subledger,
           coalesce((SELECT sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END)
                       FROM accounting_journal_lines linea
                       JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
                      WHERE asiento.tenant_id = p_tenant_id AND linea.branch_id = cuenta.branch_id AND asiento.currency = cuenta.currency
                        AND asiento.entry_kind = 'POSTING' AND linea.account_id = cuenta.account_id), 0) AS ledger
      FROM cuentas cuenta
  ),
  totales AS (
    SELECT currency, sum(subledger) AS subledger, sum(ledger) AS ledger, bool_or(account_id IS NULL) AS sin_cuenta
      FROM saldos GROUP BY currency
  )
  SELECT count(*), (array_agg(currency || ': subledger ' || subledger::text || ' / mayor ' || ledger::text ORDER BY currency))[1:5] INTO n, muestra
    FROM totales WHERE sin_cuenta OR subledger <> ledger;
  bloqueadores := bloqueadores || accounting_blocker_124('LOAN_RECONCILIATION_MISMATCH', n, muestra);
  -- Caja física: solo con el módulo activo.
  SELECT cash_module_enabled INTO caja_activa FROM organizations WHERE id = p_tenant_id;
  IF coalesce(caja_activa, false) THEN
    WITH custodias AS (
      SELECT sucursal.id AS branch_id, sucursal.name AS branch_name, sucursal.currency, rol.custody, rol.role_code
        FROM branches sucursal
        CROSS JOIN (VALUES ('VAULT', 'VAULT_CASH_CONTROL'), ('CASHIER', 'CASHIER_CASH_CONTROL'), ('OFFICER', 'OFFICER_CASH_CONTROL')) AS rol (custody, role_code)
       WHERE sucursal.tenant_id = p_tenant_id AND sucursal.status = 'ACTIVE'
    ),
    saldos AS (
      SELECT c.branch_name, c.currency, c.custody, rolcuenta.account_id,
             CASE c.custody
               WHEN 'VAULT' THEN coalesce((SELECT sum(CASE WHEN direction = 'INFLOW' THEN amount ELSE -amount END) FROM cash_vault_movements
                                            WHERE tenant_id = p_tenant_id AND branch_id = c.branch_id AND currency = c.currency AND status = 'POSTED'), 0)
               WHEN 'CASHIER' THEN coalesce((SELECT sum(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END * d.face_value)
                                              FROM cash_denomination_movements m JOIN currency_denominations d ON d.id = m.denomination_id
                                             WHERE m.tenant_id = p_tenant_id AND m.branch_id = c.branch_id AND m.currency = c.currency), 0)
               ELSE coalesce((SELECT sum(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END * d.face_value)
                                FROM cash_officer_denomination_movements m JOIN currency_denominations d ON d.id = m.denomination_id
                               WHERE m.tenant_id = p_tenant_id AND m.branch_id = c.branch_id AND m.currency = c.currency), 0)
             END AS subledger,
             coalesce((SELECT sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END)
                         FROM accounting_journal_lines linea
                         JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
                        WHERE linea.tenant_id = p_tenant_id AND linea.branch_id = c.branch_id AND asiento.currency = c.currency
                          AND asiento.entry_kind = 'POSTING' AND linea.account_id = rolcuenta.account_id), 0) AS ledger
        FROM custodias c
        LEFT JOIN LATERAL (
          SELECT rol.account_id FROM accounting_account_roles rol
            JOIN accounting_chart_of_accounts plan ON plan.tenant_id = rol.tenant_id AND plan.id = rol.account_id
           WHERE rol.tenant_id = p_tenant_id AND rol.role_code = c.role_code AND rol.currency = c.currency
             AND rol.status = 'ACTIVE' AND (rol.branch_id = c.branch_id OR rol.branch_id IS NULL)
           ORDER BY (rol.branch_id IS NOT NULL) DESC LIMIT 1
        ) rolcuenta ON true
    )
    SELECT count(*), (array_agg(branch_name || ' ' || currency || ' ' || custody || ': ' || subledger::numeric(18,2)::text || ' / ' || ledger::numeric(18,2)::text
                                || CASE WHEN account_id IS NULL THEN ' (sin rol)' ELSE '' END ORDER BY branch_name, currency, custody))[1:5]
      INTO n, muestra
      FROM saldos WHERE account_id IS NULL OR subledger <> ledger;
    bloqueadores := bloqueadores || accounting_blocker_124('CASH_RECONCILIATION_MISMATCH', n, muestra);
    SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra
      FROM cash_vault_days WHERE tenant_id = p_tenant_id AND status <> 'CLOSED' AND business_date BETWEEN desde AND hasta;
    bloqueadores := bloqueadores || accounting_blocker_124('OPEN_VAULT_DAYS', n, muestra);

    -- 128 (M-legacy). Cobros en efectivo sin jornada: su importe sigue dentro
    -- de una cuenta de control de caja aunque no exista jornada, movimiento ni
    -- billete que lo respalde. Son los de antes del módulo de Caja, marcados
    -- `LEGACY_UNLINKED` por la 049, y los que el propietario o quien tenía el
    -- bypass registró mientras el módulo estuvo apagado (`DIRECT_OWNER`,
    -- `DIRECT_BYPASS`): con el módulo encendido ya no pueden nacer más, porque
    -- el efectivo entra siempre por una jornada. Mientras no se reconozca por
    -- su trámite, el descuadre es real y el período no cierra. No se
    -- regulariza solo: hace falta el acto administrativo.
    WITH control AS (
      SELECT DISTINCT rol.account_id,
             CASE rol.role_code
               WHEN 'VAULT_CASH_CONTROL' THEN 'VAULT'
               WHEN 'CASHIER_CASH_CONTROL' THEN 'CASHIER'
               ELSE 'OFFICER'
             END AS custody
        FROM accounting_account_roles rol
       WHERE rol.tenant_id = p_tenant_id AND rol.status = 'ACTIVE'
         AND rol.role_code IN ('VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL', 'OFFICER_CASH_CONTROL')
    ),
    historico AS (
      SELECT linea.branch_id, asiento.currency, control.custody,
             sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END) AS importe
        FROM accounting_journal_lines linea
        JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
        JOIN payments pago ON pago.tenant_id = asiento.tenant_id AND pago.id = asiento.source_id
        JOIN control ON control.account_id = linea.account_id
       WHERE linea.tenant_id = p_tenant_id AND asiento.entry_kind = 'POSTING'
         AND asiento.source_type = 'payment' AND pago.method = 'CASH'
         AND pago.cash_session_id IS NULL
         AND pago.cash_link_status IN ('LEGACY_UNLINKED', 'DIRECT_OWNER', 'DIRECT_BYPASS')
       GROUP BY linea.branch_id, asiento.currency, control.custody
    ),
    reconocido AS (
      SELECT branch_id, currency, custody, sum(amount) AS importe
        FROM cash_legacy_regularizations
       WHERE tenant_id = p_tenant_id AND status = 'POSTED'
       GROUP BY branch_id, currency, custody
    ),
    /*
     * 129 (C1): las dos direcciones. Con histórico sin reconocer queda saldo
     * pendiente; con reconocido de más —o reconocido sin ningún histórico que
     * lo explique— el saldo sale negativo. Antes se unía por la izquierda
     * desde el histórico, así que una regularización inventada sobre un
     * alcance sin histórico no tenía fila desde la que aparecer y servía para
     * tapar un faltante físico real.
     */
    pendiente AS (
      SELECT coalesce(h.branch_id, r.branch_id) AS branch_id,
             coalesce(h.currency, r.currency) AS currency,
             coalesce(h.custody, r.custody) AS custody,
             coalesce(h.importe, 0) - coalesce(r.importe, 0) AS saldo
        FROM historico h
        FULL JOIN reconocido r
          ON r.branch_id = h.branch_id AND r.currency = h.currency AND r.custody = h.custody
    )
    SELECT count(*), (array_agg((SELECT name FROM branches WHERE id = p.branch_id) || ' ' || p.currency
                                || ' ' || p.custody || ': ' || p.saldo::numeric(18,2)::text
                                ORDER BY p.branch_id, p.currency, p.custody))[1:5]
      INTO n, muestra
      FROM pendiente p WHERE p.saldo <> 0;
    bloqueadores := bloqueadores || accounting_blocker_124('PENDING_LEGACY_CASH', n, muestra);

    -- 128 (M-transit). El efectivo despachado y todavía no recibido vive en
    -- la cuenta de tránsito: el mayor tiene que decir exactamente lo que los
    -- traspasos en curso dicen. Un traspaso perdido, devuelto sin cerrar su
    -- tránsito o contabilizado dos veces aparece aquí, y ese sí bloquea.
    -- 131 (clase 4). Primero traspaso por traspaso: lo que ese traspaso dejó en
    -- la cuenta de tránsito contra lo que sus tramos exigen. Así un exceso y un
    -- defecto de dos traspasos distintos no se anulan. El agregado por moneda
    -- se conserva justo debajo para informar y para ver un tránsito que no
    -- pertenezca a ningún traspaso.
    SELECT count(*), (array_agg(traspaso.transfer_code || ': mayor '
                                || cash_transfer_transit_balance_131(p_tenant_id, traspaso.id)::numeric(18,2)::text
                                || ' / esperado '
                                || cash_transfer_expected_transit_131(p_tenant_id, traspaso.id)::numeric(18,2)::text
                                ORDER BY traspaso.transfer_code))[1:5]
      INTO n, muestra
      FROM cash_transfers traspaso
     WHERE traspaso.tenant_id = p_tenant_id AND traspaso.operational_date BETWEEN desde AND hasta
       AND cash_transfer_transit_balance_131(p_tenant_id, traspaso.id)
           <> cash_transfer_expected_transit_131(p_tenant_id, traspaso.id);
    bloqueadores := bloqueadores || accounting_blocker_124('TRANSFER_TRANSIT_MISMATCH', n, muestra);

    WITH cuenta_transito AS (
      SELECT rol.currency, rol.account_id
        FROM accounting_account_roles rol
       WHERE rol.tenant_id = p_tenant_id AND rol.role_code = 'CASH_IN_TRANSIT_CONTROL' AND rol.status = 'ACTIVE'
    ),
    mayor AS (
      SELECT asiento.currency,
             sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END) AS importe
        FROM accounting_journal_lines linea
        JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
        JOIN cuenta_transito c ON c.account_id = linea.account_id AND c.currency = asiento.currency
       WHERE linea.tenant_id = p_tenant_id AND asiento.entry_kind = 'POSTING'
       GROUP BY asiento.currency
    ),
    en_curso AS (
      SELECT traspaso.currency, sum(traspaso.amount) AS importe
        FROM cash_transfers traspaso
       WHERE traspaso.tenant_id = p_tenant_id
         AND traspaso.dispatched_at IS NOT NULL AND traspaso.received_at IS NULL
         AND traspaso.reversed_at IS NULL AND traspaso.status IN ('DISPATCHED', 'REJECTED')
       GROUP BY traspaso.currency
    ),
    transito AS (
      SELECT coalesce(m.currency, e.currency) AS currency,
             coalesce(m.importe, 0) AS mayor, coalesce(e.importe, 0) AS en_curso
        FROM mayor m FULL JOIN en_curso e ON e.currency = m.currency
    )
    SELECT count(*), (array_agg(currency || ': mayor ' || mayor::numeric(18,2)::text
                                || ' / en tránsito ' || en_curso::numeric(18,2)::text ORDER BY currency))[1:5]
      INTO n, muestra
      FROM transito WHERE mayor <> en_curso;
    bloqueadores := bloqueadores || accounting_blocker_124('CASH_IN_TRANSIT_MISMATCH', n, muestra);
  END IF;

  PERFORM set_config('app.branch_scope_enabled', coalesce(alcance_previo, ''), true);
  RETURN bloqueadores;
END;
$function$;


-- La cuenta bancaria elegida en un movimiento físico es parte inmutable del hecho.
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
     OR NEW.bank_account_id IS DISTINCT FROM OLD.bank_account_id
     OR NEW.source_type IS DISTINCT FROM OLD.source_type
     OR NEW.source_id IS DISTINCT FROM OLD.source_id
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
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;


INSERT INTO schema_migrations(version,name) VALUES (141,'operational_accounting') ON CONFLICT (version) DO NOTHING;
COMMIT;
