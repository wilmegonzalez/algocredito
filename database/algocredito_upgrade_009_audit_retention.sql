BEGIN;

DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);
    DELETE FROM audit_logs
    WHERE tenant_id = organization_id
      AND created_at < CURRENT_TIMESTAMP - interval '30 days';
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (9, 'thirty_day_audit_log_retention')
ON CONFLICT (version) DO NOTHING;

COMMIT;
