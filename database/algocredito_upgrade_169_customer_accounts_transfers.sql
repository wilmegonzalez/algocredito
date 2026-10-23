-- Cuentas de Clientes, fase 2E (169): transferencias internas entre cuentas.
--
-- Autorización del propietario (2026-10-20): «AUTORIZO implementar la Fase 2E
-- en accounts y extender únicamente los contratos y componentes financieros
-- estrictamente necesarios para transferencias internas y sus reversos».
--
-- Una transferencia es UNA operación lógica: un hecho contable
-- CUSTOMER_ACCOUNT_TRANSFER con un asiento de dos líneas sobre el pasivo de
-- depósitos de clientes (débito en la sucursal de origen, crédito en la de
-- destino; el pasivo total no cambia) y DOS movimientos del subledger que
-- comparten ese hecho: débito TRANSFER_OUT en la cuenta de origen y crédito
-- TRANSFER_IN en la de destino. Sin Caja, sin CJ/EG/REC, sin ingreso ni gasto.
-- Su reverso es la compensación de ambos movimientos con el asiento inverso.
--
-- Componentes protegidos que se extienden (mismo nombre, valores previos
-- preservados): operaciones y orígenes de hechos/asientos, existencia del
-- origen (124), guarda de líneas (124/165), procedencia del pasivo (165),
-- guarda de movimientos (162/165, una sola condición), enlace reserva/reverso
-- (165) y el índice único hecho↔movimiento (162), sustituido por dos índices y
-- una guarda que solo permiten compartir un hecho al par de una transferencia.
-- No cambian préstamos, pagos, Caja, depósitos, retiros ni sus reversos.
\set ON_ERROR_STOP on
BEGIN;

-- 1. Política de transferencias del producto. Una versión existente queda sin
--    transferencias: se habilitan publicando una versión nueva.
ALTER TABLE account_product_versions ADD COLUMN IF NOT EXISTS transfers_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE account_product_versions ADD COLUMN IF NOT EXISTS max_transfer_per_operation numeric(18,2);
ALTER TABLE account_product_versions ADD COLUMN IF NOT EXISTS max_transfer_per_day numeric(18,2);
ALTER TABLE account_product_versions ADD COLUMN IF NOT EXISTS transfer_approval_threshold numeric(18,2);
ALTER TABLE account_product_versions DROP CONSTRAINT IF EXISTS account_product_transfer_policy_169;
ALTER TABLE account_product_versions ADD CONSTRAINT account_product_transfer_policy_169 CHECK (
  (max_transfer_per_operation IS NULL OR max_transfer_per_operation > 0)
  AND (max_transfer_per_day IS NULL OR max_transfer_per_day > 0)
  AND (transfer_approval_threshold IS NULL OR transfer_approval_threshold > 0)
  AND (transfers_enabled OR (max_transfer_per_operation IS NULL AND max_transfer_per_day IS NULL
                             AND transfer_approval_threshold IS NULL)));

-- Un producto puede restringir su tipo, nunca ampliarlo: sin débitos del cliente no transfiere.
CREATE OR REPLACE FUNCTION account_product_version_transfer_guard_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE kind record;
BEGIN
  IF NEW.transfers_enabled THEN
    SELECT t.* INTO kind FROM public.account_products p JOIN public.account_product_types t ON t.code = p.product_type
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.product_id;
    IF NOT kind.allows_customer_debit OR NOT kind.allows_customer_credit THEN
      RAISE EXCEPTION 'ACCOUNT_PRODUCT_EXCEEDS_TYPE' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_product_version_transfer_guard_169 ON account_product_versions;
CREATE TRIGGER account_product_version_transfer_guard_169 BEFORE INSERT ON account_product_versions
  FOR EACH ROW EXECUTE FUNCTION account_product_version_transfer_guard_169();

-- 2. Contabilidad: una operación y un origen nuevos (mismos nombres, todos los valores previos).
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
  'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_ACCOUNT_WITHDRAWAL', 'CUSTOMER_ACCOUNT_TRANSFER'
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
  'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_ACCOUNT_WITHDRAWAL', 'CUSTOMER_ACCOUNT_TRANSFER'
));
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_140;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement', 'cash_fund_delivery',
  'cash_transfer', 'cash_reconciliation_difference', 'loan_workout', 'payroll_period',
  'loan_branch_transfer', 'cash_legacy_regularization', 'accounting_manual_entry',
  'loan_accounting_adjustment', 'loan_charge_off', 'operational_expense', 'operational_expense_payment',
  'payroll_payment', 'accounting_year_close', 'accounting_adoption', 'customer_account_transfer'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_140;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'cash_session_closure', 'cash_vault_day', 'cash_officer_custody',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization',
  'accounting_manual_entry', 'loan_accounting_adjustment', 'loan_charge_off',
  'operational_expense', 'operational_expense_payment', 'payroll_payment',
  'accounting_year_close', 'accounting_adoption', 'customer_account_transfer'
));

-- 3. La transferencia: solicitud con reserva y aprobación independiente, o
--    ejecución directa bajo el umbral. PROCESSING solo existe dentro de la
--    transacción que la ejecuta: al COMMIT toda transferencia directa es EXECUTED.
CREATE TABLE IF NOT EXISTS customer_account_transfers (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  origin_account_id uuid NOT NULL,
  destination_account_id uuid NOT NULL,
  origin_client_id uuid NOT NULL,
  destination_client_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  concept varchar(300) NOT NULL CHECK (length(btrim(concept)) >= 3),
  requires_approval boolean NOT NULL,
  approval_threshold numeric(18,2) CHECK (approval_threshold IS NULL OR approval_threshold > 0),
  status varchar(20) NOT NULL CHECK (status IN ('PENDING','PROCESSING','APPROVED','REJECTED','CANCELLED','EXPIRED','EXECUTED')),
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
  accounting_event_id uuid,
  journal_entry_id uuid,
  debit_movement_id uuid,
  credit_movement_id uuid,
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, hold_id),
  UNIQUE (tenant_id, accounting_event_id),
  UNIQUE (tenant_id, journal_entry_id),
  UNIQUE (tenant_id, debit_movement_id),
  UNIQUE (tenant_id, credit_movement_id),
  FOREIGN KEY (tenant_id, origin_account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, destination_account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, origin_client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, destination_client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, hold_id) REFERENCES customer_account_holds(tenant_id, id),
  FOREIGN KEY (tenant_id, accounting_event_id) REFERENCES accounting_events(tenant_id, id),
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES accounting_journal_entries(tenant_id, id),
  FOREIGN KEY (tenant_id, debit_movement_id) REFERENCES customer_account_movements(tenant_id, id),
  FOREIGN KEY (tenant_id, credit_movement_id) REFERENCES customer_account_movements(tenant_id, id),
  CHECK (origin_account_id <> destination_account_id),
  -- Con aprobación hay reserva y vencimiento; sin ella la transferencia se ejecuta en su alta.
  CHECK (requires_approval = (hold_id IS NOT NULL)),
  CHECK (requires_approval = (expires_at IS NOT NULL)),
  CHECK (requires_approval OR status IN ('PROCESSING','EXECUTED')),
  CHECK (NOT requires_approval OR status <> 'PROCESSING'),
  -- Las piezas de la ejecución existen todas juntas y solo en EXECUTED.
  CHECK (num_nulls(executed_by, executed_at, operational_date, accounting_event_id, journal_entry_id,
           debit_movement_id, credit_movement_id) IN (0, 7)),
  CHECK ((status = 'EXECUTED') = (accounting_event_id IS NOT NULL)),
  -- Segregación: quien solicita no decide (sin excepción OWNER).
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (status NOT IN ('APPROVED','REJECTED') OR decided_by IS NOT NULL),
  CHECK (status <> 'EXECUTED' OR NOT requires_approval OR decided_by IS NOT NULL),
  CHECK (status <> 'REJECTED' OR length(btrim(coalesce(decision_reason, ''))) >= 3),
  CHECK (status <> 'CANCELLED' OR (closed_by IS NOT NULL AND length(btrim(coalesce(close_reason, ''))) >= 3)),
  CHECK ((status IN ('CANCELLED','EXPIRED')) = (closed_at IS NOT NULL)),
  CHECK (status <> 'EXPIRED' OR closed_by IS NULL)
);
CREATE INDEX IF NOT EXISTS customer_account_transfers_origin_169
  ON customer_account_transfers (tenant_id, origin_account_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS customer_account_transfers_destination_169
  ON customer_account_transfers (tenant_id, destination_account_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS customer_account_transfers_pending_169
  ON customer_account_transfers (tenant_id, status, expires_at) WHERE status IN ('PENDING','APPROVED');
CREATE INDEX IF NOT EXISTS customer_account_transfers_day_169
  ON customer_account_transfers (tenant_id, origin_account_id, operational_date) WHERE status = 'EXECUTED';
COMMENT ON TABLE customer_account_transfers IS
  'Transferencias internas entre cuentas de clientes (169): una operación, un hecho contable de pasivo a pasivo y dos movimientos del subledger (débito TRANSFER_OUT, crédito TRANSFER_IN) que comparten ese hecho. Sin Caja.';

-- 4. Reverso de una transferencia ejecutada: solicitud con reserva en la cuenta
--    de destino y aprobación por otra persona. Si el destino ya no tiene los
--    fondos, la solicitud nace como incidencia (REVIEW_REQUIRED) sin mover dinero.
CREATE TABLE IF NOT EXISTS customer_account_transfer_reversals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transfer_id uuid NOT NULL,
  origin_account_id uuid NOT NULL,
  destination_account_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  status varchar(20) NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED','EXPIRED','EXECUTED','REVIEW_REQUIRED')),
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) >= 3),
  evidence varchar(2000) NOT NULL CHECK (length(btrim(evidence)) >= 10),
  review_reason varchar(60),
  hold_id uuid,
  expires_at timestamptz NOT NULL,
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
  accounting_event_id uuid,
  journal_entry_id uuid,
  debit_movement_id uuid,
  credit_movement_id uuid,
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, hold_id),
  UNIQUE (tenant_id, accounting_event_id),
  UNIQUE (tenant_id, journal_entry_id),
  UNIQUE (tenant_id, debit_movement_id),
  UNIQUE (tenant_id, credit_movement_id),
  FOREIGN KEY (tenant_id, transfer_id) REFERENCES customer_account_transfers(tenant_id, id),
  FOREIGN KEY (tenant_id, origin_account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, destination_account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, hold_id) REFERENCES customer_account_holds(tenant_id, id),
  FOREIGN KEY (tenant_id, accounting_event_id) REFERENCES accounting_events(tenant_id, id),
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES accounting_journal_entries(tenant_id, id),
  FOREIGN KEY (tenant_id, debit_movement_id) REFERENCES customer_account_movements(tenant_id, id),
  FOREIGN KEY (tenant_id, credit_movement_id) REFERENCES customer_account_movements(tenant_id, id),
  -- Una incidencia no reserva ni mueve dinero; una solicitud vigente siempre reserva.
  CHECK (status <> 'REVIEW_REQUIRED' OR review_reason IS NOT NULL),
  CHECK (review_reason IS NULL OR (hold_id IS NULL AND status IN ('REVIEW_REQUIRED','CANCELLED'))),
  CHECK (status NOT IN ('PENDING','APPROVED','EXECUTED') OR hold_id IS NOT NULL),
  CHECK (num_nulls(executed_by, executed_at, operational_date, accounting_event_id, journal_entry_id,
           debit_movement_id, credit_movement_id) IN (0, 7)),
  CHECK ((status = 'EXECUTED') = (accounting_event_id IS NOT NULL)),
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK (executed_by IS NULL OR executed_by <> requested_by),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (status NOT IN ('APPROVED','REJECTED','EXECUTED') OR decided_by IS NOT NULL),
  CHECK (status <> 'REJECTED' OR length(btrim(coalesce(decision_reason, ''))) >= 3),
  CHECK (status <> 'CANCELLED' OR (closed_by IS NOT NULL AND length(btrim(coalesce(close_reason, ''))) >= 3)),
  CHECK ((status IN ('CANCELLED','EXPIRED')) = (closed_at IS NOT NULL)),
  CHECK (status <> 'EXPIRED' OR closed_by IS NULL)
);
-- Un solo reverso vivo (también una incidencia abierta) o ejecutado por transferencia.
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_transfer_reversal_live_169
  ON customer_account_transfer_reversals (tenant_id, transfer_id)
  WHERE status IN ('PENDING','APPROVED','EXECUTED','REVIEW_REQUIRED');
CREATE INDEX IF NOT EXISTS customer_account_transfer_reversals_pending_169
  ON customer_account_transfer_reversals (tenant_id, status, expires_at) WHERE status IN ('PENDING','APPROVED');
COMMENT ON TABLE customer_account_transfer_reversals IS
  'Reversos de transferencias internas (169): compensan ambos movimientos con el asiento inverso del hecho original; quien solicita no decide.';

-- 5. Historia de estados y comprobantes (serie MOV común con depósitos y retiros).
CREATE TABLE IF NOT EXISTS customer_account_transfer_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transfer_id uuid NOT NULL,
  reversal_id uuid,
  previous_status varchar(20),
  status varchar(20) NOT NULL,
  actor_id uuid REFERENCES users(id),
  reason varchar(2000),
  -- Reloj real: aprobar y ejecutar ocurren en la misma transacción y la historia conserva su orden.
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, transfer_id) REFERENCES customer_account_transfers(tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_id) REFERENCES customer_account_transfer_reversals(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS customer_account_transfer_events_transfer_169
  ON customer_account_transfer_events (tenant_id, transfer_id, recorded_at);
CREATE TABLE IF NOT EXISTS customer_account_transfer_vouchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  transfer_id uuid NOT NULL,
  reversal_id uuid,
  document_type varchar(30) NOT NULL CHECK (document_type IN ('ACCOUNT_TRANSFER','ACCOUNT_TRANSFER_REVERSAL')),
  voucher_number varchar(32) NOT NULL CHECK (length(btrim(voucher_number)) > 0),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256 char(64) NOT NULL,
  issued_by uuid NOT NULL REFERENCES users(id),
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, voucher_number),
  UNIQUE (tenant_id, transfer_id, document_type),
  FOREIGN KEY (tenant_id, transfer_id) REFERENCES customer_account_transfers(tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_id) REFERENCES customer_account_transfer_reversals(tenant_id, id),
  CHECK ((document_type = 'ACCOUNT_TRANSFER') = (reversal_id IS NULL))
);
COMMENT ON TABLE customer_account_transfer_vouchers IS
  'Comprobantes de transferencias y de sus reversos (169), serie MOV común. La reimpresión devuelve el snapshot original.';

-- 6. Guardas. Todas corren como el llamador: tenant y RLS aplican.
CREATE OR REPLACE FUNCTION customer_account_transfer_immutable_169() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE';
END $$;

-- Política vigente del producto de la cuenta (la versión con la que se abrió).
CREATE OR REPLACE FUNCTION customer_account_transfer_policy_169(p_tenant uuid, p_account uuid)
RETURNS TABLE (enabled boolean, per_operation numeric, per_day numeric, threshold numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT v.transfers_enabled, v.max_transfer_per_operation, v.max_transfer_per_day, v.transfer_approval_threshold
    FROM public.customer_accounts a
    JOIN public.account_product_versions v ON v.tenant_id = a.tenant_id AND v.id = a.product_version_id
   WHERE a.tenant_id = p_tenant AND a.id = p_account;
$$;

-- El cliente es el titular principal vigente, aprobado, no archivado y con documento.
CREATE OR REPLACE FUNCTION customer_account_transfer_holder_169(p_tenant uuid, p_account uuid, p_client uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.customer_account_parties p
                   JOIN public.clients c ON c.tenant_id = p.tenant_id AND c.id = p.client_id
                  WHERE p.tenant_id = p_tenant AND p.account_id = p_account AND p.client_id = p_client
                    AND p.role = 'PRIMARY_HOLDER' AND p.valid_until IS NULL AND c.approval_status = 'APPROVED'
                    AND NOT c.is_archived AND NOT c.is_anonymized AND c.document_number IS NOT NULL);
$$;

-- Reglas del actor sobre ambas cuentas (sin excepción OWNER): declaración vigente,
-- sin conflicto con ninguna de las dos y, si opera fondos, cuentas operables,
-- sin restricción en el sentido del movimiento y clase regulatoria autorizada.
CREATE OR REPLACE FUNCTION customer_account_transfer_actor_check_169(p_tenant uuid, p_origin uuid, p_destination uuid,
  p_actor uuid, p_operates boolean)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE o record; d record;
BEGIN
  IF NOT public.user_conflict_declaration_current_161(p_tenant, p_actor) THEN
    RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED';
  END IF;
  IF public.account_actor_conflicted_161(p_tenant, p_origin, p_actor)
     OR public.account_actor_conflicted_161(p_tenant, p_destination, p_actor) THEN
    RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
  END IF;
  IF NOT p_operates THEN RETURN; END IF;
  SELECT a.status, a.restriction, t.regulatory_class INTO o FROM public.customer_accounts a
    JOIN public.account_product_types t ON t.code = a.product_type WHERE a.tenant_id = p_tenant AND a.id = p_origin;
  SELECT a.status, a.restriction, t.regulatory_class INTO d FROM public.customer_accounts a
    JOIN public.account_product_types t ON t.code = a.product_type WHERE a.tenant_id = p_tenant AND a.id = p_destination;
  IF o.status IS NULL OR d.status IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF o.status <> 'ACTIVE' OR d.status <> 'ACTIVE' THEN RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE'; END IF;
  IF o.restriction IN ('NO_DEBITS','TOTAL') OR d.restriction IN ('NO_CREDITS','TOTAL') THEN
    RAISE EXCEPTION 'ACCOUNT_RESTRICTED';
  END IF;
  IF NOT public.account_class_authorized_161(p_tenant, o.regulatory_class)
     OR NOT public.account_class_authorized_161(p_tenant, d.regulatory_class) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REQUIRED';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION customer_account_transfer_guard_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  o record; d record; po record; pd record; h record; today date; used numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE'; END IF;
  SELECT (CURRENT_TIMESTAMP AT TIME ZONE g.timezone)::date INTO today FROM public.organizations g WHERE g.id = NEW.tenant_id;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.tenant_id, NEW.origin_account_id, NEW.destination_account_id, NEW.origin_client_id,
        NEW.destination_client_id, NEW.branch_id, NEW.currency, NEW.amount, NEW.concept, NEW.requires_approval,
        NEW.approval_threshold, NEW.hold_id, NEW.expires_at, NEW.requested_by, NEW.requested_at,
        NEW.idempotency_key, NEW.request_fingerprint)
       IS DISTINCT FROM
       (OLD.id, OLD.tenant_id, OLD.origin_account_id, OLD.destination_account_id, OLD.origin_client_id,
        OLD.destination_client_id, OLD.branch_id, OLD.currency, OLD.amount, OLD.concept, OLD.requires_approval,
        OLD.approval_threshold, OLD.hold_id, OLD.expires_at, OLD.requested_by, OLD.requested_at,
        OLD.idempotency_key, OLD.request_fingerprint) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE';
    END IF;
    IF NEW.version <> OLD.version + 1 OR NOT (
         (OLD.status = 'PENDING' AND NEW.status IN ('APPROVED','REJECTED','CANCELLED','EXPIRED'))
      OR (OLD.status = 'APPROVED' AND NEW.status IN ('EXECUTED','CANCELLED','EXPIRED'))
      OR (OLD.status = 'PROCESSING' AND NEW.status = 'EXECUTED')) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_TRANSITION_INVALID';
    END IF;
    IF NEW.status = 'EXPIRED' THEN
      IF OLD.expires_at > CURRENT_TIMESTAMP OR NEW.closed_by IS NOT NULL THEN
        RAISE EXCEPTION 'ACCOUNT_TRANSFER_NOT_EXPIRED';
      END IF;
      NEW.closed_at := CURRENT_TIMESTAMP;
    ELSIF OLD.requires_approval AND OLD.expires_at <= CURRENT_TIMESTAMP THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_EXPIRED';
    END IF;
    IF NEW.status IN ('APPROVED','REJECTED') THEN
      IF NEW.decided_by IS NULL OR NEW.decided_by = NEW.requested_by THEN
        RAISE EXCEPTION 'ACCOUNT_TRANSFER_SELF_APPROVAL';
      END IF;
      NEW.decided_at := CURRENT_TIMESTAMP;
      PERFORM public.customer_account_transfer_actor_check_169(NEW.tenant_id, NEW.origin_account_id,
        NEW.destination_account_id, NEW.decided_by, NEW.status = 'APPROVED');
    ELSIF (NEW.decided_by, NEW.decided_at, NEW.decision_reason) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_reason) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE';
    END IF;
    IF NEW.status = 'CANCELLED' THEN
      NEW.closed_at := CURRENT_TIMESTAMP;
      PERFORM public.customer_account_transfer_actor_check_169(NEW.tenant_id, NEW.origin_account_id,
        NEW.destination_account_id, NEW.closed_by, false);
    ELSIF NEW.status <> 'EXPIRED' AND (NEW.closed_by, NEW.closed_at, NEW.close_reason)
          IS DISTINCT FROM (OLD.closed_by, OLD.closed_at, OLD.close_reason) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE';
    END IF;
    IF NEW.status <> 'EXECUTED' THEN RETURN NEW; END IF;
    -- Ejecutar: con aprobación ejecuta quien aprobó (nunca quien solicitó); sin ella, quien la registra.
    IF NEW.executed_by IS DISTINCT FROM (CASE WHEN OLD.requires_approval THEN NEW.decided_by ELSE NEW.requested_by END) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_SELF_APPROVAL';
    END IF;
    IF NEW.operational_date IS DISTINCT FROM today THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_DATE_INVALID'; END IF;
    NEW.executed_at := CURRENT_TIMESTAMP;
    -- Ambas cuentas en orden de UUID: los límites diarios se suman serializados.
    PERFORM 1 FROM public.customer_accounts a WHERE a.tenant_id = NEW.tenant_id
      AND a.id IN (NEW.origin_account_id, NEW.destination_account_id) ORDER BY a.id FOR UPDATE;
  ELSE
    IF NEW.status NOT IN ('PENDING','PROCESSING') OR NEW.version <> 1 OR NEW.decided_by IS NOT NULL
       OR NEW.decided_at IS NOT NULL OR NEW.closed_by IS NOT NULL OR NEW.closed_at IS NOT NULL
       OR NEW.executed_by IS NOT NULL OR NEW.accounting_event_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_TRANSITION_INVALID';
    END IF;
    NEW.requested_at := CURRENT_TIMESTAMP;
    IF NEW.requires_approval AND NEW.expires_at <= NEW.requested_at THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_TRANSITION_INVALID';
    END IF;
  END IF;
  -- Reglas que valen al solicitar y al ejecutar.
  SELECT a.currency, a.branch_id INTO o FROM public.customer_accounts a
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.origin_account_id;
  SELECT a.currency, a.branch_id INTO d FROM public.customer_accounts a
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.destination_account_id;
  IF o.currency IS NULL OR d.currency IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF o.currency <> NEW.currency OR d.currency <> NEW.currency THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_CURRENCY_MISMATCH';
  END IF;
  -- Fase inicial: misma sucursal (el balance de cada sucursal sigue cuadrando sin cuentas interoficinas).
  IF o.branch_id <> NEW.branch_id OR d.branch_id <> NEW.branch_id THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_BRANCH_MISMATCH';
  END IF;
  IF NOT public.customer_account_transfer_holder_169(NEW.tenant_id, NEW.origin_account_id, NEW.origin_client_id)
     OR NOT public.customer_account_transfer_holder_169(NEW.tenant_id, NEW.destination_account_id, NEW.destination_client_id) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_HOLDER_INVALID';
  END IF;
  SELECT * INTO po FROM public.customer_account_transfer_policy_169(NEW.tenant_id, NEW.origin_account_id);
  SELECT * INTO pd FROM public.customer_account_transfer_policy_169(NEW.tenant_id, NEW.destination_account_id);
  IF NOT coalesce(po.enabled, false) OR NOT coalesce(pd.enabled, false) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_NOT_ENABLED';
  END IF;
  IF po.per_operation IS NOT NULL AND NEW.amount > po.per_operation THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_LIMIT_EXCEEDED';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.requires_approval <> (po.threshold IS NOT NULL AND NEW.amount >= po.threshold)
       OR NEW.approval_threshold IS DISTINCT FROM (CASE WHEN NEW.requires_approval THEN po.threshold END) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_APPROVAL_REQUIRED';
    END IF;
    IF NEW.requires_approval THEN
      SELECT * INTO h FROM public.customer_account_holds WHERE tenant_id = NEW.tenant_id AND id = NEW.hold_id;
      IF h.id IS NULL OR h.kind <> 'OPERATIONAL' OR h.status <> 'ACTIVE' OR h.account_id <> NEW.origin_account_id
         OR h.amount <> NEW.amount OR h.source_type <> 'customer_account_transfer' OR h.source_id IS DISTINCT FROM NEW.id
         OR h.expires_at IS DISTINCT FROM NEW.expires_at THEN
        RAISE EXCEPTION 'ACCOUNT_TRANSFER_RESERVE_REQUIRED';
      END IF;
    END IF;
    PERFORM public.customer_account_transfer_actor_check_169(NEW.tenant_id, NEW.origin_account_id,
      NEW.destination_account_id, NEW.requested_by, true);
  ELSE
    PERFORM public.customer_account_transfer_actor_check_169(NEW.tenant_id, NEW.origin_account_id,
      NEW.destination_account_id, NEW.executed_by, true);
    IF po.per_day IS NOT NULL THEN
      SELECT coalesce(sum(t.amount), 0) INTO used FROM public.customer_account_transfers t
       WHERE t.tenant_id = NEW.tenant_id AND t.origin_account_id = NEW.origin_account_id AND t.status = 'EXECUTED'
         AND t.operational_date = today AND t.id <> NEW.id;
      IF used + NEW.amount > po.per_day THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_DAILY_LIMIT_EXCEEDED'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_transfer_guard_169 ON customer_account_transfers;
CREATE TRIGGER customer_account_transfer_guard_169 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_transfers
  FOR EACH ROW EXECUTE FUNCTION customer_account_transfer_guard_169();
DROP TRIGGER IF EXISTS customer_account_transfers_no_truncate_169 ON customer_account_transfers;
CREATE TRIGGER customer_account_transfers_no_truncate_169 BEFORE TRUNCATE ON customer_account_transfers
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_transfer_immutable_169();

CREATE OR REPLACE FUNCTION customer_account_transfer_reversal_guard_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE t record; h record; today date;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE'; END IF;
  SELECT * INTO t FROM public.customer_account_transfers WHERE tenant_id = NEW.tenant_id AND id = NEW.transfer_id;
  IF t.id IS NULL OR t.status <> 'EXECUTED' OR t.origin_account_id <> NEW.origin_account_id
     OR t.destination_account_id <> NEW.destination_account_id OR t.amount <> NEW.amount OR t.currency <> NEW.currency THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_ORIGINAL_INVALID';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('PENDING','REVIEW_REQUIRED') OR NEW.version <> 1 OR NEW.decided_by IS NOT NULL
       OR NEW.decided_at IS NOT NULL OR NEW.closed_by IS NOT NULL OR NEW.closed_at IS NOT NULL
       OR NEW.executed_by IS NOT NULL OR NEW.accounting_event_id IS NOT NULL OR NEW.expires_at <= CURRENT_TIMESTAMP THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_TRANSITION_INVALID';
    END IF;
    NEW.requested_at := CURRENT_TIMESTAMP;
    IF NEW.status = 'PENDING' THEN
      -- La reserva compromete en el destino los fondos que volverán al origen.
      SELECT * INTO h FROM public.customer_account_holds WHERE tenant_id = NEW.tenant_id AND id = NEW.hold_id;
      IF h.id IS NULL OR h.kind <> 'OPERATIONAL' OR h.status <> 'ACTIVE' OR h.account_id <> NEW.destination_account_id
         OR h.amount <> NEW.amount OR h.source_type <> 'customer_account_transfer_reversal'
         OR h.source_id IS DISTINCT FROM NEW.id OR h.expires_at IS DISTINCT FROM NEW.expires_at THEN
        RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_RESERVE_REQUIRED';
      END IF;
    END IF;
    PERFORM public.customer_account_transfer_actor_check_169(NEW.tenant_id, NEW.origin_account_id,
      NEW.destination_account_id, NEW.requested_by, false);
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.transfer_id, NEW.origin_account_id, NEW.destination_account_id, NEW.currency,
      NEW.amount, NEW.reason, NEW.evidence, NEW.review_reason, NEW.hold_id, NEW.expires_at, NEW.requested_by,
      NEW.requested_at, NEW.idempotency_key, NEW.request_fingerprint)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.transfer_id, OLD.origin_account_id, OLD.destination_account_id, OLD.currency,
      OLD.amount, OLD.reason, OLD.evidence, OLD.review_reason, OLD.hold_id, OLD.expires_at, OLD.requested_by,
      OLD.requested_at, OLD.idempotency_key, OLD.request_fingerprint) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE';
  END IF;
  IF NEW.version <> OLD.version + 1 OR NOT (
       (OLD.status = 'PENDING' AND NEW.status IN ('APPROVED','REJECTED','CANCELLED','EXPIRED'))
    OR (OLD.status = 'APPROVED' AND NEW.status IN ('EXECUTED','CANCELLED','EXPIRED'))
    OR (OLD.status = 'REVIEW_REQUIRED' AND NEW.status = 'CANCELLED')) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_TRANSITION_INVALID';
  END IF;
  IF NEW.status = 'EXPIRED' THEN
    IF OLD.expires_at > CURRENT_TIMESTAMP OR NEW.closed_by IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_NOT_EXPIRED'; END IF;
    NEW.closed_at := CURRENT_TIMESTAMP;
  ELSIF OLD.status <> 'REVIEW_REQUIRED' AND OLD.expires_at <= CURRENT_TIMESTAMP THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_EXPIRED';
  END IF;
  IF NEW.status IN ('APPROVED','REJECTED') THEN
    IF NEW.decided_by IS NULL OR NEW.decided_by = NEW.requested_by THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_SELF_APPROVAL'; END IF;
    NEW.decided_at := CURRENT_TIMESTAMP;
    PERFORM public.customer_account_transfer_actor_check_169(NEW.tenant_id, NEW.origin_account_id,
      NEW.destination_account_id, NEW.decided_by, false);
  ELSIF (NEW.decided_by, NEW.decided_at, NEW.decision_reason) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_reason) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE';
  END IF;
  IF NEW.status = 'CANCELLED' THEN
    NEW.closed_at := CURRENT_TIMESTAMP;
    PERFORM public.customer_account_transfer_actor_check_169(NEW.tenant_id, NEW.origin_account_id,
      NEW.destination_account_id, NEW.closed_by, false);
  ELSIF NEW.status <> 'EXPIRED' AND (NEW.closed_by, NEW.closed_at, NEW.close_reason)
        IS DISTINCT FROM (OLD.closed_by, OLD.closed_at, OLD.close_reason) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE';
  END IF;
  IF NEW.status = 'EXECUTED' THEN
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE g.timezone)::date INTO today FROM public.organizations g WHERE g.id = NEW.tenant_id;
    IF NEW.executed_by IS DISTINCT FROM NEW.decided_by THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_SELF_APPROVAL'; END IF;
    IF NEW.operational_date IS DISTINCT FROM today THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_DATE_INVALID'; END IF;
    NEW.executed_at := CURRENT_TIMESTAMP;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_transfer_reversal_guard_169 ON customer_account_transfer_reversals;
CREATE TRIGGER customer_account_transfer_reversal_guard_169 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_transfer_reversals
  FOR EACH ROW EXECUTE FUNCTION customer_account_transfer_reversal_guard_169();
DROP TRIGGER IF EXISTS customer_account_transfer_reversals_no_truncate_169 ON customer_account_transfer_reversals;
CREATE TRIGGER customer_account_transfer_reversals_no_truncate_169 BEFORE TRUNCATE ON customer_account_transfer_reversals
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_transfer_immutable_169();

-- Historia append-only de estados de transferencias y reversos.
CREATE OR REPLACE FUNCTION customer_account_transfer_event_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  INSERT INTO public.customer_account_transfer_events(tenant_id, transfer_id, reversal_id, previous_status, status, actor_id, reason)
  VALUES (NEW.tenant_id,
          CASE WHEN TG_TABLE_NAME = 'customer_account_transfers' THEN NEW.id ELSE (to_jsonb(NEW)->>'transfer_id')::uuid END,
          CASE WHEN TG_TABLE_NAME = 'customer_account_transfers' THEN NULL ELSE NEW.id END,
          CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status,
          CASE WHEN NEW.status = 'EXECUTED' THEN NEW.executed_by WHEN NEW.status IN ('APPROVED','REJECTED') THEN NEW.decided_by
               WHEN TG_OP = 'INSERT' THEN NEW.requested_by ELSE NEW.closed_by END,
          coalesce(NEW.close_reason, NEW.decision_reason, to_jsonb(NEW)->>'reason', to_jsonb(NEW)->>'concept'));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_transfer_event_169 ON customer_account_transfers;
CREATE TRIGGER customer_account_transfer_event_169 AFTER INSERT OR UPDATE ON customer_account_transfers
  FOR EACH ROW EXECUTE FUNCTION customer_account_transfer_event_169();
DROP TRIGGER IF EXISTS customer_account_transfer_reversal_event_169 ON customer_account_transfer_reversals;
CREATE TRIGGER customer_account_transfer_reversal_event_169 AFTER INSERT OR UPDATE ON customer_account_transfer_reversals
  FOR EACH ROW EXECUTE FUNCTION customer_account_transfer_event_169();
DROP TRIGGER IF EXISTS customer_account_transfer_events_immutable_169 ON customer_account_transfer_events;
CREATE TRIGGER customer_account_transfer_events_immutable_169 BEFORE UPDATE OR DELETE ON customer_account_transfer_events
  FOR EACH ROW EXECUTE FUNCTION customer_account_transfer_immutable_169();
DROP TRIGGER IF EXISTS customer_account_transfer_events_no_truncate_169 ON customer_account_transfer_events;
CREATE TRIGGER customer_account_transfer_events_no_truncate_169 BEFORE TRUNCATE ON customer_account_transfer_events
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_transfer_immutable_169();

-- 7. Comprobantes: solo de una operación ejecutada, por quien la ejecutó, con
--    número MOV emitido por la numeración y nunca repetido en ninguna tabla MOV.
CREATE OR REPLACE FUNCTION customer_account_transfer_voucher_guard_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE src record;
BEGIN
  IF NEW.document_type = 'ACCOUNT_TRANSFER' THEN
    SELECT t.status, t.executed_by, t.amount, t.currency, t.id AS transfer_id INTO src
      FROM public.customer_account_transfers t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.transfer_id;
  ELSE
    SELECT r.status, r.executed_by, r.amount, r.currency, r.transfer_id INTO src
      FROM public.customer_account_transfer_reversals r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.reversal_id;
  END IF;
  IF src.status IS DISTINCT FROM 'EXECUTED' OR src.transfer_id IS DISTINCT FROM NEW.transfer_id
     OR NEW.issued_by IS DISTINCT FROM src.executed_by
     OR NEW.snapshot->>'voucherNumber' IS DISTINCT FROM NEW.voucher_number
     OR NEW.snapshot->>'currency' IS DISTINCT FROM src.currency
     OR NEW.snapshot->>'amount' IS DISTINCT FROM src.amount::text THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_VOUCHER_INVALID';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commercial_numbering_issues i
                  WHERE i.tenant_id = NEW.tenant_id AND i.module = 'ACCOUNT_VOUCHER' AND i.number = NEW.voucher_number) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_VOUCHER_INVALID';
  END IF;
  NEW.snapshot_sha256 := encode(sha256(convert_to(NEW.snapshot::text, 'UTF8')), 'hex');
  NEW.issued_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_transfer_voucher_guard_169 ON customer_account_transfer_vouchers;
CREATE TRIGGER customer_account_transfer_voucher_guard_169 BEFORE INSERT ON customer_account_transfer_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_transfer_voucher_guard_169();
DROP TRIGGER IF EXISTS customer_account_transfer_vouchers_immutable_169 ON customer_account_transfer_vouchers;
CREATE TRIGGER customer_account_transfer_vouchers_immutable_169 BEFORE UPDATE OR DELETE ON customer_account_transfer_vouchers
  FOR EACH ROW EXECUTE FUNCTION customer_account_transfer_immutable_169();
DROP TRIGGER IF EXISTS customer_account_transfer_vouchers_no_truncate_169 ON customer_account_transfer_vouchers;
CREATE TRIGGER customer_account_transfer_vouchers_no_truncate_169 BEFORE TRUNCATE ON customer_account_transfer_vouchers
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_transfer_immutable_169();

-- La serie MOV es una sola: un número no se repite entre depósitos, retiros,
-- reversos y transferencias. Mismo cerrojo que la guarda de comprobantes 165.
-- Guarda adicional; las guardas existentes de cada comprobante no cambian.
CREATE OR REPLACE FUNCTION account_voucher_number_unique_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text || ':' || NEW.voucher_number, 165));
  IF EXISTS (SELECT 1 FROM public.customer_account_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     OR EXISTS (SELECT 1 FROM public.customer_account_withdrawal_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     OR EXISTS (SELECT 1 FROM public.customer_account_operation_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number)
     OR EXISTS (SELECT 1 FROM public.customer_account_transfer_vouchers WHERE tenant_id = NEW.tenant_id AND voucher_number = NEW.voucher_number) THEN
    RAISE EXCEPTION 'ACCOUNT_VOUCHER_DUPLICATE';
  END IF;
  RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['customer_account_vouchers','customer_account_withdrawal_vouchers',
                           'customer_account_operation_vouchers','customer_account_transfer_vouchers'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS zz_account_voucher_number_unique_169 ON public.%I', t);
    EXECUTE format('CREATE TRIGGER zz_account_voucher_number_unique_169 BEFORE INSERT ON public.%I
      FOR EACH ROW EXECUTE FUNCTION public.account_voucher_number_unique_169()', t);
  END LOOP;
END $$;

-- 8. Subledger: un hecho contable respalda un solo movimiento, salvo el par de
--    una transferencia o de su reverso (débito y crédito en cuentas distintas,
--    mismo origen). Sustituye al índice único 162 con una garantía igual para
--    todo tipo no transferencia y dos movimientos como máximo por hecho.
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_movements_accounting_event_169
  ON customer_account_movements (tenant_id, accounting_event_id)
  WHERE accounting_event_id IS NOT NULL AND movement_type NOT IN ('TRANSFER_IN','TRANSFER_OUT');
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_movements_transfer_event_169
  ON customer_account_movements (tenant_id, accounting_event_id, direction)
  WHERE accounting_event_id IS NOT NULL AND movement_type IN ('TRANSFER_IN','TRANSFER_OUT');
DROP INDEX IF EXISTS customer_account_movements_accounting_event_162;

CREATE OR REPLACE FUNCTION customer_account_movement_shared_event_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE other record; operation varchar(30);
BEGIN
  IF NEW.movement_type IN ('TRANSFER_IN','TRANSFER_OUT') THEN
    IF NEW.source_type IS DISTINCT FROM (CASE WHEN NEW.reversal_of IS NULL THEN 'customer_account_transfer'
                                              ELSE 'customer_account_transfer_reversal' END)
       OR NEW.source_id IS NULL OR NEW.accounting_event_id IS NULL THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_TRANSFER_SOURCE_INVALID';
    END IF;
    SELECT e.operation_type INTO operation FROM public.accounting_events e
     WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.accounting_event_id;
    IF operation IS DISTINCT FROM 'CUSTOMER_ACCOUNT_TRANSFER' THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_TRANSFER_SOURCE_INVALID';
    END IF;
  END IF;
  IF NEW.accounting_event_id IS NULL THEN RETURN NEW; END IF;
  FOR other IN SELECT m.* FROM public.customer_account_movements m
                WHERE m.tenant_id = NEW.tenant_id AND m.accounting_event_id = NEW.accounting_event_id LOOP
    IF NEW.movement_type NOT IN ('TRANSFER_IN','TRANSFER_OUT') OR other.movement_type NOT IN ('TRANSFER_IN','TRANSFER_OUT')
       OR other.movement_type = NEW.movement_type OR other.direction = NEW.direction OR other.account_id = NEW.account_id
       OR other.source_type IS DISTINCT FROM NEW.source_type OR other.source_id IS DISTINCT FROM NEW.source_id
       OR (other.reversal_of IS NULL) <> (NEW.reversal_of IS NULL) THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_ACCOUNTING_SHARED';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_movement_shared_event_169 ON customer_account_movements;
CREATE TRIGGER customer_account_movement_shared_event_169 BEFORE INSERT ON customer_account_movements
  FOR EACH ROW EXECUTE FUNCTION customer_account_movement_shared_event_169();

-- El débito compensatorio de un reverso de transferencia consume su reserva del destino.
ALTER TABLE customer_account_movements DROP CONSTRAINT IF EXISTS account_reversal_reserve_link_165;
ALTER TABLE customer_account_movements ADD CONSTRAINT account_reversal_reserve_link_165 CHECK(
 reversal_of IS NULL OR consumed_hold_id IS NULL
 OR (source_type='account_cash_reversal' AND movement_type='CASH_DEPOSIT' AND direction='DEBIT')
 OR (source_type='customer_account_transfer_reversal' AND movement_type='TRANSFER_IN' AND direction='DEBIT'));

-- 9. Componentes protegidos extendidos para transferencias. Cada función se
--    reemplaza con su texto vigente (165/144) y un único cambio señalado «169».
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
    WHEN 'accounting_year_close' THEN EXISTS (SELECT 1 FROM public.accounting_fiscal_year_closes WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'accounting_adoption' THEN EXISTS (SELECT 1 FROM public.accounting_adoptions WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'customer_account_transfer' THEN EXISTS (SELECT 1 FROM public.customer_account_transfers WHERE tenant_id = p_tenant_id AND id = p_source_id)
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
  IF public.account_liability_controlled_165(NEW.tenant_id,NEW.account_id) THEN
    SELECT source_type, operation_type INTO origen, operacion FROM public.accounting_journal_entries
      WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id;
    -- 169: además del depósito y el retiro (origen Caja), solo la transferencia interna.
    IF NOT coalesce((origen = 'cash_movement' AND operacion IN ('CUSTOMER_ACCOUNT_DEPOSIT','CUSTOMER_ACCOUNT_WITHDRAWAL'))
                    OR (origen = 'customer_account_transfer' AND operacion = 'CUSTOMER_ACCOUNT_TRANSFER'), false) THEN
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
   AND oc.account_id=r.origin_account_id AND dd.reversal_of IS NOT NULL AND oc.reversal_of IS NOT NULL))))))
$$;

CREATE OR REPLACE FUNCTION customer_account_movement_guard_162() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account record;
  kind record;
  original record;
  hold record;
  event record;
  ledger numeric;
  held numeric;
  minimum numeric;
BEGIN
  -- Todas las operaciones sobre los fondos de una cuenta se serializan aquí.
  SELECT a.id, a.status, a.restriction, a.currency INTO account
    FROM public.customer_accounts a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id FOR UPDATE;
  IF account.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_FOUND';
  END IF;
  SELECT t.* INTO kind FROM public.account_movement_types t WHERE t.code = NEW.movement_type;
  IF kind.code IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_MOVEMENT_TYPE_NOT_ENABLED';
  END IF;
  -- La fecha operativa nunca es posterior al día local de la empresa.
  IF NEW.operational_date > (SELECT (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date
                               FROM public.organizations o WHERE o.id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'ACCOUNT_MOVEMENT_DATE_INVALID';
  END IF;
  IF NEW.currency <> account.currency THEN
    RAISE EXCEPTION 'ACCOUNT_MOVEMENT_CURRENCY_MISMATCH';
  END IF;
  IF NEW.reversal_of IS NULL THEN
    IF kind.status <> 'ENABLED' THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_TYPE_NOT_ENABLED';
    END IF;
    IF NEW.direction <> kind.direction THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_DIRECTION_INVALID';
    END IF;
    IF account.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE';
    END IF;
    IF (NEW.direction = 'CREDIT' AND account.restriction IN ('NO_CREDITS','TOTAL'))
       OR (NEW.direction = 'DEBIT' AND account.restriction IN ('NO_DEBITS','TOTAL')) THEN
      RAISE EXCEPTION 'ACCOUNT_RESTRICTED';
    END IF;
  ELSE
    -- Compensación: mismo tipo, cuenta, importe y moneda, sentido opuesto;
    -- una sola por movimiento y nunca de otra compensación.
    SELECT m.* INTO original FROM public.customer_account_movements m
     WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.reversal_of;
    IF original.id IS NULL OR original.account_id <> NEW.account_id OR original.movement_type <> NEW.movement_type
       OR original.amount <> NEW.amount OR original.currency <> NEW.currency OR original.reversal_of IS NOT NULL
       OR original.direction = NEW.direction THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_REVERSAL_INVALID';
    END IF;
    IF EXISTS (SELECT 1 FROM public.customer_account_movements m
                WHERE m.tenant_id = NEW.tenant_id AND m.reversal_of = NEW.reversal_of) THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_ALREADY_REVERSED';
    END IF;
    IF account.status NOT IN ('ACTIVE','SUSPENDED') THEN
      RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE';
    END IF;
  END IF;
  -- Ningún movimiento monetario sin su hecho contable en la misma moneda e importe.
  IF kind.requires_accounting_event THEN
    IF NEW.accounting_event_id IS NULL THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_ACCOUNTING_REQUIRED';
    END IF;
  END IF;
  IF NEW.accounting_event_id IS NOT NULL THEN
    SELECT e.currency, e.amount INTO event FROM public.accounting_events e
     WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.accounting_event_id;
    IF event.currency IS DISTINCT FROM NEW.currency OR event.amount IS DISTINCT FROM NEW.amount THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_ACCOUNTING_MISMATCH';
    END IF;
  END IF;
  IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.created_by) THEN
    RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
  END IF;
  SELECT COALESCE(max(m.sequence), 0) + 1 INTO NEW.sequence FROM public.customer_account_movements m
   WHERE m.tenant_id = NEW.tenant_id AND m.account_id = NEW.account_id;
  NEW.recorded_at := CURRENT_TIMESTAMP;
  IF NEW.direction = 'DEBIT' THEN
    ledger := public.customer_account_ledger_balance_162(NEW.tenant_id, NEW.account_id);
    IF NEW.consumed_hold_id IS NOT NULL THEN
      SELECT h.* INTO hold FROM public.customer_account_holds h
       WHERE h.tenant_id = NEW.tenant_id AND h.id = NEW.consumed_hold_id FOR UPDATE;
      IF hold.id IS NULL OR hold.account_id <> NEW.account_id OR hold.kind <> 'OPERATIONAL' OR hold.status <> 'ACTIVE'
         OR (hold.expires_at IS NOT NULL AND hold.expires_at <= CURRENT_TIMESTAMP) OR hold.amount <> NEW.amount THEN
        RAISE EXCEPTION 'ACCOUNT_HOLD_NOT_CONSUMABLE';
      END IF;
    END IF;
    -- 169: el reverso de una transferencia también exige disponible (consume su reserva del destino).
    IF NEW.reversal_of IS NOT NULL AND NEW.source_type NOT IN ('account_cash_reversal','customer_account_transfer_reversal') THEN
      -- Una compensación nunca deja el saldo contable negativo (sin sobregiro).
      IF ledger - NEW.amount < 0 THEN
        RAISE EXCEPTION 'ACCOUNT_INSUFFICIENT_FUNDS';
      END IF;
    ELSE
      held := public.customer_account_held_balance_162(NEW.tenant_id, NEW.account_id, NEW.consumed_hold_id);
      minimum := public.customer_account_minimum_balance_162(NEW.tenant_id, NEW.account_id);
      IF ledger - NEW.amount - held - minimum < 0 THEN
        RAISE EXCEPTION 'ACCOUNT_INSUFFICIENT_FUNDS';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;


-- 11. Al COMMIT: una transferencia ejecutada tiene exactamente su débito, su
--     crédito, su hecho, un asiento de dos líneas de pasivo, su reserva consumida
--     y su comprobante; ninguna pieza de transferencia existe sin su operación.
CREATE OR REPLACE FUNCTION customer_account_transfer_complete_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE t record; dm record; cm record; ev record; ln record;
BEGIN
  SELECT * INTO t FROM public.customer_account_transfers WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  IF t.status = 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_INCOMPLETE'; END IF;
  IF t.status IN ('REJECTED','CANCELLED','EXPIRED') AND t.hold_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.customer_account_holds WHERE tenant_id = t.tenant_id AND id = t.hold_id AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_RESERVE_NOT_RELEASED';
  END IF;
  IF t.status <> 'EXECUTED' THEN RETURN NULL; END IF;
  SELECT * INTO dm FROM public.customer_account_movements WHERE tenant_id = t.tenant_id AND id = t.debit_movement_id;
  SELECT * INTO cm FROM public.customer_account_movements WHERE tenant_id = t.tenant_id AND id = t.credit_movement_id;
  SELECT * INTO ev FROM public.accounting_events WHERE tenant_id = t.tenant_id AND id = t.accounting_event_id;
  IF dm.id IS NULL OR dm.account_id <> t.origin_account_id OR dm.movement_type <> 'TRANSFER_OUT' OR dm.direction <> 'DEBIT'
     OR dm.amount <> t.amount OR dm.currency <> t.currency OR dm.accounting_event_id IS DISTINCT FROM t.accounting_event_id
     OR dm.source_type <> 'customer_account_transfer' OR dm.source_id IS DISTINCT FROM t.id OR dm.reversal_of IS NOT NULL
     OR dm.created_by <> t.executed_by OR dm.operational_date <> t.operational_date
     OR dm.consumed_hold_id IS DISTINCT FROM t.hold_id THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_SUBLEDGER_MISMATCH';
  END IF;
  IF cm.id IS NULL OR cm.account_id <> t.destination_account_id OR cm.movement_type <> 'TRANSFER_IN' OR cm.direction <> 'CREDIT'
     OR cm.amount <> t.amount OR cm.currency <> t.currency OR cm.accounting_event_id IS DISTINCT FROM t.accounting_event_id
     OR cm.source_type <> 'customer_account_transfer' OR cm.source_id IS DISTINCT FROM t.id OR cm.reversal_of IS NOT NULL
     OR cm.created_by <> t.executed_by OR cm.operational_date <> t.operational_date OR cm.consumed_hold_id IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_SUBLEDGER_MISMATCH';
  END IF;
  IF ev.id IS NULL OR ev.operation_type <> 'CUSTOMER_ACCOUNT_TRANSFER' OR ev.source_type <> 'customer_account_transfer'
     OR ev.source_id IS DISTINCT FROM t.id OR ev.amount <> t.amount OR ev.currency <> t.currency
     OR ev.business_date <> t.operational_date OR ev.reversal_of_event_id IS NOT NULL
     OR ev.status NOT IN ('POSTED','REVERSED') OR ev.journal_entry_id IS DISTINCT FROM t.journal_entry_id THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_ACCOUNTING_MISMATCH';
  END IF;
  -- Pasivo a pasivo, nada más: dos líneas de cuentas de depósitos de clientes, una a cada lado.
  SELECT count(*) AS lines,
         count(*) FILTER (WHERE NOT public.account_liability_controlled_165(l.tenant_id, l.account_id)) AS foreign_lines,
         coalesce(sum(l.amount) FILTER (WHERE l.direction = 'DEBIT' AND l.branch_id = t.branch_id), 0) AS debits,
         coalesce(sum(l.amount) FILTER (WHERE l.direction = 'CREDIT' AND l.branch_id = t.branch_id), 0) AS credits
    INTO ln FROM public.accounting_journal_lines l WHERE l.tenant_id = t.tenant_id AND l.entry_id = t.journal_entry_id;
  IF ln.lines <> 2 OR ln.foreign_lines <> 0 OR ln.debits <> t.amount OR ln.credits <> t.amount THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_ACCOUNTING_MISMATCH';
  END IF;
  IF t.hold_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.customer_account_holds h
       WHERE h.tenant_id = t.tenant_id AND h.id = t.hold_id AND h.status = 'CONSUMED' AND h.consumed_movement_id = dm.id) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_RESERVE_REQUIRED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_transfer_vouchers v
                  WHERE v.tenant_id = t.tenant_id AND v.transfer_id = t.id AND v.document_type = 'ACCOUNT_TRANSFER') THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_VOUCHER_REQUIRED';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_transfer_complete_169 ON customer_account_transfers;
CREATE CONSTRAINT TRIGGER customer_account_transfer_complete_169 AFTER INSERT OR UPDATE ON customer_account_transfers
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_transfer_complete_169();

-- Un reverso ejecutado compensa ambos movimientos con el asiento inverso del
-- hecho original, consume la reserva del destino y emite su comprobante.
CREATE OR REPLACE FUNCTION customer_account_transfer_reversal_complete_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r record; t record; dd record; oc record; ev record; ln record;
BEGIN
  SELECT * INTO r FROM public.customer_account_transfer_reversals WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  IF r.status IN ('REJECTED','CANCELLED','EXPIRED') AND r.hold_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.customer_account_holds WHERE tenant_id = r.tenant_id AND id = r.hold_id AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_RESERVE_NOT_RELEASED';
  END IF;
  IF r.status <> 'EXECUTED' THEN RETURN NULL; END IF;
  SELECT * INTO t FROM public.customer_account_transfers WHERE tenant_id = r.tenant_id AND id = r.transfer_id;
  SELECT * INTO dd FROM public.customer_account_movements WHERE tenant_id = r.tenant_id AND id = r.debit_movement_id;
  SELECT * INTO oc FROM public.customer_account_movements WHERE tenant_id = r.tenant_id AND id = r.credit_movement_id;
  SELECT * INTO ev FROM public.accounting_events WHERE tenant_id = r.tenant_id AND id = r.accounting_event_id;
  IF t.status IS DISTINCT FROM 'EXECUTED' OR dd.id IS NULL OR oc.id IS NULL OR ev.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_INCOMPLETE';
  END IF;
  IF dd.account_id <> t.destination_account_id OR dd.movement_type <> 'TRANSFER_IN' OR dd.direction <> 'DEBIT'
     OR dd.reversal_of IS DISTINCT FROM t.credit_movement_id OR dd.amount <> r.amount
     OR dd.accounting_event_id IS DISTINCT FROM ev.id OR dd.source_type <> 'customer_account_transfer_reversal'
     OR dd.source_id IS DISTINCT FROM r.id OR dd.consumed_hold_id IS DISTINCT FROM r.hold_id
     OR dd.created_by <> r.executed_by OR dd.operational_date <> r.operational_date
     OR oc.account_id <> t.origin_account_id OR oc.movement_type <> 'TRANSFER_OUT' OR oc.direction <> 'CREDIT'
     OR oc.reversal_of IS DISTINCT FROM t.debit_movement_id OR oc.amount <> r.amount
     OR oc.accounting_event_id IS DISTINCT FROM ev.id OR oc.source_type <> 'customer_account_transfer_reversal'
     OR oc.source_id IS DISTINCT FROM r.id OR oc.consumed_hold_id IS NOT NULL
     OR oc.created_by <> r.executed_by OR oc.operational_date <> r.operational_date THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_SUBLEDGER_MISMATCH';
  END IF;
  IF ev.reversal_of_event_id IS DISTINCT FROM t.accounting_event_id OR ev.status <> 'POSTED'
     OR ev.operation_type <> 'CUSTOMER_ACCOUNT_TRANSFER' OR ev.source_type <> 'customer_account_transfer'
     OR ev.source_id IS DISTINCT FROM t.id OR ev.amount <> r.amount OR ev.currency <> r.currency
     OR ev.business_date <> r.operational_date OR ev.journal_entry_id IS DISTINCT FROM r.journal_entry_id
     OR NOT EXISTS (SELECT 1 FROM public.accounting_events o WHERE o.tenant_id = r.tenant_id AND o.id = t.accounting_event_id
                     AND o.status = 'REVERSED' AND o.reversed_by_event_id = ev.id) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_ACCOUNTING_MISMATCH';
  END IF;
  SELECT count(*) AS lines,
         count(*) FILTER (WHERE NOT public.account_liability_controlled_165(l.tenant_id, l.account_id)) AS foreign_lines,
         coalesce(sum(l.amount) FILTER (WHERE l.direction = 'DEBIT'), 0) AS debits,
         coalesce(sum(l.amount) FILTER (WHERE l.direction = 'CREDIT'), 0) AS credits
    INTO ln FROM public.accounting_journal_lines l WHERE l.tenant_id = r.tenant_id AND l.entry_id = r.journal_entry_id;
  IF ln.lines <> 2 OR ln.foreign_lines <> 0 OR ln.debits <> r.amount OR ln.credits <> r.amount THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_ACCOUNTING_MISMATCH';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_holds h WHERE h.tenant_id = r.tenant_id AND h.id = r.hold_id
                  AND h.status = 'CONSUMED' AND h.consumed_movement_id = dd.id) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_RESERVE_REQUIRED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_transfer_vouchers v WHERE v.tenant_id = r.tenant_id
                  AND v.reversal_id = r.id AND v.document_type = 'ACCOUNT_TRANSFER_REVERSAL') THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_VOUCHER_REQUIRED';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_transfer_reversal_complete_169 ON customer_account_transfer_reversals;
CREATE CONSTRAINT TRIGGER customer_account_transfer_reversal_complete_169 AFTER INSERT OR UPDATE ON customer_account_transfer_reversals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_transfer_reversal_complete_169();

-- Ningún movimiento, hecho ni reserva de transferencia existe sin su operación ejecutada (o su solicitud).
CREATE OR REPLACE FUNCTION customer_account_transfer_links_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF TG_TABLE_NAME = 'customer_account_movements' THEN
    IF NEW.reversal_of IS NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.customer_account_transfers t WHERE t.tenant_id = NEW.tenant_id
                      AND t.status = 'EXECUTED' AND NEW.id IN (t.debit_movement_id, t.credit_movement_id)) THEN
        RAISE EXCEPTION 'ACCOUNT_TRANSFER_INCOMPLETE';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_transfer_reversals r WHERE r.tenant_id = NEW.tenant_id
                       AND r.status = 'EXECUTED' AND NEW.id IN (r.debit_movement_id, r.credit_movement_id)) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_INCOMPLETE';
    END IF;
  ELSIF TG_TABLE_NAME = 'accounting_events' THEN
    IF NEW.reversal_of_event_id IS NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.customer_account_transfers t WHERE t.tenant_id = NEW.tenant_id
                      AND t.status = 'EXECUTED' AND t.accounting_event_id = NEW.id) THEN
        RAISE EXCEPTION 'ACCOUNT_TRANSFER_INCOMPLETE';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_transfer_reversals r WHERE r.tenant_id = NEW.tenant_id
                       AND r.status = 'EXECUTED' AND r.accounting_event_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_INCOMPLETE';
    END IF;
  ELSIF NEW.source_type = 'customer_account_transfer' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_transfers t WHERE t.tenant_id = NEW.tenant_id AND t.hold_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_INCOMPLETE';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.customer_account_transfer_reversals r WHERE r.tenant_id = NEW.tenant_id AND r.hold_id = NEW.id) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_REVERSAL_INCOMPLETE';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_transfer_movement_complete_169 ON customer_account_movements;
CREATE CONSTRAINT TRIGGER customer_account_transfer_movement_complete_169 AFTER INSERT ON customer_account_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type IN ('TRANSFER_IN','TRANSFER_OUT'))
  EXECUTE FUNCTION customer_account_transfer_links_169();
DROP TRIGGER IF EXISTS customer_account_transfer_event_complete_169 ON accounting_events;
CREATE CONSTRAINT TRIGGER customer_account_transfer_event_complete_169 AFTER INSERT ON accounting_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.operation_type = 'CUSTOMER_ACCOUNT_TRANSFER')
  EXECUTE FUNCTION customer_account_transfer_links_169();
DROP TRIGGER IF EXISTS customer_account_transfer_hold_complete_169 ON customer_account_holds;
CREATE CONSTRAINT TRIGGER customer_account_transfer_hold_complete_169 AFTER INSERT ON customer_account_holds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.source_type IN ('customer_account_transfer','customer_account_transfer_reversal'))
  EXECUTE FUNCTION customer_account_transfer_links_169();

-- 12. Vencimiento de solicitudes y sus reservas. Mismo orden de bloqueos que la
--     API: solicitud → cuenta → reserva. Lo llaman la API y el worker existente.
CREATE OR REPLACE FUNCTION customer_account_transfers_expire_169(p_tenant uuid, p_limit integer DEFAULT 100) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT id, origin_account_id AS account_id, hold_id FROM public.customer_account_transfers WHERE tenant_id = p_tenant
            AND status IN ('PENDING','APPROVED') AND expires_at <= CURRENT_TIMESTAMP ORDER BY expires_at, id
            LIMIT least(greatest(p_limit, 1), 500) FOR UPDATE SKIP LOCKED LOOP
    PERFORM 1 FROM public.customer_accounts WHERE tenant_id = p_tenant AND id = r.account_id FOR UPDATE;
    UPDATE public.customer_account_holds SET status = 'EXPIRED', version = version + 1
     WHERE tenant_id = p_tenant AND id = r.hold_id AND status = 'ACTIVE';
    UPDATE public.customer_account_transfers SET status = 'EXPIRED', version = version + 1 WHERE tenant_id = p_tenant AND id = r.id;
    INSERT INTO public.audit_logs(tenant_id, user_id, action, entity_type, entity_id, metadata)
    VALUES (p_tenant, NULL, 'ACCOUNT_TRANSFER_EXPIRED', 'customer-account', r.account_id,
            jsonb_build_object('transferId', r.id, 'worker', 'account-operations'));
    n := n + 1;
  END LOOP;
  FOR r IN SELECT id, destination_account_id AS account_id, hold_id FROM public.customer_account_transfer_reversals
            WHERE tenant_id = p_tenant AND status IN ('PENDING','APPROVED') AND expires_at <= CURRENT_TIMESTAMP
            ORDER BY expires_at, id LIMIT least(greatest(p_limit, 1), 500) FOR UPDATE SKIP LOCKED LOOP
    PERFORM 1 FROM public.customer_accounts WHERE tenant_id = p_tenant AND id = r.account_id FOR UPDATE;
    UPDATE public.customer_account_holds SET status = 'EXPIRED', version = version + 1
     WHERE tenant_id = p_tenant AND id = r.hold_id AND status = 'ACTIVE';
    UPDATE public.customer_account_transfer_reversals SET status = 'EXPIRED', version = version + 1
     WHERE tenant_id = p_tenant AND id = r.id;
    INSERT INTO public.audit_logs(tenant_id, user_id, action, entity_type, entity_id, metadata)
    VALUES (p_tenant, NULL, 'ACCOUNT_TRANSFER_REVERSAL_EXPIRED', 'customer-account', r.account_id,
            jsonb_build_object('reversalId', r.id, 'worker', 'account-operations'));
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- 13. Aislamiento por empresa.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['customer_account_transfers','customer_account_transfer_reversals',
                           'customer_account_transfer_events','customer_account_transfer_vouchers'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
  END LOOP;
END $$;

-- 14. Contrato de esquema verificable también sobre una restauración consolidada
--     (sustituye, para 169 en adelante, la aserción de 167 de que solo depósitos y
--     retiros estaban habilitados; todo lo demás de 167 se conserva).
CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_169() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['customer_account_operations','customer_account_operation_events','customer_account_operation_vouchers',
                           'customer_account_transfers','customer_account_transfer_reversals','customer_account_transfer_events',
                           'customer_account_transfer_vouchers'] LOOP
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
        'customer_account_transfer_hold_complete_169')
      AND tgenabled = 'O' AND tgdeferrable AND tginitdeferred) <> 12 THEN
    RAISE EXCEPTION 'Incomplete financial guard inventory';
  END IF;
  IF position('account_liability_controlled_165' IN pg_get_functiondef('public.accounting_line_guard_124()'::regprocedure)) = 0
     OR position('CUSTOMER_ACCOUNT_TRANSFER' IN pg_get_functiondef('public.accounting_line_guard_124()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Missing liability protection';
  END IF;
  IF position('customer_account_transfer_reversals' IN pg_get_functiondef('public.account_liability_entry_valid_165(uuid,uuid)'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'Missing transfer liability provenance'; END IF;
  IF position('customer_account_transfer_reversal' IN pg_get_functiondef('public.customer_account_movement_guard_162()'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'Missing transfer reversal funds rule'; END IF;
  IF to_regclass('public.customer_account_movements_accounting_event_162') IS NOT NULL
     OR to_regclass('public.customer_account_movements_accounting_event_169') IS NULL
     OR to_regclass('public.customer_account_movements_transfer_event_169') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'customer_account_movement_shared_event_169' AND tgenabled = 'O')
  THEN RAISE EXCEPTION 'Movement accounting uniqueness incomplete'; END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgname = 'zz_account_voucher_number_unique_169' AND tgenabled = 'O') <> 4
  THEN RAISE EXCEPTION 'Voucher series uniqueness incomplete'; END IF;
  IF EXISTS (SELECT 1 FROM public.account_movement_types
              WHERE code NOT IN ('CASH_DEPOSIT','CASH_WITHDRAWAL','TRANSFER_IN','TRANSFER_OUT') AND status = 'ENABLED'
                AND code NOT LIKE 'TEST\_%') THEN
    RAISE EXCEPTION 'Unexpected monetary feature enabled';
  END IF;
  IF position('reversal_of IS NOT NULL' IN pg_get_triggerdef((SELECT oid FROM pg_trigger WHERE tgname = 'account_reversal_movement_complete_165'))) = 0
  THEN RAISE EXCEPTION 'Missing compensating movement completeness'; END IF;
  IF position('cashOperationCode' IN pg_get_functiondef('public.account_operation_voucher_guard_165()'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'Missing voucher consistency'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name IN ('loans','payments','payment_allocations','loan_installments','loan_disbursements')
               AND column_name = 'account_id') THEN
    RAISE EXCEPTION 'Loans must not reference customer accounts';
  END IF;
END $$;

-- 15. Habilitación: los dos tipos de transferencia pasan de RESERVED a ENABLED.
UPDATE account_movement_types SET status = 'ENABLED' WHERE code IN ('TRANSFER_IN','TRANSFER_OUT') AND status = 'RESERVED';

INSERT INTO schema_migrations(version, name) VALUES (169, 'customer_accounts_transfers') ON CONFLICT (version) DO NOTHING;
COMMIT;
