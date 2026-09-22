BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS require_identity_document_for_disbursement boolean
    NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS require_signed_contract_for_disbursement boolean
    NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS require_signed_contract_copy_for_disbursement boolean
    NOT NULL DEFAULT false;

-- La tabla usa FORCE RLS. La migración necesita actualizar todas las filas
-- históricas antes de restaurar la protección.
ALTER TABLE loans NO FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'loan_status_023') THEN
    CREATE TYPE loan_status_023 AS ENUM (
      'DRAFT',
      'PENDING_APPROVAL',
      'APPROVED_PENDING_DOCUMENTS',
      'READY_FOR_DISBURSEMENT',
      'DISBURSED',
      'ACTIVE',
      'PAID',
      'DEFAULTED',
      'REJECTED',
      'CANCELED'
    );
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'loan_status_023') THEN
    ALTER TABLE loans ALTER COLUMN status DROP DEFAULT;
    ALTER TABLE loans
      ALTER COLUMN status TYPE loan_status_023
      USING (
        CASE
          WHEN status::text = 'ACTIVE' THEN 'DISBURSED'
          ELSE status::text
        END
      )::loan_status_023;
    DROP TYPE loan_status;
    ALTER TYPE loan_status_023 RENAME TO loan_status;
  END IF;
END $$;

ALTER TABLE loans
  ALTER COLUMN status SET DEFAULT 'DRAFT',
  ALTER COLUMN disbursement_date DROP NOT NULL,
  ALTER COLUMN first_payment_date DROP NOT NULL;

ALTER TABLE loans
  ADD COLUMN IF NOT EXISTS planned_first_payment_date date,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS approval_reason varchar(1000),
  ADD COLUMN IF NOT EXISTS disbursed_at timestamptz,
  ADD COLUMN IF NOT EXISTS disbursed_by uuid,
  ADD COLUMN IF NOT EXISTS status_reason varchar(1000),
  ADD COLUMN IF NOT EXISTS terms_revision integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS guarantees jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS charges jsonb NOT NULL DEFAULT '[]'::jsonb;

UPDATE loans
SET planned_first_payment_date = COALESCE(
      planned_first_payment_date,
      first_payment_date
    ),
    disbursed_at = CASE
      WHEN status::text IN ('DISBURSED', 'PAID', 'DEFAULTED')
        THEN COALESCE(disbursed_at, created_at)
      ELSE disbursed_at
    END,
    disbursed_by = CASE
      WHEN status::text IN ('DISBURSED', 'PAID', 'DEFAULTED')
        THEN COALESCE(
          disbursed_by,
          CASE WHEN EXISTS (
            SELECT 1
            FROM memberships membership
            WHERE membership.tenant_id = loans.tenant_id
              AND membership.user_id = loans.created_by
          ) THEN created_by END
        )
      ELSE disbursed_by
    END,
    approved_at = CASE
      WHEN status::text IN ('DISBURSED', 'PAID', 'DEFAULTED')
        THEN COALESCE(approved_at, created_at)
      ELSE approved_at
    END,
    approved_by = CASE
      WHEN status::text IN ('DISBURSED', 'PAID', 'DEFAULTED')
        THEN COALESCE(
          approved_by,
          CASE WHEN EXISTS (
            SELECT 1
            FROM memberships membership
            WHERE membership.tenant_id = loans.tenant_id
              AND membership.user_id = loans.created_by
          ) THEN created_by END
        )
      ELSE approved_by
    END;

ALTER TABLE loans
  ALTER COLUMN planned_first_payment_date SET NOT NULL;

DO $$ BEGIN
  ALTER TABLE loans
    ADD CONSTRAINT loans_approved_by_membership_fk
    FOREIGN KEY (tenant_id, approved_by)
    REFERENCES memberships(tenant_id, user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE loans
    ADD CONSTRAINT loans_disbursed_by_membership_fk
    FOREIGN KEY (tenant_id, disbursed_by)
    REFERENCES memberships(tenant_id, user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE loans
  DROP CONSTRAINT IF EXISTS loans_terms_revision_valid;
ALTER TABLE loans
  ADD CONSTRAINT loans_terms_revision_valid CHECK (terms_revision >= 1);

ALTER TABLE loans
  DROP CONSTRAINT IF EXISTS loans_json_terms_valid;
ALTER TABLE loans
  ADD CONSTRAINT loans_json_terms_valid CHECK (
    jsonb_typeof(guarantees) = 'array'
    AND jsonb_typeof(charges) = 'array'
  );

CREATE TABLE IF NOT EXISTS stored_files (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  storage_key varchar(240) NOT NULL,
  original_name varchar(255) NOT NULL,
  mime_type varchar(100) NOT NULL,
  extension varchar(12) NOT NULL,
  byte_size bigint NOT NULL,
  sha256 char(64) NOT NULL,
  malware_scan_status varchar(30) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (storage_key),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id),
  CHECK (byte_size > 0),
  CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CHECK (malware_scan_status IN ('CLEAN', 'SKIPPED_DEVELOPMENT'))
);

CREATE TABLE IF NOT EXISTS client_identity_documents (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  file_id uuid NOT NULL,
  document_type varchar(30) NOT NULL,
  side varchar(20) NOT NULL,
  issuing_country char(2),
  expires_on date,
  version integer NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  superseded_at timestamptz,
  replaced_by uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, client_id, document_type, side, version),
  FOREIGN KEY (tenant_id, client_id)
    REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, file_id)
    REFERENCES stored_files(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id),
  CHECK (document_type IN ('CEDULA', 'PASSPORT')),
  CHECK (side IN ('FRONT', 'BACK')),
  CHECK (version >= 1),
  CHECK (
    document_type <> 'PASSPORT'
    OR issuing_country ~ '^[A-Z]{2}$'
  ),
  CHECK (
    (is_active = true AND superseded_at IS NULL)
    OR
    (is_active = false AND superseded_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS client_identity_documents_active_slot_key
  ON client_identity_documents (tenant_id, client_id, document_type, side)
  WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_client_identity_documents_history
  ON client_identity_documents (
    tenant_id, client_id, document_type, side, version DESC
  );

DO $$ BEGIN
  ALTER TABLE client_identity_documents
    ADD CONSTRAINT client_identity_documents_replaced_by_fk
    FOREIGN KEY (tenant_id, replaced_by)
    REFERENCES client_identity_documents(tenant_id, id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS loan_contract_templates (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name varchar(140) NOT NULL,
  version integer NOT NULL,
  template_body text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deactivated_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name, version),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id),
  CHECK (version >= 1),
  CHECK (length(btrim(template_body)) >= 20)
);

CREATE UNIQUE INDEX IF NOT EXISTS loan_contract_templates_active_name_key
  ON loan_contract_templates (tenant_id, lower(name))
  WHERE is_active = true;

INSERT INTO loan_contract_templates (
  tenant_id, name, version, template_body, created_by
)
SELECT o.id,
       'Contrato de préstamo',
       1,
       'CONTRATO DE PRÉSTAMO {{contractNumber}}
Empresa: {{companyName}}
Cliente: {{clientName}} - {{clientDocument}}
Préstamo: {{loanNumber}}
Capital: {{currency}} {{principal}}
Tasa anual: {{annualInterestRate}}%
Plazo: {{installmentCount}} cuotas {{frequency}}
Primera cuota planificada: {{plannedFirstPaymentDate}}
Total planificado: {{currency}} {{totalPayable}}
Propósito: {{purpose}}
Garantías: {{guarantees}}
Cargos: {{charges}}
Condiciones: el cliente acepta los términos y el calendario incluidos en este contrato.',
       owner.user_id
FROM organizations o
LEFT JOIN LATERAL (
  SELECT m.user_id
  FROM memberships m
  JOIN roles r
    ON r.tenant_id = m.tenant_id
   AND r.id = m.role_id
  WHERE m.tenant_id = o.id
    AND m.is_active = true
    AND (m.role = 'OWNER' OR r.is_owner = true)
  ORDER BY m.created_at
  LIMIT 1
) owner ON true
WHERE NOT EXISTS (
  SELECT 1
  FROM loan_contract_templates template
  WHERE template.tenant_id = o.id
    AND template.is_active = true
);

CREATE TABLE IF NOT EXISTS loan_contracts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  contract_number varchar(50) NOT NULL,
  contract_version integer NOT NULL,
  template_id uuid NOT NULL,
  template_version integer NOT NULL,
  terms_revision integer NOT NULL,
  terms_snapshot jsonb NOT NULL,
  pdf_sha256 char(64) NOT NULL,
  status varchar(30) NOT NULL DEFAULT 'GENERATED',
  generated_by uuid NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  signed_by_name varchar(180),
  signed_method varchar(40),
  signed_at timestamptz,
  signed_recorded_by uuid,
  signed_file_id uuid,
  superseded_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, contract_number),
  UNIQUE (tenant_id, loan_id, contract_version),
  FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, template_id)
    REFERENCES loan_contract_templates(tenant_id, id),
  FOREIGN KEY (tenant_id, generated_by)
    REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, signed_recorded_by)
    REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, signed_file_id)
    REFERENCES stored_files(tenant_id, id),
  CHECK (contract_version >= 1),
  CHECK (template_version >= 1),
  CHECK (terms_revision >= 1),
  CHECK (jsonb_typeof(terms_snapshot) = 'object'),
  CHECK (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  CHECK (status IN ('GENERATED', 'SIGNED', 'SUPERSEDED')),
  CHECK (
    (status <> 'SIGNED')
    OR (
      signed_by_name IS NOT NULL
      AND signed_method IS NOT NULL
      AND signed_at IS NOT NULL
      AND signed_recorded_by IS NOT NULL
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_loan_contracts_history
  ON loan_contracts (tenant_id, loan_id, contract_version DESC);
CREATE UNIQUE INDEX IF NOT EXISTS loan_contracts_current_key
  ON loan_contracts (tenant_id, loan_id)
  WHERE status IN ('GENERATED', 'SIGNED');

CREATE TABLE IF NOT EXISTS loan_disbursements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  request_hash char(64) NOT NULL,
  operational_date date NOT NULL,
  disbursed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  disbursed_by uuid NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, loan_id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, disbursed_by)
    REFERENCES memberships(tenant_id, user_id),
  CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_loan_disbursements_created
  ON loan_disbursements (tenant_id, disbursed_at DESC);

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'stored_files',
    'client_identity_documents',
    'loan_contract_templates',
    'loan_contracts',
    'loan_disbursements'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (
        tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
      ) WITH CHECK (
        tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
      )',
      table_name
    );
  END LOOP;
END $$;

DO $$
DECLARE
  current_tenant uuid;
BEGIN
  FOR current_tenant IN SELECT id FROM organizations
  LOOP
    PERFORM set_config('app.tenant_id', current_tenant::text, true);
    UPDATE roles
    SET permissions = (
          SELECT ARRAY(
            SELECT DISTINCT permission
            FROM unnest(
              permissions || ARRAY[
                'clients.documents.view',
                'clients.documents.upload',
                'loans.edit',
                'loans.approve',
                'loans.contracts.view',
                'loans.contracts.manage',
                'loans.disburse',
                'loans.audit.view'
              ]::text[]
            ) permission
            ORDER BY permission
          )
        ),
        updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = current_tenant
      AND code = 'ADMIN'
      AND is_system = true;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

ALTER TABLE loans FORCE ROW LEVEL SECURITY;

INSERT INTO schema_migrations (version, name)
VALUES (23, 'client_documents_loan_contracts_approval_and_disbursement')
ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name;

COMMIT;
