BEGIN;

ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS request_id uuid,
  ADD COLUMN IF NOT EXISTS ip_address inet,
  ADD COLUMN IF NOT EXISTS user_agent varchar(500);

CREATE INDEX IF NOT EXISTS idx_audit_tenant_action_date
  ON audit_logs(tenant_id, action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_user_date
  ON audit_logs(tenant_id, user_id, created_at DESC);

DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);
    UPDATE roles
    SET permissions = array_append(permissions, 'audit.view')
    WHERE tenant_id = organization_id
      AND code = 'ADMIN'
      AND NOT ('audit.view' = ANY(permissions));
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (7, 'tenant_audit_center_request_context_and_access_permission')
ON CONFLICT (version) DO NOTHING;

COMMIT;
