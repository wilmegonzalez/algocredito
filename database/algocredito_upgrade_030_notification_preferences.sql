\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE notification_event_settings
  ADD COLUMN IF NOT EXISTS is_mandatory boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS advance_days smallint NOT NULL DEFAULT 0;

ALTER TABLE notification_event_settings
  DROP CONSTRAINT IF EXISTS notification_event_settings_advance_days_030;
ALTER TABLE notification_event_settings
  ADD CONSTRAINT notification_event_settings_advance_days_030
  CHECK (advance_days BETWEEN 0 AND 90);

ALTER TABLE notification_event_settings
  DROP CONSTRAINT IF EXISTS notification_event_settings_mandatory_enabled_030;
ALTER TABLE notification_event_settings
  ADD CONSTRAINT notification_event_settings_mandatory_enabled_030
  CHECK (is_mandatory = false OR enabled = true);

ALTER TABLE notification_event_settings
  DROP CONSTRAINT IF EXISTS notification_event_settings_event_check;
ALTER TABLE notification_event_settings
  ADD CONSTRAINT notification_event_settings_event_check CHECK (
    event_type IN (
      'INSTALLMENT_DUE_SOON', 'INSTALLMENT_OVERDUE', 'PAYMENT_RECEIVED',
      'LOAN_APPROVED', 'LOAN_REJECTED', 'LOAN_RETURNED',
      'DOCUMENTS_PENDING', 'CONTRACT_AVAILABLE', 'LOAN_DISBURSED',
      'PASSWORD_CHANGED', 'MFA_CHANGED', 'NEW_SESSION',
      'ROLE_PERMISSIONS_CHANGED', 'PAYMENT_REVERSED',
      'COLLECTION_TASK_DUE', 'PAYMENT_PROMISE_DUE'
    )
  );

ALTER TABLE notification_outbox
  DROP CONSTRAINT IF EXISTS notification_outbox_event_check;
ALTER TABLE notification_outbox
  ADD CONSTRAINT notification_outbox_event_check CHECK (
    event_type IN (
      'INSTALLMENT_DUE_SOON', 'INSTALLMENT_OVERDUE', 'PAYMENT_RECEIVED',
      'LOAN_APPROVED', 'LOAN_REJECTED', 'LOAN_RETURNED',
      'DOCUMENTS_PENDING', 'CONTRACT_AVAILABLE', 'LOAN_DISBURSED',
      'PASSWORD_CHANGED', 'MFA_CHANGED', 'NEW_SESSION',
      'ROLE_PERMISSIONS_CHANGED', 'PAYMENT_REVERSED',
      'COLLECTION_TASK_DUE', 'PAYMENT_PROMISE_DUE'
    )
  );

DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN SELECT id FROM organizations
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_record.id::text,
      true
    );
    INSERT INTO notification_event_settings (
      tenant_id, event_type, enabled, is_mandatory, advance_days, audiences
    )
    VALUES
      (
        organization_record.id,
        'ROLE_PERMISSIONS_CHANGED',
        true,
        true,
        0,
        '[{"type":"OWNER"},{"type":"ADMIN"}]'::jsonb
      ),
      (
        organization_record.id,
        'PAYMENT_REVERSED',
        true,
        true,
        0,
        '[{"type":"OWNER"},{"type":"ADMIN"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb
      )
    ON CONFLICT (tenant_id, event_type) DO NOTHING;

    UPDATE notification_event_settings
    SET is_mandatory = true,
        enabled = true
    WHERE tenant_id = organization_record.id
      AND event_type IN (
        'PASSWORD_CHANGED', 'MFA_CHANGED', 'NEW_SESSION',
        'LOAN_DISBURSED', 'ROLE_PERMISSIONS_CHANGED', 'PAYMENT_REVERSED'
      );

    UPDATE notification_event_settings
    SET advance_days = CASE event_type
      WHEN 'INSTALLMENT_DUE_SOON' THEN 3
      WHEN 'PAYMENT_PROMISE_DUE' THEN 1
      WHEN 'COLLECTION_TASK_DUE' THEN 1
      ELSE advance_days
    END
    WHERE tenant_id = organization_record.id;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

CREATE TABLE IF NOT EXISTS notification_user_preferences (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  event_type varchar(80) NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, user_id, event_type),
  CONSTRAINT notification_user_preferences_membership_fk_030
    FOREIGN KEY (tenant_id, user_id)
    REFERENCES memberships(tenant_id, user_id)
    ON DELETE RESTRICT,
  CONSTRAINT notification_user_preferences_setting_fk_030
    FOREIGN KEY (tenant_id, event_type)
    REFERENCES notification_event_settings(tenant_id, event_type)
    ON DELETE RESTRICT
);

DROP TRIGGER IF EXISTS notification_user_preferences_updated_at
  ON notification_user_preferences;
CREATE TRIGGER notification_user_preferences_updated_at
BEFORE UPDATE ON notification_user_preferences
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS notification_user_preferences_user_idx
  ON notification_user_preferences (tenant_id, user_id, event_type);

ALTER TABLE notification_user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_user_preferences FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON notification_user_preferences;
CREATE POLICY tenant_isolation ON notification_user_preferences
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

INSERT INTO schema_migrations (version, name)
VALUES (30, 'notification_live_state_and_user_preferences')
ON CONFLICT (version) DO NOTHING;

COMMIT;
