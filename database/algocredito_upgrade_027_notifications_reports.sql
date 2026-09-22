\set ON_ERROR_STOP on

BEGIN;

CREATE TABLE IF NOT EXISTS notification_event_settings (
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  event_type varchar(80) NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  audiences jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, event_type),
  CONSTRAINT notification_event_settings_event_check CHECK (
    event_type IN (
      'INSTALLMENT_DUE_SOON', 'INSTALLMENT_OVERDUE', 'PAYMENT_RECEIVED',
      'LOAN_APPROVED', 'LOAN_REJECTED', 'LOAN_RETURNED',
      'DOCUMENTS_PENDING', 'CONTRACT_AVAILABLE', 'LOAN_DISBURSED',
      'PASSWORD_CHANGED', 'MFA_CHANGED', 'NEW_SESSION',
      'COLLECTION_TASK_DUE', 'PAYMENT_PROMISE_DUE'
    )
  ),
  CONSTRAINT notification_event_settings_audiences_check CHECK (
    jsonb_typeof(audiences) = 'array'
  )
);

CREATE TABLE IF NOT EXISTS notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  event_type varchar(80) NOT NULL,
  aggregate_type varchar(40) NOT NULL,
  aggregate_id uuid,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  affected_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  assigned_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  title varchar(180) NOT NULL,
  body varchar(500) NOT NULL,
  resource_type varchar(40),
  resource_id uuid,
  action_url varchar(300),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  deduplication_key varchar(240) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING',
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at timestamptz,
  last_error varchar(500),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT notification_outbox_event_check CHECK (
    event_type IN (
      'INSTALLMENT_DUE_SOON', 'INSTALLMENT_OVERDUE', 'PAYMENT_RECEIVED',
      'LOAN_APPROVED', 'LOAN_REJECTED', 'LOAN_RETURNED',
      'DOCUMENTS_PENDING', 'CONTRACT_AVAILABLE', 'LOAN_DISBURSED',
      'PASSWORD_CHANGED', 'MFA_CHANGED', 'NEW_SESSION',
      'COLLECTION_TASK_DUE', 'PAYMENT_PROMISE_DUE'
    )
  ),
  CONSTRAINT notification_outbox_status_check CHECK (
    status IN ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED')
  ),
  CONSTRAINT notification_outbox_action_url_check CHECK (
    action_url IS NULL OR action_url ~ '^/[a-z0-9/?=&._-]+$'
  ),
  UNIQUE (tenant_id, deduplication_key)
);

CREATE INDEX IF NOT EXISTS notification_outbox_pending_idx
  ON notification_outbox (tenant_id, available_at, created_at)
  WHERE status IN ('PENDING', 'FAILED');

CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  recipient_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  outbox_id uuid NOT NULL REFERENCES notification_outbox(id) ON DELETE RESTRICT,
  event_type varchar(80) NOT NULL,
  title varchar(180) NOT NULL,
  body varchar(500) NOT NULL,
  resource_type varchar(40),
  resource_id uuid,
  action_url varchar(300),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT notifications_action_url_check CHECK (
    action_url IS NULL OR action_url ~ '^/[a-z0-9/?=&._-]+$'
  ),
  UNIQUE (outbox_id, recipient_user_id)
);

CREATE INDEX IF NOT EXISTS notifications_recipient_feed_idx
  ON notifications (tenant_id, recipient_user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS notifications_recipient_unread_idx
  ON notifications (tenant_id, recipient_user_id, created_at DESC)
  WHERE read_at IS NULL;

DROP TRIGGER IF EXISTS notification_event_settings_updated_at
  ON notification_event_settings;
CREATE TRIGGER notification_event_settings_updated_at
BEFORE UPDATE ON notification_event_settings
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DO $$
DECLARE
  protected_table text;
BEGIN
  FOREACH protected_table IN ARRAY ARRAY[
    'notification_event_settings', 'notification_outbox', 'notifications'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', protected_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', protected_table);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', protected_table);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
       WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      protected_table
    );
  END LOOP;
END $$;

DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN SELECT id FROM organizations
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);

    INSERT INTO notification_event_settings (tenant_id, event_type, audiences)
    VALUES
      (organization_record.id, 'INSTALLMENT_DUE_SOON', '[{"type":"OWNER"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb),
      (organization_record.id, 'INSTALLMENT_OVERDUE', '[{"type":"OWNER"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb),
      (organization_record.id, 'PAYMENT_RECEIVED', '[{"type":"OWNER"},{"type":"ADMIN"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb),
      (organization_record.id, 'LOAN_APPROVED', '[{"type":"OWNER"},{"type":"ADMIN"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb),
      (organization_record.id, 'LOAN_REJECTED', '[{"type":"OWNER"},{"type":"ADMIN"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb),
      (organization_record.id, 'LOAN_RETURNED', '[{"type":"OWNER"},{"type":"ADMIN"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb),
      (organization_record.id, 'DOCUMENTS_PENDING', '[{"type":"OWNER"},{"type":"ADMIN"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb),
      (organization_record.id, 'CONTRACT_AVAILABLE', '[{"type":"OWNER"},{"type":"ADMIN"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb),
      (organization_record.id, 'LOAN_DISBURSED', '[{"type":"OWNER"},{"type":"ADMIN"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb),
      (organization_record.id, 'PASSWORD_CHANGED', '[{"type":"AFFECTED_USER"}]'::jsonb),
      (organization_record.id, 'MFA_CHANGED', '[{"type":"AFFECTED_USER"}]'::jsonb),
      (organization_record.id, 'NEW_SESSION', '[{"type":"AFFECTED_USER"}]'::jsonb),
      (organization_record.id, 'COLLECTION_TASK_DUE', '[{"type":"OWNER"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb),
      (organization_record.id, 'PAYMENT_PROMISE_DUE', '[{"type":"OWNER"},{"type":"ASSIGNED_COLLECTOR"}]'::jsonb)
    ON CONFLICT (tenant_id, event_type) DO NOTHING;

    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(
        permissions || ARRAY[
          'notifications.view', 'reports.view', 'reports.export'
        ]::text[]
      ) AS permission
    )
    WHERE tenant_id = organization_record.id
      AND is_system = true
      AND code = 'ADMIN';

    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(
        permissions || ARRAY['notifications.view', 'reports.view']::text[]
      ) AS permission
    )
    WHERE tenant_id = organization_record.id
      AND is_system = true
      AND code IN ('COLLECTOR', 'VIEWER');
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (27, 'tenant_notifications_outbox_and_operational_financial_reports')
ON CONFLICT (version) DO NOTHING;

COMMIT;
