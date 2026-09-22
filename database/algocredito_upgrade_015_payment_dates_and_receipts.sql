BEGIN;

DO $$ BEGIN
  CREATE TYPE payment_status AS ENUM ('CONFIRMED', 'VOIDED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS status payment_status NOT NULL DEFAULT 'CONFIRMED',
  ADD COLUMN IF NOT EXISTS classification varchar(40) NOT NULL DEFAULT 'INSTALLMENT_REGULAR',
  ADD COLUMN IF NOT EXISTS operational_date date,
  ADD COLUMN IF NOT EXISTS balance_before numeric(14,2),
  ADD COLUMN IF NOT EXISTS balance_after numeric(14,2);

DO $$
DECLARE
  organization_row record;
BEGIN
  FOR organization_row IN
    SELECT id, timezone FROM organizations ORDER BY id
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_row.id::text,
      true
    );
    UPDATE payments p
    SET operational_date = COALESCE(
          p.operational_date,
          (p.payment_date AT TIME ZONE organization_row.timezone)::date
        ),
        balance_before = COALESCE(p.balance_before, p.amount),
        balance_after = COALESCE(p.balance_after, 0)
    WHERE p.tenant_id = organization_row.id
      AND (
        p.operational_date IS NULL
        OR p.balance_before IS NULL
        OR p.balance_after IS NULL
      );
  END LOOP;
END $$;

ALTER TABLE payments
  ALTER COLUMN operational_date SET NOT NULL,
  ALTER COLUMN balance_before SET NOT NULL,
  ALTER COLUMN balance_after SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payments_balance_snapshot_valid'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_balance_snapshot_valid
      CHECK (balance_before >= 0 AND balance_after >= 0);
  END IF;
END $$;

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

CREATE INDEX IF NOT EXISTS idx_payment_receipts_tenant_generated
  ON payment_receipts(tenant_id, generated_at DESC);

ALTER TABLE payment_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_receipts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON payment_receipts;
CREATE POLICY tenant_isolation ON payment_receipts
USING (
  tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
)
WITH CHECK (
  tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
);

INSERT INTO schema_migrations (version, name)
VALUES (15, 'strict_payment_dates_financial_snapshots_and_receipts')
ON CONFLICT (version) DO NOTHING;

COMMIT;
