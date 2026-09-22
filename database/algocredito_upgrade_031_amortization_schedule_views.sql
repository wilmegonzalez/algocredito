BEGIN;

ALTER TABLE payment_allocations
  ADD COLUMN IF NOT EXISTS principal_amount numeric(14,2),
  ADD COLUMN IF NOT EXISTS interest_amount numeric(14,2),
  ADD COLUMN IF NOT EXISTS late_fee_amount numeric(14,2),
  ADD COLUMN IF NOT EXISTS charges_amount numeric(14,2),
  ADD COLUMN IF NOT EXISTS other_amount numeric(14,2);

DO $$
DECLARE
  tenant_record record;
BEGIN
  FOR tenant_record IN SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', tenant_record.id::text, true);

WITH allocation_context AS (
  SELECT
    allocation.id,
    allocation.amount,
    payment.payment_type::text AS payment_type,
    installment.interest_amount,
    GREATEST(
      installment.total_amount
      - installment.principal_amount
      - installment.interest_amount,
      0
    ) AS scheduled_charges,
    COALESCE(
      SUM(allocation.amount) OVER (
        PARTITION BY allocation.tenant_id, allocation.installment_id
        ORDER BY payment.payment_date, payment.created_at,
                 allocation.created_at, allocation.id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ),
      0
    ) AS previously_allocated
  FROM payment_allocations allocation
  JOIN payments payment
    ON payment.tenant_id = allocation.tenant_id
   AND payment.id = allocation.payment_id
  LEFT JOIN installments installment
    ON installment.tenant_id = allocation.tenant_id
   AND installment.id = allocation.installment_id
  WHERE allocation.tenant_id = tenant_record.id
),
interest_split AS (
  SELECT
    context.*,
    CASE
      WHEN context.payment_type = 'INSTALLMENT'
        AND context.interest_amount IS NOT NULL
      THEN LEAST(
        context.amount,
        GREATEST(context.interest_amount - context.previously_allocated, 0)
      )
      ELSE 0::numeric
    END AS allocated_interest
  FROM allocation_context context
),
charge_split AS (
  SELECT
    split.*,
    CASE
      WHEN split.payment_type = 'INSTALLMENT'
        AND split.scheduled_charges IS NOT NULL
      THEN LEAST(
        split.amount - split.allocated_interest,
        GREATEST(
          split.scheduled_charges
          - GREATEST(
            split.previously_allocated - COALESCE(split.interest_amount, 0),
            0
          ),
          0
        )
      )
      ELSE 0::numeric
    END AS allocated_charges
  FROM interest_split split
)
UPDATE payment_allocations allocation
SET
  interest_amount = split.allocated_interest,
  charges_amount = split.allocated_charges,
  principal_amount = (
    split.amount - split.allocated_interest - split.allocated_charges
  ),
  late_fee_amount = 0,
  other_amount = 0
FROM charge_split split
WHERE allocation.id = split.id
  AND allocation.tenant_id = tenant_record.id
  AND (
    allocation.principal_amount IS NULL
    OR allocation.interest_amount IS NULL
    OR allocation.late_fee_amount IS NULL
    OR allocation.charges_amount IS NULL
    OR allocation.other_amount IS NULL
  );

UPDATE payment_allocations
SET
  principal_amount = COALESCE(principal_amount, amount),
  interest_amount = COALESCE(interest_amount, 0),
  late_fee_amount = COALESCE(late_fee_amount, 0),
  charges_amount = COALESCE(charges_amount, 0),
  other_amount = COALESCE(other_amount, 0)
WHERE tenant_id = tenant_record.id
  AND (
    principal_amount IS NULL
    OR interest_amount IS NULL
    OR late_fee_amount IS NULL
    OR charges_amount IS NULL
    OR other_amount IS NULL
  );
  END LOOP;
END $$;

ALTER TABLE payment_allocations
  ALTER COLUMN principal_amount SET DEFAULT 0,
  ALTER COLUMN principal_amount SET NOT NULL,
  ALTER COLUMN interest_amount SET DEFAULT 0,
  ALTER COLUMN interest_amount SET NOT NULL,
  ALTER COLUMN late_fee_amount SET DEFAULT 0,
  ALTER COLUMN late_fee_amount SET NOT NULL,
  ALTER COLUMN charges_amount SET DEFAULT 0,
  ALTER COLUMN charges_amount SET NOT NULL,
  ALTER COLUMN other_amount SET DEFAULT 0,
  ALTER COLUMN other_amount SET NOT NULL;

ALTER TABLE payment_allocations
  DROP CONSTRAINT IF EXISTS payment_allocations_component_amounts_nonnegative,
  DROP CONSTRAINT IF EXISTS payment_allocations_component_total;

ALTER TABLE payment_allocations
  ADD CONSTRAINT payment_allocations_component_amounts_nonnegative CHECK (
    principal_amount >= 0
    AND interest_amount >= 0
    AND late_fee_amount >= 0
    AND charges_amount >= 0
    AND other_amount >= 0
  ),
  ADD CONSTRAINT payment_allocations_component_total CHECK (
    principal_amount
    + interest_amount
    + late_fee_amount
    + charges_amount
    + other_amount
    = amount
  );

CREATE INDEX IF NOT EXISTS idx_payment_allocations_installment_execution
  ON payment_allocations (tenant_id, installment_id, created_at, id);

INSERT INTO schema_migrations (version, name)
VALUES (31, 'amortization_schedule_views_and_allocation_components')
ON CONFLICT (version) DO NOTHING;

COMMIT;
