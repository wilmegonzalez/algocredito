BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS rejected_client_retention_days integer NOT NULL DEFAULT 30;

ALTER TABLE organizations
  DROP CONSTRAINT IF EXISTS organizations_rejected_client_retention_days_029;
ALTER TABLE organizations
  ADD CONSTRAINT organizations_rejected_client_retention_days_029
  CHECK (rejected_client_retention_days BETWEEN 0 AND 3650);

ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid,
  ADD COLUMN IF NOT EXISTS archive_reason varchar(1000),
  ADD COLUMN IF NOT EXISTS is_anonymized boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS anonymized_at timestamptz,
  ADD COLUMN IF NOT EXISTS anonymized_by uuid;

DO $$ BEGIN
  ALTER TABLE clients
    ADD CONSTRAINT clients_archived_by_membership_fk_029
    FOREIGN KEY (tenant_id, archived_by)
    REFERENCES memberships(tenant_id, user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE clients
    ADD CONSTRAINT clients_anonymized_by_membership_fk_029
    FOREIGN KEY (tenant_id, anonymized_by)
    REFERENCES memberships(tenant_id, user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE clients
  DROP CONSTRAINT IF EXISTS clients_archive_state_029;
ALTER TABLE clients
  ADD CONSTRAINT clients_archive_state_029 CHECK (
    (
      is_archived = false
      AND archived_at IS NULL
      AND archived_by IS NULL
      AND archive_reason IS NULL
    )
    OR
    (
      is_archived = true
      AND archived_at IS NOT NULL
      AND archived_by IS NOT NULL
      AND length(btrim(archive_reason)) >= 5
    )
  );

ALTER TABLE clients
  DROP CONSTRAINT IF EXISTS clients_anonymized_state_029;
ALTER TABLE clients
  ADD CONSTRAINT clients_anonymized_state_029 CHECK (
    (
      is_anonymized = false
      AND anonymized_at IS NULL
      AND anonymized_by IS NULL
    )
    OR
    (
      is_anonymized = true
      AND anonymized_at IS NOT NULL
      AND anonymized_by IS NOT NULL
      AND is_archived = true
      AND document_number IS NULL
      AND email IS NULL
      AND address IS NULL
      AND occupation IS NULL
      AND notes IS NULL
      AND normalized_email IS NULL
      AND normalized_document_number IS NULL
    )
  );

CREATE INDEX IF NOT EXISTS clients_operational_lifecycle_idx
  ON clients (tenant_id, created_at DESC)
  WHERE is_archived = false AND is_anonymized = false;

CREATE TABLE IF NOT EXISTS client_lifecycle_tombstones (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  operation varchar(20) NOT NULL,
  performed_by uuid NOT NULL,
  performed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reason varchar(1000) NOT NULL,
  request_id uuid,
  ip_address inet,
  user_agent varchar(500),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, performed_by)
    REFERENCES memberships(tenant_id, user_id),
  CHECK (operation IN ('ANONYMIZED', 'PURGED')),
  CHECK (length(btrim(reason)) >= 10)
);

CREATE INDEX IF NOT EXISTS client_lifecycle_tombstones_client_idx
  ON client_lifecycle_tombstones (tenant_id, client_id, performed_at DESC);

ALTER TABLE client_lifecycle_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_lifecycle_tombstones FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON client_lifecycle_tombstones;
CREATE POLICY tenant_isolation ON client_lifecycle_tombstones
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

INSERT INTO schema_migrations (version, name)
VALUES (29, 'rejected_client_archive_anonymize_and_safe_purge')
ON CONFLICT (version) DO NOTHING;

COMMIT;
