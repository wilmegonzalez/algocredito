BEGIN;

DO $$ BEGIN
  CREATE TYPE payment_application AS ENUM ('INSTALLMENT', 'PRINCIPAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE principal_strategy AS ENUM ('REDUCE_TERM', 'REDUCE_PAYMENT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS payment_type payment_application NOT NULL DEFAULT 'INSTALLMENT',
  ADD COLUMN IF NOT EXISTS principal_strategy principal_strategy;

UPDATE payments
SET payment_type = 'INSTALLMENT'
WHERE payment_type IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'payments_principal_strategy_consistency'
      AND conrelid = 'payments'::regclass
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_principal_strategy_consistency
      CHECK (
        (payment_type = 'INSTALLMENT' AND principal_strategy IS NULL)
        OR
        (payment_type = 'PRINCIPAL' AND principal_strategy IS NOT NULL)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_payments_loan_type
  ON payments(tenant_id, loan_id, payment_type);

INSERT INTO schema_migrations (version, name)
VALUES (6, 'installment_and_principal_prepayment_strategies')
ON CONFLICT (version) DO NOTHING;

COMMIT;
