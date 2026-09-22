\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE loans
  ADD COLUMN IF NOT EXISTS interest_rate_type varchar(20)
    NOT NULL DEFAULT 'FIXED',
  ADD COLUMN IF NOT EXISTS interest_rate_basis varchar(30)
    NOT NULL DEFAULT 'NOMINAL_ANNUAL',
  ADD COLUMN IF NOT EXISTS interest_rate_periodicity varchar(20)
    NOT NULL DEFAULT 'ANNUAL',
  ADD COLUMN IF NOT EXISTS interest_rate_day_count varchar(20)
    NOT NULL DEFAULT 'ACTUAL_365',
  ADD COLUMN IF NOT EXISTS interest_rate_effective_from date;

UPDATE loans loan
SET interest_rate_basis = CASE
      WHEN loan.calculation_method = 'FLAT_INTEREST'
        THEN 'FLAT_ANNUAL'
      ELSE loan.interest_rate_basis
    END,
    interest_rate_effective_from = COALESCE(
      loan.interest_rate_effective_from,
      (
        SELECT MIN(disbursement.operational_date)
        FROM loan_disbursements disbursement
        WHERE disbursement.tenant_id = loan.tenant_id
          AND disbursement.loan_id = loan.id
          AND disbursement.status = 'CONFIRMED'
      ),
      loan.disbursement_date
    )
WHERE loan.interest_rate_effective_from IS NULL
   OR (
     loan.calculation_method = 'FLAT_INTEREST'
     AND loan.interest_rate_basis <> 'FLAT_ANNUAL'
   );

ALTER TABLE loans
  DROP CONSTRAINT IF EXISTS loans_interest_rate_terms_036;
ALTER TABLE loans
  ADD CONSTRAINT loans_interest_rate_terms_036 CHECK (
    interest_rate_type IN ('FIXED', 'VARIABLE')
    AND interest_rate_basis IN (
      'NOMINAL_ANNUAL', 'EFFECTIVE_ANNUAL', 'FLAT_ANNUAL'
    )
    AND interest_rate_periodicity IN (
      'ANNUAL', 'MONTHLY', 'WEEKLY', 'DAILY'
    )
    AND interest_rate_day_count IN (
      'ACTUAL_365', 'ACTUAL_360', 'THIRTY_360'
    )
  );

CREATE TABLE IF NOT EXISTS portfolio_rate_snapshot_runs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  snapshot_date date NOT NULL,
  timezone varchar(80) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'COMPLETED'
    CHECK (status IN ('COMPLETED', 'REPLACED')),
  generated_by uuid,
  generated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, snapshot_date),
  FOREIGN KEY (tenant_id, generated_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS portfolio_rate_snapshot_loans (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  snapshot_run_id uuid NOT NULL,
  snapshot_date date NOT NULL,
  loan_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  product_id uuid,
  assigned_to uuid,
  assignment_target_id uuid,
  loan_status varchar(40) NOT NULL,
  risk_level varchar(20),
  aging_bucket_code varchar(40),
  guarantee_types text[] NOT NULL DEFAULT ARRAY[]::text[],
  disbursement_date date,
  original_principal numeric(14,2) NOT NULL CHECK (original_principal > 0),
  principal_balance numeric(14,2) NOT NULL CHECK (principal_balance >= 0),
  annual_interest_rate numeric(9,6) NOT NULL
    CHECK (annual_interest_rate >= 0 AND annual_interest_rate <= 500),
  interest_rate_type varchar(20) NOT NULL,
  interest_rate_basis varchar(30) NOT NULL,
  interest_rate_periodicity varchar(20) NOT NULL,
  interest_rate_day_count varchar(20) NOT NULL,
  calculation_method varchar(40) NOT NULL,
  rate_effective_from date,
  rate_source varchar(40) NOT NULL DEFAULT 'LOAN_CONTRACT_SNAPSHOT'
    CHECK (rate_source = 'LOAN_CONTRACT_SNAPSHOT'),
  is_included boolean NOT NULL,
  exclusion_reason varchar(60),
  predecessor_loan_id uuid,
  workout_id uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, snapshot_date, loan_id),
  FOREIGN KEY (tenant_id, snapshot_run_id)
    REFERENCES portfolio_rate_snapshot_runs(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, product_id)
    REFERENCES loan_products(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, assigned_to)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, assignment_target_id)
    REFERENCES portfolio_targets(tenant_id, id) ON DELETE RESTRICT,
  CHECK (
    (is_included AND exclusion_reason IS NULL)
    OR (NOT is_included AND exclusion_reason IS NOT NULL)
  ),
  CHECK (
    interest_rate_type IN ('FIXED', 'VARIABLE')
    AND interest_rate_basis IN (
      'NOMINAL_ANNUAL', 'EFFECTIVE_ANNUAL', 'FLAT_ANNUAL'
    )
    AND interest_rate_periodicity IN (
      'ANNUAL', 'MONTHLY', 'WEEKLY', 'DAILY'
    )
    AND interest_rate_day_count IN (
      'ACTUAL_365', 'ACTUAL_360', 'THIRTY_360'
    )
  )
);

CREATE INDEX IF NOT EXISTS portfolio_rate_snapshot_history_idx
  ON portfolio_rate_snapshot_loans (
    tenant_id, snapshot_date DESC, currency, calculation_method
  );
CREATE INDEX IF NOT EXISTS portfolio_rate_snapshot_product_idx
  ON portfolio_rate_snapshot_loans (
    tenant_id, product_id, snapshot_date DESC, currency
  );
CREATE INDEX IF NOT EXISTS portfolio_rate_snapshot_collector_idx
  ON portfolio_rate_snapshot_loans (
    tenant_id, assigned_to, snapshot_date DESC, currency
  );
CREATE INDEX IF NOT EXISTS portfolio_rate_snapshot_exclusion_idx
  ON portfolio_rate_snapshot_loans (
    tenant_id, snapshot_date DESC, exclusion_reason
  )
  WHERE is_included = false;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'portfolio_rate_snapshot_runs',
    'portfolio_rate_snapshot_loans'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (
         tenant_id = NULLIF(
           current_setting(''app.tenant_id'', true), ''''
         )::uuid
       )
       WITH CHECK (
         tenant_id = NULLIF(
           current_setting(''app.tenant_id'', true), ''''
         )::uuid
       )',
      table_name
    );
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (36, 'weighted_portfolio_interest_rate_and_snapshots')
ON CONFLICT (version) DO NOTHING;

COMMIT;
