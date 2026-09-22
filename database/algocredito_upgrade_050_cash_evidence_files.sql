\set ON_ERROR_STOP on

BEGIN;

CREATE TABLE IF NOT EXISTS cash_evidence_documents (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  cash_session_id uuid,
  payment_id uuid,
  file_id uuid NOT NULL,
  purpose varchar(30) NOT NULL,
  method payment_method,
  status varchar(20) NOT NULL DEFAULT 'STAGED',
  attached_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_evidence_branch_fk_050
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_evidence_session_fk_050
    FOREIGN KEY (tenant_id, cash_session_id, branch_id)
    REFERENCES cash_sessions(tenant_id, id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT cash_evidence_payment_fk_050
    FOREIGN KEY (tenant_id, payment_id)
    REFERENCES payments(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_evidence_file_fk_050
    FOREIGN KEY (tenant_id, file_id)
    REFERENCES stored_files(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_evidence_creator_fk_050
    FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_evidence_purpose_valid_050 CHECK (
    purpose IN (
      'PAYMENT',
      'CLOSURE',
      'MOVEMENT',
      'DIFFERENCE',
      'DEPOSIT',
      'OTHER'
    )
  ),
  CONSTRAINT cash_evidence_status_valid_050 CHECK (
    status IN ('STAGED', 'ATTACHED', 'ARCHIVED')
  ),
  CONSTRAINT cash_evidence_attachment_state_050 CHECK (
    (
      status = 'STAGED'
      AND payment_id IS NULL
      AND attached_at IS NULL
    )
    OR
    (
      status = 'ATTACHED'
      AND attached_at IS NOT NULL
    )
    OR status = 'ARCHIVED'
  )
);

CREATE INDEX IF NOT EXISTS cash_evidence_session_050
  ON cash_evidence_documents (
    tenant_id,
    branch_id,
    cash_session_id,
    created_at DESC
  );
CREATE INDEX IF NOT EXISTS cash_evidence_payment_050
  ON cash_evidence_documents (tenant_id, payment_id)
  WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS cash_evidence_staged_file_050
  ON cash_evidence_documents (tenant_id, file_id);

ALTER TABLE cash_evidence_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_evidence_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cash_evidence_documents;
CREATE POLICY tenant_isolation ON cash_evidence_documents
USING (
  tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
)
WITH CHECK (
  tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
);
DROP POLICY IF EXISTS branch_scope_restriction_050
  ON cash_evidence_documents;
CREATE POLICY branch_scope_restriction_050
ON cash_evidence_documents
AS RESTRICTIVE
USING (branch_scope_allows_043(branch_id))
WITH CHECK (branch_scope_allows_043(branch_id));

INSERT INTO schema_migrations (version, name)
VALUES (50, 'secure_cash_evidence_files')
ON CONFLICT (version) DO NOTHING;

COMMIT;
