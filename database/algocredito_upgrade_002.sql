BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS schema_migrations (
  version integer PRIMARY KEY,
  name varchar(160) NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_memberships_tenant_active
  ON memberships(tenant_id, is_active);

DROP TRIGGER IF EXISTS memberships_updated_at ON memberships;
CREATE TRIGGER memberships_updated_at BEFORE UPDATE ON memberships
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'loans_tenant_creator_membership_fk'
  ) THEN
    ALTER TABLE loans
      ADD CONSTRAINT loans_tenant_creator_membership_fk
      FOREIGN KEY (tenant_id, created_by)
      REFERENCES memberships(tenant_id, user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_tenant_receiver_membership_fk'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_tenant_receiver_membership_fk
      FOREIGN KEY (tenant_id, received_by)
      REFERENCES memberships(tenant_id, user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'audit_tenant_user_membership_fk'
  ) THEN
    ALTER TABLE audit_logs
      ADD CONSTRAINT audit_tenant_user_membership_fk
      FOREIGN KEY (tenant_id, user_id)
      REFERENCES memberships(tenant_id, user_id);
  END IF;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES
  (1, 'initial_multitenant_schema'),
  (2, 'active_memberships_and_tenant_member_foreign_keys')
ON CONFLICT (version) DO NOTHING;

COMMIT;
