BEGIN;

CREATE TABLE IF NOT EXISTS loan_products (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name varchar(120) NOT NULL,
  description varchar(1000),
  minimum_amount numeric(14,2) NOT NULL CHECK (minimum_amount > 0),
  maximum_amount numeric(14,2) NOT NULL CHECK (maximum_amount >= minimum_amount),
  annual_interest_rate numeric(7,4) NOT NULL CHECK (
    annual_interest_rate >= 0 AND annual_interest_rate <= 500
  ),
  calculation_method varchar(40) NOT NULL DEFAULT 'FRENCH_AMORTIZATION'
    CHECK (calculation_method IN ('FRENCH_AMORTIZATION', 'FLAT_INTEREST')),
  minimum_installments integer NOT NULL CHECK (minimum_installments >= 1),
  maximum_installments integer NOT NULL CHECK (
    maximum_installments >= minimum_installments AND maximum_installments <= 520
  ),
  allowed_frequencies text[] NOT NULL CHECK (
    cardinality(allowed_frequencies) >= 1
    AND allowed_frequencies <@ ARRAY['WEEKLY','BIWEEKLY','MONTHLY']::text[]
  ),
  grace_period_days integer NOT NULL DEFAULT 0 CHECK (
    grace_period_days >= 0 AND grace_period_days <= 365
  ),
  late_fee_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (
    late_fee_percent >= 0 AND late_fee_percent <= 500
  ),
  fixed_penalty numeric(14,2) NOT NULL DEFAULT 0 CHECK (fixed_penalty >= 0),
  charges jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(charges) = 'array'),
  required_guarantees jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(required_guarantees) = 'array'),
  required_documents jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(required_documents) = 'array'),
  approval_rules jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(approval_rules) = 'object'),
  is_active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deactivated_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships(tenant_id, user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS loan_products_tenant_name_key
  ON loan_products (tenant_id, lower(name));
CREATE INDEX IF NOT EXISTS idx_loan_products_tenant_active
  ON loan_products (tenant_id, is_active, lower(name));

ALTER TABLE loans
  ADD COLUMN IF NOT EXISTS product_id uuid,
  ADD COLUMN IF NOT EXISTS product_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS calculation_method varchar(40)
    NOT NULL DEFAULT 'FRENCH_AMORTIZATION',
  ADD COLUMN IF NOT EXISTS predecessor_loan_id uuid,
  ADD COLUMN IF NOT EXISTS workout_id uuid;

ALTER TABLE loan_supporting_documents
  ADD COLUMN IF NOT EXISTS requirement_code varchar(60);
CREATE INDEX IF NOT EXISTS idx_loan_supporting_documents_requirement
  ON loan_supporting_documents (
    tenant_id, loan_id, requirement_code, is_archived
  );

UPDATE loans
SET product_snapshot = jsonb_build_object(
      'legacy', true,
      'name', 'Condiciones heredadas',
      'principal', principal,
      'annualInterestRate', annual_interest_rate,
      'installmentCount', installment_count,
      'frequency', frequency::text,
      'calculationMethod', calculation_method,
      'capturedAt', created_at
    )
WHERE product_snapshot = '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'loans_product_fk'
  ) THEN
    ALTER TABLE loans ADD CONSTRAINT loans_product_fk
      FOREIGN KEY (tenant_id, product_id)
      REFERENCES loan_products(tenant_id, id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'loans_predecessor_fk'
  ) THEN
    ALTER TABLE loans ADD CONSTRAINT loans_predecessor_fk
      FOREIGN KEY (tenant_id, predecessor_loan_id)
      REFERENCES loans(tenant_id, id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'loans_calculation_method_valid'
  ) THEN
    ALTER TABLE loans ADD CONSTRAINT loans_calculation_method_valid
      CHECK (calculation_method IN ('FRENCH_AMORTIZATION', 'FLAT_INTEREST'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS guarantors (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  first_name varchar(80) NOT NULL,
  last_name varchar(80) NOT NULL,
  document_type varchar(30) NOT NULL CHECK (
    document_type IN ('CEDULA', 'PASSPORT', 'OTHER')
  ),
  document_number varchar(80) NOT NULL,
  issuing_country char(2),
  phone varchar(40) NOT NULL,
  email varchar(254),
  address varchar(500),
  occupation varchar(160),
  monthly_income numeric(14,2) CHECK (monthly_income IS NULL OR monthly_income >= 0),
  validation_status varchar(30) NOT NULL DEFAULT 'PENDING'
    CHECK (validation_status IN ('PENDING', 'VALIDATED', 'REJECTED')),
  validation_notes varchar(1000),
  validated_by uuid,
  validated_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, validated_by) REFERENCES memberships(tenant_id, user_id),
  CHECK (
    (document_type = 'PASSPORT' AND issuing_country IS NOT NULL)
    OR document_type <> 'PASSPORT'
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS guarantors_tenant_document_key
  ON guarantors (
    tenant_id, document_type,
    COALESCE(issuing_country, '--'), upper(regexp_replace(document_number, '[^A-Za-z0-9]', '', 'g'))
  )
  WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_guarantors_client
  ON guarantors (tenant_id, client_id, is_active, created_at DESC);

CREATE TABLE IF NOT EXISTS loan_guarantors (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  guarantor_id uuid NOT NULL,
  relationship_to_client varchar(120) NOT NULL,
  conditions_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(conditions_snapshot) = 'object'),
  required_by_product boolean NOT NULL DEFAULT false,
  validation_status varchar(30) NOT NULL DEFAULT 'PENDING'
    CHECK (validation_status IN ('PENDING', 'VALIDATED', 'REJECTED')),
  is_active boolean NOT NULL DEFAULT true,
  linked_by uuid NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archived_by uuid,
  archived_at timestamptz,
  archive_reason varchar(1000),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, loan_id, guarantor_id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, guarantor_id) REFERENCES guarantors(tenant_id, id),
  FOREIGN KEY (tenant_id, linked_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, archived_by) REFERENCES memberships(tenant_id, user_id),
  CHECK (
    (is_active AND archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
    OR
    (NOT is_active AND archived_at IS NOT NULL AND archived_by IS NOT NULL
      AND length(btrim(archive_reason)) >= 5)
  )
);

CREATE TABLE IF NOT EXISTS collateral_assets (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  guarantor_id uuid,
  asset_type varchar(80) NOT NULL,
  description varchar(1000) NOT NULL,
  estimated_value numeric(14,2) NOT NULL CHECK (estimated_value >= 0),
  owner_name varchar(180) NOT NULL,
  ownership_reference varchar(200),
  validation_status varchar(30) NOT NULL DEFAULT 'PENDING'
    CHECK (validation_status IN ('PENDING', 'VALIDATED', 'REJECTED')),
  validation_notes varchar(1000),
  validated_by uuid,
  validated_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, guarantor_id) REFERENCES guarantors(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, validated_by) REFERENCES memberships(tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS loan_collateral (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  collateral_id uuid NOT NULL,
  conditions_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(conditions_snapshot) = 'object'),
  required_by_product boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  linked_by uuid NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archived_by uuid,
  archived_at timestamptz,
  archive_reason varchar(1000),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, loan_id, collateral_id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, collateral_id) REFERENCES collateral_assets(tenant_id, id),
  FOREIGN KEY (tenant_id, linked_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, archived_by) REFERENCES memberships(tenant_id, user_id),
  CHECK (
    (is_active AND archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
    OR
    (NOT is_active AND archived_at IS NOT NULL AND archived_by IS NOT NULL
      AND length(btrim(archive_reason)) >= 5)
  )
);

CREATE INDEX IF NOT EXISTS idx_collateral_client
  ON collateral_assets (tenant_id, client_id, is_active, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_loan_guarantors_loan
  ON loan_guarantors (tenant_id, loan_id, is_active);
CREATE INDEX IF NOT EXISTS idx_loan_collateral_loan
  ON loan_collateral (tenant_id, loan_id, is_active);

CREATE TABLE IF NOT EXISTS guarantee_documents (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  guarantor_id uuid,
  collateral_id uuid,
  file_id uuid NOT NULL,
  document_type varchar(80) NOT NULL,
  title varchar(180) NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archived_by uuid,
  archived_at timestamptz,
  archive_reason varchar(1000),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, guarantor_id) REFERENCES guarantors(tenant_id, id),
  FOREIGN KEY (tenant_id, collateral_id) REFERENCES collateral_assets(tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES stored_files(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, archived_by) REFERENCES memberships(tenant_id, user_id),
  CHECK ((guarantor_id IS NULL) <> (collateral_id IS NULL)),
  CHECK (
    (is_active AND archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
    OR
    (NOT is_active AND archived_at IS NOT NULL AND archived_by IS NOT NULL
      AND length(btrim(archive_reason)) >= 5)
  )
);

CREATE INDEX IF NOT EXISTS idx_guarantee_documents_owner
  ON guarantee_documents (
    tenant_id, guarantor_id, collateral_id, document_type, version DESC
  );

CREATE TABLE IF NOT EXISTS collection_actions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  client_id uuid NOT NULL,
  action_type varchar(40) NOT NULL CHECK (
    action_type IN ('CALL', 'VISIT', 'COMMENT', 'MESSAGE', 'OTHER')
  ),
  outcome varchar(80) NOT NULL,
  notes varchar(2000),
  operational_date date NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  next_follow_up_date date,
  latitude numeric(9,6),
  longitude numeric(9,6),
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(evidence) = 'array'),
  device_id varchar(120),
  offline_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, recorded_by, offline_id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, recorded_by) REFERENCES memberships(tenant_id, user_id),
  CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180)
);

CREATE TABLE IF NOT EXISTS payment_promises (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  client_id uuid NOT NULL,
  promised_amount numeric(14,2) NOT NULL CHECK (promised_amount > 0),
  promised_date date NOT NULL,
  status varchar(30) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'KEPT', 'BROKEN', 'CANCELED')),
  notes varchar(1000),
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, recorded_by) REFERENCES memberships(tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS payment_agreements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  client_id uuid NOT NULL,
  terms_snapshot jsonb NOT NULL CHECK (jsonb_typeof(terms_snapshot) = 'object'),
  status varchar(30) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'FULFILLED', 'BREACHED', 'CANCELED')),
  signed_document_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, signed_document_id)
    REFERENCES loan_supporting_documents(tenant_id, id),
  FOREIGN KEY (tenant_id, recorded_by) REFERENCES memberships(tenant_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_collection_actions_loan_date
  ON collection_actions (tenant_id, loan_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_promises_followup
  ON payment_promises (tenant_id, promised_date, status);

CREATE TABLE IF NOT EXISTS loan_workouts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_loan_id uuid NOT NULL,
  resulting_loan_id uuid,
  workout_type varchar(30) NOT NULL CHECK (
    workout_type IN ('RESTRUCTURING', 'REFINANCING')
  ),
  status varchar(40) NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (
    status IN (
      'PENDING_APPROVAL', 'APPROVED_PENDING_DOCUMENTS',
      'READY_TO_APPLY', 'APPLIED', 'REJECTED', 'CANCELED'
    )
  ),
  reason varchar(1000) NOT NULL,
  previous_snapshot jsonb NOT NULL CHECK (jsonb_typeof(previous_snapshot) = 'object'),
  proposed_snapshot jsonb NOT NULL CHECK (jsonb_typeof(proposed_snapshot) = 'object'),
  proposed_schedule jsonb NOT NULL CHECK (jsonb_typeof(proposed_schedule) = 'array'),
  document_number varchar(80),
  document_version integer NOT NULL DEFAULT 1 CHECK (document_version >= 1),
  document_snapshot jsonb CHECK (
    document_snapshot IS NULL OR jsonb_typeof(document_snapshot) = 'object'
  ),
  document_sha256 char(64),
  document_generated_at timestamptz,
  signed_document_id uuid,
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_reason varchar(1000),
  applied_by uuid,
  applied_at timestamptz,
  idempotency_key uuid NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, source_loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, resulting_loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, signed_document_id)
    REFERENCES loan_supporting_documents(tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, reviewed_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, applied_by) REFERENCES memberships(tenant_id, user_id)
);

ALTER TABLE loan_workouts
  ADD COLUMN IF NOT EXISTS document_number varchar(80),
  ADD COLUMN IF NOT EXISTS document_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS document_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS document_sha256 char(64),
  ADD COLUMN IF NOT EXISTS document_generated_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS loan_workouts_document_number_key
  ON loan_workouts (tenant_id, document_number)
  WHERE document_number IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'loans_workout_fk'
  ) THEN
    ALTER TABLE loans
      ADD CONSTRAINT loans_workout_fk
      FOREIGN KEY (tenant_id, workout_id)
      REFERENCES loan_workouts(tenant_id, id)
      NOT VALID;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_loan_workouts_source
  ON loan_workouts (tenant_id, source_loan_id, requested_at DESC);

CREATE TABLE IF NOT EXISTS financial_reversals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  operation_type varchar(40) NOT NULL CHECK (
    operation_type IN ('PAYMENT', 'DISBURSEMENT', 'RECEIPT', 'OTHER')
  ),
  operation_id uuid NOT NULL,
  compensating_reference varchar(80) NOT NULL,
  reason varchar(1000) NOT NULL,
  previous_snapshot jsonb NOT NULL CHECK (jsonb_typeof(previous_snapshot) = 'object'),
  resulting_snapshot jsonb NOT NULL CHECK (jsonb_typeof(resulting_snapshot) = 'object'),
  reversed_by uuid NOT NULL,
  reversed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, operation_type, operation_id),
  UNIQUE (tenant_id, compensating_reference),
  FOREIGN KEY (tenant_id, reversed_by) REFERENCES memberships(tenant_id, user_id)
);

ALTER TABLE loan_disbursements
  ADD COLUMN IF NOT EXISTS status varchar(20) NOT NULL DEFAULT 'CONFIRMED',
  ADD COLUMN IF NOT EXISTS reversed_at timestamptz,
  ADD COLUMN IF NOT EXISTS reversed_by uuid,
  ADD COLUMN IF NOT EXISTS reversal_reason varchar(1000);

ALTER TABLE installments
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamptz,
  ADD COLUMN IF NOT EXISTS deactivation_reason varchar(1000);

ALTER TABLE installments
  DROP CONSTRAINT IF EXISTS installments_tenant_id_loan_id_installment_number_key;
CREATE UNIQUE INDEX IF NOT EXISTS installments_active_number_key
  ON installments (tenant_id, loan_id, installment_number)
  WHERE is_active = true;

ALTER TABLE loan_disbursements
  DROP CONSTRAINT IF EXISTS loan_disbursements_tenant_id_loan_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS loan_disbursements_confirmed_loan_key
  ON loan_disbursements (tenant_id, loan_id)
  WHERE status = 'CONFIRMED';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'loan_disbursements_reversed_by_fk'
  ) THEN
    ALTER TABLE loan_disbursements ADD CONSTRAINT loan_disbursements_reversed_by_fk
      FOREIGN KEY (tenant_id, reversed_by)
      REFERENCES memberships(tenant_id, user_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'loan_disbursements_reversal_state_valid'
  ) THEN
    ALTER TABLE loan_disbursements
      ADD CONSTRAINT loan_disbursements_reversal_state_valid CHECK (
        (
          status = 'CONFIRMED' AND reversed_at IS NULL
          AND reversed_by IS NULL AND reversal_reason IS NULL
        )
        OR
        (
          status = 'REVERSED' AND reversed_at IS NOT NULL
          AND reversed_by IS NOT NULL
          AND length(btrim(reversal_reason)) >= 5
        )
      );
  END IF;
END $$;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'loan_products', 'guarantors', 'loan_guarantors',
    'collateral_assets', 'loan_collateral', 'guarantee_documents',
    'collection_actions', 'payment_promises', 'payment_agreements',
    'loan_workouts', 'financial_reversals'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (
        tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
      ) WITH CHECK (
        tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
      )',
      table_name
    );
  END LOOP;
END $$;

DO $$
DECLARE
  current_tenant uuid;
  owner_id uuid;
BEGIN
  FOR current_tenant IN SELECT id FROM organizations
  LOOP
    PERFORM set_config('app.tenant_id', current_tenant::text, true);
    SELECT membership.user_id INTO owner_id
    FROM memberships membership
    JOIN roles role
      ON role.tenant_id = membership.tenant_id
     AND role.id = membership.role_id
    WHERE membership.tenant_id = current_tenant
      AND role.is_owner = true
      AND membership.is_active = true
    ORDER BY membership.created_at
    LIMIT 1;

    IF owner_id IS NOT NULL THEN
      INSERT INTO loan_products (
        tenant_id, name, description, minimum_amount, maximum_amount,
        annual_interest_rate, calculation_method, minimum_installments,
        maximum_installments, allowed_frequencies, created_by, updated_by
      )
      SELECT organization.id, 'Producto general',
             'Producto inicial creado desde las políticas existentes.',
             organization.minimum_loan_amount,
             organization.maximum_loan_amount,
             organization.default_interest_rate,
             'FRENCH_AMORTIZATION',
             1, 520,
             ARRAY['WEEKLY','BIWEEKLY','MONTHLY']::text[],
             owner_id, owner_id
      FROM organizations organization
      WHERE organization.id = current_tenant
      ON CONFLICT (tenant_id, lower(name)) DO NOTHING;

      UPDATE roles
      SET permissions = (
        SELECT ARRAY(
          SELECT DISTINCT permission
          FROM unnest(
            permissions || ARRAY[
              'loan-products.view',
              'guarantees.view',
              'collections.view',
              'collections.create',
              'workouts.view'
            ]::text[]
          ) AS permission
          ORDER BY permission
        )
      )
      WHERE tenant_id = current_tenant
        AND code = 'ADMIN';

      UPDATE roles
      SET permissions = (
        SELECT ARRAY(
          SELECT DISTINCT permission
          FROM unnest(
            permissions || ARRAY[
              'collections.view',
              'collections.create'
            ]::text[]
          ) AS permission
          ORDER BY permission
        )
      )
      WHERE tenant_id = current_tenant
        AND code = 'COLLECTOR';
    END IF;
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (
  26,
  'loan_products_guarantees_collections_workouts_financial_reversals'
)
ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name;

COMMIT;
