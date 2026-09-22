BEGIN;

ALTER TABLE loans ADD COLUMN IF NOT EXISTS currency char(3);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency char(3);

DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);

    UPDATE loans l
    SET currency = upper(o.currency)
    FROM organizations o
    WHERE o.id = organization_id
      AND l.tenant_id = organization_id
      AND l.currency IS NULL;

    UPDATE payments p
    SET currency = l.currency
    FROM loans l
    WHERE l.tenant_id = organization_id
      AND p.tenant_id = organization_id
      AND l.id = p.loan_id
      AND p.currency IS NULL;

    UPDATE subscriptions
    SET status = 'PAST_DUE'
    WHERE tenant_id = organization_id
      AND status = 'TRIALING'
      AND (trial_ends_at IS NULL OR trial_ends_at <= CURRENT_TIMESTAMP);
  END LOOP;
END $$;

ALTER TABLE loans ALTER COLUMN currency SET NOT NULL;
ALTER TABLE payments ALTER COLUMN currency SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'loans_currency_format'
  ) THEN
    ALTER TABLE loans
      ADD CONSTRAINT loans_currency_format CHECK (currency ~ '^[A-Z]{3}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_currency_format'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_currency_format CHECK (currency ~ '^[A-Z]{3}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'loans_tenant_id_id_currency_key'
  ) THEN
    ALTER TABLE loans
      ADD CONSTRAINT loans_tenant_id_id_currency_key UNIQUE (tenant_id, id, currency);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_loan_currency_fk'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_loan_currency_fk
      FOREIGN KEY (tenant_id, loan_id, currency)
      REFERENCES loans (tenant_id, id, currency);
  END IF;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (10, 'real_trial_expiration_and_transaction_currency_snapshots')
ON CONFLICT (version) DO NOTHING;

COMMIT;
