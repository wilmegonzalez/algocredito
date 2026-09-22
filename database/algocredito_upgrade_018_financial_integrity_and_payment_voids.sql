BEGIN;

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS voided_at timestamptz,
  ADD COLUMN IF NOT EXISTS voided_by uuid,
  ADD COLUMN IF NOT EXISTS void_reason varchar(500);

UPDATE payments
SET voided_at = COALESCE(voided_at, created_at),
    voided_by = COALESCE(voided_by, received_by),
    void_reason = COALESCE(
      void_reason,
      'Anulación histórica sin motivo disponible.'
    )
WHERE status = 'VOIDED'
  AND (
    voided_at IS NULL
    OR voided_by IS NULL
    OR void_reason IS NULL
  );

DO $$ BEGIN
  ALTER TABLE payments
    ADD CONSTRAINT payments_voided_by_fk
    FOREIGN KEY (tenant_id, voided_by)
    REFERENCES memberships(tenant_id, user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE payments
    ADD CONSTRAINT payments_void_state_consistency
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
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE payment_allocations
  ADD COLUMN IF NOT EXISTS installment_number_snapshot integer;

UPDATE payment_allocations allocation
SET installment_number_snapshot = installment.installment_number
FROM installments installment
WHERE installment.tenant_id = allocation.tenant_id
  AND installment.id = allocation.installment_id
  AND allocation.installment_number_snapshot IS NULL;

ALTER TABLE payment_allocations
  ALTER COLUMN installment_id DROP NOT NULL;

ALTER TABLE payment_allocations
  DROP CONSTRAINT IF EXISTS payment_allocations_tenant_id_installment_id_fkey;
ALTER TABLE payment_allocations
  DROP CONSTRAINT IF EXISTS payment_allocations_installment_fk;
ALTER TABLE payment_allocations
  ADD CONSTRAINT payment_allocations_installment_fk
  FOREIGN KEY (tenant_id, installment_id)
  REFERENCES installments(tenant_id, id)
  ON DELETE SET NULL (installment_id);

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

CREATE INDEX IF NOT EXISTS idx_payments_confirmed_loan_created
  ON payments(tenant_id, loan_id, created_at DESC, id DESC)
  WHERE status = 'CONFIRMED';
CREATE INDEX IF NOT EXISTS idx_payment_financial_snapshots_loan
  ON payment_financial_snapshots(tenant_id, loan_id, created_at DESC);

ALTER TABLE payment_financial_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_financial_snapshots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON payment_financial_snapshots;
CREATE POLICY tenant_isolation ON payment_financial_snapshots
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

UPDATE roles
SET permissions = array_append(permissions, 'payments.void'),
    updated_at = CURRENT_TIMESTAMP
WHERE code = 'ADMIN'
  AND is_system = true
  AND NOT permissions @> ARRAY['payments.void']::text[];

INSERT INTO schema_migrations (version, name)
VALUES (18, 'financial_integrity_confirmed_balances_and_payment_voids')
ON CONFLICT (version) DO NOTHING;

COMMIT;
