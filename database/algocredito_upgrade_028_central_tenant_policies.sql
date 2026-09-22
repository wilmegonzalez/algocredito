\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS require_client_approval boolean
    NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS owner_auto_approve_clients boolean
    NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS require_loan_approval boolean
    NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS owner_auto_approve_loans boolean
    NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS minimum_loan_approvals smallint
    NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS double_approval_above numeric(14,2),
  ADD COLUMN IF NOT EXISTS require_owner_approval_above numeric(14,2),
  ADD COLUMN IF NOT EXISTS current_policy_version_id uuid;

DO $$
BEGIN
  ALTER TABLE organizations
    ADD CONSTRAINT organizations_approval_policy_check CHECK (
      minimum_loan_approvals BETWEEN 1 AND 5
      AND (
        double_approval_above IS NULL
        OR double_approval_above > 0
      )
      AND (
        require_owner_approval_above IS NULL
        OR require_owner_approval_above > 0
      )
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS tenant_policy_versions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  config_hash char(64) NOT NULL CHECK (config_hash ~ '^[0-9a-f]{64}$'),
  is_current boolean NOT NULL DEFAULT true,
  change_reason varchar(1000) NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, version),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS tenant_policy_versions_one_current
  ON tenant_policy_versions(tenant_id)
  WHERE is_current = true;

ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS policy_version_id uuid,
  ADD COLUMN IF NOT EXISTS policy_snapshot jsonb;

ALTER TABLE loans
  ADD COLUMN IF NOT EXISTS policy_version_id uuid,
  ADD COLUMN IF NOT EXISTS policy_snapshot jsonb;

CREATE TABLE IF NOT EXISTS loan_approval_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  loan_id uuid NOT NULL,
  terms_revision integer NOT NULL CHECK (terms_revision > 0),
  policy_version_id uuid NOT NULL,
  decision varchar(20) NOT NULL CHECK (decision IN ('APPROVE', 'REJECT')),
  approver_user_id uuid NOT NULL,
  approver_role_code varchar(60) NOT NULL,
  reason varchar(1000) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, loan_id, terms_revision, approver_user_id),
  FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, policy_version_id)
    REFERENCES tenant_policy_versions(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, approver_user_id)
    REFERENCES memberships(tenant_id, user_id)
);

CREATE INDEX IF NOT EXISTS loan_approval_decisions_history_idx
  ON loan_approval_decisions(
    tenant_id, loan_id, terms_revision, created_at, id
  );

DO $$
DECLARE
  organization_record record;
  policy_config jsonb;
  policy_id uuid;
BEGIN
  FOR organization_record IN
    SELECT organization.* FROM organizations organization ORDER BY created_at
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_record.id::text,
      true
    );
    SELECT jsonb_build_object(
      'requireClientDocument',
        organization_record.require_client_document,
      'requireClientEmail',
        organization_record.require_client_email,
      'requireClientAddress',
        organization_record.require_client_address,
      'requireClientApproval',
        organization_record.require_client_approval,
      'ownerAutoApproveClients',
        organization_record.owner_auto_approve_clients,
      'minimumLoanAmount',
        organization_record.minimum_loan_amount,
      'maximumLoanAmount',
        organization_record.maximum_loan_amount,
      'defaultInterestRate',
        organization_record.default_interest_rate,
      'defaultPaymentFrequency',
        organization_record.default_payment_frequency,
      'allowPrincipalPrepayments',
        organization_record.allow_principal_prepayments,
      'requireLoanApproval',
        organization_record.require_loan_approval,
      'ownerAutoApproveLoans',
        organization_record.owner_auto_approve_loans,
      'minimumLoanApprovals',
        organization_record.minimum_loan_approvals,
      'doubleApprovalAbove',
        organization_record.double_approval_above,
      'requireOwnerApprovalAbove',
        organization_record.require_owner_approval_above,
      'requireIdentityDocumentForDisbursement',
        organization_record.require_identity_document_for_disbursement,
      'requireSignedContractForDisbursement',
        organization_record.require_signed_contract_for_disbursement,
      'requireSignedContractCopyForDisbursement',
        organization_record.require_signed_contract_copy_for_disbursement,
      'maxSessionDurationMinutes',
        organization_record.max_session_duration_minutes,
      'accessScheduleEnabled',
        organization_record.access_schedule_enabled,
      'accessStartTime',
        to_char(organization_record.access_start_time, 'HH24:MI'),
      'accessEndTime',
        to_char(organization_record.access_end_time, 'HH24:MI'),
      'accessDays',
        to_jsonb(organization_record.access_days),
      'requireMfaForAllUsers',
        organization_record.require_mfa_for_all_users,
      'collectorAssignedPortfolioOnly', true,
      'administratorsRequireExplicitPermissions', true,
      'productDocumentsAndGuarantees', true,
      'authorizedExceptions', jsonb_build_object(
        'schedules', 'ACCESS_SCHEDULE_EXCEPTIONS',
        'permissions', 'ROLE_PERMISSIONS'
      ),
      'currency', organization_record.currency,
      'timezone', organization_record.timezone,
      'name', organization_record.name,
      'legalName', organization_record.legal_name,
      'taxId', organization_record.tax_id,
      'contactPhone', organization_record.contact_phone,
      'address', organization_record.address
    ) INTO policy_config;

    SELECT id INTO policy_id
    FROM tenant_policy_versions
    WHERE tenant_id = organization_record.id AND is_current = true;

    IF policy_id IS NULL THEN
      INSERT INTO tenant_policy_versions (
        tenant_id, version, config, config_hash, is_current,
        change_reason, created_by
      )
      VALUES (
        organization_record.id,
        1,
        policy_config,
        encode(digest(policy_config::text, 'sha256'), 'hex'),
        true,
        'Migración inicial de políticas empresariales existentes.',
        NULL
      )
      RETURNING id INTO policy_id;
    END IF;

    UPDATE organizations
    SET current_policy_version_id = policy_id
    WHERE id = organization_record.id;

    UPDATE clients
    SET policy_version_id = policy_id,
        policy_snapshot = policy_config
    WHERE tenant_id = organization_record.id
      AND policy_version_id IS NULL;

    UPDATE loans
    SET policy_version_id = policy_id,
        policy_snapshot = policy_config
    WHERE tenant_id = organization_record.id
      AND policy_version_id IS NULL;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

ALTER TABLE clients
  ALTER COLUMN policy_version_id SET NOT NULL,
  ALTER COLUMN policy_snapshot SET NOT NULL;

ALTER TABLE loans
  ALTER COLUMN policy_version_id SET NOT NULL,
  ALTER COLUMN policy_snapshot SET NOT NULL;

DO $$
BEGIN
  ALTER TABLE organizations
    ADD CONSTRAINT organizations_current_policy_version_fk
    FOREIGN KEY (id, current_policy_version_id)
    REFERENCES tenant_policy_versions(tenant_id, id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE clients
    ADD CONSTRAINT clients_policy_version_fk
    FOREIGN KEY (tenant_id, policy_version_id)
    REFERENCES tenant_policy_versions(tenant_id, id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE clients
    ADD CONSTRAINT clients_policy_snapshot_object_check
    CHECK (jsonb_typeof(policy_snapshot) = 'object');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE loans
    ADD CONSTRAINT loans_policy_version_fk
    FOREIGN KEY (tenant_id, policy_version_id)
    REFERENCES tenant_policy_versions(tenant_id, id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE loans
    ADD CONSTRAINT loans_policy_snapshot_object_check
    CHECK (jsonb_typeof(policy_snapshot) = 'object');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
DECLARE
  protected_table text;
BEGIN
  FOREACH protected_table IN ARRAY ARRAY[
    'tenant_policy_versions', 'loan_approval_decisions'
  ]
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ENABLE ROW LEVEL SECURITY',
      protected_table
    );
    EXECUTE format(
      'ALTER TABLE %I FORCE ROW LEVEL SECURITY',
      protected_table
    );
    EXECUTE format(
      'DROP POLICY IF EXISTS tenant_isolation ON %I',
      protected_table
    );
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (
         tenant_id = NULLIF(
           current_setting(''app.tenant_id'', true),
           ''''
         )::uuid
       )
       WITH CHECK (
         tenant_id = NULLIF(
           current_setting(''app.tenant_id'', true),
           ''''
         )::uuid
       )',
      protected_table
    );
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (
  28,
  'central_versioned_tenant_policies_and_distinct_loan_approvals'
)
ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name;

COMMIT;
