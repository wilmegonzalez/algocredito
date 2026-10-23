-- Cuentas de Clientes, fase 3A (173): cálculo, devengo y acreditación de intereses de ahorro.
--
-- Autorización del propietario (2026-10-23): «AUTORIZO implementar la Fase 3A: CÁLCULO,
-- DEVENGO Y ACREDITACIÓN DE INTERESES EN CUENTAS DE AHORRO» y, del Financial Core, «únicamente
-- las extensiones estrictamente necesarias para: registrar devengo, registrar acreditaciones,
-- extender los tipos contables, extender guardas SQL, conciliar intereses, aplicar reversos y
-- emitir comprobantes». Sin cambios de amortización, intereses de préstamos, mora, allocations,
-- cobros, Caja, transferencias ni débitos automáticos.
--
-- Diseño (contrato: backend/docs/accounts/CUSTOMER_ACCOUNTS_SAVINGS_INTEREST_PHASE_3A.md):
--   * Condiciones de interés por producto, con vigencia y aprobación de otra persona (sin
--     excepción OWNER); nunca retroactivas.
--   * Interés simple diario sobre el saldo al cierre de cada día (subledger), calculado por la
--     base; redondeo a centavos una vez por tramo mensual de devengo.
--   * Devengo mensual: gasto por intereses contra intereses por pagar. Acreditación por período
--     (mensual o trimestral): intereses por pagar contra el pasivo de depósitos, con el
--     movimiento INTEREST_CREDIT y su comprobante MOV, en una transacción. El gasto se reconoce
--     una sola vez.
--   * Reverso con aprobación independiente: asientos inversos canónicos, compensación del
--     movimiento y comprobante; sin fondos, incidencia sin dinero.
--   * Ejecutor técnico propio para lo automático; liquidación anticipada por una persona.
\set ON_ERROR_STOP on

-- 1. Ejecutor técnico de los intereses: usuario inactivo sin credencial utilizable, con una
--    membresía inactiva por empresa y un rol de sistema sin permisos (patrón de 171).
CREATE OR REPLACE FUNCTION account_interest_executor_173() RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$ SELECT 'a1730000-0000-4000-8000-000000000173'::uuid $$;

CREATE OR REPLACE FUNCTION account_interest_today_173(p_tenant uuid) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT (CURRENT_TIMESTAMP AT TIME ZONE g.timezone)::date FROM public.organizations g WHERE g.id = p_tenant;
$$;

-- 2. Contabilidad: dos operaciones, dos orígenes y dos roles nuevos (mismos nombres, todos los
--    valores previos).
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
  'LOAN_PAYMENT_ACCOUNT', 'ACCOUNT_INTEREST_ACCRUAL', 'ACCOUNT_INTEREST_CREDIT'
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
  'LOAN_PAYMENT_ACCOUNT', 'ACCOUNT_INTEREST_ACCRUAL', 'ACCOUNT_INTEREST_CREDIT'
));
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_140;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement', 'cash_fund_delivery',
  'cash_transfer', 'cash_reconciliation_difference', 'loan_workout', 'payroll_period',
  'loan_branch_transfer', 'cash_legacy_regularization', 'accounting_manual_entry',
  'loan_accounting_adjustment', 'loan_charge_off', 'operational_expense', 'operational_expense_payment',
  'payroll_payment', 'accounting_year_close', 'accounting_adoption', 'customer_account_transfer',
  'customer_account_interest_accrual', 'customer_account_interest_posting'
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
  'customer_account_interest_accrual', 'customer_account_interest_posting'
));
-- Un hecho de intereses nace de su origen propio y con su operación; nunca de otro.
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_account_interest_173;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_account_interest_173 CHECK (
  ((operation_type = 'ACCOUNT_INTEREST_ACCRUAL') = (source_type = 'customer_account_interest_accrual'))
  AND ((operation_type = 'ACCOUNT_INTEREST_CREDIT') = (source_type = 'customer_account_interest_posting'))
  AND (operation_type NOT IN ('ACCOUNT_INTEREST_ACCRUAL','ACCOUNT_INTEREST_CREDIT') OR control_role IS NULL)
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
  'CUSTOMER_DEPOSITS_LIABILITY', 'CUSTOMER_SAVINGS_INTEREST_EXPENSE', 'CUSTOMER_SAVINGS_INTEREST_PAYABLE'
));

-- Misma firma y reglas; se añaden los dos roles de intereses.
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
    ELSE false
  END;
$$;

-- Las cuentas de los roles de intereses son de uso propio: la de intereses por pagar no es el
-- pasivo de depósitos ni la de gasto, y no se asigna a una cuenta con historia de otros hechos.
CREATE OR REPLACE FUNCTION account_interest_payable_controlled_173(p_tenant uuid, p_account uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.accounting_account_roles WHERE tenant_id = p_tenant AND account_id = p_account
                  AND role_code = 'CUSTOMER_SAVINGS_INTEREST_PAYABLE')
$$;
CREATE OR REPLACE FUNCTION account_interest_role_guard_173() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF NEW.role_code IN ('CUSTOMER_SAVINGS_INTEREST_PAYABLE','CUSTOMER_SAVINGS_INTEREST_EXPENSE','CUSTOMER_DEPOSITS_LIABILITY')
     AND EXISTS (SELECT 1 FROM public.accounting_account_roles r WHERE r.tenant_id = NEW.tenant_id AND r.account_id = NEW.account_id
                  AND r.id IS DISTINCT FROM NEW.id
                  AND r.role_code IN ('CUSTOMER_SAVINGS_INTEREST_PAYABLE','CUSTOMER_SAVINGS_INTEREST_EXPENSE','CUSTOMER_DEPOSITS_LIABILITY')
                  AND r.role_code <> NEW.role_code) THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_ROLE_ACCOUNT_SHARED';
  END IF;
  IF NEW.role_code = 'CUSTOMER_SAVINGS_INTEREST_PAYABLE' AND EXISTS (
       SELECT 1 FROM public.accounting_journal_lines l JOIN public.accounting_journal_entries e
         ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
        WHERE l.tenant_id = NEW.tenant_id AND l.account_id = NEW.account_id
          AND e.source_type NOT IN ('customer_account_interest_accrual','customer_account_interest_posting')) THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_PAYABLE_HISTORY_REQUIRES_REVIEW';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_interest_role_guard_173 ON accounting_account_roles;
CREATE TRIGGER account_interest_role_guard_173 BEFORE INSERT OR UPDATE ON accounting_account_roles
  FOR EACH ROW EXECUTE FUNCTION account_interest_role_guard_173();

-- 3. Condiciones de interés del producto: una fila por versión, con vigencia y decisión de
--    otra persona. Inmutables tras decidirse; sin DELETE.
CREATE TABLE IF NOT EXISTS account_product_interest_terms (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL,
  remunerated boolean NOT NULL,
  annual_rate numeric(9,6) NOT NULL DEFAULT 0 CHECK (annual_rate >= 0 AND annual_rate < 100),
  day_count varchar(8) NOT NULL DEFAULT 'ACT_365F' CHECK (day_count IN ('ACT_365F','ACT_360')),
  balance_basis varchar(18) NOT NULL DEFAULT 'LEDGER' CHECK (balance_basis IN ('LEDGER','LEDGER_LESS_HOLDS')),
  min_balance numeric(18,2) NOT NULL DEFAULT 0 CHECK (min_balance >= 0),
  posting_frequency varchar(10) NOT NULL DEFAULT 'MONTHLY' CHECK (posting_frequency IN ('MONTHLY','QUARTERLY')),
  suspended_policy varchar(6) NOT NULL DEFAULT 'ACCRUE' CHECK (suspended_policy IN ('ACCRUE','PAUSE')),
  tax_treatment varchar(24) CHECK (tax_treatment IN ('NO_WITHHOLDING_DECLARED')),
  tax_basis varchar(500),
  effective_from date NOT NULL,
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
  CHECK (remunerated OR (annual_rate = 0 AND tax_treatment IS NULL AND tax_basis IS NULL)),
  CHECK (NOT remunerated OR (tax_treatment IS NOT NULL AND length(btrim(coalesce(tax_basis, ''))) >= 3)),
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK ((status IN ('APPROVED','REJECTED')) = (decided_by IS NOT NULL)),
  CHECK ((status IN ('APPROVED','REJECTED')) = (decided_at IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancelled_by IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL)),
  CHECK (status <> 'REJECTED' OR length(btrim(coalesce(decision_reason, ''))) >= 3)
);
COMMENT ON TABLE account_product_interest_terms IS
  'Condiciones de interés de ahorro por producto (173): tasa, base, saldo elegible, mínimo, periodicidad y vigencia. Las solicita una persona y las decide otra; nunca retroactivas.';
CREATE UNIQUE INDEX IF NOT EXISTS account_product_interest_terms_pending_173
  ON account_product_interest_terms (tenant_id, product_id) WHERE status = 'PENDING';
CREATE UNIQUE INDEX IF NOT EXISTS account_product_interest_terms_effective_173
  ON account_product_interest_terms (tenant_id, product_id, effective_from) WHERE status = 'APPROVED';

CREATE OR REPLACE FUNCTION account_product_interest_terms_guard_173() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE kind record; today date; previous record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_TERMS_IMMUTABLE'; END IF;
  SELECT t.accrues_interest, t.regulatory_class INTO kind FROM public.account_products p
    JOIN public.account_product_types t ON t.code = p.product_type WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.product_id;
  IF kind.regulatory_class IS NULL THEN RAISE EXCEPTION 'ACCOUNT_PRODUCT_NOT_FOUND'; END IF;
  today := public.account_interest_today_173(NEW.tenant_id);
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL OR NEW.cancelled_by IS NOT NULL OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_TERMS_TRANSITION_INVALID';
    END IF;
    IF NEW.remunerated AND NOT kind.accrues_interest THEN RAISE EXCEPTION 'ACCOUNT_PRODUCT_EXCEEDS_TYPE'; END IF;
    IF NEW.effective_from < today THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_TERMS_RETROACTIVE'; END IF;
    NEW.requested_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.product_id, NEW.remunerated, NEW.annual_rate, NEW.day_count, NEW.balance_basis,
      NEW.min_balance, NEW.posting_frequency, NEW.suspended_policy, NEW.tax_treatment, NEW.tax_basis, NEW.effective_from,
      NEW.request_reason, NEW.requested_by, NEW.requested_at, NEW.idempotency_key, NEW.request_fingerprint)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.product_id, OLD.remunerated, OLD.annual_rate, OLD.day_count, OLD.balance_basis,
      OLD.min_balance, OLD.posting_frequency, OLD.suspended_policy, OLD.tax_treatment, OLD.tax_basis, OLD.effective_from,
      OLD.request_reason, OLD.requested_by, OLD.requested_at, OLD.idempotency_key, OLD.request_fingerprint) THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_TERMS_IMMUTABLE';
  END IF;
  IF OLD.status <> 'PENDING' OR NEW.status NOT IN ('APPROVED','REJECTED','CANCELLED') OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_TERMS_TRANSITION_INVALID';
  END IF;
  IF NEW.status = 'CANCELLED' THEN
    IF NEW.cancelled_by IS DISTINCT FROM OLD.requested_by THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_TERMS_TRANSITION_INVALID'; END IF;
    NEW.cancelled_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  -- Decide otra persona (CHECK), con su declaración vigente; sin excepción OWNER.
  IF NOT public.user_conflict_declaration_current_161(NEW.tenant_id, NEW.decided_by) THEN
    RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED';
  END IF;
  NEW.decided_at := CURRENT_TIMESTAMP;
  IF NEW.status = 'APPROVED' THEN
    IF NEW.effective_from < today THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_TERMS_RETROACTIVE'; END IF;
    IF NEW.remunerated AND NOT public.account_class_authorized_161(NEW.tenant_id, kind.regulatory_class) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REQUIRED';
    END IF;
    PERFORM 1 FROM public.account_products WHERE tenant_id = NEW.tenant_id AND id = NEW.product_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.account_product_interest_terms t WHERE t.tenant_id = NEW.tenant_id
                AND t.product_id = NEW.product_id AND t.status = 'APPROVED' AND t.effective_from >= NEW.effective_from) THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_TERMS_OUT_OF_ORDER';
    END IF;
    SELECT t.posting_frequency INTO previous FROM public.account_product_interest_terms t
     WHERE t.tenant_id = NEW.tenant_id AND t.product_id = NEW.product_id AND t.status = 'APPROVED'
     ORDER BY t.effective_from DESC LIMIT 1;
    IF previous.posting_frequency IS NOT NULL AND previous.posting_frequency <> NEW.posting_frequency
       AND NEW.effective_from <> date_trunc('quarter', NEW.effective_from)::date THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_FREQUENCY_BOUNDARY';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_product_interest_terms_guard_173 ON account_product_interest_terms;
CREATE TRIGGER account_product_interest_terms_guard_173 BEFORE INSERT OR UPDATE OR DELETE ON account_product_interest_terms
  FOR EACH ROW EXECUTE FUNCTION account_product_interest_terms_guard_173();
DROP TRIGGER IF EXISTS account_product_interest_terms_no_truncate_173 ON account_product_interest_terms;
CREATE TRIGGER account_product_interest_terms_no_truncate_173 BEFORE TRUNCATE ON account_product_interest_terms
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- 4. Cálculo. Todo corre como el llamador (RLS aplica).
-- Condiciones vigentes de un producto en un día: la última aprobada con vigencia hasta ese día.
CREATE OR REPLACE FUNCTION account_interest_terms_on_173(p_tenant uuid, p_product uuid, p_day date)
RETURNS SETOF account_product_interest_terms LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT t.* FROM public.account_product_interest_terms t
   WHERE t.tenant_id = p_tenant AND t.product_id = p_product AND t.status = 'APPROVED' AND t.effective_from <= p_day
   ORDER BY t.effective_from DESC LIMIT 1
$$;

-- Primer día que una cuenta puede devengar: su activación (día local) o la primera vigencia
-- remunerada de su producto, lo que sea posterior. NULL si el producto nunca remuneró.
CREATE OR REPLACE FUNCTION customer_account_interest_start_173(p_tenant uuid, p_account uuid) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE WHEN first_terms.day IS NULL OR a.activated_at IS NULL THEN NULL
              ELSE greatest((a.activated_at AT TIME ZONE g.timezone)::date, first_terms.day) END
    FROM public.customer_accounts a
    JOIN public.organizations g ON g.id = a.tenant_id
    CROSS JOIN LATERAL (SELECT min(t.effective_from) AS day FROM public.account_product_interest_terms t
                         WHERE t.tenant_id = a.tenant_id AND t.product_id = a.product_id
                           AND t.status = 'APPROVED' AND t.remunerated) first_terms
   WHERE a.tenant_id = p_tenant AND a.id = p_account
$$;

-- Último día del período de acreditación que contiene p_day, según la periodicidad vigente.
CREATE OR REPLACE FUNCTION customer_account_interest_period_end_173(p_tenant uuid, p_product uuid, p_day date) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE coalesce((SELECT t.posting_frequency FROM public.account_interest_terms_on_173(p_tenant, p_product, p_day) t), 'MONTHLY')
    WHEN 'QUARTERLY' THEN (date_trunc('quarter', p_day) + interval '3 months' - interval '1 day')::date
    ELSE (date_trunc('month', p_day) + interval '1 month' - interval '1 day')::date END
$$;

-- Detalle diario: saldo contable y retenido al cierre del día local, saldo elegible, condiciones
-- vigentes e interés del día (informativo, 12 decimales).
CREATE OR REPLACE FUNCTION customer_account_interest_daily_173(p_tenant uuid, p_account uuid, p_from date, p_to date)
RETURNS TABLE(day date, ledger_balance numeric, held_balance numeric, eligible_balance numeric, account_status varchar,
  terms_id uuid, remunerated boolean, annual_rate numeric, day_count varchar, balance_basis varchar,
  min_balance numeric, daily_interest numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  WITH acct AS (
    SELECT a.id, a.product_id, g.timezone FROM public.customer_accounts a JOIN public.organizations g ON g.id = a.tenant_id
     WHERE a.tenant_id = p_tenant AND a.id = p_account),
  days AS (SELECT s::date AS day FROM generate_series(p_from, p_to, interval '1 day') s),
  opening AS (SELECT coalesce(sum(CASE WHEN m.direction = 'CREDIT' THEN m.amount ELSE -m.amount END), 0) AS balance
     FROM public.customer_account_movements m
    WHERE m.tenant_id = p_tenant AND m.account_id = p_account AND m.operational_date < p_from),
  net AS (SELECT m.operational_date AS day, sum(CASE WHEN m.direction = 'CREDIT' THEN m.amount ELSE -m.amount END) AS amount
     FROM public.customer_account_movements m
    WHERE m.tenant_id = p_tenant AND m.account_id = p_account AND m.operational_date BETWEEN p_from AND p_to
    GROUP BY m.operational_date),
  ledger AS (SELECT d.day, (SELECT balance FROM opening)
       + coalesce(sum(n.amount) OVER (ORDER BY d.day ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW), 0) AS balance,
       ((d.day + 1)::timestamp AT TIME ZONE (SELECT timezone FROM acct)) AS day_end
     FROM days d LEFT JOIN net n ON n.day = d.day),
  enriched AS (SELECT l.day, l.balance, t.id AS terms_id, t.remunerated, t.annual_rate, t.day_count, t.balance_basis,
       t.min_balance, t.suspended_policy,
       coalesce((SELECT sum(h.amount) FROM public.customer_account_holds h
                  WHERE h.tenant_id = p_tenant AND h.account_id = p_account AND h.kind = 'ADMINISTRATIVE'
                    AND h.created_at < l.day_end AND (h.closed_at IS NULL OR h.closed_at >= l.day_end)
                    AND (h.expires_at IS NULL OR h.expires_at >= l.day_end)), 0) AS held,
       (SELECT e.new_status FROM public.customer_account_status_events e
         WHERE e.tenant_id = p_tenant AND e.account_id = p_account AND e.created_at < l.day_end
         ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS status
     FROM ledger l
     LEFT JOIN LATERAL (SELECT * FROM public.account_interest_terms_on_173(p_tenant, (SELECT product_id FROM acct), l.day)) t ON true),
  eligible AS (SELECT e.*, CASE
       WHEN NOT coalesce(e.remunerated, false) THEN 0
       WHEN e.status IS NULL OR e.status NOT IN ('ACTIVE','SUSPENDED') THEN 0
       WHEN e.status = 'SUSPENDED' AND e.suspended_policy = 'PAUSE' THEN 0
       ELSE greatest(e.balance - CASE WHEN e.balance_basis = 'LEDGER_LESS_HOLDS' THEN e.held ELSE 0 END, 0) END AS candidate
     FROM enriched e)
  SELECT x.day, x.balance::numeric(20,2), x.held::numeric(20,2),
         (CASE WHEN x.candidate > 0 AND x.candidate >= coalesce(x.min_balance, 0) THEN x.candidate ELSE 0 END)::numeric(20,2),
         x.status::varchar, x.terms_id, coalesce(x.remunerated, false), coalesce(x.annual_rate, 0)::numeric, x.day_count::varchar,
         x.balance_basis::varchar, coalesce(x.min_balance, 0)::numeric(20,2),
         round((CASE WHEN x.candidate > 0 AND x.candidate >= coalesce(x.min_balance, 0) THEN x.candidate ELSE 0 END)
               * coalesce(x.annual_rate, 0) / (100 * CASE x.day_count WHEN 'ACT_360' THEN 360 ELSE 365 END), 12)
    FROM eligible x ORDER BY x.day
$$;

-- Bruto de un tramo: Σ(elegible × tasa) por base, dividido una sola vez (sin redondeo diario).
CREATE OR REPLACE FUNCTION customer_account_interest_gross_173(p_tenant uuid, p_account uuid, p_from date, p_to date)
RETURNS numeric LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(round(sum(x.weighted / (100 * x.basis)), 12), 0)::numeric(30,12) FROM (
    SELECT CASE d.day_count WHEN 'ACT_360' THEN 360 ELSE 365 END AS basis, sum(d.eligible_balance * d.annual_rate) AS weighted
      FROM public.customer_account_interest_daily_173(p_tenant, p_account, p_from, p_to) d
     WHERE d.eligible_balance > 0 AND d.annual_rate > 0
     GROUP BY 1) x
$$;

-- 5. Devengo: un tramo mensual por cuenta, contiguo, recalculado por la base.
CREATE TABLE IF NOT EXISTS customer_account_interest_accruals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  product_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  kind varchar(8) NOT NULL CHECK (kind IN ('REGULAR','EARLY')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  days integer NOT NULL CHECK (days BETWEEN 1 AND 31),
  gross_interest numeric(30,12) NOT NULL CHECK (gross_interest >= 0),
  amount numeric(18,2) NOT NULL CHECK (amount >= 0),
  status varchar(10) NOT NULL CHECK (status IN ('PROCESSING','ACCRUED','CREDITED','REVERSED')),
  accounting_event_id uuid,
  journal_entry_id uuid,
  posting_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, account_id, period_start),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES account_products(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, accounting_event_id) REFERENCES accounting_events(tenant_id, id),
  CHECK (period_end >= period_start),
  CHECK (date_trunc('month', period_start) = date_trunc('month', period_end)),
  CHECK (days = period_end - period_start + 1),
  CHECK (amount = round(gross_interest, 2)),
  CHECK (amount > 0 OR (accounting_event_id IS NULL AND journal_entry_id IS NULL)),
  CHECK (status = 'PROCESSING' OR amount = 0 OR (accounting_event_id IS NOT NULL AND journal_entry_id IS NOT NULL)),
  CHECK (status <> 'PROCESSING' OR (amount > 0 AND accounting_event_id IS NULL)),
  CHECK ((status IN ('CREDITED','REVERSED')) = (posting_id IS NOT NULL))
);
COMMENT ON TABLE customer_account_interest_accruals IS
  'Devengo de intereses de ahorro (173): un tramo mensual por cuenta, contiguo e inmutable; gasto contra intereses por pagar. La base recalcula el importe.';
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_interest_accruals_event_173
  ON customer_account_interest_accruals (tenant_id, accounting_event_id) WHERE accounting_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_account_interest_accruals_posting_173
  ON customer_account_interest_accruals (tenant_id, posting_id) WHERE posting_id IS NOT NULL;

-- 6. Acreditación: un período por cuenta, contiguo, suma exacta de sus devengos.
CREATE TABLE IF NOT EXISTS customer_account_interest_postings (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  product_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  kind varchar(8) NOT NULL CHECK (kind IN ('REGULAR','EARLY')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount >= 0),
  status varchar(12) NOT NULL CHECK (status IN ('PROCESSING','CREDITED','NO_INTEREST','REVERSED')),
  operational_date date NOT NULL,
  movement_id uuid,
  accounting_event_id uuid,
  journal_entry_id uuid,
  voucher_number varchar(32),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, account_id, period_start),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES account_products(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, accounting_event_id) REFERENCES accounting_events(tenant_id, id),
  FOREIGN KEY (tenant_id, movement_id) REFERENCES customer_account_movements(tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK (period_end >= period_start),
  CHECK ((status = 'NO_INTEREST') = (amount = 0)),
  CHECK ((status IN ('CREDITED','REVERSED'))
         = (movement_id IS NOT NULL AND accounting_event_id IS NOT NULL AND journal_entry_id IS NOT NULL AND voucher_number IS NOT NULL)),
  CHECK (status IN ('CREDITED','REVERSED') OR (movement_id IS NULL AND accounting_event_id IS NULL AND journal_entry_id IS NULL
         AND voucher_number IS NULL))
);
COMMENT ON TABLE customer_account_interest_postings IS
  'Acreditación de intereses de ahorro (173): un período por cuenta, contiguo, que liquida exactamente sus devengos contra el pasivo de depósitos con un movimiento INTEREST_CREDIT y su MOV.';
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_interest_postings_movement_173
  ON customer_account_interest_postings (tenant_id, movement_id) WHERE movement_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_interest_postings_event_173
  ON customer_account_interest_postings (tenant_id, accounting_event_id) WHERE accounting_event_id IS NOT NULL;
ALTER TABLE customer_account_interest_accruals DROP CONSTRAINT IF EXISTS customer_account_interest_accruals_posting_173;
ALTER TABLE customer_account_interest_accruals ADD CONSTRAINT customer_account_interest_accruals_posting_173
  FOREIGN KEY (tenant_id, posting_id) REFERENCES customer_account_interest_postings(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;

-- 7. Reverso de una acreditación: lo pide una persona y lo decide otra.
CREATE TABLE IF NOT EXISTS customer_account_interest_reversals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  posting_id uuid NOT NULL,
  account_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) >= 3),
  status varchar(16) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','PROCESSING','EXECUTED','REJECTED','CANCELLED','REVIEW_REQUIRED')),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by uuid,
  decided_at timestamptz,
  decision_reason varchar(1000),
  operational_date date,
  movement_id uuid,
  accounting_event_id uuid,
  journal_entry_id uuid,
  voucher_number varchar(32),
  closed_by uuid,
  closed_at timestamptz,
  close_reason varchar(1000),
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, posting_id) REFERENCES customer_account_interest_postings(tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, closed_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, accounting_event_id) REFERENCES accounting_events(tenant_id, id),
  FOREIGN KEY (tenant_id, movement_id) REFERENCES customer_account_movements(tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (status IN ('PENDING','CANCELLED') OR decided_by IS NOT NULL),
  CHECK (status <> 'REJECTED' OR length(btrim(coalesce(decision_reason, ''))) >= 3),
  CHECK ((status = 'CANCELLED') = (closed_by IS NOT NULL AND closed_at IS NOT NULL)),
  CHECK (status <> 'CANCELLED' OR length(btrim(coalesce(close_reason, ''))) >= 3),
  CHECK ((status = 'EXECUTED') = (movement_id IS NOT NULL AND accounting_event_id IS NOT NULL AND journal_entry_id IS NOT NULL
         AND voucher_number IS NOT NULL AND operational_date IS NOT NULL))
);
COMMENT ON TABLE customer_account_interest_reversals IS
  'Reverso de una acreditación de intereses (173): asientos inversos canónicos y compensación del movimiento, con aprobación de otra persona. Sin fondos, incidencia REVIEW_REQUIRED sin dinero.';
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_interest_reversals_live_173
  ON customer_account_interest_reversals (tenant_id, posting_id)
  WHERE status IN ('PENDING','PROCESSING','EXECUTED','REVIEW_REQUIRED');

-- 8. Comprobantes MOV de acreditación y de reverso (serie común).
CREATE TABLE IF NOT EXISTS customer_account_interest_vouchers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  posting_id uuid NOT NULL,
  reversal_id uuid,
  document_type varchar(32) NOT NULL CHECK (document_type IN ('ACCOUNT_INTEREST_CREDIT','ACCOUNT_INTEREST_REVERSAL')),
  voucher_number varchar(32) NOT NULL CHECK (length(btrim(voucher_number)) > 0),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256 char(64) NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  issued_by uuid NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, voucher_number),
  UNIQUE (tenant_id, posting_id, document_type),
  FOREIGN KEY (tenant_id, posting_id) REFERENCES customer_account_interest_postings(tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_id) REFERENCES customer_account_interest_reversals(tenant_id, id),
  FOREIGN KEY (tenant_id, issued_by) REFERENCES memberships(tenant_id, user_id),
  CHECK ((document_type = 'ACCOUNT_INTEREST_REVERSAL') = (reversal_id IS NOT NULL))
);

-- 9. Registro de cada pasada del worker por empresa.
CREATE TABLE IF NOT EXISTS customer_account_interest_runs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  worker varchar(80) NOT NULL,
  local_date date NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING','COMPLETED','FAILED')),
  started_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at timestamptz,
  accounts integer NOT NULL DEFAULT 0 CHECK (accounts >= 0),
  accruals integer NOT NULL DEFAULT 0 CHECK (accruals >= 0),
  postings integer NOT NULL DEFAULT 0 CHECK (postings >= 0),
  credited_amount numeric(20,2) NOT NULL DEFAULT 0 CHECK (credited_amount >= 0),
  blocked integer NOT NULL DEFAULT 0 CHECK (blocked >= 0),
  details jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(details) = 'array' AND jsonb_array_length(details) <= 200),
  error_code varchar(80),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CHECK ((status = 'RUNNING') = (finished_at IS NULL))
);
CREATE INDEX IF NOT EXISTS customer_account_interest_runs_recent_173 ON customer_account_interest_runs (tenant_id, started_at DESC);

-- 10. Guardas.
CREATE OR REPLACE FUNCTION customer_account_interest_immutable_173() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'ACCOUNT_INTEREST_IMMUTABLE';
END $$;

-- Cursor de devengo de una cuenta: el día siguiente al último tramo, o su primer día elegible.
CREATE OR REPLACE FUNCTION customer_account_interest_accrual_cursor_173(p_tenant uuid, p_account uuid) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce((SELECT max(x.period_end) + 1 FROM public.customer_account_interest_accruals x
                    WHERE x.tenant_id = p_tenant AND x.account_id = p_account),
                  public.customer_account_interest_start_173(p_tenant, p_account))
$$;

CREATE OR REPLACE FUNCTION customer_account_interest_accrual_guard_173() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a record; expected date; today date; gross numeric; ev record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_IMMUTABLE'; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT c.status, c.branch_id, c.currency, c.product_id INTO a FROM public.customer_accounts c
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.account_id FOR UPDATE;
    IF a.status IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
    IF NEW.branch_id <> a.branch_id OR NEW.currency <> a.currency OR NEW.product_id <> a.product_id THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_ACCOUNT_MISMATCH';
    END IF;
    IF (NEW.kind = 'REGULAR') <> (NEW.created_by = public.account_interest_executor_173()) THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_EXECUTOR_INVALID';
    END IF;
    IF NEW.status <> (CASE WHEN NEW.amount > 0 THEN 'PROCESSING' ELSE 'ACCRUED' END) OR NEW.version <> 1
       OR NEW.posting_id IS NOT NULL OR NEW.accounting_event_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_TRANSITION_INVALID';
    END IF;
    expected := public.customer_account_interest_accrual_cursor_173(NEW.tenant_id, NEW.account_id);
    IF expected IS NULL THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_NOT_REMUNERATED'; END IF;
    IF NEW.period_start <> expected THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_PERIOD_NOT_CONTIGUOUS'; END IF;
    today := public.account_interest_today_173(NEW.tenant_id);
    IF NEW.period_end > today - 1 THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_PERIOD_NOT_ENDED'; END IF;
    IF NEW.kind = 'REGULAR' AND NEW.period_end <> (date_trunc('month', NEW.period_start) + interval '1 month' - interval '1 day')::date THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_PERIOD_INVALID';
    END IF;
    IF NEW.kind = 'EARLY' AND NEW.period_end <> least(today - 1,
         (date_trunc('month', NEW.period_start) + interval '1 month' - interval '1 day')::date) THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_PERIOD_INVALID';
    END IF;
    gross := public.customer_account_interest_gross_173(NEW.tenant_id, NEW.account_id, NEW.period_start, NEW.period_end);
    IF gross IS DISTINCT FROM NEW.gross_interest THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_AMOUNT_MISMATCH'; END IF;
    NEW.created_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.account_id, NEW.product_id, NEW.branch_id, NEW.currency, NEW.kind, NEW.period_start,
      NEW.period_end, NEW.days, NEW.gross_interest, NEW.amount, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.account_id, OLD.product_id, OLD.branch_id, OLD.currency, OLD.kind,
      OLD.period_start, OLD.period_end, OLD.days, OLD.gross_interest, OLD.amount, OLD.created_by, OLD.created_at)
     OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_IMMUTABLE';
  END IF;
  IF OLD.status = 'PROCESSING' AND NEW.status = 'ACCRUED' THEN
    IF NEW.posting_id IS NOT NULL OR NEW.accounting_event_id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_TRANSITION_INVALID'; END IF;
    SELECT e.* INTO ev FROM public.accounting_events e WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.accounting_event_id;
    IF ev.operation_type IS DISTINCT FROM 'ACCOUNT_INTEREST_ACCRUAL' OR ev.source_id IS DISTINCT FROM NEW.id
       OR ev.amount IS DISTINCT FROM NEW.amount OR ev.currency IS DISTINCT FROM NEW.currency OR ev.status <> 'POSTED'
       OR ev.journal_entry_id IS DISTINCT FROM NEW.journal_entry_id OR ev.business_date <> NEW.period_end
       OR ev.reversal_of_event_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_ACCOUNTING_MISMATCH';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.accounting_event_id, NEW.journal_entry_id) IS DISTINCT FROM (OLD.accounting_event_id, OLD.journal_entry_id) THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_IMMUTABLE';
  END IF;
  IF OLD.status = 'ACCRUED' AND NEW.status = 'CREDITED' AND OLD.posting_id IS NULL AND NEW.posting_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_interest_postings p WHERE p.tenant_id = NEW.tenant_id
                    AND p.id = NEW.posting_id AND p.account_id = NEW.account_id AND p.status IN ('PROCESSING','NO_INTEREST')
                    AND NEW.period_start >= p.period_start AND NEW.period_end <= p.period_end) THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_TRANSITION_INVALID';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'CREDITED' AND NEW.status = 'REVERSED' AND NEW.posting_id = OLD.posting_id THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_interest_reversals r WHERE r.tenant_id = NEW.tenant_id
                    AND r.posting_id = NEW.posting_id AND r.status = 'PROCESSING') THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_TRANSITION_INVALID';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ACCOUNT_INTEREST_TRANSITION_INVALID';
END $$;
DROP TRIGGER IF EXISTS customer_account_interest_accrual_guard_173 ON customer_account_interest_accruals;
CREATE TRIGGER customer_account_interest_accrual_guard_173 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_interest_accruals
  FOR EACH ROW EXECUTE FUNCTION customer_account_interest_accrual_guard_173();

CREATE OR REPLACE FUNCTION customer_account_interest_posting_guard_173() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a record; expected date; today date; covered record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_IMMUTABLE'; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT c.status, c.branch_id, c.currency, c.product_id INTO a FROM public.customer_accounts c
     WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.account_id FOR UPDATE;
    IF a.status IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
    IF NEW.branch_id <> a.branch_id OR NEW.currency <> a.currency OR NEW.product_id <> a.product_id THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_ACCOUNT_MISMATCH';
    END IF;
    IF (NEW.kind = 'REGULAR') <> (NEW.created_by = public.account_interest_executor_173()) THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_EXECUTOR_INVALID';
    END IF;
    IF NEW.status <> (CASE WHEN NEW.amount > 0 THEN 'PROCESSING' ELSE 'NO_INTEREST' END) OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_TRANSITION_INVALID';
    END IF;
    today := public.account_interest_today_173(NEW.tenant_id);
    IF NEW.operational_date <> today THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_DATE_INVALID'; END IF;
    expected := coalesce((SELECT max(p.period_end) + 1 FROM public.customer_account_interest_postings p
                           WHERE p.tenant_id = NEW.tenant_id AND p.account_id = NEW.account_id),
                         (SELECT min(x.period_start) FROM public.customer_account_interest_accruals x
                           WHERE x.tenant_id = NEW.tenant_id AND x.account_id = NEW.account_id));
    IF expected IS NULL OR NEW.period_start <> expected THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_PERIOD_NOT_CONTIGUOUS'; END IF;
    IF NEW.period_end > today - 1 THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_PERIOD_NOT_ENDED'; END IF;
    IF NEW.kind = 'REGULAR'
       AND NEW.period_end <> public.customer_account_interest_period_end_173(NEW.tenant_id, NEW.product_id, NEW.period_start) THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_PERIOD_INVALID';
    END IF;
    IF NEW.kind = 'EARLY' AND NEW.period_end <> today - 1 THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_PERIOD_INVALID'; END IF;
    -- Exactamente los devengos del período, contiguos y todavía sin acreditar.
    SELECT min(x.period_start) AS first_day, max(x.period_end) AS last_day, coalesce(sum(x.days), 0) AS days,
           coalesce(sum(x.amount), 0) AS amount, coalesce(bool_and(x.status = 'ACCRUED'), false) AS open
      INTO covered FROM public.customer_account_interest_accruals x
     WHERE x.tenant_id = NEW.tenant_id AND x.account_id = NEW.account_id
       AND x.period_start <= NEW.period_end AND x.period_end >= NEW.period_start;
    IF covered.first_day IS DISTINCT FROM NEW.period_start OR covered.last_day IS DISTINCT FROM NEW.period_end
       OR covered.days <> (NEW.period_end - NEW.period_start + 1) OR NOT covered.open THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_ACCRUALS_INCOMPLETE';
    END IF;
    IF covered.amount <> NEW.amount THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_AMOUNT_MISMATCH'; END IF;
    NEW.created_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.account_id, NEW.product_id, NEW.branch_id, NEW.currency, NEW.kind, NEW.period_start,
      NEW.period_end, NEW.amount, NEW.operational_date, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.account_id, OLD.product_id, OLD.branch_id, OLD.currency, OLD.kind,
      OLD.period_start, OLD.period_end, OLD.amount, OLD.operational_date, OLD.created_by, OLD.created_at)
     OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_IMMUTABLE';
  END IF;
  IF OLD.status = 'PROCESSING' AND NEW.status = 'CREDITED' THEN RETURN NEW; END IF;
  IF OLD.status = 'CREDITED' AND NEW.status = 'REVERSED'
     AND (NEW.movement_id, NEW.accounting_event_id, NEW.journal_entry_id, NEW.voucher_number)
         IS NOT DISTINCT FROM (OLD.movement_id, OLD.accounting_event_id, OLD.journal_entry_id, OLD.voucher_number) THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_interest_reversals r WHERE r.tenant_id = NEW.tenant_id
                    AND r.posting_id = NEW.id AND r.status = 'PROCESSING') THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_TRANSITION_INVALID';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ACCOUNT_INTEREST_TRANSITION_INVALID';
END $$;
DROP TRIGGER IF EXISTS customer_account_interest_posting_guard_173 ON customer_account_interest_postings;
CREATE TRIGGER customer_account_interest_posting_guard_173 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_interest_postings
  FOR EACH ROW EXECUTE FUNCTION customer_account_interest_posting_guard_173();

CREATE OR REPLACE FUNCTION customer_account_interest_reversal_guard_173() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE p record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_IMMUTABLE'; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT x.* INTO p FROM public.customer_account_interest_postings x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.posting_id;
    IF p.id IS NULL OR p.status <> 'CREDITED' OR p.account_id <> NEW.account_id OR p.amount <> NEW.amount
       OR p.currency <> NEW.currency OR p.branch_id <> NEW.branch_id THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_REVERSAL_INVALID';
    END IF;
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_TRANSITION_INVALID';
    END IF;
    PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.requested_by, false);
    NEW.requested_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.posting_id, NEW.account_id, NEW.branch_id, NEW.currency, NEW.amount, NEW.reason,
      NEW.requested_by, NEW.requested_at, NEW.idempotency_key, NEW.request_fingerprint)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.posting_id, OLD.account_id, OLD.branch_id, OLD.currency, OLD.amount, OLD.reason,
      OLD.requested_by, OLD.requested_at, OLD.idempotency_key, OLD.request_fingerprint)
     OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_IMMUTABLE';
  END IF;
  IF OLD.status = 'PENDING' AND NEW.status IN ('PROCESSING','REJECTED','REVIEW_REQUIRED') THEN
    PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.decided_by, false);
    NEW.decided_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF OLD.status = 'PROCESSING' AND NEW.status = 'EXECUTED' AND NEW.decided_by = OLD.decided_by THEN RETURN NEW; END IF;
  IF OLD.status IN ('PENDING','REVIEW_REQUIRED') AND NEW.status = 'CANCELLED' THEN
    NEW.closed_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ACCOUNT_INTEREST_TRANSITION_INVALID';
END $$;
DROP TRIGGER IF EXISTS customer_account_interest_reversal_guard_173 ON customer_account_interest_reversals;
CREATE TRIGGER customer_account_interest_reversal_guard_173 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_interest_reversals
  FOR EACH ROW EXECUTE FUNCTION customer_account_interest_reversal_guard_173();

CREATE OR REPLACE FUNCTION customer_account_interest_voucher_guard_173() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE src record;
BEGIN
  IF NEW.document_type = 'ACCOUNT_INTEREST_CREDIT' THEN
    SELECT p.status, p.created_by AS actor, p.amount, p.currency INTO src FROM public.customer_account_interest_postings p
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.posting_id;
    IF src.status IS DISTINCT FROM 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_VOUCHER_INVALID'; END IF;
  ELSE
    SELECT r.status, r.decided_by AS actor, r.amount, r.currency INTO src FROM public.customer_account_interest_reversals r
     WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.reversal_id AND r.posting_id = NEW.posting_id;
    IF src.status IS DISTINCT FROM 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_VOUCHER_INVALID'; END IF;
  END IF;
  IF NEW.issued_by IS DISTINCT FROM src.actor
     OR NEW.snapshot->>'voucherNumber' IS DISTINCT FROM NEW.voucher_number
     OR NEW.snapshot->>'currency' IS DISTINCT FROM src.currency
     OR NEW.snapshot->>'amount' IS DISTINCT FROM src.amount::text THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_VOUCHER_INVALID';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commercial_numbering_issues i
                  WHERE i.tenant_id = NEW.tenant_id AND i.module = 'ACCOUNT_VOUCHER' AND i.number = NEW.voucher_number) THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_VOUCHER_INVALID';
  END IF;
  NEW.snapshot_sha256 := encode(sha256(convert_to(NEW.snapshot::text, 'UTF8')), 'hex');
  NEW.issued_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_interest_voucher_guard_173 ON customer_account_interest_vouchers;
CREATE TRIGGER customer_account_interest_voucher_guard_173 BEFORE INSERT ON customer_account_interest_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_interest_voucher_guard_173();
DROP TRIGGER IF EXISTS customer_account_interest_vouchers_immutable_173 ON customer_account_interest_vouchers;
CREATE TRIGGER customer_account_interest_vouchers_immutable_173 BEFORE UPDATE OR DELETE ON customer_account_interest_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_interest_immutable_173();

CREATE OR REPLACE FUNCTION customer_account_interest_run_guard_173() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_IMMUTABLE'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'RUNNING' THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_TRANSITION_INVALID'; END IF;
    NEW.started_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'RUNNING' OR NEW.status NOT IN ('COMPLETED','FAILED')
     OR (NEW.id, NEW.tenant_id, NEW.worker, NEW.local_date, NEW.started_at)
        IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.worker, OLD.local_date, OLD.started_at) THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_IMMUTABLE';
  END IF;
  NEW.finished_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_interest_run_guard_173 ON customer_account_interest_runs;
CREATE TRIGGER customer_account_interest_run_guard_173 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_interest_runs
  FOR EACH ROW EXECUTE FUNCTION customer_account_interest_run_guard_173();

DROP TRIGGER IF EXISTS customer_account_interest_accruals_no_truncate_173 ON customer_account_interest_accruals;
CREATE TRIGGER customer_account_interest_accruals_no_truncate_173 BEFORE TRUNCATE ON customer_account_interest_accruals
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_interest_immutable_173();
DROP TRIGGER IF EXISTS customer_account_interest_postings_no_truncate_173 ON customer_account_interest_postings;
CREATE TRIGGER customer_account_interest_postings_no_truncate_173 BEFORE TRUNCATE ON customer_account_interest_postings
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_interest_immutable_173();
DROP TRIGGER IF EXISTS customer_account_interest_reversals_no_truncate_173 ON customer_account_interest_reversals;
CREATE TRIGGER customer_account_interest_reversals_no_truncate_173 BEFORE TRUNCATE ON customer_account_interest_reversals
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_interest_immutable_173();
DROP TRIGGER IF EXISTS customer_account_interest_vouchers_no_truncate_173 ON customer_account_interest_vouchers;
CREATE TRIGGER customer_account_interest_vouchers_no_truncate_173 BEFORE TRUNCATE ON customer_account_interest_vouchers
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_interest_immutable_173();
DROP TRIGGER IF EXISTS customer_account_interest_runs_no_truncate_173 ON customer_account_interest_runs;
CREATE TRIGGER customer_account_interest_runs_no_truncate_173 BEFORE TRUNCATE ON customer_account_interest_runs
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_interest_immutable_173();

-- 11. Subledger: un movimiento de intereses nace solo de su acreditación (o de su reverso
--     aprobado), del mismo importe, cuenta y actor.
CREATE OR REPLACE FUNCTION customer_account_movement_interest_173() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE p record; r record;
BEGIN
  IF NEW.reversal_of IS NULL THEN
    SELECT x.* INTO p FROM public.customer_account_interest_postings x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.source_id;
    IF NEW.source_type <> 'customer_account_interest_posting' OR NEW.source_module <> 'accounts' OR p.id IS NULL
       OR p.status <> 'PROCESSING' OR p.account_id <> NEW.account_id OR p.amount <> NEW.amount OR p.currency <> NEW.currency
       OR p.created_by <> NEW.created_by OR p.operational_date <> NEW.operational_date OR NEW.direction <> 'CREDIT' THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_MOVEMENT_INVALID';
    END IF;
  ELSE
    SELECT x.* INTO r FROM public.customer_account_interest_reversals x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.source_id;
    SELECT x.* INTO p FROM public.customer_account_interest_postings x WHERE x.tenant_id = r.tenant_id AND x.id = r.posting_id;
    IF NEW.source_type <> 'customer_account_interest_reversal' OR NEW.source_module <> 'accounts' OR r.id IS NULL
       OR r.status <> 'PROCESSING' OR p.movement_id IS DISTINCT FROM NEW.reversal_of OR r.amount <> NEW.amount
       OR r.decided_by <> NEW.created_by OR NEW.direction <> 'DEBIT' THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_MOVEMENT_INVALID';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_movement_interest_173 ON customer_account_movements;
CREATE TRIGGER customer_account_movement_interest_173 BEFORE INSERT ON customer_account_movements
  FOR EACH ROW WHEN (NEW.movement_type = 'INTEREST_CREDIT') EXECUTE FUNCTION customer_account_movement_interest_173();

-- 12. Al COMMIT ninguna pieza existe sola: devengo con su asiento exacto (gasto/por pagar),
--     acreditación con su asiento exacto (por pagar/pasivo), su movimiento, su comprobante y
--     sus devengos; reverso con los asientos inversos, la compensación y su comprobante.
CREATE OR REPLACE FUNCTION customer_account_interest_entry_exact_173(p_tenant uuid, p_entry uuid, p_amount numeric,
  p_currency text, p_debit_role text, p_credit_role text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT count(*) = 2
     AND count(*) FILTER (WHERE x.direction = 'DEBIT' AND x.amount = p_amount AND x.debit_role) = 1
     AND count(*) FILTER (WHERE x.direction = 'CREDIT' AND x.amount = p_amount AND x.credit_role) = 1
    FROM (SELECT l.direction, l.amount,
                 EXISTS (SELECT 1 FROM public.accounting_account_roles r WHERE r.tenant_id = l.tenant_id
                          AND r.account_id = l.account_id AND r.role_code = p_debit_role AND r.currency = p_currency) AS debit_role,
                 EXISTS (SELECT 1 FROM public.accounting_account_roles r WHERE r.tenant_id = l.tenant_id
                          AND r.account_id = l.account_id AND r.role_code = p_credit_role AND r.currency = p_currency) AS credit_role
            FROM public.accounting_journal_lines l WHERE l.tenant_id = p_tenant AND l.entry_id = p_entry) x
$$;

CREATE OR REPLACE FUNCTION customer_account_interest_complete_173() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE x record; p record; ev record; inv record; mv record; total numeric; n integer; r record;
BEGIN
  IF TG_TABLE_NAME = 'customer_account_interest_accruals' THEN
    SELECT * INTO x FROM public.customer_account_interest_accruals WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
    IF x.status = 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_INCOMPLETE'; END IF;
    IF x.amount > 0 THEN
      SELECT e.* INTO ev FROM public.accounting_events e WHERE e.tenant_id = x.tenant_id AND e.id = x.accounting_event_id;
      IF ev.id IS NULL OR ev.operation_type <> 'ACCOUNT_INTEREST_ACCRUAL' OR ev.source_id <> x.id OR ev.amount <> x.amount
         OR ev.status <> (CASE WHEN x.status = 'REVERSED' THEN 'REVERSED' ELSE 'POSTED' END)
         OR ev.journal_entry_id IS DISTINCT FROM x.journal_entry_id OR ev.branch_id <> x.branch_id
         OR NOT public.customer_account_interest_entry_exact_173(x.tenant_id, x.journal_entry_id, x.amount, x.currency,
              'CUSTOMER_SAVINGS_INTEREST_EXPENSE', 'CUSTOMER_SAVINGS_INTEREST_PAYABLE') THEN
        RAISE EXCEPTION 'ACCOUNT_INTEREST_ACCOUNTING_MISMATCH';
      END IF;
    END IF;
    RETURN NULL;
  ELSIF TG_TABLE_NAME = 'customer_account_interest_postings' THEN
    SELECT * INTO p FROM public.customer_account_interest_postings WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
    IF p.status = 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_INCOMPLETE'; END IF;
    SELECT coalesce(sum(a.amount), 0), count(*) INTO total, n
      FROM public.customer_account_interest_accruals a WHERE a.tenant_id = p.tenant_id AND a.posting_id = p.id
       AND a.status = (CASE WHEN p.status = 'REVERSED' THEN 'REVERSED' ELSE 'CREDITED' END);
    IF n = 0 OR total <> p.amount OR EXISTS (SELECT 1 FROM public.customer_account_interest_accruals a
         WHERE a.tenant_id = p.tenant_id AND a.account_id = p.account_id AND a.period_start <= p.period_end
           AND a.period_end >= p.period_start AND a.posting_id IS DISTINCT FROM p.id) THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_ACCRUALS_INCOMPLETE';
    END IF;
    IF p.status IN ('CREDITED','REVERSED') THEN
      SELECT e.* INTO ev FROM public.accounting_events e WHERE e.tenant_id = p.tenant_id AND e.id = p.accounting_event_id;
      SELECT m.* INTO mv FROM public.customer_account_movements m WHERE m.tenant_id = p.tenant_id AND m.id = p.movement_id;
      IF ev.id IS NULL OR ev.operation_type <> 'ACCOUNT_INTEREST_CREDIT' OR ev.source_id <> p.id OR ev.amount <> p.amount
         OR ev.status <> (CASE WHEN p.status = 'REVERSED' THEN 'REVERSED' ELSE 'POSTED' END)
         OR ev.journal_entry_id IS DISTINCT FROM p.journal_entry_id OR ev.business_date <> p.operational_date
         OR NOT public.customer_account_interest_entry_exact_173(p.tenant_id, p.journal_entry_id, p.amount, p.currency,
              'CUSTOMER_SAVINGS_INTEREST_PAYABLE', 'CUSTOMER_DEPOSITS_LIABILITY')
         OR mv.id IS NULL OR mv.movement_type <> 'INTEREST_CREDIT' OR mv.direction <> 'CREDIT' OR mv.amount <> p.amount
         OR mv.account_id <> p.account_id OR mv.accounting_event_id <> ev.id OR mv.reversal_of IS NOT NULL
         OR mv.source_id <> p.id
         OR NOT EXISTS (SELECT 1 FROM public.customer_account_interest_vouchers v WHERE v.tenant_id = p.tenant_id
                         AND v.posting_id = p.id AND v.document_type = 'ACCOUNT_INTEREST_CREDIT' AND v.voucher_number = p.voucher_number) THEN
        RAISE EXCEPTION 'ACCOUNT_INTEREST_INCOMPLETE';
      END IF;
    END IF;
    RETURN NULL;
  ELSIF TG_TABLE_NAME = 'customer_account_interest_reversals' THEN
    SELECT * INTO r FROM public.customer_account_interest_reversals WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
    IF r.status = 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_INCOMPLETE'; END IF;
    IF r.status = 'EXECUTED' THEN
      SELECT x2.* INTO p FROM public.customer_account_interest_postings x2 WHERE x2.tenant_id = r.tenant_id AND x2.id = r.posting_id;
      SELECT e.* INTO inv FROM public.accounting_events e WHERE e.tenant_id = r.tenant_id AND e.id = r.accounting_event_id;
      SELECT m.* INTO mv FROM public.customer_account_movements m WHERE m.tenant_id = r.tenant_id AND m.id = r.movement_id;
      IF p.status <> 'REVERSED' OR inv.id IS NULL OR inv.reversal_of_event_id IS DISTINCT FROM p.accounting_event_id
         OR inv.status <> 'POSTED' OR inv.journal_entry_id IS DISTINCT FROM r.journal_entry_id
         OR mv.id IS NULL OR mv.reversal_of IS DISTINCT FROM p.movement_id OR mv.accounting_event_id <> inv.id
         OR mv.amount <> r.amount OR mv.direction <> 'DEBIT'
         OR EXISTS (SELECT 1 FROM public.customer_account_interest_accruals a WHERE a.tenant_id = r.tenant_id
                     AND a.posting_id = p.id AND a.status <> 'REVERSED')
         OR NOT EXISTS (SELECT 1 FROM public.customer_account_interest_vouchers v WHERE v.tenant_id = r.tenant_id
                         AND v.reversal_id = r.id AND v.document_type = 'ACCOUNT_INTEREST_REVERSAL' AND v.voucher_number = r.voucher_number) THEN
        RAISE EXCEPTION 'ACCOUNT_INTEREST_INCOMPLETE';
      END IF;
    END IF;
    RETURN NULL;
  ELSIF TG_TABLE_NAME = 'customer_account_movements' THEN
    IF NEW.reversal_of IS NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.customer_account_interest_postings x2 WHERE x2.tenant_id = NEW.tenant_id
                      AND x2.movement_id = NEW.id AND x2.status IN ('CREDITED','REVERSED')) THEN
        RAISE EXCEPTION 'ACCOUNT_INTEREST_INCOMPLETE';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_interest_reversals x2 WHERE x2.tenant_id = NEW.tenant_id
                       AND x2.movement_id = NEW.id AND x2.status = 'EXECUTED') THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_INCOMPLETE';
    END IF;
    RETURN NULL;
  END IF;
  -- accounting_events: un hecho de intereses solo existe con su devengo o acreditación.
  IF NEW.operation_type = 'ACCOUNT_INTEREST_ACCRUAL' THEN
    IF NEW.reversal_of_event_id IS NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.customer_account_interest_accruals a WHERE a.tenant_id = NEW.tenant_id
                      AND a.accounting_event_id = NEW.id) THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_INCOMPLETE'; END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_interest_accruals a WHERE a.tenant_id = NEW.tenant_id
                       AND a.accounting_event_id = NEW.reversal_of_event_id AND a.status = 'REVERSED') THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_INCOMPLETE';
    END IF;
  ELSIF NEW.reversal_of_event_id IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_interest_postings x2 WHERE x2.tenant_id = NEW.tenant_id
                    AND x2.accounting_event_id = NEW.id AND x2.status IN ('CREDITED','REVERSED')) THEN
      RAISE EXCEPTION 'ACCOUNT_INTEREST_INCOMPLETE';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_interest_reversals x2 WHERE x2.tenant_id = NEW.tenant_id
                     AND x2.accounting_event_id = NEW.id AND x2.status = 'EXECUTED') THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_INCOMPLETE';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_interest_accrual_complete_173 ON customer_account_interest_accruals;
CREATE CONSTRAINT TRIGGER customer_account_interest_accrual_complete_173 AFTER INSERT OR UPDATE ON customer_account_interest_accruals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_interest_complete_173();
DROP TRIGGER IF EXISTS customer_account_interest_posting_complete_173 ON customer_account_interest_postings;
CREATE CONSTRAINT TRIGGER customer_account_interest_posting_complete_173 AFTER INSERT OR UPDATE ON customer_account_interest_postings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_interest_complete_173();
DROP TRIGGER IF EXISTS customer_account_interest_reversal_complete_173 ON customer_account_interest_reversals;
CREATE CONSTRAINT TRIGGER customer_account_interest_reversal_complete_173 AFTER INSERT OR UPDATE ON customer_account_interest_reversals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_interest_complete_173();
DROP TRIGGER IF EXISTS customer_account_interest_movement_complete_173 ON customer_account_movements;
CREATE CONSTRAINT TRIGGER customer_account_interest_movement_complete_173 AFTER INSERT ON customer_account_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type = 'INTEREST_CREDIT')
  EXECUTE FUNCTION customer_account_interest_complete_173();
DROP TRIGGER IF EXISTS customer_account_interest_event_complete_173 ON accounting_events;
CREATE CONSTRAINT TRIGGER customer_account_interest_event_complete_173 AFTER INSERT ON accounting_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.operation_type IN ('ACCOUNT_INTEREST_ACCRUAL','ACCOUNT_INTEREST_CREDIT'))
  EXECUTE FUNCTION customer_account_interest_complete_173();

-- 13. Una cuenta no se cierra con interés pendiente: devengado sin acreditar, una acreditación
--     en curso o interés calculado sin devengar hasta ayer. Se liquida antes de cerrar.
CREATE OR REPLACE FUNCTION customer_account_interest_close_guard_173() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE cursor_day date; today date;
BEGIN
  IF EXISTS (SELECT 1 FROM public.customer_account_interest_accruals a WHERE a.tenant_id = NEW.tenant_id
              AND a.account_id = NEW.id AND a.status IN ('PROCESSING','ACCRUED') AND a.amount > 0)
     OR EXISTS (SELECT 1 FROM public.customer_account_interest_postings p WHERE p.tenant_id = NEW.tenant_id
              AND p.account_id = NEW.id AND p.status = 'PROCESSING') THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_PENDING';
  END IF;
  cursor_day := public.customer_account_interest_accrual_cursor_173(NEW.tenant_id, NEW.id);
  today := public.account_interest_today_173(NEW.tenant_id);
  IF cursor_day IS NOT NULL AND cursor_day <= today - 1
     AND public.customer_account_interest_gross_173(NEW.tenant_id, NEW.id, cursor_day, today - 1) > 0 THEN
    RAISE EXCEPTION 'ACCOUNT_INTEREST_PENDING';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_interest_close_guard_173 ON customer_accounts;
CREATE TRIGGER customer_account_interest_close_guard_173 BEFORE UPDATE ON customer_accounts
  FOR EACH ROW WHEN (NEW.status = 'CLOSED' AND OLD.status IS DISTINCT FROM 'CLOSED')
  EXECUTE FUNCTION customer_account_interest_close_guard_173();

-- 14. Componentes protegidos extendidos. Cada función conserva su texto vigente con un único
--     cambio señalado «173».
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
                    OR (origen = 'customer_account_interest_posting' AND operacion = 'ACCOUNT_INTEREST_CREDIT'), false) THEN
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
   AND m.accounting_event_id=e.id AND m.account_id=r.account_id AND m.reversal_of=p.movement_id))))))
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
     OR EXISTS (SELECT 1 FROM public.customer_account_interest_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number) THEN
    RAISE EXCEPTION 'ACCOUNT_VOUCHER_DUPLICATE';
  END IF;
  RETURN NEW;
END $$;
-- Nombre propio: el contrato de 170 cuenta exactamente sus cinco tablas; la función es la misma.
DROP TRIGGER IF EXISTS zz_account_voucher_number_unique_173 ON customer_account_interest_vouchers;
CREATE TRIGGER zz_account_voucher_number_unique_173 BEFORE INSERT ON customer_account_interest_vouchers
  FOR EACH ROW EXECUTE FUNCTION account_voucher_number_unique_169();

-- 15. Aislamiento por empresa y, para lo que es de una cuenta, por su sucursal.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['account_product_interest_terms','customer_account_interest_accruals',
                           'customer_account_interest_postings','customer_account_interest_reversals',
                           'customer_account_interest_vouchers','customer_account_interest_runs'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['customer_account_interest_accruals','customer_account_interest_postings',
                           'customer_account_interest_reversals'] LOOP
    EXECUTE format($d$DROP POLICY IF EXISTS branch_scope_restriction_173 ON public.%I$d$, t);
    EXECUTE format($p$CREATE POLICY branch_scope_restriction_173 ON public.%I AS RESTRICTIVE
      USING ((SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
          OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
          OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[]))
      WITH CHECK ((SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
          OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
          OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[]))$p$, t);
  END LOOP;
END $$;

-- 16. El tipo reservado desde 162 queda habilitado: solo una acreditación lo usa.
UPDATE account_movement_types SET status = 'ENABLED' WHERE code = 'INTEREST_CREDIT' AND status = 'RESERVED';

-- 17. Contrato de esquema 173: las comprobaciones de 170–172 (con INTEREST_CREDIT habilitado) más
--     las de intereses.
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

INSERT INTO schema_migrations(version, name) VALUES (173, 'customer_accounts_savings_interest') ON CONFLICT (version) DO NOTHING;
