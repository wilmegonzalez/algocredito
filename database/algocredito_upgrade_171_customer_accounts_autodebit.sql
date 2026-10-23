-- Cuentas de Clientes, fase 2G (171): débitos automáticos de cuotas desde cuentas.
--
-- Autorización del propietario (2026-10-21): «AUTORIZO implementar la Fase 2G:
-- DÉBITOS AUTOMÁTICOS DE CUOTAS DESDE CUENTAS DE CLIENTES» y «AUTORIZO
-- exclusivamente las extensiones mínimas necesarias para integrar el scheduler
-- de débitos con los contratos financieros existentes».
--
-- El titular autoriza en persona (mandato) que las cuotas de un préstamo suyo se
-- paguen desde una cuenta suya cuando vencen. El cobro es el de la fase 2F: una
-- operación de `customer_account_loan_payments` (origen AUTO_DEBIT) que ejecuta el
-- cobro canónico de Préstamos con la cuenta como fuente de fondos, en una sola
-- transacción. Lo inicia un ejecutor técnico sin credenciales (no un usuario
-- humano) y solo con un mandato vigente; el importe lo decide el motor de
-- préstamos al ejecutar. Sin Caja, CJ ni EG. No cambian amortización, interés,
-- mora, reparto, cobros manuales ni movimientos físicos de Caja.
--
-- Componentes protegidos que se extienden (mismo nombre, valores previos
-- preservados): canal de cobro (valor AUTO_DEBIT, solo con débito a cuenta),
-- forma del cobro desde cuenta (170), guarda de la operación de cobro desde
-- cuenta (170: rama del origen automático), método de autorización de esa
-- operación y política del producto (bandera nueva). Ningún préstamo referencia
-- cuentas ni mandatos.

-- 1. Canal de cobro: AUTO_DEBIT solo existe en un cobro desde cuenta.
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_payment_channel_valid_048;
ALTER TABLE payments ADD CONSTRAINT payments_payment_channel_valid_048 CHECK (
  payment_channel IN ('IN_PERSON', 'BANK', 'CARD_NETWORK', 'CHECK', 'DIGITAL', 'OTHER', 'AUTO_DEBIT')
);
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_account_debit_170;
ALTER TABLE payments ADD CONSTRAINT payments_account_debit_170 CHECK (
  ((method::text = 'CUSTOMER_ACCOUNT') = (cash_link_status = 'ACCOUNT_DEBIT'))
  AND (cash_link_status <> 'ACCOUNT_DEBIT'
       OR (cash_session_id IS NULL AND cash_register_id IS NULL AND payment_channel IN ('IN_PERSON', 'AUTO_DEBIT')))
  -- 171: el canal automático es exclusivo del débito a cuenta.
  AND (payment_channel <> 'AUTO_DEBIT' OR cash_link_status = 'ACCOUNT_DEBIT')
);

-- 2. Política del producto: los débitos automáticos se habilitan por versión y
--    exigen que el producto admita pagos de préstamos (170).
ALTER TABLE account_product_versions ADD COLUMN IF NOT EXISTS loan_autodebit_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE account_product_versions DROP CONSTRAINT IF EXISTS account_product_loan_autodebit_policy_171;
ALTER TABLE account_product_versions ADD CONSTRAINT account_product_loan_autodebit_policy_171 CHECK (
  NOT loan_autodebit_enabled OR loan_payments_enabled);

-- 3. Configuración por empresa. Sin fila: deshabilitado. La ventana es local de la
--    empresa (zona de `organizations.timezone`), no UTC.
CREATE TABLE IF NOT EXISTS customer_account_autodebit_settings (
  tenant_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT false,
  window_start time NOT NULL,
  window_end time NOT NULL,
  retry_interval_minutes integer NOT NULL CHECK (retry_interval_minutes BETWEEN 15 AND 1440),
  max_attempts integer NOT NULL CHECK (max_attempts BETWEEN 1 AND 10),
  weekend_policy varchar(20) NOT NULL CHECK (weekend_policy IN ('SAME_DAY','NEXT_BUSINESS_DAY')),
  include_overdue boolean NOT NULL DEFAULT true,
  max_catch_up_days integer NOT NULL CHECK (max_catch_up_days BETWEEN 0 AND 30),
  mandate_approval_required boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (window_start < window_end)
);

-- 4. Mandatos. Un cambio material (cuenta, préstamo, límite, vigencia) es un mandato
--    nuevo: estas columnas no se editan.
CREATE TABLE IF NOT EXISTS customer_account_autodebit_mandates (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  client_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  scope varchar(24) NOT NULL CHECK (scope = 'DUE_INSTALLMENTS'),
  max_amount numeric(18,2) CHECK (max_amount IS NULL OR max_amount > 0),
  start_date date NOT NULL,
  end_date date CHECK (end_date IS NULL OR end_date >= start_date),
  consent_method varchar(24) NOT NULL CHECK (consent_method IN ('SIGNED_FORM_DIGITIZED','SIGNED_FORM_ARCHIVED')),
  consent_reference varchar(120) NOT NULL CHECK (length(btrim(consent_reference)) >= 3),
  evidence_document_id uuid,
  archive_location varchar(200),
  consent_notes varchar(500),
  identity_document_type varchar(20) NOT NULL,
  identity_document_last4 varchar(4) NOT NULL CHECK (identity_document_last4 ~ '^[0-9A-Za-z]{1,4}$'),
  requires_approval boolean NOT NULL,
  status varchar(20) NOT NULL CHECK (status IN ('PENDING_APPROVAL','ACTIVE','SUSPENDED','REVOKED','EXPIRED','REJECTED')),
  registered_by uuid NOT NULL REFERENCES users(id),
  registered_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_reason varchar(1000),
  suspended_by uuid REFERENCES users(id),
  suspended_at timestamptz,
  suspension_reason varchar(1000),
  reactivated_by uuid REFERENCES users(id),
  reactivated_at timestamptz,
  revoked_by uuid REFERENCES users(id),
  revoked_at timestamptz,
  revocation_reason varchar(1000),
  expired_at timestamptz,
  replaces_mandate_id uuid,
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  -- Una referencia documental respalda un solo mandato.
  UNIQUE (tenant_id, consent_reference),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_document_id) REFERENCES loan_supporting_documents(tenant_id, id),
  FOREIGN KEY (tenant_id, replaces_mandate_id) REFERENCES customer_account_autodebit_mandates(tenant_id, id),
  CHECK ((consent_method = 'SIGNED_FORM_DIGITIZED') = (evidence_document_id IS NOT NULL)),
  CHECK ((consent_method = 'SIGNED_FORM_ARCHIVED') = (archive_location IS NOT NULL AND length(btrim(archive_location)) >= 3)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (decided_by IS NULL OR decided_by <> registered_by),
  CHECK (status <> 'REJECTED' OR length(btrim(coalesce(decision_reason, ''))) >= 3),
  CHECK ((suspended_by IS NULL) = (suspended_at IS NULL)),
  CHECK (status <> 'SUSPENDED' OR (suspended_by IS NOT NULL AND length(btrim(coalesce(suspension_reason, ''))) >= 3)),
  CHECK ((reactivated_by IS NULL) = (reactivated_at IS NULL)),
  CHECK ((status = 'REVOKED') = (revoked_by IS NOT NULL)),
  CHECK ((revoked_by IS NULL) = (revoked_at IS NULL)),
  CHECK (status <> 'REVOKED' OR length(btrim(coalesce(revocation_reason, ''))) >= 3),
  CHECK ((status = 'EXPIRED') = (expired_at IS NOT NULL)),
  CHECK (requires_approval OR status <> 'PENDING_APPROVAL')
);
-- Un solo mandato vivo por préstamo: nunca dos cuentas debitando la misma cuota.
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_autodebit_mandates_live_loan_171
  ON customer_account_autodebit_mandates (tenant_id, loan_id) WHERE status IN ('PENDING_APPROVAL','ACTIVE','SUSPENDED');
CREATE INDEX IF NOT EXISTS customer_account_autodebit_mandates_account_171
  ON customer_account_autodebit_mandates (tenant_id, account_id, status);
CREATE INDEX IF NOT EXISTS customer_account_autodebit_mandates_status_171
  ON customer_account_autodebit_mandates (tenant_id, status);

CREATE TABLE IF NOT EXISTS customer_account_autodebit_mandate_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  mandate_id uuid NOT NULL,
  from_status varchar(20),
  to_status varchar(20) NOT NULL,
  actor_id uuid REFERENCES users(id),
  reason varchar(1000),
  version integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id, mandate_id) REFERENCES customer_account_autodebit_mandates(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS customer_account_autodebit_mandate_events_mandate_171
  ON customer_account_autodebit_mandate_events (tenant_id, mandate_id, recorded_at);

-- 5. Ejecuciones: una por mandato y obligación (fecha de vencimiento de la cuota
--    objetivo). Los intentos de una misma obligación no crean otra.
CREATE TABLE IF NOT EXISTS customer_account_autodebit_executions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  mandate_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  account_id uuid NOT NULL,
  obligation_due_date date NOT NULL,
  scheduled_for date NOT NULL CHECK (scheduled_for >= obligation_due_date),
  status varchar(20) NOT NULL CHECK (status IN ('SCHEDULED','RETRY_PENDING','SUCCEEDED','NOTHING_DUE','FAILED','CANCELLED','REVERSED')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL CHECK (max_attempts BETWEEN 1 AND 10),
  retry_interval_minutes integer NOT NULL CHECK (retry_interval_minutes BETWEEN 15 AND 1440),
  next_attempt_at timestamptz,
  last_outcome varchar(40),
  last_detail varchar(300),
  loan_payment_id uuid,
  payment_id uuid,
  receipt_number varchar(40),
  voucher_number varchar(32),
  amount numeric(18,2) CHECK (amount IS NULL OR amount > 0),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, mandate_id, obligation_due_date),
  UNIQUE (tenant_id, loan_payment_id),
  FOREIGN KEY (tenant_id, mandate_id) REFERENCES customer_account_autodebit_mandates(tenant_id, id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  CHECK (attempts BETWEEN 0 AND max_attempts),
  CHECK ((status IN ('SCHEDULED','RETRY_PENDING')) = (next_attempt_at IS NOT NULL)),
  CHECK ((status IN ('SUCCEEDED','REVERSED')) = (loan_payment_id IS NOT NULL)),
  CHECK (num_nulls(loan_payment_id, payment_id, receipt_number, voucher_number, amount) IN (0, 5)),
  CHECK ((status IN ('SCHEDULED','RETRY_PENDING')) = (completed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS customer_account_autodebit_executions_due_171
  ON customer_account_autodebit_executions (tenant_id, next_attempt_at) WHERE status IN ('SCHEDULED','RETRY_PENDING');
CREATE INDEX IF NOT EXISTS customer_account_autodebit_executions_status_171
  ON customer_account_autodebit_executions (tenant_id, status, obligation_due_date);

CREATE TABLE IF NOT EXISTS customer_account_autodebit_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  execution_id uuid NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no BETWEEN 1 AND 10),
  outcome varchar(40) NOT NULL CHECK (outcome IN ('SUCCEEDED','NOTHING_DUE','INSUFFICIENT_FUNDS','LIMIT_EXCEEDED',
    'ARREARS_EXCLUDED','MANDATE_INACTIVE','MANDATE_EXPIRED','ACCOUNT_RESTRICTED','LOAN_NOT_PAYABLE','LICENSE_UNAVAILABLE',
    'AUTHORIZATION_REQUIRED','PRODUCT_DISABLED','ACCOUNTING_ERROR','TECHNICAL_ERROR')),
  amount_due numeric(18,2),
  available numeric(18,2),
  detail varchar(300),
  executor_id uuid NOT NULL REFERENCES users(id),
  worker varchar(80) NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, execution_id, attempt_no),
  FOREIGN KEY (tenant_id, execution_id) REFERENCES customer_account_autodebit_executions(tenant_id, id)
);

-- 6. La operación de cobro desde cuenta conoce su origen: manual (170) o automático.
ALTER TABLE customer_account_loan_payments ADD COLUMN IF NOT EXISTS origin varchar(12) NOT NULL DEFAULT 'MANUAL';
ALTER TABLE customer_account_loan_payments ADD COLUMN IF NOT EXISTS mandate_id uuid;
ALTER TABLE customer_account_loan_payments ADD COLUMN IF NOT EXISTS execution_id uuid;
ALTER TABLE customer_account_loan_payments DROP CONSTRAINT IF EXISTS customer_account_loan_payments_origin_171;
ALTER TABLE customer_account_loan_payments ADD CONSTRAINT customer_account_loan_payments_origin_171 CHECK (
  origin IN ('MANUAL','AUTO_DEBIT')
  AND (origin = 'AUTO_DEBIT') = (mandate_id IS NOT NULL AND execution_id IS NOT NULL)
  AND (origin = 'MANUAL' OR (payment_type = 'INSTALLMENT' AND NOT requires_approval)));
ALTER TABLE customer_account_loan_payments DROP CONSTRAINT IF EXISTS customer_account_loan_payments_authorization_method_check;
ALTER TABLE customer_account_loan_payments ADD CONSTRAINT customer_account_loan_payments_authorization_method_check CHECK (
  authorization_method IN ('SIGNED_FORM','IN_PERSON_CONFIRMATION','STANDING_MANDATE')
  AND (authorization_method = 'STANDING_MANDATE') = (origin = 'AUTO_DEBIT'));
ALTER TABLE customer_account_loan_payments DROP CONSTRAINT IF EXISTS customer_account_loan_payments_mandate_fk_171;
ALTER TABLE customer_account_loan_payments ADD CONSTRAINT customer_account_loan_payments_mandate_fk_171
  FOREIGN KEY (tenant_id, mandate_id) REFERENCES customer_account_autodebit_mandates(tenant_id, id);
-- Ejecución ↔ cobro se apuntan mutuamente: claves diferibles (inmediatas por defecto).
ALTER TABLE customer_account_autodebit_executions DROP CONSTRAINT IF EXISTS customer_account_autodebit_executions_payment_fk_171;
ALTER TABLE customer_account_loan_payments DROP CONSTRAINT IF EXISTS customer_account_loan_payments_execution_fk_171;
ALTER TABLE customer_account_loan_payments ADD CONSTRAINT customer_account_loan_payments_execution_fk_171
  FOREIGN KEY (tenant_id, execution_id) REFERENCES customer_account_autodebit_executions(tenant_id, id)
  DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE customer_account_autodebit_executions ADD CONSTRAINT customer_account_autodebit_executions_payment_fk_171
  FOREIGN KEY (tenant_id, loan_payment_id) REFERENCES customer_account_loan_payments(tenant_id, id)
  DEFERRABLE INITIALLY IMMEDIATE;
-- Una obligación se cobra a lo sumo una vez.
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_loan_payments_execution_171
  ON customer_account_loan_payments (tenant_id, execution_id) WHERE execution_id IS NOT NULL;

-- 7. Ejecutor técnico: identidad fija, sin credencial utilizable, inactiva para el
--    acceso y sin membresía. Solo la usa el worker; ningún usuario humano la suplanta.
CREATE OR REPLACE FUNCTION account_autodebit_executor_171() RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$ SELECT 'a1710000-0000-4000-8000-000000000171'::uuid $$;

CREATE OR REPLACE FUNCTION customer_account_autodebit_immutable_171() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE';
END $$;

-- Fecha local de la empresa.
CREATE OR REPLACE FUNCTION customer_account_autodebit_today_171(p_tenant uuid) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT (CURRENT_TIMESTAMP AT TIME ZONE g.timezone)::date FROM public.organizations g WHERE g.id = p_tenant;
$$;

-- La cuenta admite un débito del titular: activa, sin restricción de débitos y con
-- su clase regulatoria autorizada (mismas reglas que el cobro manual de 170).
CREATE OR REPLACE FUNCTION customer_account_autodebit_account_operable_171(p_tenant uuid, p_account uuid)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a record;
BEGIN
  SELECT c.status, c.restriction, t.regulatory_class INTO a FROM public.customer_accounts c
    JOIN public.account_product_types t ON t.code = c.product_type WHERE c.tenant_id = p_tenant AND c.id = p_account;
  IF a.status IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF a.status <> 'ACTIVE' THEN RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE'; END IF;
  IF a.restriction IN ('NO_DEBITS','TOTAL') THEN RAISE EXCEPTION 'ACCOUNT_RESTRICTED'; END IF;
  IF NOT public.account_class_authorized_161(p_tenant, a.regulatory_class) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REQUIRED';
  END IF;
END $$;

-- Política vigente del producto de la cuenta para débitos automáticos.
CREATE OR REPLACE FUNCTION customer_account_autodebit_product_enabled_171(p_tenant uuid, p_account uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce((SELECT v.loan_payments_enabled AND v.loan_autodebit_enabled
    FROM public.customer_accounts a
    JOIN public.account_product_versions v ON v.tenant_id = a.tenant_id AND v.id = a.product_version_id
   WHERE a.tenant_id = p_tenant AND a.id = p_account), false);
$$;

-- Un mandato respalda este cobro: ACTIVO, vigente hoy, la misma cuenta, préstamo,
-- titular y moneda, y el importe dentro de su límite.
CREATE OR REPLACE FUNCTION customer_account_autodebit_mandate_check_171(p_tenant uuid, p_mandate uuid, p_account uuid,
  p_loan uuid, p_client uuid, p_currency char, p_amount numeric)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE m record; today date;
BEGIN
  SELECT * INTO m FROM public.customer_account_autodebit_mandates WHERE tenant_id = p_tenant AND id = p_mandate;
  IF m.id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_MANDATE_NOT_FOUND'; END IF;
  today := public.customer_account_autodebit_today_171(p_tenant);
  IF m.status <> 'ACTIVE' THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_MANDATE_INACTIVE'; END IF;
  IF m.start_date > today OR (m.end_date IS NOT NULL AND m.end_date < today) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_MANDATE_EXPIRED';
  END IF;
  IF m.account_id <> p_account OR m.loan_id <> p_loan OR m.client_id <> p_client OR m.currency <> p_currency THEN
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_MANDATE_MISMATCH';
  END IF;
  IF m.max_amount IS NOT NULL AND p_amount > m.max_amount THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_LIMIT_EXCEEDED'; END IF;
  IF NOT public.customer_account_autodebit_product_enabled_171(p_tenant, p_account) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_PRODUCT_DISABLED';
  END IF;
END $$;

-- 8. Guarda de mandatos (sin excepción OWNER): consentimiento completo, cuenta del
--    mismo titular que el prestatario, préstamo vivo, producto habilitado; quien
--    registra no aprueba; transiciones explícitas; nada material se edita.
CREATE OR REPLACE FUNCTION customer_account_autodebit_mandate_guard_171() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a record; l record; d record; s record; today date;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE'; END IF;
  today := public.customer_account_autodebit_today_171(NEW.tenant_id);
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.tenant_id, NEW.account_id, NEW.loan_id, NEW.client_id, NEW.branch_id, NEW.currency, NEW.scope,
        NEW.max_amount, NEW.start_date, NEW.end_date, NEW.consent_method, NEW.consent_reference, NEW.evidence_document_id,
        NEW.archive_location, NEW.consent_notes, NEW.identity_document_type, NEW.identity_document_last4,
        NEW.requires_approval, NEW.registered_by, NEW.registered_at, NEW.replaces_mandate_id, NEW.idempotency_key,
        NEW.request_fingerprint)
       IS DISTINCT FROM
       (OLD.id, OLD.tenant_id, OLD.account_id, OLD.loan_id, OLD.client_id, OLD.branch_id, OLD.currency, OLD.scope,
        OLD.max_amount, OLD.start_date, OLD.end_date, OLD.consent_method, OLD.consent_reference, OLD.evidence_document_id,
        OLD.archive_location, OLD.consent_notes, OLD.identity_document_type, OLD.identity_document_last4,
        OLD.requires_approval, OLD.registered_by, OLD.registered_at, OLD.replaces_mandate_id, OLD.idempotency_key,
        OLD.request_fingerprint) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE';
    END IF;
    IF NEW.version <> OLD.version + 1 OR NOT (
         (OLD.status = 'PENDING_APPROVAL' AND NEW.status IN ('ACTIVE','REJECTED','REVOKED'))
      OR (OLD.status = 'ACTIVE' AND NEW.status IN ('SUSPENDED','REVOKED','EXPIRED'))
      OR (OLD.status = 'SUSPENDED' AND NEW.status IN ('ACTIVE','REVOKED','EXPIRED'))) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID';
    END IF;
    IF OLD.status = 'PENDING_APPROVAL' AND NEW.status IN ('ACTIVE','REJECTED') THEN
      IF NEW.decided_by IS NULL OR NEW.decided_by = NEW.registered_by THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_SELF_APPROVAL'; END IF;
      NEW.decided_at := CURRENT_TIMESTAMP;
      PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.decided_by,
        NEW.status = 'ACTIVE');
    ELSIF (NEW.decided_by, NEW.decided_at, NEW.decision_reason) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_reason) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE';
    END IF;
    IF NEW.status = 'SUSPENDED' THEN
      NEW.suspended_at := CURRENT_TIMESTAMP;
      PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.suspended_by, false);
    ELSIF (NEW.suspended_by, NEW.suspended_at, NEW.suspension_reason) IS DISTINCT FROM (OLD.suspended_by, OLD.suspended_at, OLD.suspension_reason)
          AND NOT (OLD.status = 'SUSPENDED' AND NEW.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE';
    END IF;
    IF OLD.status = 'SUSPENDED' AND NEW.status = 'ACTIVE' THEN
      -- Reactivar es autorizado: con aprobación exigida, no lo hace quien suspendió ni quien registró.
      IF NEW.reactivated_by IS NULL OR (NEW.requires_approval
         AND (NEW.reactivated_by = OLD.suspended_by OR NEW.reactivated_by = NEW.registered_by)) THEN
        RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_SELF_APPROVAL';
      END IF;
      NEW.reactivated_at := CURRENT_TIMESTAMP;
      NEW.suspended_by := NULL; NEW.suspended_at := NULL; NEW.suspension_reason := NULL;
      PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.reactivated_by, true);
    ELSIF (NEW.reactivated_by, NEW.reactivated_at) IS DISTINCT FROM (OLD.reactivated_by, OLD.reactivated_at) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE';
    END IF;
    IF NEW.status = 'REVOKED' THEN
      NEW.revoked_at := CURRENT_TIMESTAMP;
      PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.revoked_by, false);
    ELSIF (NEW.revoked_by, NEW.revoked_at, NEW.revocation_reason) IS DISTINCT FROM (OLD.revoked_by, OLD.revoked_at, OLD.revocation_reason) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE';
    END IF;
    IF NEW.status = 'EXPIRED' THEN
      IF OLD.end_date IS NULL OR OLD.end_date >= today THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_NOT_EXPIRED'; END IF;
      NEW.expired_at := CURRENT_TIMESTAMP;
    ELSIF NEW.expired_at IS DISTINCT FROM OLD.expired_at THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE';
    END IF;
    IF NEW.status <> 'ACTIVE' THEN RETURN NEW; END IF;
  ELSE
    IF NEW.version <> 1 OR NEW.decided_by IS NOT NULL OR NEW.suspended_by IS NOT NULL OR NEW.reactivated_by IS NOT NULL
       OR NEW.revoked_by IS NOT NULL OR NEW.expired_at IS NOT NULL
       OR NEW.status <> (CASE WHEN NEW.requires_approval THEN 'PENDING_APPROVAL' ELSE 'ACTIVE' END) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID';
    END IF;
    SELECT * INTO s FROM public.customer_account_autodebit_settings WHERE tenant_id = NEW.tenant_id;
    IF NOT coalesce(s.enabled, false) THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_DISABLED'; END IF;
    IF NEW.requires_approval <> s.mandate_approval_required THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_APPROVAL_REQUIRED'; END IF;
    IF NEW.start_date < today THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_START_INVALID'; END IF;
    NEW.registered_at := CURRENT_TIMESTAMP;
    IF NEW.evidence_document_id IS NOT NULL THEN
      SELECT * INTO d FROM public.loan_supporting_documents WHERE tenant_id = NEW.tenant_id AND id = NEW.evidence_document_id;
      IF d.id IS NULL OR d.loan_id <> NEW.loan_id OR d.is_archived THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_EVIDENCE_INVALID'; END IF;
    END IF;
    PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.registered_by, true);
  END IF;
  -- Reglas que valen al registrar y al activar.
  SELECT c.currency, c.branch_id INTO a FROM public.customer_accounts c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.account_id;
  SELECT x.client_id, x.currency, x.status::text AS status INTO l FROM public.loans x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.loan_id;
  IF a.currency IS NULL OR l.client_id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF a.currency <> NEW.currency OR l.currency <> NEW.currency THEN RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_CURRENCY_MISMATCH'; END IF;
  IF a.branch_id <> NEW.branch_id THEN RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_BRANCH_INVALID'; END IF;
  IF l.client_id <> NEW.client_id OR NOT public.customer_account_transfer_holder_169(NEW.tenant_id, NEW.account_id, NEW.client_id) THEN
    RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_HOLDER_INVALID';
  END IF;
  IF l.status NOT IN ('DISBURSED','ACTIVE','DEFAULTED') THEN RAISE EXCEPTION 'LOAN_NOT_ACTIVE'; END IF;
  IF NOT public.customer_account_autodebit_product_enabled_171(NEW.tenant_id, NEW.account_id) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_PRODUCT_DISABLED';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_autodebit_mandate_guard_171 ON customer_account_autodebit_mandates;
CREATE TRIGGER customer_account_autodebit_mandate_guard_171 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_autodebit_mandates
  FOR EACH ROW EXECUTE FUNCTION customer_account_autodebit_mandate_guard_171();
DROP TRIGGER IF EXISTS customer_account_autodebit_mandates_no_truncate_171 ON customer_account_autodebit_mandates;
CREATE TRIGGER customer_account_autodebit_mandates_no_truncate_171 BEFORE TRUNCATE ON customer_account_autodebit_mandates
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_autodebit_immutable_171();

-- Historia append-only del mandato.
CREATE OR REPLACE FUNCTION customer_account_autodebit_mandate_event_171() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  INSERT INTO public.customer_account_autodebit_mandate_events(tenant_id, mandate_id, from_status, to_status, actor_id, reason, version)
  VALUES (NEW.tenant_id, NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status,
          CASE NEW.status WHEN 'PENDING_APPROVAL' THEN NEW.registered_by
            WHEN 'ACTIVE' THEN coalesce(CASE WHEN TG_OP = 'UPDATE' AND OLD.status = 'SUSPENDED' THEN NEW.reactivated_by END,
                                        NEW.decided_by, NEW.registered_by)
            WHEN 'REJECTED' THEN NEW.decided_by WHEN 'SUSPENDED' THEN NEW.suspended_by WHEN 'REVOKED' THEN NEW.revoked_by END,
          CASE NEW.status WHEN 'REJECTED' THEN NEW.decision_reason WHEN 'SUSPENDED' THEN NEW.suspension_reason
            WHEN 'REVOKED' THEN NEW.revocation_reason WHEN 'ACTIVE' THEN NEW.decision_reason END,
          NEW.version);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_autodebit_mandate_event_171 ON customer_account_autodebit_mandates;
CREATE TRIGGER customer_account_autodebit_mandate_event_171 AFTER INSERT OR UPDATE ON customer_account_autodebit_mandates
  FOR EACH ROW EXECUTE FUNCTION customer_account_autodebit_mandate_event_171();
DROP TRIGGER IF EXISTS customer_account_autodebit_mandate_events_immutable_171 ON customer_account_autodebit_mandate_events;
CREATE TRIGGER customer_account_autodebit_mandate_events_immutable_171 BEFORE UPDATE OR DELETE ON customer_account_autodebit_mandate_events
  FOR EACH ROW EXECUTE FUNCTION customer_account_autodebit_immutable_171();
DROP TRIGGER IF EXISTS customer_account_autodebit_mandate_events_no_truncate_171 ON customer_account_autodebit_mandate_events;
CREATE TRIGGER customer_account_autodebit_mandate_events_no_truncate_171 BEFORE TRUNCATE ON customer_account_autodebit_mandate_events
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_autodebit_immutable_171();

-- 9. Guarda de ejecuciones: obligación inmutable, intentos acotados y transiciones
--    explícitas; un cobro exitoso no se repite, solo se revierte.
CREATE OR REPLACE FUNCTION customer_account_autodebit_execution_guard_171() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE m record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE'; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO m FROM public.customer_account_autodebit_mandates WHERE tenant_id = NEW.tenant_id AND id = NEW.mandate_id;
    IF m.id IS NULL OR m.status <> 'ACTIVE' OR m.loan_id <> NEW.loan_id OR m.account_id <> NEW.account_id
       OR NEW.obligation_due_date < m.start_date OR (m.end_date IS NOT NULL AND NEW.obligation_due_date > m.end_date) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_MANDATE_INACTIVE';
    END IF;
    IF NEW.status <> 'SCHEDULED' OR NEW.attempts <> 0 OR NEW.version <> 1 OR NEW.loan_payment_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID';
    END IF;
    NEW.created_at := CURRENT_TIMESTAMP; NEW.updated_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.mandate_id, NEW.loan_id, NEW.account_id, NEW.obligation_due_date, NEW.scheduled_for,
      NEW.max_attempts, NEW.retry_interval_minutes, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.mandate_id, OLD.loan_id, OLD.account_id, OLD.obligation_due_date,
      OLD.scheduled_for, OLD.max_attempts, OLD.retry_interval_minutes, OLD.created_at) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID'; END IF;
  IF OLD.status = 'SUCCEEDED' AND NEW.status = 'REVERSED' THEN
    IF NEW.attempts <> OLD.attempts OR (NEW.loan_payment_id, NEW.payment_id, NEW.receipt_number, NEW.voucher_number, NEW.amount)
       IS DISTINCT FROM (OLD.loan_payment_id, OLD.payment_id, OLD.receipt_number, OLD.voucher_number, OLD.amount) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE';
    END IF;
  ELSIF OLD.status IN ('SCHEDULED','RETRY_PENDING')
        AND NEW.status IN ('RETRY_PENDING','SUCCEEDED','NOTHING_DUE','FAILED','CANCELLED') THEN
    -- Cada salida de un estado abierto es un intento registrado.
    IF NEW.attempts <> OLD.attempts + 1 THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID'; END IF;
    IF NEW.status = 'RETRY_PENDING' AND NEW.attempts >= NEW.max_attempts THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ATTEMPTS_EXHAUSTED';
    END IF;
    IF NEW.status <> 'SUCCEEDED' AND NEW.loan_payment_id IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID'; END IF;
    IF NEW.status NOT IN ('RETRY_PENDING') THEN NEW.completed_at := CURRENT_TIMESTAMP; END IF;
  ELSE
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID';
  END IF;
  NEW.updated_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_autodebit_execution_guard_171 ON customer_account_autodebit_executions;
CREATE TRIGGER customer_account_autodebit_execution_guard_171 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_autodebit_executions
  FOR EACH ROW EXECUTE FUNCTION customer_account_autodebit_execution_guard_171();
DROP TRIGGER IF EXISTS customer_account_autodebit_executions_no_truncate_171 ON customer_account_autodebit_executions;
CREATE TRIGGER customer_account_autodebit_executions_no_truncate_171 BEFORE TRUNCATE ON customer_account_autodebit_executions
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_autodebit_immutable_171();
DROP TRIGGER IF EXISTS customer_account_autodebit_attempts_immutable_171 ON customer_account_autodebit_attempts;
CREATE TRIGGER customer_account_autodebit_attempts_immutable_171 BEFORE UPDATE OR DELETE ON customer_account_autodebit_attempts
  FOR EACH ROW EXECUTE FUNCTION customer_account_autodebit_immutable_171();
DROP TRIGGER IF EXISTS customer_account_autodebit_attempts_no_truncate_171 ON customer_account_autodebit_attempts;
CREATE TRIGGER customer_account_autodebit_attempts_no_truncate_171 BEFORE TRUNCATE ON customer_account_autodebit_attempts
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_autodebit_immutable_171();

-- 10. Guarda de la operación de cobro desde cuenta (170) con su rama automática.
--     Texto vigente de 170 y cambios señalados «171»: origen, mandato y ejecución
--     inmutables; el origen automático lo registra el ejecutor técnico con un
--     mandato vigente (sin declaración humana que comprobar) y nunca pasa por
--     aprobación ni reserva; el origen manual nunca usa el ejecutor técnico.
CREATE OR REPLACE FUNCTION customer_account_loan_payment_guard_170() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a record; l record; p record; h record; today date; automatic boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_IMMUTABLE'; END IF;
  SELECT (CURRENT_TIMESTAMP AT TIME ZONE g.timezone)::date INTO today FROM public.organizations g WHERE g.id = NEW.tenant_id;
  automatic := NEW.origin = 'AUTO_DEBIT';  -- 171
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.tenant_id, NEW.account_id, NEW.loan_id, NEW.client_id, NEW.branch_id, NEW.collection_branch_id,
        NEW.currency, NEW.amount, NEW.payment_type, NEW.principal_strategy, NEW.notes, NEW.authorization_method,
        NEW.authorization_reference, NEW.authorization_notes, NEW.identity_document_type, NEW.identity_document_last4,
        NEW.requires_approval, NEW.approval_threshold, NEW.hold_id, NEW.expires_at, NEW.requested_by, NEW.requested_at,
        NEW.idempotency_key, NEW.request_fingerprint, NEW.origin, NEW.mandate_id, NEW.execution_id)
       IS DISTINCT FROM
       (OLD.id, OLD.tenant_id, OLD.account_id, OLD.loan_id, OLD.client_id, OLD.branch_id, OLD.collection_branch_id,
        OLD.currency, OLD.amount, OLD.payment_type, OLD.principal_strategy, OLD.notes, OLD.authorization_method,
        OLD.authorization_reference, OLD.authorization_notes, OLD.identity_document_type, OLD.identity_document_last4,
        OLD.requires_approval, OLD.approval_threshold, OLD.hold_id, OLD.expires_at, OLD.requested_by, OLD.requested_at,
        OLD.idempotency_key, OLD.request_fingerprint, OLD.origin, OLD.mandate_id, OLD.execution_id) THEN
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
    IF automatic THEN  -- 171: el mandato sigue vigente al confirmar; la cuenta admite el débito.
      PERFORM public.customer_account_autodebit_mandate_check_171(NEW.tenant_id, NEW.mandate_id, NEW.account_id, NEW.loan_id,
        NEW.client_id, NEW.currency, NEW.amount);
      PERFORM public.customer_account_autodebit_account_operable_171(NEW.tenant_id, NEW.account_id);
    ELSE
      PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.executed_by, true);
    END IF;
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
    -- 171: solo el ejecutor técnico registra cobros automáticos, y nunca uno manual.
    IF automatic <> (NEW.requested_by = public.account_autodebit_executor_171()) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_EXECUTOR_INVALID';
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
    IF automatic THEN  -- 171: el mandato ya pasó su aprobación; el cobro automático no espera a nadie.
      IF NEW.requires_approval OR NEW.approval_threshold IS NOT NULL OR NEW.hold_id IS NOT NULL THEN
        RAISE EXCEPTION 'ACCOUNT_LOAN_PAYMENT_TRANSITION_INVALID';
      END IF;
      PERFORM public.customer_account_autodebit_mandate_check_171(NEW.tenant_id, NEW.mandate_id, NEW.account_id, NEW.loan_id,
        NEW.client_id, NEW.currency, NEW.amount);
      IF NOT EXISTS (SELECT 1 FROM public.customer_account_autodebit_executions e WHERE e.tenant_id = NEW.tenant_id
                      AND e.id = NEW.execution_id AND e.mandate_id = NEW.mandate_id AND e.status IN ('SCHEDULED','RETRY_PENDING')) THEN
        RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_EXECUTION_INVALID';
      END IF;
      PERFORM public.customer_account_autodebit_account_operable_171(NEW.tenant_id, NEW.account_id);
      RETURN NEW;
    END IF;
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

-- 11. Al COMMIT: un cobro automático tiene su ejecución exitosa (o revertida) que lo
--     referencia y el canal AUTO_DEBIT; uno manual conserva el canal presencial; una
--     ejecución exitosa tiene su cobro automático y su intento registrado.
CREATE OR REPLACE FUNCTION customer_account_autodebit_complete_171() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE lp record; ex record; channel text;
BEGIN
  IF TG_TABLE_NAME = 'customer_account_loan_payments' THEN
    SELECT * INTO lp FROM public.customer_account_loan_payments WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
    IF lp.status NOT IN ('EXECUTED','REVERSED') THEN RETURN NULL; END IF;
    SELECT p.payment_channel INTO channel FROM public.payments p WHERE p.tenant_id = lp.tenant_id AND p.id = lp.payment_id;
    IF channel IS DISTINCT FROM (CASE lp.origin WHEN 'AUTO_DEBIT' THEN 'AUTO_DEBIT' ELSE 'IN_PERSON' END) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_CHANNEL_MISMATCH';
    END IF;
    IF lp.origin = 'AUTO_DEBIT' AND NOT EXISTS (SELECT 1 FROM public.customer_account_autodebit_executions x
         WHERE x.tenant_id = lp.tenant_id AND x.id = lp.execution_id AND x.loan_payment_id = lp.id AND x.payment_id = lp.payment_id
           AND x.receipt_number = lp.receipt_number AND x.voucher_number = lp.voucher_number AND x.amount = lp.amount
           AND x.status = (CASE WHEN lp.status = 'REVERSED' THEN 'REVERSED' ELSE 'SUCCEEDED' END)) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_INCOMPLETE';
    END IF;
    RETURN NULL;
  END IF;
  SELECT * INTO ex FROM public.customer_account_autodebit_executions WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  IF ex.status IN ('SUCCEEDED','REVERSED') AND NOT EXISTS (SELECT 1 FROM public.customer_account_loan_payments p
       WHERE p.tenant_id = ex.tenant_id AND p.id = ex.loan_payment_id AND p.origin = 'AUTO_DEBIT' AND p.execution_id = ex.id
         AND p.mandate_id = ex.mandate_id
         AND p.status = (CASE WHEN ex.status = 'REVERSED' THEN 'REVERSED' ELSE 'EXECUTED' END)) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_INCOMPLETE';
  END IF;
  IF ex.attempts > 0 AND NOT EXISTS (SELECT 1 FROM public.customer_account_autodebit_attempts t WHERE t.tenant_id = ex.tenant_id
       AND t.execution_id = ex.id AND t.attempt_no = ex.attempts AND t.outcome = ex.last_outcome) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ATTEMPT_REQUIRED';
  END IF;
  IF ex.status IN ('SUCCEEDED','REVERSED') AND ex.last_outcome IS DISTINCT FROM 'SUCCEEDED' THEN
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_INCOMPLETE';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_autodebit_payment_complete_171 ON customer_account_loan_payments;
CREATE CONSTRAINT TRIGGER customer_account_autodebit_payment_complete_171 AFTER INSERT OR UPDATE ON customer_account_loan_payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_autodebit_complete_171();
DROP TRIGGER IF EXISTS customer_account_autodebit_execution_complete_171 ON customer_account_autodebit_executions;
CREATE CONSTRAINT TRIGGER customer_account_autodebit_execution_complete_171 AFTER INSERT OR UPDATE ON customer_account_autodebit_executions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_autodebit_complete_171();

-- 12. Vencimiento de mandatos (los llama el worker; no toca ejecuciones).
CREATE OR REPLACE FUNCTION customer_account_autodebit_mandates_expire_171(p_tenant uuid, p_limit integer DEFAULT 100) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r record; n integer := 0; today date;
BEGIN
  today := public.customer_account_autodebit_today_171(p_tenant);
  FOR r IN SELECT id, account_id FROM public.customer_account_autodebit_mandates WHERE tenant_id = p_tenant
            AND status IN ('ACTIVE','SUSPENDED') AND end_date IS NOT NULL AND end_date < today ORDER BY end_date, id
            LIMIT least(greatest(p_limit, 1), 500) FOR UPDATE SKIP LOCKED LOOP
    UPDATE public.customer_account_autodebit_mandates SET status = 'EXPIRED', version = version + 1
     WHERE tenant_id = p_tenant AND id = r.id;
    INSERT INTO public.audit_logs(tenant_id, user_id, action, entity_type, entity_id, metadata)
    VALUES (p_tenant, NULL, 'ACCOUNT_AUTODEBIT_MANDATE_EXPIRED', 'customer-account', r.account_id,
            jsonb_build_object('mandateId', r.id, 'worker', 'account-autodebit'));
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- 13. Aislamiento por empresa.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['customer_account_autodebit_settings','customer_account_autodebit_mandates',
                           'customer_account_autodebit_mandate_events','customer_account_autodebit_executions',
                           'customer_account_autodebit_attempts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
  END LOOP;
END $$;

-- 14. Contrato de esquema 171: el de 170 más los débitos automáticos.
CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_171() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ DECLARE t text; BEGIN
  PERFORM public.customer_accounts_schema_contract_170();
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
END $$;

INSERT INTO schema_migrations(version, name) VALUES (171, 'customer_accounts_autodebit') ON CONFLICT (version) DO NOTHING;
