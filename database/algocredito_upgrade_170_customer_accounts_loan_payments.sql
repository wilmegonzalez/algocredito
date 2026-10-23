-- Cuentas de Clientes, fase 2F (170): pagos de préstamos desde cuentas.
--
-- Autorización del propietario (2026-10-21): «AUTORIZO IMPLEMENTAR LA FASE 2F:
-- PAGOS DE PRÉSTAMOS DESDE CUENTAS DE CLIENTES» y «AUTORIZO modificar
-- exclusivamente los componentes protegidos imprescindibles para integrar pagos
-- y abonos a capital desde cuentas».
--
-- Un pago desde cuenta es el cobro canónico de préstamos (mismo motor: reparto,
-- recibo REC, snapshot, sincronización contable y auditoría) con una fuente de
-- fondos distinta: el método CUSTOMER_ACCOUNT. En la misma transacción:
--   * el hecho contable del cobro (origen `payment`, operación
--     LOAN_PAYMENT_ACCOUNT) con su reparto canónico a cartera e ingresos y el
--     rol de control CUSTOMER_DEPOSITS_LIABILITY: débito al pasivo de depósitos
--     en lugar de un medio de cobro (no entra efectivo);
--   * un débito LOAN_PAYMENT (cuotas) o LOAN_PRINCIPAL_PAYMENT (abono a
--     capital) en la cuenta del titular, respaldado por ese mismo hecho;
--   * la operación de cuenta con la autorización presencial del titular y su
--     comprobante MOV.
-- Sin Caja, CJ ni EG. La anulación canónica del cobro compensa el débito con el
-- asiento inverso del mismo hecho.
--
-- Componentes protegidos que se extienden (mismo nombre, valores previos
-- preservados): método de pago (valor nuevo), estado de enlace con Caja,
-- operación y rol de control contables, familia de tipos de movimiento, guarda
-- de líneas (124), procedencia del pasivo (165) y la guarda de números MOV
-- (169). No cambian amortización, interés, mora, reparto, recibos ni el cobro
-- en efectivo o por otros medios. Ningún préstamo referencia cuentas.

-- 1. Método de pago nuevo. El valor no se usa en esta transacción: las
--    restricciones y funciones lo comparan como texto.
ALTER TYPE payment_method ADD VALUE IF NOT EXISTS 'CUSTOMER_ACCOUNT';

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_cash_link_status_valid_048;
ALTER TABLE payments ADD CONSTRAINT payments_cash_link_status_valid_048 CHECK (
  cash_link_status IN ('SESSION_LINKED', 'DIRECT_OWNER', 'DIRECT_BYPASS', 'LEGACY_UNLINKED', 'LATE_ADJUSTMENT',
                       'ACCOUNT_DEBIT')
);
-- Un cobro desde cuenta no toca Caja: sin jornada, sin caja física, presencial.
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_account_debit_170;
ALTER TABLE payments ADD CONSTRAINT payments_account_debit_170 CHECK (
  ((method::text = 'CUSTOMER_ACCOUNT') = (cash_link_status = 'ACCOUNT_DEBIT'))
  AND (cash_link_status <> 'ACCOUNT_DEBIT'
       OR (cash_session_id IS NULL AND cash_register_id IS NULL AND payment_channel = 'IN_PERSON'))
);

-- 2. Contabilidad: una operación y un rol de control nuevos (mismos nombres, todos los valores previos).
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
  'LOAN_PAYMENT_ACCOUNT'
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
  'LOAN_PAYMENT_ACCOUNT'
));
-- El «medio de cobro» de un pago desde cuenta es el pasivo de depósitos de clientes.
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_control_role_valid_120;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_control_role_valid_120 CHECK (
  control_role IS NULL OR control_role IN (
    'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL', 'PAYMENT_CARD_CONTROL', 'CUSTOMER_DEPOSITS_LIABILITY'
  )
);
-- La operación y el rol van juntos: solo el cobro desde cuenta usa el pasivo como control.
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_account_payment_170;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_account_payment_170 CHECK (
  (operation_type = 'LOAN_PAYMENT_ACCOUNT') = (control_role IS NOT DISTINCT FROM 'CUSTOMER_DEPOSITS_LIABILITY')
  AND (operation_type <> 'LOAN_PAYMENT_ACCOUNT' OR source_type = 'payment')
);

-- 3. Tipos de movimiento: una familia nueva y dos tipos de débito, ambos con
--    hecho contable obligatorio. Nacen RESERVED y se habilitan al final (§14).
ALTER TABLE account_movement_types DROP CONSTRAINT IF EXISTS account_movement_types_family_check;
ALTER TABLE account_movement_types ADD CONSTRAINT account_movement_types_family_check CHECK (
  family IN ('CASH','TRANSFER','INTEREST','FEE','ADJUSTMENT','LOAN')
);
INSERT INTO account_movement_types(code, label, direction, family, status, requires_accounting_event) VALUES
  ('LOAN_PAYMENT', 'Pago de préstamo', 'DEBIT', 'LOAN', 'RESERVED', true),
  ('LOAN_PRINCIPAL_PAYMENT', 'Abono a capital de préstamo', 'DEBIT', 'LOAN', 'RESERVED', true)
ON CONFLICT (code) DO NOTHING;

-- 4. Política del producto. Una versión existente queda sin pagos de préstamos:
--    se habilitan publicando una versión nueva.
ALTER TABLE account_product_versions ADD COLUMN IF NOT EXISTS loan_payments_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE account_product_versions ADD COLUMN IF NOT EXISTS loan_payment_approval_threshold numeric(18,2);
ALTER TABLE account_product_versions DROP CONSTRAINT IF EXISTS account_product_loan_payment_policy_170;
ALTER TABLE account_product_versions ADD CONSTRAINT account_product_loan_payment_policy_170 CHECK (
  (loan_payment_approval_threshold IS NULL OR loan_payment_approval_threshold > 0)
  AND (loan_payments_enabled OR loan_payment_approval_threshold IS NULL));

-- Un producto puede restringir su tipo, nunca ampliarlo: sin débitos del cliente no paga préstamos.
CREATE OR REPLACE FUNCTION account_product_version_loan_payment_guard_170() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE kind record;
BEGIN
  IF NEW.loan_payments_enabled THEN
    SELECT t.* INTO kind FROM public.account_products p JOIN public.account_product_types t ON t.code = p.product_type
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.product_id;
    IF NOT kind.allows_customer_debit THEN
      RAISE EXCEPTION 'ACCOUNT_PRODUCT_EXCEEDS_TYPE' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_product_version_loan_payment_guard_170 ON account_product_versions;
CREATE TRIGGER account_product_version_loan_payment_guard_170 BEFORE INSERT ON account_product_versions
  FOR EACH ROW EXECUTE FUNCTION account_product_version_loan_payment_guard_170();

-- 5. La operación de cuenta: solicitud con reserva y aprobación independiente, o
--    ejecución directa bajo el umbral. PROCESSING solo existe dentro de la
--    transacción que ejecuta el cobro canónico. La autorización presencial del
--    titular pertenece a esta operación exacta y no se reutiliza.
CREATE TABLE IF NOT EXISTS customer_account_loan_payments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  client_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  collection_branch_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  payment_type varchar(12) NOT NULL CHECK (payment_type IN ('INSTALLMENT','PRINCIPAL')),
  principal_strategy varchar(16) CHECK (principal_strategy IN ('REDUCE_TERM','REDUCE_PAYMENT')),
  notes varchar(500),
  authorization_method varchar(24) NOT NULL CHECK (authorization_method IN ('SIGNED_FORM','IN_PERSON_CONFIRMATION')),
  authorization_reference varchar(120) NOT NULL CHECK (length(btrim(authorization_reference)) >= 3),
  authorization_notes varchar(500),
  identity_document_type varchar(20),
  identity_document_last4 varchar(4),
  requires_approval boolean NOT NULL,
  approval_threshold numeric(18,2) CHECK (approval_threshold IS NULL OR approval_threshold > 0),
  status varchar(20) NOT NULL CHECK (status IN ('PENDING','PROCESSING','APPROVED','REJECTED','CANCELLED','EXPIRED',
                                                'EXECUTED','REVERSED')),
  hold_id uuid,
  expires_at timestamptz,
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
  operational_date date,
  payment_id uuid,
  receipt_number varchar(40),
  accounting_event_id uuid,
  account_movement_id uuid,
  voucher_number varchar(32),
  reversed_by uuid REFERENCES users(id),
  reversed_at timestamptz,
  reversal_reason varchar(1000),
  reversal_event_id uuid,
  reversal_movement_id uuid,
  reversal_voucher_number varchar(32),
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, hold_id),
  UNIQUE (tenant_id, payment_id),
  UNIQUE (tenant_id, accounting_event_id),
  UNIQUE (tenant_id, account_movement_id),
  UNIQUE (tenant_id, reversal_event_id),
  UNIQUE (tenant_id, reversal_movement_id),
  -- Una autorización presencial respalda una sola operación de esa cuenta.
  UNIQUE (tenant_id, account_id, authorization_reference),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, collection_branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, hold_id) REFERENCES customer_account_holds(tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES payments(tenant_id, id),
  FOREIGN KEY (tenant_id, accounting_event_id) REFERENCES accounting_events(tenant_id, id),
  FOREIGN KEY (tenant_id, account_movement_id) REFERENCES customer_account_movements(tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_event_id) REFERENCES accounting_events(tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_movement_id) REFERENCES customer_account_movements(tenant_id, id),
  CHECK ((payment_type = 'PRINCIPAL') = (principal_strategy IS NOT NULL)),
  CHECK (identity_document_last4 IS NULL OR identity_document_last4 ~ '^[0-9A-Za-z]{1,4}$'),
  -- Con aprobación hay reserva y vencimiento; sin ella el cobro se ejecuta en su alta.
  CHECK (requires_approval = (hold_id IS NOT NULL)),
  CHECK (requires_approval = (expires_at IS NOT NULL)),
  CHECK (requires_approval OR status IN ('PROCESSING','EXECUTED','REVERSED')),
  CHECK (NOT requires_approval OR status <> 'PROCESSING'),
  -- Las piezas de la ejecución existen todas juntas y solo desde EXECUTED.
  CHECK (num_nulls(executed_by, executed_at, operational_date, payment_id, receipt_number, accounting_event_id,
           account_movement_id, voucher_number) IN (0, 8)),
  CHECK ((status IN ('EXECUTED','REVERSED')) = (payment_id IS NOT NULL)),
  CHECK (num_nulls(reversed_by, reversed_at, reversal_reason, reversal_event_id, reversal_movement_id,
           reversal_voucher_number) IN (0, 6)),
  CHECK ((status = 'REVERSED') = (reversed_by IS NOT NULL)),
  -- Segregación: quien solicita no decide (sin excepción OWNER).
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (status NOT IN ('APPROVED','REJECTED') OR decided_by IS NOT NULL),
  CHECK (status NOT IN ('EXECUTED','REVERSED') OR NOT requires_approval OR decided_by IS NOT NULL),
  CHECK (status <> 'REJECTED' OR length(btrim(coalesce(decision_reason, ''))) >= 3),
  CHECK (status <> 'CANCELLED' OR (closed_by IS NOT NULL AND length(btrim(coalesce(close_reason, ''))) >= 3)),
  CHECK ((status IN ('CANCELLED','EXPIRED')) = (closed_at IS NOT NULL)),
  CHECK (status <> 'EXPIRED' OR closed_by IS NULL)
);
CREATE INDEX IF NOT EXISTS customer_account_loan_payments_account_170
  ON customer_account_loan_payments (tenant_id, account_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS customer_account_loan_payments_loan_170
  ON customer_account_loan_payments (tenant_id, loan_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS customer_account_loan_payments_pending_170
  ON customer_account_loan_payments (tenant_id, status, expires_at) WHERE status IN ('PENDING','APPROVED');
COMMENT ON TABLE customer_account_loan_payments IS
  'Pagos de préstamos desde cuentas de clientes (170): autorización presencial del titular, débito del subledger y cobro canónico del préstamo con el mismo hecho contable. Sin Caja.';

-- 6. Historia de estados y comprobantes (serie MOV común).
CREATE TABLE IF NOT EXISTS customer_account_loan_payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  loan_payment_id uuid NOT NULL,
  previous_status varchar(20),
  status varchar(20) NOT NULL,
  actor_id uuid REFERENCES users(id),
  reason varchar(2000),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, loan_payment_id) REFERENCES customer_account_loan_payments(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS customer_account_loan_payment_events_payment_170
  ON customer_account_loan_payment_events (tenant_id, loan_payment_id, recorded_at);
CREATE TABLE IF NOT EXISTS customer_account_loan_payment_vouchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  loan_payment_id uuid NOT NULL,
  document_type varchar(32) NOT NULL CHECK (document_type IN ('ACCOUNT_LOAN_PAYMENT','ACCOUNT_LOAN_PAYMENT_REVERSAL')),
  voucher_number varchar(32) NOT NULL CHECK (length(btrim(voucher_number)) > 0),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256 char(64) NOT NULL,
  issued_by uuid NOT NULL REFERENCES users(id),
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, voucher_number),
  UNIQUE (tenant_id, loan_payment_id, document_type),
  FOREIGN KEY (tenant_id, loan_payment_id) REFERENCES customer_account_loan_payments(tenant_id, id)
);
COMMENT ON TABLE customer_account_loan_payment_vouchers IS
  'Comprobantes MOV de pagos de préstamos desde cuentas y de su reverso (170). La reimpresión devuelve el snapshot original.';

-- 7. Guardas. Todas corren como el llamador: tenant y RLS aplican.
CREATE OR REPLACE FUNCTION customer_account_loan_payment_immutable_170() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_IMMUTABLE';
END $$;

-- Política vigente del producto de la cuenta (la versión con la que se abrió).
CREATE OR REPLACE FUNCTION customer_account_loan_payment_policy_170(p_tenant uuid, p_account uuid)
RETURNS TABLE (enabled boolean, threshold numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT v.loan_payments_enabled, v.loan_payment_approval_threshold
    FROM public.customer_accounts a
    JOIN public.account_product_versions v ON v.tenant_id = a.tenant_id AND v.id = a.product_version_id
   WHERE a.tenant_id = p_tenant AND a.id = p_account;
$$;

-- Reglas del actor sobre la cuenta (sin excepción OWNER): declaración vigente, sin
-- conflicto con el titular y, si opera fondos, cuenta activa, sin restricción de
-- débitos y con su clase regulatoria autorizada.
CREATE OR REPLACE FUNCTION customer_account_loan_payment_actor_check_170(p_tenant uuid, p_account uuid, p_actor uuid,
  p_operates boolean)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a record;
BEGIN
  IF NOT public.user_conflict_declaration_current_161(p_tenant, p_actor) THEN
    RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED';
  END IF;
  IF public.account_actor_conflicted_161(p_tenant, p_account, p_actor) THEN
    RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
  END IF;
  IF NOT p_operates THEN RETURN; END IF;
  SELECT c.status, c.restriction, t.regulatory_class INTO a FROM public.customer_accounts c
    JOIN public.account_product_types t ON t.code = c.product_type WHERE c.tenant_id = p_tenant AND c.id = p_account;
  IF a.status IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF a.status <> 'ACTIVE' THEN RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE'; END IF;
  IF a.restriction IN ('NO_DEBITS','TOTAL') THEN RAISE EXCEPTION 'ACCOUNT_RESTRICTED'; END IF;
  IF NOT public.account_class_authorized_161(p_tenant, a.regulatory_class) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REQUIRED';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION customer_account_loan_payment_guard_170() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a record; l record; p record; h record; today date;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_IMMUTABLE'; END IF;
  SELECT (CURRENT_TIMESTAMP AT TIME ZONE g.timezone)::date INTO today FROM public.organizations g WHERE g.id = NEW.tenant_id;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.tenant_id, NEW.account_id, NEW.loan_id, NEW.client_id, NEW.branch_id, NEW.collection_branch_id,
        NEW.currency, NEW.amount, NEW.payment_type, NEW.principal_strategy, NEW.notes, NEW.authorization_method,
        NEW.authorization_reference, NEW.authorization_notes, NEW.identity_document_type, NEW.identity_document_last4,
        NEW.requires_approval, NEW.approval_threshold, NEW.hold_id, NEW.expires_at, NEW.requested_by, NEW.requested_at,
        NEW.idempotency_key, NEW.request_fingerprint)
       IS DISTINCT FROM
       (OLD.id, OLD.tenant_id, OLD.account_id, OLD.loan_id, OLD.client_id, OLD.branch_id, OLD.collection_branch_id,
        OLD.currency, OLD.amount, OLD.payment_type, OLD.principal_strategy, OLD.notes, OLD.authorization_method,
        OLD.authorization_reference, OLD.authorization_notes, OLD.identity_document_type, OLD.identity_document_last4,
        OLD.requires_approval, OLD.approval_threshold, OLD.hold_id, OLD.expires_at, OLD.requested_by, OLD.requested_at,
        OLD.idempotency_key, OLD.request_fingerprint) THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_IMMUTABLE';
    END IF;
    IF NEW.version <> OLD.version + 1 OR NOT (
         (OLD.status = 'PENDING' AND NEW.status IN ('APPROVED','REJECTED','CANCELLED','EXPIRED'))
      OR (OLD.status = 'APPROVED' AND NEW.status IN ('EXECUTED','CANCELLED','EXPIRED'))
      OR (OLD.status = 'PROCESSING' AND NEW.status = 'EXECUTED')
      OR (OLD.status = 'EXECUTED' AND NEW.status = 'REVERSED')) THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_TRANSITION_INVALID';
    END IF;
    IF NEW.status = 'REVERSED' THEN
      -- Solo el reverso: el cobro ejecutado y sus piezas no cambian.
      IF (NEW.decided_by, NEW.decided_at, NEW.decision_reason, NEW.closed_by, NEW.closed_at, NEW.close_reason,
          NEW.executed_by, NEW.executed_at, NEW.operational_date, NEW.payment_id, NEW.receipt_number,
          NEW.accounting_event_id, NEW.account_movement_id, NEW.voucher_number)
         IS DISTINCT FROM
         (OLD.decided_by, OLD.decided_at, OLD.decision_reason, OLD.closed_by, OLD.closed_at, OLD.close_reason,
          OLD.executed_by, OLD.executed_at, OLD.operational_date, OLD.payment_id, OLD.receipt_number,
          OLD.accounting_event_id, OLD.account_movement_id, OLD.voucher_number) THEN
        RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_IMMUTABLE';
      END IF;
      NEW.reversed_at := CURRENT_TIMESTAMP;
      PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.reversed_by, false);
      RETURN NEW;
    END IF;
    IF (NEW.reversed_by, NEW.reversed_at, NEW.reversal_reason, NEW.reversal_event_id, NEW.reversal_movement_id,
        NEW.reversal_voucher_number) IS DISTINCT FROM (OLD.reversed_by, OLD.reversed_at, OLD.reversal_reason,
        OLD.reversal_event_id, OLD.reversal_movement_id, OLD.reversal_voucher_number) THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_IMMUTABLE';
    END IF;
    IF NEW.status = 'EXPIRED' THEN
      IF OLD.expires_at > CURRENT_TIMESTAMP OR NEW.closed_by IS NOT NULL THEN
        RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_NOT_EXPIRED';
      END IF;
      NEW.closed_at := CURRENT_TIMESTAMP;
    ELSIF OLD.requires_approval AND OLD.expires_at <= CURRENT_TIMESTAMP THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_EXPIRED';
    END IF;
    IF NEW.status IN ('APPROVED','REJECTED') THEN
      IF NEW.decided_by IS NULL OR NEW.decided_by = NEW.requested_by THEN
        RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_SELF_APPROVAL';
      END IF;
      NEW.decided_at := CURRENT_TIMESTAMP;
      PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.decided_by,
        NEW.status = 'APPROVED');
    ELSIF (NEW.decided_by, NEW.decided_at, NEW.decision_reason) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_reason) THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_IMMUTABLE';
    END IF;
    IF NEW.status = 'CANCELLED' THEN
      NEW.closed_at := CURRENT_TIMESTAMP;
      PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.closed_by, false);
    ELSIF NEW.status <> 'EXPIRED' AND (NEW.closed_by, NEW.closed_at, NEW.close_reason)
          IS DISTINCT FROM (OLD.closed_by, OLD.closed_at, OLD.close_reason) THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_IMMUTABLE';
    END IF;
    IF NEW.status <> 'EXECUTED' THEN RETURN NEW; END IF;
    -- Ejecutar: con aprobación ejecuta quien aprobó (nunca quien solicitó); sin ella, quien la registra.
    IF NEW.executed_by IS DISTINCT FROM (CASE WHEN OLD.requires_approval THEN NEW.decided_by ELSE NEW.requested_by END) THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_SELF_APPROVAL';
    END IF;
    IF NEW.operational_date IS DISTINCT FROM today THEN RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_DATE_INVALID'; END IF;
    NEW.executed_at := CURRENT_TIMESTAMP;
    PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.executed_by, true);
  ELSE
    IF NEW.status NOT IN ('PENDING','PROCESSING') OR NEW.version <> 1 OR NEW.decided_by IS NOT NULL
       OR NEW.decided_at IS NOT NULL OR NEW.closed_by IS NOT NULL OR NEW.closed_at IS NOT NULL
       OR NEW.executed_by IS NOT NULL OR NEW.payment_id IS NOT NULL OR NEW.reversed_by IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_TRANSITION_INVALID';
    END IF;
    NEW.requested_at := CURRENT_TIMESTAMP;
    IF NEW.requires_approval AND NEW.expires_at <= NEW.requested_at THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_TRANSITION_INVALID';
    END IF;
  END IF;
  -- Reglas que valen al solicitar y al ejecutar.
  SELECT c.currency, c.branch_id INTO a FROM public.customer_accounts c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.account_id;
  SELECT x.client_id, x.currency INTO l FROM public.loans x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.loan_id;
  IF a.currency IS NULL OR l.client_id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF a.currency <> NEW.currency OR l.currency <> NEW.currency THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_CURRENCY_MISMATCH';
  END IF;
  IF a.branch_id <> NEW.branch_id THEN RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_BRANCH_INVALID'; END IF;
  -- Primer alcance: la cuenta es del mismo cliente que figura como prestatario.
  IF l.client_id <> NEW.client_id OR NOT public.customer_account_transfer_holder_169(NEW.tenant_id, NEW.account_id, NEW.client_id) THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_HOLDER_INVALID';
  END IF;
  SELECT * INTO p FROM public.customer_account_loan_payment_policy_170(NEW.tenant_id, NEW.account_id);
  IF NOT coalesce(p.enabled, false) THEN RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_NOT_ENABLED'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.requires_approval <> (p.threshold IS NOT NULL AND NEW.amount >= p.threshold)
       OR NEW.approval_threshold IS DISTINCT FROM (CASE WHEN NEW.requires_approval THEN p.threshold END) THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_APPROVAL_REQUIRED';
    END IF;
    IF NEW.requires_approval THEN
      SELECT * INTO h FROM public.customer_account_holds WHERE tenant_id = NEW.tenant_id AND id = NEW.hold_id;
      IF h.id IS NULL OR h.kind <> 'OPERATIONAL' OR h.status <> 'ACTIVE' OR h.account_id <> NEW.account_id
         OR h.amount <> NEW.amount OR h.source_type <> 'customer_account_loan_payment' OR h.source_id IS DISTINCT FROM NEW.id
         OR h.expires_at IS DISTINCT FROM NEW.expires_at THEN
        RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_RESERVE_REQUIRED';
      END IF;
    END IF;
    PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.requested_by, true);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_loan_payment_guard_170 ON customer_account_loan_payments;
CREATE TRIGGER customer_account_loan_payment_guard_170 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_loan_payments
  FOR EACH ROW EXECUTE FUNCTION customer_account_loan_payment_guard_170();
DROP TRIGGER IF EXISTS customer_account_loan_payments_no_truncate_170 ON customer_account_loan_payments;
CREATE TRIGGER customer_account_loan_payments_no_truncate_170 BEFORE TRUNCATE ON customer_account_loan_payments
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_loan_payment_immutable_170();

-- Historia append-only de estados.
CREATE OR REPLACE FUNCTION customer_account_loan_payment_event_170() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  INSERT INTO public.customer_account_loan_payment_events(tenant_id, loan_payment_id, previous_status, status, actor_id, reason)
  VALUES (NEW.tenant_id, NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status,
          CASE WHEN NEW.status = 'REVERSED' THEN NEW.reversed_by WHEN NEW.status = 'EXECUTED' THEN NEW.executed_by
               WHEN NEW.status IN ('APPROVED','REJECTED') THEN NEW.decided_by
               WHEN TG_OP = 'INSERT' THEN NEW.requested_by ELSE NEW.closed_by END,
          CASE WHEN NEW.status = 'REVERSED' THEN NEW.reversal_reason ELSE coalesce(NEW.close_reason, NEW.decision_reason) END);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_loan_payment_event_170 ON customer_account_loan_payments;
CREATE TRIGGER customer_account_loan_payment_event_170 AFTER INSERT OR UPDATE ON customer_account_loan_payments
  FOR EACH ROW EXECUTE FUNCTION customer_account_loan_payment_event_170();
DROP TRIGGER IF EXISTS customer_account_loan_payment_events_immutable_170 ON customer_account_loan_payment_events;
CREATE TRIGGER customer_account_loan_payment_events_immutable_170 BEFORE UPDATE OR DELETE ON customer_account_loan_payment_events
  FOR EACH ROW EXECUTE FUNCTION customer_account_loan_payment_immutable_170();
DROP TRIGGER IF EXISTS customer_account_loan_payment_events_no_truncate_170 ON customer_account_loan_payment_events;
CREATE TRIGGER customer_account_loan_payment_events_no_truncate_170 BEFORE TRUNCATE ON customer_account_loan_payment_events
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_loan_payment_immutable_170();

-- Comprobantes: solo de una operación ejecutada (o revertida), por quien la
-- ejecutó (o revirtió), con número MOV emitido por la numeración.
CREATE OR REPLACE FUNCTION customer_account_loan_payment_voucher_guard_170() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.customer_account_loan_payments WHERE tenant_id = NEW.tenant_id AND id = NEW.loan_payment_id;
  IF r.id IS NULL
     OR (NEW.document_type = 'ACCOUNT_LOAN_PAYMENT' AND (r.status <> 'EXECUTED' OR NEW.issued_by IS DISTINCT FROM r.executed_by
         OR NEW.voucher_number IS DISTINCT FROM r.voucher_number))
     OR (NEW.document_type = 'ACCOUNT_LOAN_PAYMENT_REVERSAL' AND (r.status <> 'REVERSED'
         OR NEW.issued_by IS DISTINCT FROM r.reversed_by OR NEW.voucher_number IS DISTINCT FROM r.reversal_voucher_number))
     OR NEW.snapshot->>'voucherNumber' IS DISTINCT FROM NEW.voucher_number
     OR NEW.snapshot->>'currency' IS DISTINCT FROM r.currency
     OR NEW.snapshot->>'amount' IS DISTINCT FROM r.amount::text THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_VOUCHER_INVALID';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commercial_numbering_issues i
                  WHERE i.tenant_id = NEW.tenant_id AND i.module = 'ACCOUNT_VOUCHER' AND i.number = NEW.voucher_number) THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_VOUCHER_INVALID';
  END IF;
  NEW.snapshot_sha256 := encode(sha256(convert_to(NEW.snapshot::text, 'UTF8')), 'hex');
  NEW.issued_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_loan_payment_voucher_guard_170 ON customer_account_loan_payment_vouchers;
CREATE TRIGGER customer_account_loan_payment_voucher_guard_170 BEFORE INSERT ON customer_account_loan_payment_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_loan_payment_voucher_guard_170();
DROP TRIGGER IF EXISTS customer_account_loan_payment_vouchers_immutable_170 ON customer_account_loan_payment_vouchers;
CREATE TRIGGER customer_account_loan_payment_vouchers_immutable_170 BEFORE UPDATE OR DELETE ON customer_account_loan_payment_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_loan_payment_immutable_170();
DROP TRIGGER IF EXISTS customer_account_loan_payment_vouchers_no_truncate_170 ON customer_account_loan_payment_vouchers;
CREATE TRIGGER customer_account_loan_payment_vouchers_no_truncate_170 BEFORE TRUNCATE ON customer_account_loan_payment_vouchers
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_loan_payment_immutable_170();

-- La serie MOV es una sola: un número no se repite en ninguna tabla de
-- comprobantes. Componente de 169 con su texto vigente y la tabla nueva («170»).
CREATE OR REPLACE FUNCTION account_voucher_number_unique_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text || ':' || NEW.voucher_number, 165));
  IF EXISTS (SELECT 1 FROM public.customer_account_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     OR EXISTS (SELECT 1 FROM public.customer_account_withdrawal_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     OR EXISTS (SELECT 1 FROM public.customer_account_operation_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     OR EXISTS (SELECT 1 FROM public.customer_account_transfer_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     -- 170: también los comprobantes de pagos de préstamos desde cuentas.
     OR EXISTS (SELECT 1 FROM public.customer_account_loan_payment_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number) THEN
    RAISE EXCEPTION 'ACCOUNT_VOUCHER_DUPLICATE';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zz_account_voucher_number_unique_169 ON customer_account_loan_payment_vouchers;
CREATE TRIGGER zz_account_voucher_number_unique_169 BEFORE INSERT ON customer_account_loan_payment_vouchers
  FOR EACH ROW EXECUTE FUNCTION account_voucher_number_unique_169();

-- 8. Subledger: un movimiento de pago de préstamo nace del cobro desde cuenta y de
--    su hecho LOAN_PAYMENT_ACCOUNT (el original, o el reverso del mismo hecho), y su
--    tipo corresponde al tipo de cobro (cuotas o abono a capital).
CREATE OR REPLACE FUNCTION customer_account_movement_loan_payment_170() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE ev record; pay record;
BEGIN
  IF NEW.source_type IS DISTINCT FROM 'payment' OR NEW.source_id IS NULL OR NEW.accounting_event_id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_MOVEMENT_LOAN_PAYMENT_SOURCE_INVALID';
  END IF;
  SELECT e.operation_type, e.source_type, e.source_id, e.reversal_of_event_id INTO ev FROM public.accounting_events e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.accounting_event_id;
  SELECT p.method::text AS method, p.payment_type::text AS payment_type INTO pay FROM public.payments p
   WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.source_id;
  IF ev.operation_type IS DISTINCT FROM 'LOAN_PAYMENT_ACCOUNT' OR ev.source_type IS DISTINCT FROM 'payment'
     OR ev.source_id IS DISTINCT FROM NEW.source_id OR (ev.reversal_of_event_id IS NULL) <> (NEW.reversal_of IS NULL)
     OR pay.method IS DISTINCT FROM 'CUSTOMER_ACCOUNT'
     OR NEW.movement_type <> (CASE pay.payment_type WHEN 'PRINCIPAL' THEN 'LOAN_PRINCIPAL_PAYMENT' ELSE 'LOAN_PAYMENT' END) THEN
    RAISE EXCEPTION 'ACCOUNT_MOVEMENT_LOAN_PAYMENT_SOURCE_INVALID';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_movement_loan_payment_170 ON customer_account_movements;
CREATE TRIGGER customer_account_movement_loan_payment_170 BEFORE INSERT ON customer_account_movements
  FOR EACH ROW WHEN (NEW.movement_type IN ('LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT'))
  EXECUTE FUNCTION customer_account_movement_loan_payment_170();

-- 9. Componentes protegidos extendidos para pagos desde cuentas. Cada función se
--    reemplaza con su texto vigente (169) y un único cambio señalado «170».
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
    IF NOT coalesce((origen = 'cash_movement' AND operacion IN ('CUSTOMER_ACCOUNT_DEPOSIT','CUSTOMER_ACCOUNT_WITHDRAWAL'))
                    OR (origen = 'customer_account_transfer' AND operacion = 'CUSTOMER_ACCOUNT_TRANSFER')
                    OR (origen = 'payment' AND operacion = 'LOAN_PAYMENT_ACCOUNT'), false) THEN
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
   AND m.accounting_event_id=e.id AND m.account_id=r.account_id AND m.reversal_of=r.account_movement_id))))))
$$;

-- 10. Al COMMIT: una operación ejecutada tiene su cobro canónico CONFIRMED (o
--     VOIDED si se revirtió) del método CUSTOMER_ACCOUNT con el mismo importe,
--     su débito con el hecho del cobro, el asiento con débito al pasivo por el
--     importe, la reserva consumida si la hubo y su comprobante; un reverso tiene
--     la compensación del débito con el hecho inverso. Ninguna pieza existe sola.
CREATE OR REPLACE FUNCTION customer_account_loan_payment_complete_170() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r record; pay record; m record; ev record; ln record; rm record; rev record;
BEGIN
  SELECT * INTO r FROM public.customer_account_loan_payments WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  IF r.status = 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_INCOMPLETE'; END IF;
  IF r.status IN ('REJECTED','CANCELLED','EXPIRED') AND r.hold_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.customer_account_holds WHERE tenant_id = r.tenant_id AND id = r.hold_id AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_RESERVE_NOT_RELEASED';
  END IF;
  IF r.status NOT IN ('EXECUTED','REVERSED') THEN RETURN NULL; END IF;
  SELECT p.*, p.method::text AS method_text, p.payment_type::text AS type_text INTO pay
    FROM public.payments p WHERE p.tenant_id = r.tenant_id AND p.id = r.payment_id;
  IF pay.id IS NULL OR pay.method_text <> 'CUSTOMER_ACCOUNT' OR pay.loan_id <> r.loan_id OR pay.amount <> r.amount
     OR pay.currency <> r.currency OR pay.type_text <> r.payment_type OR pay.recorded_by <> r.executed_by
     OR pay.receipt_number <> r.receipt_number OR pay.operational_date <> r.operational_date
     OR pay.status::text <> (CASE WHEN r.status = 'REVERSED' THEN 'VOIDED' ELSE 'CONFIRMED' END) THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_PAYMENT_MISMATCH';
  END IF;
  SELECT * INTO m FROM public.customer_account_movements WHERE tenant_id = r.tenant_id AND id = r.account_movement_id;
  SELECT * INTO ev FROM public.accounting_events WHERE tenant_id = r.tenant_id AND id = r.accounting_event_id;
  IF m.id IS NULL OR m.account_id <> r.account_id OR m.direction <> 'DEBIT' OR m.reversal_of IS NOT NULL
     OR m.movement_type <> (CASE r.payment_type WHEN 'PRINCIPAL' THEN 'LOAN_PRINCIPAL_PAYMENT' ELSE 'LOAN_PAYMENT' END)
     OR m.amount <> r.amount OR m.currency <> r.currency OR m.accounting_event_id IS DISTINCT FROM r.accounting_event_id
     OR m.source_type <> 'payment' OR m.source_id IS DISTINCT FROM r.payment_id OR m.created_by <> r.executed_by
     OR m.operational_date <> r.operational_date OR m.consumed_hold_id IS DISTINCT FROM r.hold_id THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_SUBLEDGER_MISMATCH';
  END IF;
  IF ev.id IS NULL OR ev.operation_type <> 'LOAN_PAYMENT_ACCOUNT' OR ev.source_type <> 'payment'
     OR ev.source_id IS DISTINCT FROM r.payment_id OR ev.amount <> r.amount OR ev.currency <> r.currency
     OR ev.reversal_of_event_id IS NOT NULL OR ev.control_role IS DISTINCT FROM 'CUSTOMER_DEPOSITS_LIABILITY'
     OR ev.branch_id IS DISTINCT FROM r.branch_id OR ev.journal_entry_id IS NULL
     OR ev.status <> (CASE WHEN r.status = 'REVERSED' THEN 'REVERSED' ELSE 'POSTED' END) THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_ACCOUNTING_MISMATCH';
  END IF;
  -- Nunca un cobro desde cuenta sin asiento: el pasivo baja exactamente el importe, en la sucursal de la cuenta.
  SELECT coalesce(sum(l.amount) FILTER (WHERE l.direction = 'DEBIT' AND public.account_liability_controlled_165(l.tenant_id, l.account_id)
                    AND l.branch_id = r.branch_id), 0) AS liability_debits,
         coalesce(sum(l.amount) FILTER (WHERE l.direction = 'CREDIT' AND public.account_liability_controlled_165(l.tenant_id, l.account_id)), 0) AS liability_credits,
         coalesce(sum(l.amount) FILTER (WHERE l.direction = 'DEBIT'), 0) AS debits,
         coalesce(sum(l.amount) FILTER (WHERE l.direction = 'CREDIT'), 0) AS credits
    INTO ln FROM public.accounting_journal_lines l WHERE l.tenant_id = r.tenant_id AND l.entry_id = ev.journal_entry_id;
  IF ln.liability_debits <> r.amount OR ln.liability_credits <> 0 OR ln.debits <> r.amount OR ln.credits <> r.amount THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_ACCOUNTING_MISMATCH';
  END IF;
  IF r.hold_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.customer_account_holds h
       WHERE h.tenant_id = r.tenant_id AND h.id = r.hold_id AND h.status = 'CONSUMED' AND h.consumed_movement_id = m.id) THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_RESERVE_REQUIRED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_loan_payment_vouchers v WHERE v.tenant_id = r.tenant_id
                  AND v.loan_payment_id = r.id AND v.document_type = 'ACCOUNT_LOAN_PAYMENT') THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_VOUCHER_REQUIRED';
  END IF;
  IF r.status <> 'REVERSED' THEN RETURN NULL; END IF;
  SELECT * INTO rm FROM public.customer_account_movements WHERE tenant_id = r.tenant_id AND id = r.reversal_movement_id;
  SELECT * INTO rev FROM public.accounting_events WHERE tenant_id = r.tenant_id AND id = r.reversal_event_id;
  IF rm.id IS NULL OR rm.account_id <> r.account_id OR rm.direction <> 'CREDIT' OR rm.reversal_of IS DISTINCT FROM m.id
     OR rm.movement_type <> m.movement_type OR rm.amount <> r.amount OR rm.accounting_event_id IS DISTINCT FROM rev.id
     OR rm.source_type <> 'payment' OR rm.source_id IS DISTINCT FROM r.payment_id OR rm.created_by <> r.reversed_by
     OR pay.voided_by IS DISTINCT FROM r.reversed_by THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_REVERSAL_MISMATCH';
  END IF;
  IF rev.id IS NULL OR rev.reversal_of_event_id IS DISTINCT FROM ev.id OR rev.status <> 'POSTED'
     OR rev.operation_type <> 'LOAN_PAYMENT_ACCOUNT' OR rev.source_id IS DISTINCT FROM r.payment_id
     OR rev.amount <> r.amount OR ev.reversed_by_event_id IS DISTINCT FROM rev.id THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_REVERSAL_MISMATCH';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_loan_payment_vouchers v WHERE v.tenant_id = r.tenant_id
                  AND v.loan_payment_id = r.id AND v.document_type = 'ACCOUNT_LOAN_PAYMENT_REVERSAL') THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_VOUCHER_REQUIRED';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_loan_payment_complete_170 ON customer_account_loan_payments;
CREATE CONSTRAINT TRIGGER customer_account_loan_payment_complete_170 AFTER INSERT OR UPDATE ON customer_account_loan_payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_loan_payment_complete_170();

-- Ningún cobro, movimiento, hecho ni reserva de pago desde cuenta existe sin su operación.
CREATE OR REPLACE FUNCTION customer_account_loan_payment_links_170() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF TG_TABLE_NAME = 'payments' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_loan_payments r WHERE r.tenant_id = NEW.tenant_id
                    AND r.payment_id = NEW.id
                    AND r.status = (CASE WHEN NEW.status::text = 'VOIDED' THEN 'REVERSED' ELSE 'EXECUTED' END)) THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_INCOMPLETE';
    END IF;
  ELSIF TG_TABLE_NAME = 'customer_account_movements' THEN
    IF NEW.reversal_of IS NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.customer_account_loan_payments r WHERE r.tenant_id = NEW.tenant_id
                      AND r.status IN ('EXECUTED','REVERSED') AND r.account_movement_id = NEW.id) THEN
        RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_INCOMPLETE';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_loan_payments r WHERE r.tenant_id = NEW.tenant_id
                       AND r.status = 'REVERSED' AND r.reversal_movement_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_INCOMPLETE';
    END IF;
  ELSIF TG_TABLE_NAME = 'accounting_events' THEN
    IF NEW.reversal_of_event_id IS NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.customer_account_loan_payments r WHERE r.tenant_id = NEW.tenant_id
                      AND r.status IN ('EXECUTED','REVERSED') AND r.accounting_event_id = NEW.id) THEN
        RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_INCOMPLETE';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_loan_payments r WHERE r.tenant_id = NEW.tenant_id
                       AND r.status = 'REVERSED' AND r.reversal_event_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_INCOMPLETE';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_loan_payments r WHERE r.tenant_id = NEW.tenant_id AND r.hold_id = NEW.id) THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_INCOMPLETE';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_loan_payment_payment_complete_170 ON payments;
CREATE CONSTRAINT TRIGGER customer_account_loan_payment_payment_complete_170 AFTER INSERT OR UPDATE ON payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.method::text = 'CUSTOMER_ACCOUNT')
  EXECUTE FUNCTION customer_account_loan_payment_links_170();
DROP TRIGGER IF EXISTS customer_account_loan_payment_movement_complete_170 ON customer_account_movements;
CREATE CONSTRAINT TRIGGER customer_account_loan_payment_movement_complete_170 AFTER INSERT ON customer_account_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type IN ('LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT'))
  EXECUTE FUNCTION customer_account_loan_payment_links_170();
DROP TRIGGER IF EXISTS customer_account_loan_payment_event_complete_170 ON accounting_events;
CREATE CONSTRAINT TRIGGER customer_account_loan_payment_event_complete_170 AFTER INSERT ON accounting_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.operation_type = 'LOAN_PAYMENT_ACCOUNT')
  EXECUTE FUNCTION customer_account_loan_payment_links_170();
DROP TRIGGER IF EXISTS customer_account_loan_payment_hold_complete_170 ON customer_account_holds;
CREATE CONSTRAINT TRIGGER customer_account_loan_payment_hold_complete_170 AFTER INSERT ON customer_account_holds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.source_type = 'customer_account_loan_payment')
  EXECUTE FUNCTION customer_account_loan_payment_links_170();

-- 11. Vencimiento de solicitudes y sus reservas. Mismo orden de bloqueos que la
--     API: solicitud → cuenta → reserva. Lo llaman la API y el worker existente.
CREATE OR REPLACE FUNCTION customer_account_loan_payments_expire_170(p_tenant uuid, p_limit integer DEFAULT 100) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT id, account_id, hold_id FROM public.customer_account_loan_payments WHERE tenant_id = p_tenant
            AND status IN ('PENDING','APPROVED') AND expires_at <= CURRENT_TIMESTAMP ORDER BY expires_at, id
            LIMIT least(greatest(p_limit, 1), 500) FOR UPDATE SKIP LOCKED LOOP
    PERFORM 1 FROM public.customer_accounts WHERE tenant_id = p_tenant AND id = r.account_id FOR UPDATE;
    UPDATE public.customer_account_holds SET status = 'EXPIRED', version = version + 1
     WHERE tenant_id = p_tenant AND id = r.hold_id AND status = 'ACTIVE';
    UPDATE public.customer_account_loan_payments SET status = 'EXPIRED', version = version + 1
     WHERE tenant_id = p_tenant AND id = r.id;
    INSERT INTO public.audit_logs(tenant_id, user_id, action, entity_type, entity_id, metadata)
    VALUES (p_tenant, NULL, 'ACCOUNT_LOAN_PAYMENT_EXPIRED', 'customer-account', r.account_id,
            jsonb_build_object('loanPaymentId', r.id, 'worker', 'account-operations'));
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- 12. Aislamiento por empresa.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['customer_account_loan_payments','customer_account_loan_payment_events',
                           'customer_account_loan_payment_vouchers'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
  END LOOP;
END $$;

-- 13. Contrato de esquema verificable también sobre una restauración consolidada
--     (sustituye, para 170 en adelante, la aserción de 169 sobre los tipos
--     habilitados; todo lo demás de 169 se conserva).
CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_170() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ DECLARE t text; BEGIN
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
              WHERE code NOT IN ('CASH_DEPOSIT','CASH_WITHDRAWAL','TRANSFER_IN','TRANSFER_OUT','LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT')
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
END $$;

-- 14. Habilitación: los dos tipos de pago de préstamo pasan de RESERVED a ENABLED.
UPDATE account_movement_types SET status = 'ENABLED'
 WHERE code IN ('LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT') AND status = 'RESERVED';

INSERT INTO schema_migrations(version, name) VALUES (170, 'customer_accounts_loan_payments') ON CONFLICT (version) DO NOTHING;
