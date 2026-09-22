CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$ BEGIN
  CREATE TYPE member_role AS ENUM ('OWNER', 'ADMIN', 'COLLECTOR', 'VIEWER', 'CUSTOM');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE subscription_status AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE client_status AS ENUM ('ACTIVE', 'INACTIVE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE client_approval_status AS ENUM (
    'PENDING_APPROVAL',
    'APPROVED',
    'REJECTED',
    'RETURNED_FOR_CORRECTION'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE loan_status AS ENUM ('DRAFT', 'ACTIVE', 'PAID', 'DEFAULTED', 'CANCELED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE payment_frequency AS ENUM ('WEEKLY', 'BIWEEKLY', 'MONTHLY');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE installment_status AS ENUM ('PENDING', 'PARTIAL', 'PAID');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE payment_method AS ENUM ('CASH', 'TRANSFER', 'CARD', 'OTHER');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE payment_application AS ENUM ('INSTALLMENT', 'PRINCIPAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE principal_strategy AS ENUM ('REDUCE_TERM', 'REDUCE_PAYMENT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE payment_status AS ENUM ('CONFIRMED', 'VOIDED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(140) NOT NULL,
  slug varchar(160) NOT NULL UNIQUE,
  currency char(3) NOT NULL DEFAULT 'DOP',
  timezone varchar(80) NOT NULL DEFAULT 'America/Santo_Domingo',
  legal_name varchar(180),
  tax_id varchar(40),
  contact_email varchar(254),
  contact_phone varchar(40),
  address varchar(500),
  require_client_document boolean NOT NULL DEFAULT false,
  require_client_email boolean NOT NULL DEFAULT false,
  require_client_address boolean NOT NULL DEFAULT false,
  minimum_loan_amount numeric(14,2) NOT NULL DEFAULT 100,
  maximum_loan_amount numeric(14,2) NOT NULL DEFAULT 1000000,
  default_interest_rate numeric(7,4) NOT NULL DEFAULT 24,
  default_payment_frequency payment_frequency NOT NULL DEFAULT 'MONTHLY',
  allow_principal_prepayments boolean NOT NULL DEFAULT true,
  max_session_duration_minutes integer NOT NULL DEFAULT 240,
  access_schedule_enabled boolean NOT NULL DEFAULT false,
  access_start_time time without time zone NOT NULL DEFAULT '08:00',
  access_end_time time without time zone NOT NULL DEFAULT '18:00',
  access_days smallint[] NOT NULL DEFAULT ARRAY[1, 2, 3, 4, 5]::smallint[],
  default_access_schedule_id uuid,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (minimum_loan_amount > 0 AND maximum_loan_amount >= minimum_loan_amount),
  CHECK (default_interest_rate >= 0 AND default_interest_rate <= 500),
  CHECK (max_session_duration_minutes BETWEEN 60 AND 480),
  CHECK (access_start_time <> access_end_time),
  CHECK (
    cardinality(access_days) BETWEEN 1 AND 7
    AND access_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]
  )
);

CREATE TABLE IF NOT EXISTS roles (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code varchar(60) NOT NULL,
  name varchar(80) NOT NULL,
  description varchar(240),
  permissions text[] NOT NULL DEFAULT '{}'::text[],
  is_system boolean NOT NULL DEFAULT false,
  is_owner boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, name),
  CHECK (code ~ '^[A-Z][A-Z0-9_]{1,59}$'),
  CHECK (NOT is_owner OR code = 'OWNER')
);

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(140) NOT NULL,
  email varchar(254) NOT NULL UNIQUE,
  password_hash text NOT NULL,
  must_change_password boolean NOT NULL DEFAULT false,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  auth_version integer NOT NULL DEFAULT 1 CHECK (auth_version > 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role member_role NOT NULL DEFAULT 'VIEWER',
  role_id uuid NOT NULL,
  preferred_session_duration_minutes integer NOT NULL DEFAULT 240,
  access_schedule_id uuid,
  bypass_schedule_restrictions boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, id, user_id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles(tenant_id, id),
  CHECK (preferred_session_duration_minutes BETWEEN 60 AND 480),
  CHECK (
    bypass_schedule_restrictions = false
    OR role = 'ADMIN'::member_role
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_tenant_membership
  ON memberships(tenant_id, id);

CREATE TABLE IF NOT EXISTS access_schedules (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  description varchar(300),
  restrictions_enabled boolean NOT NULL DEFAULT true,
  access_start_time time without time zone NOT NULL DEFAULT '08:00',
  access_end_time time without time zone NOT NULL DEFAULT '18:00',
  access_days smallint[] NOT NULL DEFAULT ARRAY[1, 2, 3, 4, 5]::smallint[],
  allow_holidays boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id),
  CHECK (access_start_time <> access_end_time),
  CHECK (
    cardinality(access_days) BETWEEN 1 AND 7
    AND access_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]
  )
);

ALTER TABLE organizations
  ADD CONSTRAINT organizations_default_access_schedule_fk
  FOREIGN KEY (id, default_access_schedule_id)
  REFERENCES access_schedules(tenant_id, id);

ALTER TABLE memberships
  ADD CONSTRAINT memberships_access_schedule_fk
  FOREIGN KEY (tenant_id, access_schedule_id)
  REFERENCES access_schedules(tenant_id, id);

CREATE TABLE IF NOT EXISTS access_schedule_exceptions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL,
  name varchar(120) NOT NULL,
  reason varchar(500),
  valid_from date NOT NULL,
  valid_until date NOT NULL,
  access_start_time time without time zone NOT NULL,
  access_end_time time without time zone NOT NULL,
  access_days smallint[] NOT NULL,
  allow_holidays boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id)
    REFERENCES memberships(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id),
  CHECK (valid_until >= valid_from),
  CHECK (access_start_time <> access_end_time),
  CHECK (
    cardinality(access_days) BETWEEN 1 AND 7
    AND access_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]
  )
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  user_id uuid NOT NULL,
  auth_version integer NOT NULL CHECK (auth_version > 0),
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at timestamptz,
  revoked_reason varchar(80),
  ip_address inet,
  user_agent varchar(500),
  key_thumbprint varchar(64) NOT NULL,
  public_jwk jsonb NOT NULL CHECK (jsonb_typeof(public_jwk) = 'object'),
  refresh_family_id uuid NOT NULL,
  current_refresh_token_hash char(64) NOT NULL,
  refresh_expires_at timestamptz NOT NULL,
  dpop_nonce varchar(128) NOT NULL,
  device_name varchar(160),
  last_ip_address inet,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id, user_id)
    REFERENCES memberships(tenant_id, id, user_id)
    ON DELETE CASCADE,
  CHECK (expires_at > issued_at),
  CHECK (
    (revoked_at IS NULL AND revoked_reason IS NULL)
    OR
    (revoked_at IS NOT NULL AND revoked_reason IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS auth_refresh_tokens (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  family_id uuid NOT NULL,
  token_hash char(64) NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  replaced_by_id uuid,
  created_ip_address inet,
  used_ip_address inet,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES auth_sessions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, replaced_by_id)
    REFERENCES auth_refresh_tokens(tenant_id, id),
  CHECK (expires_at > issued_at)
);

CREATE TABLE IF NOT EXISTS dpop_proofs (
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  jti uuid NOT NULL,
  proof_iat timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, session_id, jti),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES auth_sessions(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version integer PRIMARY KEY,
  name varchar(160) NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(40) NOT NULL UNIQUE,
  name varchar(80) NOT NULL,
  price_monthly numeric(12,2) NOT NULL DEFAULT 0,
  max_users integer,
  max_active_loans integer,
  features jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES plans(id),
  status subscription_status NOT NULL DEFAULT 'TRIALING',
  trial_ends_at timestamptz,
  current_period_ends_at timestamptz,
  provider varchar(40),
  provider_customer_id varchar(160),
  provider_subscription_id varchar(160),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS clients (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document_number varchar(40),
  first_name varchar(80) NOT NULL,
  last_name varchar(80) NOT NULL,
  phone varchar(40) NOT NULL,
  email varchar(254),
  address text,
  occupation varchar(120),
  notes text,
  status client_status NOT NULL DEFAULT 'ACTIVE',
  approval_status client_approval_status NOT NULL DEFAULT 'APPROVED',
  created_by uuid NOT NULL,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_notes varchar(1000),
  assigned_to uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, document_number),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, reviewed_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, assigned_to) REFERENCES memberships(tenant_id, user_id),
  CHECK (status <> 'ACTIVE' OR approval_status = 'APPROVED')
);

CREATE TABLE IF NOT EXISTS loans (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  loan_number varchar(32) NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  principal numeric(14,2) NOT NULL CHECK (principal > 0),
  annual_interest_rate numeric(7,4) NOT NULL CHECK (annual_interest_rate >= 0),
  installment_count integer NOT NULL CHECK (installment_count > 0),
  frequency payment_frequency NOT NULL,
  disbursement_date date NOT NULL,
  first_payment_date date NOT NULL,
  total_interest numeric(14,2) NOT NULL,
  total_payable numeric(14,2) NOT NULL,
  status loan_status NOT NULL DEFAULT 'ACTIVE',
  purpose text,
  created_by uuid NOT NULL,
  assigned_to uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, currency),
  UNIQUE (tenant_id, loan_number),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, assigned_to) REFERENCES memberships(tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS installments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  installment_number integer NOT NULL,
  due_date date NOT NULL,
  principal_amount numeric(14,2) NOT NULL,
  interest_amount numeric(14,2) NOT NULL,
  total_amount numeric(14,2) NOT NULL,
  paid_amount numeric(14,2) NOT NULL DEFAULT 0,
  balance_after numeric(14,2) NOT NULL,
  status installment_status NOT NULL DEFAULT 'PENDING',
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, loan_id, installment_number),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS payments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  receipt_number varchar(32) NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  payment_date timestamptz NOT NULL,
  method payment_method NOT NULL,
  payment_type payment_application NOT NULL DEFAULT 'INSTALLMENT',
  principal_strategy principal_strategy,
  reference varchar(120),
  notes text,
  received_by uuid NOT NULL,
  idempotency_key uuid,
  request_fingerprint char(64),
  device_id varchar(120),
  latitude numeric(9,6),
  longitude numeric(9,6),
  evidence_urls text[] NOT NULL DEFAULT '{}'::text[],
  status payment_status NOT NULL DEFAULT 'CONFIRMED',
  classification varchar(40) NOT NULL DEFAULT 'INSTALLMENT_REGULAR',
  operational_date date NOT NULL,
  balance_before numeric(14,2) NOT NULL CHECK (balance_before >= 0),
  balance_after numeric(14,2) NOT NULL CHECK (balance_after >= 0),
  voided_at timestamptz,
  voided_by uuid,
  void_reason varchar(500),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, receipt_number),
  CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CHECK (
    request_fingerprint IS NULL
    OR request_fingerprint ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT payments_principal_strategy_consistency CHECK (
    (payment_type = 'INSTALLMENT' AND principal_strategy IS NULL)
    OR
    (payment_type = 'PRINCIPAL' AND principal_strategy IS NOT NULL)
  ),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  CONSTRAINT payments_loan_currency_fk
    FOREIGN KEY (tenant_id, loan_id, currency)
    REFERENCES loans(tenant_id, id, currency),
  FOREIGN KEY (tenant_id, received_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES memberships(tenant_id, user_id),
  CHECK (
    (
      status = 'CONFIRMED'
      AND voided_at IS NULL
      AND voided_by IS NULL
      AND void_reason IS NULL
    )
    OR
    (
      status = 'VOIDED'
      AND voided_at IS NOT NULL
      AND voided_by IS NOT NULL
      AND length(btrim(void_reason)) >= 5
    )
  )
);

CREATE TABLE IF NOT EXISTS payment_allocations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  payment_id uuid NOT NULL,
  installment_id uuid,
  installment_number_snapshot integer,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES payments(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT payment_allocations_installment_fk
    FOREIGN KEY (tenant_id, installment_id)
    REFERENCES installments(tenant_id, id)
    ON DELETE SET NULL (installment_id)
);

CREATE TABLE IF NOT EXISTS payment_financial_snapshots (
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  payment_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  loan_state jsonb NOT NULL,
  installments_state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, payment_id),
  FOREIGN KEY (tenant_id, payment_id)
    REFERENCES payments(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id),
  CHECK (jsonb_typeof(loan_state) = 'object'),
  CHECK (jsonb_typeof(installments_state) = 'array')
);

CREATE TABLE IF NOT EXISTS payment_receipts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  payment_id uuid NOT NULL,
  receipt_number varchar(32) NOT NULL,
  snapshot jsonb NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, payment_id),
  UNIQUE (tenant_id, receipt_number),
  FOREIGN KEY (tenant_id, payment_id)
    REFERENCES payments(tenant_id, id),
  CHECK (jsonb_typeof(snapshot) = 'object')
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid,
  action varchar(80) NOT NULL,
  entity_type varchar(80) NOT NULL,
  entity_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_id uuid,
  ip_address inet,
  user_agent varchar(500),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id);
CREATE INDEX IF NOT EXISTS idx_memberships_tenant_active ON memberships(tenant_id, is_active);
CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_one_active_owner
  ON memberships(tenant_id) WHERE role = 'OWNER';
CREATE INDEX IF NOT EXISTS idx_roles_tenant_name ON roles(tenant_id, name);
CREATE INDEX IF NOT EXISTS idx_memberships_role_id ON memberships(role_id);
CREATE INDEX IF NOT EXISTS idx_memberships_access_schedule
  ON memberships(tenant_id, access_schedule_id);
CREATE INDEX IF NOT EXISTS idx_access_schedules_tenant_active
  ON access_schedules(tenant_id, is_active, name);
CREATE INDEX IF NOT EXISTS idx_schedule_exceptions_member_dates
  ON access_schedule_exceptions(
    tenant_id, membership_id, valid_from, valid_until
  )
  WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_auth_sessions_active_user
  ON auth_sessions(tenant_id, user_id, expires_at DESC)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiration
  ON auth_sessions(tenant_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_clients_tenant_name ON clients(tenant_id, last_name, first_name);
CREATE INDEX IF NOT EXISTS idx_clients_tenant_approval
  ON clients(tenant_id, approval_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_clients_tenant_assignment
  ON clients(tenant_id, assigned_to, approval_status);
CREATE INDEX IF NOT EXISTS idx_loans_tenant_status ON loans(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_loans_tenant_assignment
  ON loans(tenant_id, assigned_to, status);
CREATE INDEX IF NOT EXISTS idx_installments_due ON installments(tenant_id, due_date, status);
CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(tenant_id, payment_date DESC);
CREATE INDEX IF NOT EXISTS idx_payments_loan_type ON payments(tenant_id, loan_id, payment_type);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_tenant_idempotency
  ON payments(tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_confirmed_loan_created
  ON payments(tenant_id, loan_id, created_at DESC, id DESC)
  WHERE status = 'CONFIRMED';
CREATE INDEX IF NOT EXISTS idx_payment_financial_snapshots_loan
  ON payment_financial_snapshots(tenant_id, loan_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_date ON audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_action_date ON audit_logs(tenant_id, action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_user_date ON audit_logs(tenant_id, user_id, created_at DESC);

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION enforce_membership_session_duration()
RETURNS trigger AS $$
DECLARE
  organization_maximum integer;
BEGIN
  SELECT max_session_duration_minutes
  INTO organization_maximum
  FROM organizations
  WHERE id = NEW.tenant_id;

  IF organization_maximum IS NULL THEN
    RAISE EXCEPTION 'No existe la empresa asociada a la membresía.';
  END IF;

  IF NEW.preferred_session_duration_minutes > organization_maximum THEN
    RAISE EXCEPTION
      'La duración de sesión elegida (%) supera el máximo de la empresa (%).',
      NEW.preferred_session_duration_minutes,
      organization_maximum
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION clamp_membership_session_duration()
RETURNS trigger AS $$
BEGIN
  IF NEW.max_session_duration_minutes < OLD.max_session_duration_minutes THEN
    UPDATE memberships
    SET preferred_session_duration_minutes = LEAST(
      preferred_session_duration_minutes,
      NEW.max_session_duration_minutes
    )
    WHERE tenant_id = NEW.id
      AND preferred_session_duration_minutes > NEW.max_session_duration_minutes;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS organizations_updated_at ON organizations;
CREATE TRIGGER organizations_updated_at BEFORE UPDATE ON organizations
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS users_updated_at ON users;
CREATE TRIGGER users_updated_at BEFORE UPDATE ON users
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS roles_updated_at ON roles;
CREATE TRIGGER roles_updated_at BEFORE UPDATE ON roles
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS memberships_updated_at ON memberships;
CREATE TRIGGER memberships_updated_at BEFORE UPDATE ON memberships
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS access_schedules_updated_at ON access_schedules;
CREATE TRIGGER access_schedules_updated_at BEFORE UPDATE ON access_schedules
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS access_schedule_exceptions_updated_at
ON access_schedule_exceptions;
CREATE TRIGGER access_schedule_exceptions_updated_at
BEFORE UPDATE ON access_schedule_exceptions
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS memberships_session_duration_policy ON memberships;
CREATE TRIGGER memberships_session_duration_policy
BEFORE INSERT OR UPDATE OF tenant_id, preferred_session_duration_minutes
ON memberships
FOR EACH ROW EXECUTE FUNCTION enforce_membership_session_duration();
DROP TRIGGER IF EXISTS organizations_session_duration_policy ON organizations;
CREATE TRIGGER organizations_session_duration_policy
BEFORE UPDATE OF max_session_duration_minutes
ON organizations
FOR EACH ROW EXECUTE FUNCTION clamp_membership_session_duration();
DROP TRIGGER IF EXISTS subscriptions_updated_at ON subscriptions;
CREATE TRIGGER subscriptions_updated_at BEFORE UPDATE ON subscriptions
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS clients_updated_at ON clients;
CREATE TRIGGER clients_updated_at BEFORE UPDATE ON clients
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS loans_updated_at ON loans;
CREATE TRIGGER loans_updated_at BEFORE UPDATE ON loans
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO plans (code, name, price_monthly, max_users, max_active_loans, features)
VALUES
  -- El plan Inicial ES el período de prueba. Sus cifras tienen que coincidir
  -- con las que aplica `subscriptions` (migraciones 093 y 094); si divergen,
  -- la pantalla de Suscripción se contradice a sí misma.
  ('STARTER', 'Inicial', 0, 1, 20, '["7 días de prueba", "20 préstamos y 20 clientes", "Una sucursal y un solo usuario", "Clientes, préstamos, pagos y recibos", "Sin contabilidad, nómina, empleados ni mora y cobranza"]'),
  ('PRO', 'Profesional', 2490, 10, 1000, '["Sin límite de días", "Contabilidad, nómina y empleados", "Mora y cobranza con metas de cobro", "Varias sucursales y equipo completo", "Reportes avanzados y soporte prioritario"]'),
  ('BUSINESS', 'Empresa', 5990, NULL, NULL, '["Todo lo del plan Profesional", "Usuarios y préstamos ilimitados", "API e integraciones", "Soporte dedicado"]')
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  price_monthly = EXCLUDED.price_monthly,
  max_users = EXCLUDED.max_users,
  max_active_loans = EXCLUDED.max_active_loans,
  features = EXCLUDED.features;

INSERT INTO schema_migrations (version, name)
VALUES
  (1, 'initial_multitenant_schema'),
  (2, 'active_memberships_and_tenant_member_foreign_keys'),
  (3, 'security_hardening_and_forced_tenant_rls'),
  (4, 'tenant_roles_custom_permissions_and_owner_transfer'),
  (5, 'password_reset_forced_change_and_session_versioning'),
  (6, 'installment_and_principal_prepayment_strategies'),
  (7, 'tenant_audit_center_request_context_and_access_permission'),
  (8, 'self_service_profile_and_company_policy_configuration'),
  (9, 'thirty_day_audit_log_retention'),
  (10, 'real_trial_expiration_and_transaction_currency_snapshots'),
  (11, 'configurable_session_duration_and_access_schedule'),
  (12, 'revocable_jwt_session_registry'),
  (13, 'client_approval_assignments_and_idempotent_mobile_collections'),
  (14, 'reusable_access_schedules_exceptions_and_owner_bypass'),
  (15, 'strict_payment_dates_financial_snapshots_and_receipts'),
  (16, 'dpop_bound_access_and_rotating_refresh_sessions'),
  (17, 'reconstructed_receipts_for_legacy_payments'),
  (18, 'financial_integrity_confirmed_balances_and_payment_voids'),
  (19, 'collector_permissions_and_tenant_role_name_isolation'),
  (20, 'repair_admin_payment_void_permission_under_tenant_rls')
ON CONFLICT (version) DO NOTHING;

-- Defense in depth: the application also filters every query by tenant_id.
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'roles', 'access_schedules', 'access_schedule_exceptions',
    'auth_sessions', 'auth_refresh_tokens', 'dpop_proofs',
    'subscriptions', 'clients', 'loans', 'installments',
    'payments', 'payment_allocations', 'payment_receipts',
    'payment_financial_snapshots', 'audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      table_name
    );
  END LOOP;
END $$;

\echo 'Aplicando MFA TOTP, preautenticación y recuperación 021...'
\ir algocredito_upgrade_021_totp_mfa.sql
\echo 'Aplicando identidad global, documentos y límite total de prueba 022...'
\ir algocredito_upgrade_022_identity_clients_trial_limits.sql
\echo 'Aplicando documentos, contratos y desembolso controlado 023...'
\ir algocredito_upgrade_023_documents_contracts_disbursement.sql
\echo 'Aplicando username obligatorio y normalizado 024...'
\ir algocredito_upgrade_024_deployment_usernames.sql
\echo 'Aplicando reaperturas, identidad de equipo y expediente documental 025...'
\ir algocredito_upgrade_025_workflows_documents_search.sql
\echo 'Aplicando productos, garantías, cobranza, reestructuraciones y reversos 026...'
\ir algocredito_upgrade_026_loan_products_guarantees_collections_workouts.sql
\echo 'Aplicando notificaciones internas y reportes confiables 027...'
\ir algocredito_upgrade_027_notifications_reports.sql
\echo 'Aplicando políticas centrales versionadas y doble aprobación 028...'
\ir algocredito_upgrade_028_central_tenant_policies.sql
\echo 'Aplicando archivo, anonimización y purga segura de clientes rechazados 029...'
\ir algocredito_upgrade_029_rejected_client_lifecycle.sql
\echo 'Aplicando preferencias y estado automático de notificaciones 030...'
\ir algocredito_upgrade_030_notification_preferences.sql
\echo 'Aplicando desglose y vistas del cronograma de amortización 031...'
\ir algocredito_upgrade_031_amortization_schedule_views.sql
\echo 'Corrigiendo reconstrucción de pagos revertidos 032...'
\ir algocredito_upgrade_032_amortization_voided_backfill.sql

\echo 'Aplicando antigüedad de cartera configurable 033...'
\ir algocredito_upgrade_033_portfolio_aging.sql
\echo 'Aplicando segmentación y asignación de cartera 034...'
\ir algocredito_upgrade_034_portfolio_segmentation_assignments.sql
\echo 'Aplicando metas mensuales de cobro 035...'
\ir algocredito_upgrade_035_monthly_collection_goals.sql
\ir algocredito_upgrade_036_weighted_portfolio_interest_rate.sql
\echo 'Aplicando cálculo retroactivo y atribución histórica de metas 037...'
\ir algocredito_upgrade_037_collection_goal_attribution.sql
\echo 'Aplicando períodos mensuales estrictos y compatibilidad de atribución 038...'
\ir algocredito_upgrade_038_strict_monthly_goals.sql
