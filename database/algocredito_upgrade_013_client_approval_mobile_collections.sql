BEGIN;

DO $$ BEGIN
  CREATE TYPE client_approval_status AS ENUM (
    'PENDING_APPROVAL',
    'APPROVED',
    'REJECTED',
    'RETURNED_FOR_CORRECTION'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS approval_status client_approval_status NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_notes varchar(1000),
  ADD COLUMN IF NOT EXISTS assigned_to uuid;

ALTER TABLE loans
  ADD COLUMN IF NOT EXISTS assigned_to uuid;

DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);

    UPDATE clients c
    SET created_by = owner_membership.user_id
    FROM memberships owner_membership
    JOIN roles owner_role
      ON owner_role.id = owner_membership.role_id
     AND owner_role.tenant_id = owner_membership.tenant_id
    WHERE c.tenant_id = organization_id
      AND owner_membership.tenant_id = organization_id
      AND owner_membership.is_active = true
      AND owner_role.is_owner = true
      AND c.created_by IS NULL;

    IF EXISTS (
      SELECT 1 FROM clients
      WHERE tenant_id = organization_id AND created_by IS NULL
    ) THEN
      RAISE EXCEPTION
        'No se pudo identificar al propietario creador para la empresa %.',
        organization_id;
    END IF;

    UPDATE loans l
    SET assigned_to = c.assigned_to
    FROM clients c
    WHERE l.tenant_id = organization_id
      AND c.tenant_id = organization_id
      AND c.id = l.client_id
      AND l.assigned_to IS NULL;

    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(
        permissions || ARRAY['clients.approve', 'clients.assign']::text[]
      ) AS permission
      ORDER BY permission
    )
    WHERE tenant_id = organization_id
      AND code = 'ADMIN';

    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(
        permissions || ARRAY['portfolio.assigned']::text[]
      ) AS permission
      ORDER BY permission
    )
    WHERE tenant_id = organization_id
      AND code = 'COLLECTOR';
  END LOOP;
END $$;

ALTER TABLE clients ALTER COLUMN created_by SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'clients_created_by_membership_fk'
  ) THEN
    ALTER TABLE clients
      ADD CONSTRAINT clients_created_by_membership_fk
      FOREIGN KEY (tenant_id, created_by)
      REFERENCES memberships(tenant_id, user_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'clients_reviewed_by_membership_fk'
  ) THEN
    ALTER TABLE clients
      ADD CONSTRAINT clients_reviewed_by_membership_fk
      FOREIGN KEY (tenant_id, reviewed_by)
      REFERENCES memberships(tenant_id, user_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'clients_assigned_to_membership_fk'
  ) THEN
    ALTER TABLE clients
      ADD CONSTRAINT clients_assigned_to_membership_fk
      FOREIGN KEY (tenant_id, assigned_to)
      REFERENCES memberships(tenant_id, user_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'clients_active_requires_approval'
  ) THEN
    ALTER TABLE clients
      ADD CONSTRAINT clients_active_requires_approval
      CHECK (status <> 'ACTIVE' OR approval_status = 'APPROVED');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'loans_assigned_to_membership_fk'
  ) THEN
    ALTER TABLE loans
      ADD CONSTRAINT loans_assigned_to_membership_fk
      FOREIGN KEY (tenant_id, assigned_to)
      REFERENCES memberships(tenant_id, user_id);
  END IF;
END $$;

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS idempotency_key uuid,
  ADD COLUMN IF NOT EXISTS request_fingerprint char(64),
  ADD COLUMN IF NOT EXISTS device_id varchar(120),
  ADD COLUMN IF NOT EXISTS latitude numeric(9,6),
  ADD COLUMN IF NOT EXISTS longitude numeric(9,6),
  ADD COLUMN IF NOT EXISTS evidence_urls text[] NOT NULL DEFAULT '{}'::text[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_latitude_range'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_latitude_range
      CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_longitude_range'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_longitude_range
      CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_location_pair'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_location_pair
      CHECK ((latitude IS NULL) = (longitude IS NULL));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_request_fingerprint_format'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_request_fingerprint_format
      CHECK (
        request_fingerprint IS NULL
        OR request_fingerprint ~ '^[0-9a-f]{64}$'
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_tenant_idempotency
  ON payments(tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_clients_tenant_approval
  ON clients(tenant_id, approval_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_clients_tenant_assignment
  ON clients(tenant_id, assigned_to, approval_status);
CREATE INDEX IF NOT EXISTS idx_loans_tenant_assignment
  ON loans(tenant_id, assigned_to, status);

INSERT INTO schema_migrations (version, name)
VALUES (13, 'client_approval_assignments_and_idempotent_mobile_collections')
ON CONFLICT (version) DO NOTHING;

COMMIT;
