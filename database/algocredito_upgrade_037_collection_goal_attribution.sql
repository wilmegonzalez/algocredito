\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS recorded_by uuid,
  ADD COLUMN IF NOT EXISTS collected_by uuid,
  ADD COLUMN IF NOT EXISTS responsible_user_id uuid,
  ADD COLUMN IF NOT EXISTS collector_is_recorder boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS attribution_source varchar(40),
  ADD COLUMN IF NOT EXISTS attribution_reason varchar(500),
  ADD COLUMN IF NOT EXISTS attribution_regularized_by uuid,
  ADD COLUMN IF NOT EXISTS attribution_regularized_at timestamptz,
  ADD COLUMN IF NOT EXISTS attribution_regularization_reason varchar(1000);

DO $$
DECLARE
  tenant_record record;
BEGIN
  FOR tenant_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config('app.tenant_id', tenant_record.id::text, true);

    UPDATE payments
    SET recorded_by = received_by
    WHERE tenant_id = tenant_record.id
      AND recorded_by IS NULL;

    WITH resolved AS (
      SELECT
        payment.tenant_id,
        payment.id AS payment_id,
        assignment.responsible_user_id
      FROM payments AS payment
      LEFT JOIN LATERAL (
        SELECT history.responsible_user_id
        FROM loan_portfolio_assignments AS history
        WHERE history.tenant_id = payment.tenant_id
          AND history.loan_id = payment.loan_id
          AND history.status <> 'CANCELED'
          AND history.starts_on <= payment.operational_date
          AND (
            history.ends_on IS NULL
            OR history.ends_on >= payment.operational_date
          )
        ORDER BY history.assigned_at DESC, history.id DESC
        LIMIT 1
      ) AS assignment ON true
      WHERE payment.tenant_id = tenant_record.id
    )
    UPDATE payments AS payment
    SET
      responsible_user_id = COALESCE(
        payment.responsible_user_id,
        resolved.responsible_user_id
      ),
      attribution_source = CASE
        WHEN payment.collected_by IS NOT NULL THEN 'EXPLICIT_COLLECTOR'
        WHEN COALESCE(
          payment.responsible_user_id,
          resolved.responsible_user_id
        ) IS NOT NULL THEN 'PORTFOLIO_HISTORY'
        WHEN payment.collector_is_recorder THEN 'RECORDER_CONFIRMED'
        ELSE 'UNASSIGNED'
      END,
      attribution_reason = CASE
        WHEN payment.collected_by IS NOT NULL
          THEN 'Cobrador indicado explícitamente al registrar el pago.'
        WHEN COALESCE(
          payment.responsible_user_id,
          resolved.responsible_user_id
        ) IS NOT NULL
          THEN 'Responsable vigente de la cartera en la fecha operativa del pago.'
        WHEN payment.collector_is_recorder
          THEN 'La operación confirma que quien registró también recibió el pago.'
        ELSE
          'No existe cobrador explícito ni responsable histórico determinístico.'
      END
    FROM resolved
    WHERE resolved.tenant_id = payment.tenant_id
      AND resolved.payment_id = payment.id
      AND payment.tenant_id = tenant_record.id
      AND (
        payment.responsible_user_id IS NULL
        OR payment.attribution_source IS NULL
        OR payment.attribution_reason IS NULL
      );
  END LOOP;
END
$$;

ALTER TABLE payments
  ALTER COLUMN recorded_by SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'payments'::regclass
      AND conname = 'payments_recorded_by_membership_fk'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_recorded_by_membership_fk
      FOREIGN KEY (tenant_id, recorded_by)
      REFERENCES memberships(tenant_id, user_id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'payments'::regclass
      AND conname = 'payments_collected_by_membership_fk'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_collected_by_membership_fk
      FOREIGN KEY (tenant_id, collected_by)
      REFERENCES memberships(tenant_id, user_id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'payments'::regclass
      AND conname = 'payments_responsible_user_membership_fk'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_responsible_user_membership_fk
      FOREIGN KEY (tenant_id, responsible_user_id)
      REFERENCES memberships(tenant_id, user_id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'payments'::regclass
      AND conname = 'payments_attribution_regularized_by_membership_fk'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_attribution_regularized_by_membership_fk
      FOREIGN KEY (tenant_id, attribution_regularized_by)
      REFERENCES memberships(tenant_id, user_id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'payments'::regclass
      AND conname = 'payments_attribution_source_check'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_attribution_source_check
      CHECK (
        attribution_source IS NULL
        OR attribution_source IN (
          'EXPLICIT_COLLECTOR',
          'CASH_SESSION_OWNER',
          'PORTFOLIO_HISTORY',
          'RECORDER_CONFIRMED',
          'MANUAL_REGULARIZATION',
          'UNASSIGNED'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'payments'::regclass
      AND conname = 'payments_attribution_regularization_check'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_attribution_regularization_check
      CHECK (
        (
          attribution_regularized_at IS NULL
          AND attribution_regularized_by IS NULL
          AND attribution_regularization_reason IS NULL
        )
        OR
        (
          attribution_regularized_at IS NOT NULL
          AND attribution_regularized_by IS NOT NULL
          AND length(btrim(attribution_regularization_reason)) >= 5
        )
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS payments_goal_period_attribution_idx
  ON payments (
    tenant_id,
    currency,
    operational_date,
    status,
    collected_by,
    responsible_user_id,
    recorded_by
  );

CREATE INDEX IF NOT EXISTS payments_goal_loan_period_idx
  ON payments (tenant_id, loan_id, operational_date, status);

INSERT INTO schema_migrations(version, name)
VALUES (37, 'collection_goal_retroactive_attribution')
ON CONFLICT (version) DO NOTHING;

COMMIT;
