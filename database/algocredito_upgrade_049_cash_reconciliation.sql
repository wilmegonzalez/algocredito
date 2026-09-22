\set ON_ERROR_STOP on

BEGIN;

CREATE TABLE IF NOT EXISTS cash_settings (
  tenant_id uuid NOT NULL PRIMARY KEY
    REFERENCES organizations(id) ON DELETE RESTRICT,
  require_session_for_non_privileged boolean NOT NULL DEFAULT true,
  require_review boolean NOT NULL DEFAULT true,
  allow_owner_self_approval boolean NOT NULL DEFAULT false,
  late_payment_policy varchar(30) NOT NULL DEFAULT 'REVIEW_REQUIRED',
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT cash_settings_late_policy_valid_048 CHECK (
    late_payment_policy IN (
      'REVIEW_REQUIRED',
      'COMPLEMENTARY_SESSION',
      'POST_CLOSURE_ADJUSTMENT'
    )
  ),
  CONSTRAINT cash_settings_updated_by_membership_fk_048
    FOREIGN KEY (tenant_id, updated_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS tenant_payment_methods (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code payment_method NOT NULL,
  name varchar(80) NOT NULL,
  requires_reference boolean NOT NULL DEFAULT false,
  requires_evidence boolean NOT NULL DEFAULT false,
  produces_physical_cash boolean NOT NULL DEFAULT false,
  requires_bank_reconciliation boolean NOT NULL DEFAULT false,
  allows_deferred_confirmation boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT tenant_payment_methods_code_unique_048
    UNIQUE (tenant_id, code),
  CONSTRAINT tenant_payment_methods_name_valid_048 CHECK (
    name = btrim(name) AND length(name) BETWEEN 2 AND 80
  )
);

CREATE TABLE IF NOT EXISTS cash_registers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  code varchar(40) NOT NULL,
  name varchar(140) NOT NULL,
  register_type varchar(20) NOT NULL DEFAULT 'PHYSICAL',
  currency char(3) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  is_default boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archived_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, branch_id),
  UNIQUE (tenant_id, id, branch_id, currency),
  CONSTRAINT cash_registers_code_unique_048
    UNIQUE (tenant_id, branch_id, code),
  CONSTRAINT cash_registers_branch_fk_048
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_registers_created_by_membership_fk_048
    FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_registers_code_format_048 CHECK (
    code = upper(btrim(code))
    AND code ~ '^[A-Z0-9][A-Z0-9_-]{1,39}$'
  ),
  CONSTRAINT cash_registers_name_valid_048 CHECK (
    name = btrim(name) AND length(name) BETWEEN 2 AND 140
  ),
  CONSTRAINT cash_registers_type_valid_048 CHECK (
    register_type IN ('PHYSICAL', 'VIRTUAL')
  ),
  CONSTRAINT cash_registers_currency_valid_048 CHECK (
    currency ~ '^[A-Z]{3}$'
  ),
  CONSTRAINT cash_registers_status_valid_048 CHECK (
    status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')
  ),
  CONSTRAINT cash_registers_archive_state_048 CHECK (
    (status = 'ARCHIVED' AND archived_at IS NOT NULL AND is_default = false)
    OR
    (status <> 'ARCHIVED' AND archived_at IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS cash_registers_one_default_048
  ON cash_registers (tenant_id, branch_id, currency)
  WHERE is_default = true AND status = 'ACTIVE' AND archived_at IS NULL;
CREATE INDEX IF NOT EXISTS cash_registers_scope_048
  ON cash_registers (tenant_id, branch_id, status, currency, name);

CREATE TABLE IF NOT EXISTS cash_sessions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  cash_register_id uuid NOT NULL,
  opened_by uuid NOT NULL,
  responsible_user_id uuid NOT NULL,
  currency char(3) NOT NULL,
  operational_date date NOT NULL,
  opening_amount numeric(18,2) NOT NULL DEFAULT 0,
  opened_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  status varchar(20) NOT NULL DEFAULT 'OPEN',
  submitted_at timestamptz,
  reviewed_by uuid,
  reviewed_at timestamptz,
  closed_at timestamptz,
  closing_reason varchar(1000),
  rejection_reason varchar(1000),
  reopened_at timestamptz,
  reopened_by uuid,
  reopen_reason varchar(1000),
  last_activity_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, branch_id),
  UNIQUE (tenant_id, id, branch_id, currency),
  CONSTRAINT cash_sessions_idempotency_unique_048
    UNIQUE (tenant_id, responsible_user_id, idempotency_key),
  CONSTRAINT cash_sessions_register_fk_048
    FOREIGN KEY (tenant_id, cash_register_id, branch_id, currency)
    REFERENCES cash_registers(tenant_id, id, branch_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT cash_sessions_opened_by_membership_fk_048
    FOREIGN KEY (tenant_id, opened_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_sessions_responsible_membership_fk_048
    FOREIGN KEY (tenant_id, responsible_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_sessions_reviewer_membership_fk_048
    FOREIGN KEY (tenant_id, reviewed_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_sessions_reopener_membership_fk_048
    FOREIGN KEY (tenant_id, reopened_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_sessions_currency_valid_048 CHECK (
    currency ~ '^[A-Z]{3}$'
  ),
  CONSTRAINT cash_sessions_opening_nonnegative_048 CHECK (
    opening_amount >= 0
  ),
  CONSTRAINT cash_sessions_status_valid_048 CHECK (
    status IN (
      'OPEN',
      'SUBMITTED',
      'UNDER_REVIEW',
      'APPROVED',
      'REJECTED',
      'REOPENED',
      'CLOSED',
      'CANCELLED'
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_one_active_register_048
  ON cash_sessions (tenant_id, cash_register_id)
  WHERE status IN ('OPEN', 'REOPENED');
CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_one_active_user_currency_048
  ON cash_sessions (tenant_id, responsible_user_id, currency)
  WHERE status IN ('OPEN', 'REOPENED');
CREATE INDEX IF NOT EXISTS cash_sessions_scope_date_status_048
  ON cash_sessions (
    tenant_id,
    branch_id,
    operational_date DESC,
    status,
    opened_at DESC
  );

CREATE TABLE IF NOT EXISTS cash_movements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  cash_session_id uuid NOT NULL,
  movement_type varchar(30) NOT NULL,
  direction varchar(10) NOT NULL,
  category varchar(80) NOT NULL,
  amount numeric(18,2) NOT NULL,
  currency char(3) NOT NULL,
  operational_date date NOT NULL,
  reason varchar(1000) NOT NULL,
  evidence_urls text[] NOT NULL DEFAULT '{}'::text[],
  authorized_by uuid,
  created_by uuid NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'POSTED',
  original_movement_id uuid,
  reversed_at timestamptz,
  reversed_by uuid,
  reversal_reason varchar(1000),
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_movements_idempotency_unique_048
    UNIQUE (tenant_id, cash_session_id, idempotency_key),
  CONSTRAINT cash_movements_session_fk_048
    FOREIGN KEY (tenant_id, cash_session_id, branch_id, currency)
    REFERENCES cash_sessions(tenant_id, id, branch_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT cash_movements_creator_membership_fk_048
    FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_movements_authorizer_membership_fk_048
    FOREIGN KEY (tenant_id, authorized_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_movements_reverser_membership_fk_048
    FOREIGN KEY (tenant_id, reversed_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_movements_original_fk_048
    FOREIGN KEY (tenant_id, original_movement_id)
    REFERENCES cash_movements(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_movements_type_valid_048 CHECK (
    movement_type IN (
      'ADDITIONAL_FUND',
      'WITHDRAWAL',
      'AUTHORIZED_EXPENSE',
      'DEPOSIT',
      'FORMAL_ADJUSTMENT',
      'OTHER'
    )
  ),
  CONSTRAINT cash_movements_direction_valid_048 CHECK (
    direction IN ('INFLOW', 'OUTFLOW')
  ),
  CONSTRAINT cash_movements_amount_positive_048 CHECK (amount > 0),
  CONSTRAINT cash_movements_status_valid_048 CHECK (
    status IN ('POSTED', 'REVERSED')
  ),
  CONSTRAINT cash_movements_reason_valid_048 CHECK (
    length(btrim(reason)) >= 5
  ),
  CONSTRAINT cash_movements_reversal_state_048 CHECK (
    (
      status = 'POSTED'
      AND reversed_at IS NULL
      AND reversed_by IS NULL
      AND reversal_reason IS NULL
    )
    OR
    (
      status = 'REVERSED'
      AND reversed_at IS NOT NULL
      AND reversed_by IS NOT NULL
      AND length(btrim(reversal_reason)) >= 5
    )
  )
);

CREATE INDEX IF NOT EXISTS cash_movements_session_date_048
  ON cash_movements (
    tenant_id,
    branch_id,
    cash_session_id,
    operational_date,
    status
  );

CREATE TABLE IF NOT EXISTS cash_session_closures (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  cash_session_id uuid NOT NULL,
  revision integer NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'SUBMITTED',
  expected_total numeric(18,2) NOT NULL,
  declared_total numeric(18,2) NOT NULL,
  difference_total numeric(18,2) NOT NULL,
  payment_count integer NOT NULL,
  submitted_by uuid NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_reason varchar(1000),
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, branch_id),
  CONSTRAINT cash_session_closures_revision_unique_048
    UNIQUE (tenant_id, cash_session_id, revision),
  CONSTRAINT cash_session_closures_session_fk_048
    FOREIGN KEY (tenant_id, cash_session_id, branch_id)
    REFERENCES cash_sessions(tenant_id, id, branch_id)
    ON DELETE RESTRICT,
  CONSTRAINT cash_session_closures_submitter_membership_fk_048
    FOREIGN KEY (tenant_id, submitted_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_session_closures_reviewer_membership_fk_048
    FOREIGN KEY (tenant_id, reviewed_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_session_closures_status_valid_048 CHECK (
    status IN ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUPERSEDED')
  ),
  CONSTRAINT cash_session_closures_totals_nonnegative_048 CHECK (
    expected_total >= 0
    AND declared_total >= 0
    AND payment_count >= 0
  )
);

CREATE INDEX IF NOT EXISTS cash_session_closures_scope_048
  ON cash_session_closures (
    tenant_id,
    branch_id,
    submitted_at DESC,
    status
  );

CREATE TABLE IF NOT EXISTS cash_session_closure_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  closure_id uuid NOT NULL,
  method payment_method NOT NULL,
  expected_amount numeric(18,2) NOT NULL,
  declared_amount numeric(18,2) NOT NULL,
  difference_amount numeric(18,2) NOT NULL,
  reference varchar(160),
  evidence_urls text[] NOT NULL DEFAULT '{}'::text[],
  status varchar(30) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_session_closure_line_unique_048
    UNIQUE (tenant_id, closure_id, method),
  CONSTRAINT cash_session_closure_lines_closure_fk_048
    FOREIGN KEY (tenant_id, closure_id, branch_id)
    REFERENCES cash_session_closures(tenant_id, id, branch_id)
    ON DELETE RESTRICT,
  CONSTRAINT cash_session_closure_lines_amounts_nonnegative_048 CHECK (
    expected_amount >= 0 AND declared_amount >= 0
  ),
  CONSTRAINT cash_session_closure_lines_status_valid_048 CHECK (
    status IN (
      'BALANCED',
      'SHORTAGE',
      'OVERAGE',
      'EVIDENCE_PENDING',
      'DEPOSIT_PENDING'
    )
  )
);

CREATE TABLE IF NOT EXISTS cash_reconciliation_differences (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  closure_id uuid NOT NULL,
  closure_line_id uuid NOT NULL,
  method payment_method NOT NULL,
  difference_type varchar(30) NOT NULL,
  amount numeric(18,2) NOT NULL,
  explanation varchar(1000),
  evidence_urls text[] NOT NULL DEFAULT '{}'::text[],
  responsible_user_id uuid NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING',
  resolved_by uuid,
  resolved_at timestamptz,
  resolution varchar(1000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_reconciliation_difference_unique_048
    UNIQUE (tenant_id, closure_line_id),
  CONSTRAINT cash_reconciliation_closure_fk_048
    FOREIGN KEY (tenant_id, closure_id, branch_id)
    REFERENCES cash_session_closures(tenant_id, id, branch_id)
    ON DELETE RESTRICT,
  CONSTRAINT cash_reconciliation_line_fk_048
    FOREIGN KEY (tenant_id, closure_line_id)
    REFERENCES cash_session_closure_lines(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT cash_reconciliation_responsible_fk_048
    FOREIGN KEY (tenant_id, responsible_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_reconciliation_resolver_fk_048
    FOREIGN KEY (tenant_id, resolved_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_reconciliation_type_valid_048 CHECK (
    difference_type IN (
      'SHORTAGE',
      'OVERAGE',
      'EVIDENCE_PENDING',
      'DEPOSIT_PENDING'
    )
  ),
  CONSTRAINT cash_reconciliation_amount_positive_048 CHECK (amount > 0),
  CONSTRAINT cash_reconciliation_status_valid_048 CHECK (
    status IN ('PENDING', 'RESOLVED', 'REJECTED', 'APPROVED_EXCEPTION')
  )
);

CREATE TABLE IF NOT EXISTS cash_post_closure_adjustments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  cash_session_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  adjustment_type varchar(30) NOT NULL,
  effect_direction varchar(10) NOT NULL,
  amount numeric(18,2) NOT NULL,
  currency char(3) NOT NULL,
  operational_date date NOT NULL,
  reason varchar(1000) NOT NULL,
  status varchar(30) NOT NULL DEFAULT 'PENDING_REVIEW',
  resolved_by uuid,
  resolved_at timestamptz,
  resolution varchar(1000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_post_closure_adjustment_unique_048
    UNIQUE (tenant_id, payment_id, adjustment_type),
  CONSTRAINT cash_post_closure_session_fk_048
    FOREIGN KEY (tenant_id, cash_session_id, branch_id, currency)
    REFERENCES cash_sessions(tenant_id, id, branch_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT cash_post_closure_payment_fk_048
    FOREIGN KEY (tenant_id, payment_id)
    REFERENCES payments(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_post_closure_resolver_fk_048
    FOREIGN KEY (tenant_id, resolved_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_post_closure_type_valid_048 CHECK (
    adjustment_type IN ('LATE_PAYMENT', 'PAYMENT_REVERSAL')
  ),
  CONSTRAINT cash_post_closure_direction_valid_048 CHECK (
    effect_direction IN ('INFLOW', 'OUTFLOW')
  ),
  CONSTRAINT cash_post_closure_amount_positive_048 CHECK (amount > 0),
  CONSTRAINT cash_post_closure_status_valid_048 CHECK (
    status IN ('PENDING_REVIEW', 'ACKNOWLEDGED', 'RESOLVED')
  ),
  CONSTRAINT cash_post_closure_reason_valid_048 CHECK (
    length(btrim(reason)) >= 5
  )
);

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS cash_session_id uuid,
  ADD COLUMN IF NOT EXISTS cash_register_id uuid,
  ADD COLUMN IF NOT EXISTS payment_channel varchar(30),
  ADD COLUMN IF NOT EXISTS cash_link_status varchar(30),
  ADD COLUMN IF NOT EXISTS synchronized_at timestamptz;

DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    UPDATE payments
    SET payment_channel = CASE method
          WHEN 'CASH' THEN 'IN_PERSON'
          WHEN 'TRANSFER' THEN 'BANK'
          WHEN 'BANK_DEPOSIT' THEN 'BANK'
          WHEN 'CARD' THEN 'CARD_NETWORK'
          WHEN 'CHECK' THEN 'CHECK'
          WHEN 'DIRECT_DEBIT' THEN 'BANK'
          WHEN 'DIGITAL' THEN 'DIGITAL'
          ELSE 'OTHER'
        END,
        cash_link_status = 'LEGACY_UNLINKED',
        synchronized_at = COALESCE(synchronized_at, created_at)
    WHERE tenant_id = organization_record.id
      AND (
        payment_channel IS NULL
        OR cash_link_status IS NULL
        OR synchronized_at IS NULL
      );
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

ALTER TABLE payments
  ALTER COLUMN payment_channel SET NOT NULL,
  ALTER COLUMN cash_link_status SET NOT NULL,
  ALTER COLUMN synchronized_at SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payments_cash_session_fk_048'
      AND conrelid = 'payments'::regclass
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_cash_session_fk_048
      FOREIGN KEY (tenant_id, cash_session_id)
      REFERENCES cash_sessions(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payments_cash_register_fk_048'
      AND conrelid = 'payments'::regclass
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_cash_register_fk_048
      FOREIGN KEY (tenant_id, cash_register_id)
      REFERENCES cash_registers(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payments_payment_channel_valid_048'
      AND conrelid = 'payments'::regclass
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_payment_channel_valid_048 CHECK (
        payment_channel IN (
          'IN_PERSON',
          'BANK',
          'CARD_NETWORK',
          'CHECK',
          'DIGITAL',
          'OTHER'
        )
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payments_cash_link_status_valid_048'
      AND conrelid = 'payments'::regclass
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_cash_link_status_valid_048 CHECK (
        cash_link_status IN (
          'SESSION_LINKED',
          'DIRECT_OWNER',
          'DIRECT_BYPASS',
          'LEGACY_UNLINKED',
          'LATE_ADJUSTMENT'
        )
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payments_cash_session_pair_048'
      AND conrelid = 'payments'::regclass
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_cash_session_pair_048 CHECK (
        (cash_session_id IS NULL) = (cash_register_id IS NULL)
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS payments_cash_session_status_048
  ON payments (
    tenant_id,
    cash_session_id,
    status,
    operational_date,
    created_at
  )
  WHERE cash_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payments_cash_daily_048
  ON payments (
    tenant_id,
    collection_branch_id,
    operational_date,
    currency,
    method,
    status
  );
CREATE INDEX IF NOT EXISTS cash_post_closure_pending_048
  ON cash_post_closure_adjustments (
    tenant_id,
    branch_id,
    status,
    created_at DESC
  );

INSERT INTO cash_settings (tenant_id)
SELECT organization.id
FROM organizations AS organization
ON CONFLICT (tenant_id) DO NOTHING;

INSERT INTO tenant_payment_methods (
  tenant_id,
  code,
  name,
  requires_reference,
  requires_evidence,
  produces_physical_cash,
  requires_bank_reconciliation,
  allows_deferred_confirmation
)
SELECT
  organization.id,
  method.code::payment_method,
  method.name,
  method.requires_reference,
  method.requires_evidence,
  method.produces_physical_cash,
  method.requires_bank_reconciliation,
  method.allows_deferred_confirmation
FROM organizations AS organization
CROSS JOIN (VALUES
  ('CASH', 'Efectivo', false, false, true, false, false),
  ('TRANSFER', 'Transferencia', true, false, false, true, false),
  ('BANK_DEPOSIT', 'Depósito bancario', true, true, false, true, true),
  ('CARD', 'Tarjeta', true, false, false, true, true),
  ('CHECK', 'Cheque', true, true, false, true, true),
  ('DIRECT_DEBIT', 'Débito automático', true, false, false, true, true),
  ('DIGITAL', 'Pago digital', true, false, false, true, true),
  ('OTHER', 'Otro', true, false, false, false, true)
) AS method(
  code,
  name,
  requires_reference,
  requires_evidence,
  produces_physical_cash,
  requires_bank_reconciliation,
  allows_deferred_confirmation
)
ON CONFLICT (tenant_id, code) DO NOTHING;

DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id, organization.currency
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    INSERT INTO cash_registers (
      tenant_id,
      branch_id,
      code,
      name,
      register_type,
      currency,
      status,
      is_default,
      created_by
    )
    SELECT
      branch.tenant_id,
      branch.id,
      'PRINCIPAL',
      'Caja principal',
      'PHYSICAL',
      organization_record.currency,
      'ACTIVE',
      true,
      branch.created_by
    FROM branches AS branch
    WHERE branch.tenant_id = organization_record.id
      AND branch.status = 'ACTIVE'
      AND branch.archived_at IS NULL
    ON CONFLICT (tenant_id, branch_id, code) DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

CREATE OR REPLACE FUNCTION seed_cash_for_organization_048()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM set_config('app.tenant_id', NEW.id::text, true);
  INSERT INTO cash_settings (tenant_id)
  VALUES (NEW.id)
  ON CONFLICT (tenant_id) DO NOTHING;

  INSERT INTO tenant_payment_methods (
    tenant_id, code, name, requires_reference, requires_evidence,
    produces_physical_cash, requires_bank_reconciliation,
    allows_deferred_confirmation
  )
  SELECT
    NEW.id,
    method.code::payment_method,
    method.name,
    method.requires_reference,
    method.requires_evidence,
    method.produces_physical_cash,
    method.requires_bank_reconciliation,
    method.allows_deferred_confirmation
  FROM (VALUES
    ('CASH', 'Efectivo', false, false, true, false, false),
    ('TRANSFER', 'Transferencia', true, false, false, true, false),
    ('BANK_DEPOSIT', 'Depósito bancario', true, true, false, true, true),
    ('CARD', 'Tarjeta', true, false, false, true, true),
    ('CHECK', 'Cheque', true, true, false, true, true),
    ('DIRECT_DEBIT', 'Débito automático', true, false, false, true, true),
    ('DIGITAL', 'Pago digital', true, false, false, true, true),
    ('OTHER', 'Otro', true, false, false, false, true)
  ) AS method(
    code,
    name,
    requires_reference,
    requires_evidence,
    produces_physical_cash,
    requires_bank_reconciliation,
    allows_deferred_confirmation
  )
  ON CONFLICT (tenant_id, code) DO NOTHING;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS seed_cash_for_organization_048 ON organizations;
CREATE TRIGGER seed_cash_for_organization_048
AFTER INSERT ON organizations
FOR EACH ROW
EXECUTE FUNCTION seed_cash_for_organization_048();

CREATE OR REPLACE FUNCTION seed_cash_register_for_branch_048()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  organization_currency char(3);
BEGIN
  IF NEW.status <> 'ACTIVE' OR NEW.archived_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  SELECT organization.currency
    INTO organization_currency
  FROM organizations AS organization
  WHERE organization.id = NEW.tenant_id;

  INSERT INTO cash_registers (
    tenant_id, branch_id, code, name, register_type, currency,
    status, is_default, created_by
  )
  VALUES (
    NEW.tenant_id, NEW.id, 'PRINCIPAL', 'Caja principal', 'PHYSICAL',
    organization_currency, 'ACTIVE', true, NEW.created_by
  )
  ON CONFLICT (tenant_id, branch_id, code) DO NOTHING;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS seed_cash_register_for_branch_048 ON branches;
CREATE TRIGGER seed_cash_register_for_branch_048
AFTER INSERT ON branches
FOR EACH ROW
EXECUTE FUNCTION seed_cash_register_for_branch_048();

DROP TRIGGER IF EXISTS cash_settings_updated_at ON cash_settings;
CREATE TRIGGER cash_settings_updated_at
BEFORE UPDATE ON cash_settings
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS tenant_payment_methods_updated_at ON tenant_payment_methods;
CREATE TRIGGER tenant_payment_methods_updated_at
BEFORE UPDATE ON tenant_payment_methods
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS cash_registers_updated_at ON cash_registers;
CREATE TRIGGER cash_registers_updated_at
BEFORE UPDATE ON cash_registers
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS cash_sessions_updated_at ON cash_sessions;
CREATE TRIGGER cash_sessions_updated_at
BEFORE UPDATE ON cash_sessions
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'cash_settings',
    'tenant_payment_methods',
    'cash_registers',
    'cash_sessions',
    'cash_movements',
    'cash_session_closures',
    'cash_session_closure_lines',
    'cash_reconciliation_differences',
    'cash_post_closure_adjustments'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', relation_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (
         tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
       )
       WITH CHECK (
         tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
       )',
      relation_name
    );
  END LOOP;
END
$$;

DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'cash_registers',
    'cash_sessions',
    'cash_movements',
    'cash_session_closures',
    'cash_session_closure_lines',
    'cash_reconciliation_differences',
    'cash_post_closure_adjustments'
  ]
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS branch_scope_restriction_048 ON %I',
      relation_name
    );
    EXECUTE format(
      'CREATE POLICY branch_scope_restriction_048 ON %I
       AS RESTRICTIVE
       USING (branch_scope_allows_043(branch_id))
       WITH CHECK (branch_scope_allows_043(branch_id))',
      relation_name
    );
  END LOOP;
END
$$;

DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);

    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(
        permissions || ARRAY[
          'cash.view',
          'cash.sessions.open',
          'cash.sessions.operate',
          'cash.reports.view'
        ]::text[]
      ) AS permission
    ),
    updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = organization_record.id
      AND is_system = true
      AND code = 'ADMIN';

    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(
        permissions || ARRAY[
          'cash.view',
          'cash.sessions.open',
          'cash.sessions.operate'
        ]::text[]
      ) AS permission
    ),
    updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = organization_record.id
      AND is_system = true
      AND code = 'COLLECTOR';

    UPDATE roles
    SET permissions = array_append(permissions, 'cash.view'),
        updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = organization_record.id
      AND is_system = true
      AND code = 'VIEWER'
      AND NOT ('cash.view' = ANY(permissions));
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

INSERT INTO schema_migrations (version, name)
VALUES (49, 'cash_registers_sessions_reconciliation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
