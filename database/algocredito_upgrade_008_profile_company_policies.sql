BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS legal_name varchar(180),
  ADD COLUMN IF NOT EXISTS tax_id varchar(40),
  ADD COLUMN IF NOT EXISTS contact_email varchar(254),
  ADD COLUMN IF NOT EXISTS contact_phone varchar(40),
  ADD COLUMN IF NOT EXISTS address varchar(500),
  ADD COLUMN IF NOT EXISTS require_client_document boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS require_client_email boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS require_client_address boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS minimum_loan_amount numeric(14,2) NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS maximum_loan_amount numeric(14,2) NOT NULL DEFAULT 1000000,
  ADD COLUMN IF NOT EXISTS default_interest_rate numeric(7,4) NOT NULL DEFAULT 24,
  ADD COLUMN IF NOT EXISTS default_payment_frequency payment_frequency NOT NULL DEFAULT 'MONTHLY',
  ADD COLUMN IF NOT EXISTS allow_principal_prepayments boolean NOT NULL DEFAULT true;

DO $$
BEGIN
  ALTER TABLE organizations
    ADD CONSTRAINT organizations_loan_amount_policy_check
    CHECK (
      minimum_loan_amount > 0
      AND maximum_loan_amount >= minimum_loan_amount
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE organizations
    ADD CONSTRAINT organizations_default_interest_rate_check
    CHECK (default_interest_rate >= 0 AND default_interest_rate <= 500);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);
    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(
        permissions || ARRAY['organization.view', 'organization.manage']::text[]
      ) AS permission
    )
    WHERE tenant_id = organization_id
      AND code = 'ADMIN';
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (8, 'self_service_profile_and_company_policy_configuration')
ON CONFLICT (version) DO NOTHING;

COMMIT;
