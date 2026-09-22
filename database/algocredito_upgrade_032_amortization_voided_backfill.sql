BEGIN;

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
          SUM(
            CASE
              WHEN payment.status = 'CONFIRMED' THEN allocation.amount
              ELSE 0
            END
          ) OVER (
            PARTITION BY allocation.tenant_id, allocation.installment_id
            ORDER BY payment.payment_date, payment.created_at,
                     allocation.created_at, allocation.id
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          ),
          0
        ) AS previously_confirmed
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
            GREATEST(
              context.interest_amount - context.previously_confirmed,
              0
            )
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
                split.previously_confirmed
                - COALESCE(split.interest_amount, 0),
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
    WHERE allocation.tenant_id = tenant_record.id
      AND allocation.id = split.id;
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (32, 'amortization_voided_payment_backfill_correction')
ON CONFLICT (version) DO NOTHING;

COMMIT;
