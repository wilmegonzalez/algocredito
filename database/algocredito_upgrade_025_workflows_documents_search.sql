BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS given_name varchar(80),
  ADD COLUMN IF NOT EXISTS family_name varchar(80);

CREATE TABLE IF NOT EXISTS client_approval_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  previous_status client_approval_status,
  new_status client_approval_status NOT NULL,
  action varchar(50) NOT NULL,
  reason varchar(1000),
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, client_id)
    REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, actor_id)
    REFERENCES memberships(tenant_id, user_id),
  CHECK (
    action IN (
      'CREATED', 'AUTO_APPROVED', 'SUBMITTED', 'APPROVED',
      'REJECTED', 'RETURNED', 'RESUBMITTED', 'REOPENED'
    )
  ),
  CHECK (
    action NOT IN ('REJECTED', 'RETURNED', 'REOPENED')
    OR length(btrim(reason)) >= 3
  )
);

CREATE INDEX IF NOT EXISTS idx_client_approval_events_history
  ON client_approval_events (tenant_id, client_id, created_at DESC);

ALTER TABLE loan_contracts
  ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid,
  ADD COLUMN IF NOT EXISTS archive_reason varchar(1000);

DO $$ BEGIN
  ALTER TABLE loan_contracts
    ADD CONSTRAINT loan_contracts_archived_by_fk_025
    FOREIGN KEY (tenant_id, archived_by)
    REFERENCES memberships(tenant_id, user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE loan_contracts
    ADD CONSTRAINT loan_contracts_archive_state_025
    CHECK (
      (is_archived = false AND archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
      OR
      (is_archived = true AND archived_at IS NOT NULL AND archived_by IS NOT NULL
       AND length(btrim(archive_reason)) >= 5)
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS loan_supporting_documents (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  contract_id uuid,
  file_id uuid NOT NULL,
  document_type varchar(40) NOT NULL,
  title varchar(180) NOT NULL,
  version integer NOT NULL,
  signature_status varchar(30) NOT NULL DEFAULT 'NOT_APPLICABLE',
  integrity_sha256 char(64) NOT NULL,
  uploaded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  is_archived boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  archived_by uuid,
  archive_reason varchar(1000),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, loan_id, document_type, version),
  FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, contract_id)
    REFERENCES loan_contracts(tenant_id, id),
  FOREIGN KEY (tenant_id, file_id)
    REFERENCES stored_files(tenant_id, id),
  FOREIGN KEY (tenant_id, uploaded_by)
    REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, archived_by)
    REFERENCES memberships(tenant_id, user_id),
  CHECK (document_type IN ('ADDENDUM', 'ADDITIONAL')),
  CHECK (signature_status IN ('NOT_APPLICABLE', 'PENDING', 'SIGNED')),
  CHECK (version >= 1),
  CHECK (integrity_sha256 ~ '^[0-9a-f]{64}$'),
  CHECK (
    (is_archived = false AND archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
    OR
    (is_archived = true AND archived_at IS NOT NULL AND archived_by IS NOT NULL
     AND length(btrim(archive_reason)) >= 5)
  )
);

CREATE INDEX IF NOT EXISTS idx_loan_supporting_documents_history
  ON loan_supporting_documents (
    tenant_id, loan_id, document_type, version DESC
  );

ALTER TABLE client_approval_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_approval_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON client_approval_events;
CREATE POLICY tenant_isolation ON client_approval_events
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE loan_supporting_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE loan_supporting_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON loan_supporting_documents;
CREATE POLICY tenant_isolation ON loan_supporting_documents
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

DO $$
DECLARE
  tenant record;
BEGIN
  FOR tenant IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', tenant.id::text, true);

    INSERT INTO client_approval_events (
      tenant_id, client_id, previous_status, new_status, action,
      reason, actor_id, created_at
    )
    SELECT client.tenant_id,
           client.id,
           NULL,
           client.approval_status,
           CASE client.approval_status
             WHEN 'APPROVED' THEN 'APPROVED'
             WHEN 'REJECTED' THEN 'REJECTED'
             WHEN 'RETURNED_FOR_CORRECTION' THEN 'RETURNED'
             ELSE 'SUBMITTED'
           END,
           CASE
             WHEN client.approval_status IN (
               'REJECTED', 'RETURNED_FOR_CORRECTION'
             )
             THEN COALESCE(
               NULLIF(btrim(client.review_notes), ''),
               'Migración de historial existente'
             )
             ELSE client.review_notes
           END,
           COALESCE(client.reviewed_by, client.created_by),
           COALESCE(client.reviewed_at, client.created_at)
    FROM clients client
    WHERE client.tenant_id = tenant.id
      AND NOT EXISTS (
        SELECT 1
        FROM client_approval_events event
        WHERE event.tenant_id = client.tenant_id
          AND event.client_id = client.id
      );

    UPDATE roles
    SET permissions = permissions || ARRAY['clients.reopen']::text[]
    WHERE tenant_id = tenant.id
      AND code = 'ADMIN'
      AND NOT ('clients.reopen' = ANY(permissions));

    UPDATE roles
    SET permissions = permissions || ARRAY['loans.contracts.archive']::text[]
    WHERE tenant_id = tenant.id
      AND code = 'ADMIN'
      AND NOT ('loans.contracts.archive' = ANY(permissions));
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (25, 'client_reopen_team_identity_contract_documents_search')
ON CONFLICT (version) DO NOTHING;

COMMIT;
