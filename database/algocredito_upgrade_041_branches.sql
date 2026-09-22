\set ON_ERROR_STOP on

BEGIN;

-- Fase 1: núcleo relacional.
CREATE TABLE IF NOT EXISTS branches (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code varchar(40) NOT NULL,
  name varchar(140) NOT NULL,
  description varchar(500),
  is_main boolean NOT NULL DEFAULT false,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  phone varchar(40),
  email varchar(254),
  address varchar(500),
  province varchar(120),
  municipality varchar(120),
  sector varchar(160),
  latitude numeric(9,6),
  longitude numeric(9,6),
  timezone varchar(80) NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archived_at timestamptz,
  legacy_portfolio_target_id uuid,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT branches_code_unique_per_tenant_041 UNIQUE (tenant_id, code),
  CONSTRAINT branches_code_format_041 CHECK (
    code = upper(btrim(code))
    AND code ~ '^[A-Z0-9][A-Z0-9_-]{1,39}$'
  ),
  CONSTRAINT branches_name_valid_041 CHECK (
    name = btrim(name) AND length(name) BETWEEN 2 AND 140
  ),
  CONSTRAINT branches_status_valid_041 CHECK (
    status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')
  ),
  CONSTRAINT branches_archive_state_041 CHECK (
    (status = 'ARCHIVED' AND archived_at IS NOT NULL AND is_main = false)
    OR
    (status <> 'ARCHIVED' AND archived_at IS NULL)
  ),
  CONSTRAINT branches_coordinates_pair_041 CHECK (
    (latitude IS NULL) = (longitude IS NULL)
  ),
  CONSTRAINT branches_latitude_range_041 CHECK (
    latitude IS NULL OR latitude BETWEEN -90 AND 90
  ),
  CONSTRAINT branches_longitude_range_041 CHECK (
    longitude IS NULL OR longitude BETWEEN -180 AND 180
  ),
  CONSTRAINT branches_created_by_membership_fk_041
    FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT branches_legacy_target_fk_041
    FOREIGN KEY (tenant_id, legacy_portfolio_target_id)
    REFERENCES portfolio_targets(tenant_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS branches_one_active_main_per_tenant_041
  ON branches (tenant_id)
  WHERE is_main = true AND status = 'ACTIVE' AND archived_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS branches_legacy_target_unique_041
  ON branches (tenant_id, legacy_portfolio_target_id)
  WHERE legacy_portfolio_target_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS branches_tenant_status_name_041
  ON branches (tenant_id, status, lower(name));

DROP TRIGGER IF EXISTS branches_updated_at ON branches;
CREATE TRIGGER branches_updated_at
BEFORE UPDATE ON branches
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS user_branch_assignments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  assigned_by uuid,
  assigned_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_by uuid,
  revoked_at timestamptz,
  revoke_reason varchar(500),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT user_branch_assignment_branch_fk_041
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_branch_assignment_user_fk_041
    FOREIGN KEY (tenant_id, user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT user_branch_assignment_actor_fk_041
    FOREIGN KEY (tenant_id, assigned_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT user_branch_assignment_revoker_fk_041
    FOREIGN KEY (tenant_id, revoked_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT user_branch_assignment_state_041 CHECK (
    (revoked_at IS NULL AND revoked_by IS NULL AND revoke_reason IS NULL)
    OR
    (
      revoked_at IS NOT NULL
      AND revoked_by IS NOT NULL
      AND length(btrim(revoke_reason)) >= 5
      AND is_primary = false
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS user_branch_assignment_active_unique_041
  ON user_branch_assignments (tenant_id, user_id, branch_id)
  WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS user_branch_assignment_one_primary_041
  ON user_branch_assignments (tenant_id, user_id)
  WHERE revoked_at IS NULL AND is_primary = true;
CREATE INDEX IF NOT EXISTS user_branch_assignment_branch_active_041
  ON user_branch_assignments (tenant_id, branch_id, user_id)
  WHERE revoked_at IS NULL;

-- Sucursal principal para cada tenant. created_by NULL significa backfill del sistema.
INSERT INTO branches (
  tenant_id, code, name, description, is_main, status,
  phone, email, address, timezone, created_by
)
SELECT
  organization.id,
  'PRINCIPAL',
  'Sucursal principal',
  'Sucursal creada automáticamente durante la migración 041.',
  true,
  'ACTIVE',
  organization.contact_phone,
  organization.contact_email,
  organization.address,
  organization.timezone,
  (
    SELECT membership.user_id
    FROM memberships AS membership
    WHERE membership.tenant_id = organization.id
    ORDER BY
      CASE WHEN membership.role = 'OWNER' THEN 0 ELSE 1 END,
      membership.created_at
    LIMIT 1
  )
FROM organizations AS organization
WHERE NOT EXISTS (
  SELECT 1
  FROM branches AS branch
  WHERE branch.tenant_id = organization.id
    AND branch.is_main = true
    AND branch.status = 'ACTIVE'
);

-- Estructuras BRANCH genéricas preexistentes pasan a sucursal real, sin perder ID histórico.
DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id, organization.timezone
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_record.id::text,
      true
    );
    INSERT INTO branches (
      tenant_id, code, name, description, is_main, status, timezone,
      created_by, archived_at, legacy_portfolio_target_id
    )
    SELECT
      target.tenant_id,
      'LEGACY-' || upper(substr(replace(target.id::text, '-', ''), 1, 12)),
      target.name,
      COALESCE(target.description, 'Sucursal migrada desde destino operativo heredado.'),
      false,
      CASE WHEN target.is_active THEN 'ACTIVE' ELSE 'ARCHIVED' END,
      organization_record.timezone,
      target.created_by,
      CASE
        WHEN target.is_active THEN NULL
        ELSE COALESCE(target.archived_at, CURRENT_TIMESTAMP)
      END,
      target.id
    FROM portfolio_targets AS target
    WHERE target.tenant_id = organization_record.id
      AND target.target_type = 'BRANCH'
      AND NOT EXISTS (
        SELECT 1
        FROM branches AS branch
        WHERE branch.tenant_id = target.tenant_id
          AND branch.legacy_portfolio_target_id = target.id
      );
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

-- Fase 2: columnas directas y backfill.
ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS origin_branch_id uuid,
  ADD COLUMN IF NOT EXISTS servicing_branch_id uuid;
ALTER TABLE loans
  ADD COLUMN IF NOT EXISTS origin_branch_id uuid,
  ADD COLUMN IF NOT EXISTS servicing_branch_id uuid;
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS collection_branch_id uuid,
  ADD COLUMN IF NOT EXISTS collection_branch_source varchar(40);
ALTER TABLE collection_actions
  ADD COLUMN IF NOT EXISTS servicing_branch_id uuid;
ALTER TABLE payment_promises
  ADD COLUMN IF NOT EXISTS servicing_branch_id uuid;
ALTER TABLE portfolio_aging_snapshot_loans
  ADD COLUMN IF NOT EXISTS origin_branch_id uuid,
  ADD COLUMN IF NOT EXISTS servicing_branch_id uuid;
ALTER TABLE collection_goal_portfolio_snapshots
  ADD COLUMN IF NOT EXISTS origin_branch_id uuid,
  ADD COLUMN IF NOT EXISTS servicing_branch_id uuid;
ALTER TABLE portfolio_rate_snapshot_loans
  ADD COLUMN IF NOT EXISTS origin_branch_id uuid,
  ADD COLUMN IF NOT EXISTS servicing_branch_id uuid;
ALTER TABLE portfolio_assignment_jobs
  ADD COLUMN IF NOT EXISTS branch_id uuid;
ALTER TABLE loan_portfolio_assignments
  ADD COLUMN IF NOT EXISTS branch_id uuid,
  ADD COLUMN IF NOT EXISTS previous_branch_id uuid;

-- Todas las tablas de dominio poseen RLS forzado. El backfill debe establecer
-- el tenant antes de consultar o modificar cada conjunto.
DO $$
DECLARE
  organization_record record;
  main_branch_id uuid;
  owner_user_id uuid;
BEGIN
  FOR organization_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_record.id::text,
      true
    );

    SELECT branch.id
    INTO main_branch_id
    FROM branches AS branch
    WHERE branch.tenant_id = organization_record.id
      AND branch.is_main = true
      AND branch.status = 'ACTIVE';

    SELECT membership.user_id
    INTO owner_user_id
    FROM memberships AS membership
    WHERE membership.tenant_id = organization_record.id
      AND membership.role = 'OWNER'
    ORDER BY membership.created_at
    LIMIT 1;

    UPDATE branches
    SET created_by = owner_user_id
    WHERE tenant_id = organization_record.id
      AND is_main = true
      AND created_by IS NULL
      AND owner_user_id IS NOT NULL;

    UPDATE clients
    SET origin_branch_id = COALESCE(origin_branch_id, main_branch_id),
        servicing_branch_id = COALESCE(servicing_branch_id, main_branch_id)
    WHERE tenant_id = organization_record.id
      AND (origin_branch_id IS NULL OR servicing_branch_id IS NULL);

    UPDATE loans
    SET origin_branch_id = COALESCE(origin_branch_id, main_branch_id),
        servicing_branch_id = COALESCE(servicing_branch_id, main_branch_id)
    WHERE tenant_id = organization_record.id
      AND (origin_branch_id IS NULL OR servicing_branch_id IS NULL);

    UPDATE payments AS payment
    SET collection_branch_id = loan.servicing_branch_id,
        collection_branch_source = 'MIGRATED_MAIN'
    FROM loans AS loan
    WHERE loan.tenant_id = organization_record.id
      AND payment.tenant_id = organization_record.id
      AND loan.id = payment.loan_id
      AND payment.collection_branch_id IS NULL;

    UPDATE collection_actions AS action
    SET servicing_branch_id = loan.servicing_branch_id
    FROM loans AS loan
    WHERE loan.tenant_id = organization_record.id
      AND action.tenant_id = organization_record.id
      AND loan.id = action.loan_id
      AND action.servicing_branch_id IS NULL;

    UPDATE payment_promises AS promise
    SET servicing_branch_id = loan.servicing_branch_id
    FROM loans AS loan
    WHERE loan.tenant_id = organization_record.id
      AND promise.tenant_id = organization_record.id
      AND loan.id = promise.loan_id
      AND promise.servicing_branch_id IS NULL;

    UPDATE portfolio_aging_snapshot_loans AS snapshot
    SET origin_branch_id = loan.origin_branch_id,
        servicing_branch_id = loan.servicing_branch_id
    FROM loans AS loan
    WHERE loan.tenant_id = organization_record.id
      AND snapshot.tenant_id = organization_record.id
      AND loan.id = snapshot.loan_id
      AND (
        snapshot.origin_branch_id IS NULL
        OR snapshot.servicing_branch_id IS NULL
      );

    UPDATE collection_goal_portfolio_snapshots AS snapshot
    SET origin_branch_id = loan.origin_branch_id,
        servicing_branch_id = loan.servicing_branch_id
    FROM loans AS loan
    WHERE loan.tenant_id = organization_record.id
      AND snapshot.tenant_id = organization_record.id
      AND loan.id = snapshot.loan_id
      AND (
        snapshot.origin_branch_id IS NULL
        OR snapshot.servicing_branch_id IS NULL
      );

    UPDATE portfolio_rate_snapshot_loans AS snapshot
    SET origin_branch_id = loan.origin_branch_id,
        servicing_branch_id = loan.servicing_branch_id
    FROM loans AS loan
    WHERE loan.tenant_id = organization_record.id
      AND snapshot.tenant_id = organization_record.id
      AND loan.id = snapshot.loan_id
      AND (
        snapshot.origin_branch_id IS NULL
        OR snapshot.servicing_branch_id IS NULL
      );

    UPDATE portfolio_assignment_jobs AS job
    SET branch_id = branch.id
    FROM branches AS branch
    WHERE job.tenant_id = organization_record.id
      AND job.assignment_type = 'BRANCH'
      AND branch.tenant_id = organization_record.id
      AND branch.legacy_portfolio_target_id = job.target_id
      AND job.branch_id IS NULL;

    UPDATE loan_portfolio_assignments AS assignment
    SET branch_id = branch.id
    FROM branches AS branch
    WHERE assignment.tenant_id = organization_record.id
      AND assignment.assignment_type = 'BRANCH'
      AND branch.tenant_id = organization_record.id
      AND branch.legacy_portfolio_target_id = assignment.target_id
      AND assignment.branch_id IS NULL;

    UPDATE loan_portfolio_assignments AS assignment
    SET previous_branch_id = branch.id
    FROM branches AS branch
    WHERE assignment.tenant_id = organization_record.id
      AND branch.tenant_id = organization_record.id
      AND branch.legacy_portfolio_target_id = assignment.previous_target_id
      AND assignment.previous_branch_id IS NULL;

    UPDATE portfolio_assignment_jobs
    SET target_id = NULL
    WHERE tenant_id = organization_record.id
      AND assignment_type = 'BRANCH'
      AND branch_id IS NOT NULL;

    UPDATE loan_portfolio_assignments
    SET target_id = NULL
    WHERE tenant_id = organization_record.id
      AND assignment_type = 'BRANCH'
      AND branch_id IS NOT NULL;

    INSERT INTO user_branch_assignments (
      tenant_id, user_id, branch_id, is_primary, assigned_by
    )
    SELECT
      membership.tenant_id,
      membership.user_id,
      main_branch_id,
      true,
      owner_user_id
    FROM memberships AS membership
    WHERE membership.tenant_id = organization_record.id
      AND NOT EXISTS (
        SELECT 1
        FROM user_branch_assignments AS assignment
        WHERE assignment.tenant_id = membership.tenant_id
          AND assignment.user_id = membership.user_id
          AND assignment.revoked_at IS NULL
      );
  END LOOP;

  PERFORM set_config('app.tenant_id', '', true);
END
$$;

-- Fase 3: integridad tenant + sucursal.
ALTER TABLE clients
  ALTER COLUMN origin_branch_id SET NOT NULL,
  ALTER COLUMN servicing_branch_id SET NOT NULL;
ALTER TABLE loans
  ALTER COLUMN origin_branch_id SET NOT NULL,
  ALTER COLUMN servicing_branch_id SET NOT NULL;
ALTER TABLE collection_actions
  ALTER COLUMN servicing_branch_id SET NOT NULL;
ALTER TABLE payment_promises
  ALTER COLUMN servicing_branch_id SET NOT NULL;
ALTER TABLE portfolio_aging_snapshot_loans
  ALTER COLUMN origin_branch_id SET NOT NULL,
  ALTER COLUMN servicing_branch_id SET NOT NULL;
ALTER TABLE collection_goal_portfolio_snapshots
  ALTER COLUMN origin_branch_id SET NOT NULL,
  ALTER COLUMN servicing_branch_id SET NOT NULL;
ALTER TABLE portfolio_rate_snapshot_loans
  ALTER COLUMN origin_branch_id SET NOT NULL,
  ALTER COLUMN servicing_branch_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clients_origin_branch_fk_041') THEN
    ALTER TABLE clients ADD CONSTRAINT clients_origin_branch_fk_041
      FOREIGN KEY (tenant_id, origin_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clients_servicing_branch_fk_041') THEN
    ALTER TABLE clients ADD CONSTRAINT clients_servicing_branch_fk_041
      FOREIGN KEY (tenant_id, servicing_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'loans_origin_branch_fk_041') THEN
    ALTER TABLE loans ADD CONSTRAINT loans_origin_branch_fk_041
      FOREIGN KEY (tenant_id, origin_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'loans_servicing_branch_fk_041') THEN
    ALTER TABLE loans ADD CONSTRAINT loans_servicing_branch_fk_041
      FOREIGN KEY (tenant_id, servicing_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_collection_branch_fk_041') THEN
    ALTER TABLE payments ADD CONSTRAINT payments_collection_branch_fk_041
      FOREIGN KEY (tenant_id, collection_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'collection_actions_branch_fk_041') THEN
    ALTER TABLE collection_actions ADD CONSTRAINT collection_actions_branch_fk_041
      FOREIGN KEY (tenant_id, servicing_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_promises_branch_fk_041') THEN
    ALTER TABLE payment_promises ADD CONSTRAINT payment_promises_branch_fk_041
      FOREIGN KEY (tenant_id, servicing_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'portfolio_aging_snapshot_origin_branch_fk_041') THEN
    ALTER TABLE portfolio_aging_snapshot_loans ADD CONSTRAINT portfolio_aging_snapshot_origin_branch_fk_041
      FOREIGN KEY (tenant_id, origin_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'portfolio_aging_snapshot_servicing_branch_fk_041') THEN
    ALTER TABLE portfolio_aging_snapshot_loans ADD CONSTRAINT portfolio_aging_snapshot_servicing_branch_fk_041
      FOREIGN KEY (tenant_id, servicing_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'goal_portfolio_origin_branch_fk_041') THEN
    ALTER TABLE collection_goal_portfolio_snapshots ADD CONSTRAINT goal_portfolio_origin_branch_fk_041
      FOREIGN KEY (tenant_id, origin_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'goal_portfolio_servicing_branch_fk_041') THEN
    ALTER TABLE collection_goal_portfolio_snapshots ADD CONSTRAINT goal_portfolio_servicing_branch_fk_041
      FOREIGN KEY (tenant_id, servicing_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'portfolio_rate_origin_branch_fk_041') THEN
    ALTER TABLE portfolio_rate_snapshot_loans ADD CONSTRAINT portfolio_rate_origin_branch_fk_041
      FOREIGN KEY (tenant_id, origin_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'portfolio_rate_servicing_branch_fk_041') THEN
    ALTER TABLE portfolio_rate_snapshot_loans ADD CONSTRAINT portfolio_rate_servicing_branch_fk_041
      FOREIGN KEY (tenant_id, servicing_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'portfolio_assignment_job_branch_fk_041') THEN
    ALTER TABLE portfolio_assignment_jobs ADD CONSTRAINT portfolio_assignment_job_branch_fk_041
      FOREIGN KEY (tenant_id, branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'loan_portfolio_assignment_branch_fk_041') THEN
    ALTER TABLE loan_portfolio_assignments ADD CONSTRAINT loan_portfolio_assignment_branch_fk_041
      FOREIGN KEY (tenant_id, branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'loan_portfolio_assignment_previous_branch_fk_041') THEN
    ALTER TABLE loan_portfolio_assignments ADD CONSTRAINT loan_portfolio_assignment_previous_branch_fk_041
      FOREIGN KEY (tenant_id, previous_branch_id)
      REFERENCES branches(tenant_id, id) ON DELETE RESTRICT;
  END IF;
END $$;

ALTER TABLE payments
  DROP CONSTRAINT IF EXISTS payments_collection_branch_source_041;
ALTER TABLE payments
  ADD CONSTRAINT payments_collection_branch_source_041 CHECK (
    (collection_branch_id IS NULL AND collection_branch_source IS NULL)
    OR
    (
      collection_branch_id IS NOT NULL
      AND collection_branch_source IN (
        'EXPLICIT', 'LOAN_SERVICING_BRANCH', 'MIGRATED_MAIN',
        'DIGITAL_CENTER', 'CASH_SESSION'
      )
    )
  );

CREATE INDEX IF NOT EXISTS clients_tenant_servicing_branch_041
  ON clients (tenant_id, servicing_branch_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS loans_tenant_servicing_branch_041
  ON loans (tenant_id, servicing_branch_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS loans_tenant_origin_branch_041
  ON loans (tenant_id, origin_branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS payments_tenant_collection_branch_041
  ON payments (tenant_id, collection_branch_id, operational_date DESC);
CREATE INDEX IF NOT EXISTS collection_actions_tenant_branch_041
  ON collection_actions (tenant_id, servicing_branch_id, operational_date DESC);
CREATE INDEX IF NOT EXISTS payment_promises_tenant_branch_041
  ON payment_promises (tenant_id, servicing_branch_id, promised_date);

-- Historial de transferencias.
CREATE TABLE IF NOT EXISTS client_branch_transfers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  previous_branch_id uuid NOT NULL,
  new_branch_id uuid NOT NULL,
  effective_date date NOT NULL,
  reason varchar(1000) NOT NULL,
  transferred_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT client_branch_transfer_client_fk_041
    FOREIGN KEY (tenant_id, client_id)
    REFERENCES clients(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT client_branch_transfer_previous_fk_041
    FOREIGN KEY (tenant_id, previous_branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT client_branch_transfer_new_fk_041
    FOREIGN KEY (tenant_id, new_branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT client_branch_transfer_actor_fk_041
    FOREIGN KEY (tenant_id, transferred_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT client_branch_transfer_reason_041 CHECK (
    length(btrim(reason)) BETWEEN 5 AND 1000
  ),
  CONSTRAINT client_branch_transfer_distinct_041 CHECK (
    previous_branch_id <> new_branch_id
  )
);
CREATE INDEX IF NOT EXISTS client_branch_transfer_history_041
  ON client_branch_transfers (tenant_id, client_id, effective_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS loan_branch_transfers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  previous_branch_id uuid NOT NULL,
  new_branch_id uuid NOT NULL,
  effective_date date NOT NULL,
  reason varchar(1000) NOT NULL,
  transferred_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT loan_branch_transfer_loan_fk_041
    FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loan_branch_transfer_previous_fk_041
    FOREIGN KEY (tenant_id, previous_branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loan_branch_transfer_new_fk_041
    FOREIGN KEY (tenant_id, new_branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loan_branch_transfer_actor_fk_041
    FOREIGN KEY (tenant_id, transferred_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT loan_branch_transfer_reason_041 CHECK (
    length(btrim(reason)) BETWEEN 5 AND 1000
  ),
  CONSTRAINT loan_branch_transfer_distinct_041 CHECK (
    previous_branch_id <> new_branch_id
  )
);
CREATE INDEX IF NOT EXISTS loan_branch_transfer_history_041
  ON loan_branch_transfers (tenant_id, loan_id, effective_date DESC, created_at DESC);

-- Metas con una o varias sucursales.
CREATE TABLE IF NOT EXISTS collection_goal_branch_scopes (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  goal_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT goal_branch_scope_unique_041 UNIQUE (tenant_id, goal_id, branch_id),
  CONSTRAINT goal_branch_scope_goal_fk_041
    FOREIGN KEY (tenant_id, goal_id)
    REFERENCES collection_goals(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT goal_branch_scope_branch_fk_041
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT
);

DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_record.id::text,
      true
    );
    INSERT INTO collection_goal_branch_scopes (tenant_id, goal_id, branch_id)
    SELECT
      goal.tenant_id,
      goal.id,
      COALESCE(legacy_branch.id, main.id)
    FROM collection_goals AS goal
    LEFT JOIN branches AS legacy_branch
      ON legacy_branch.tenant_id = goal.tenant_id
     AND legacy_branch.legacy_portfolio_target_id = goal.scope_target_id
    JOIN branches AS main
      ON main.tenant_id = goal.tenant_id
     AND main.is_main = true
     AND main.status = 'ACTIVE'
    WHERE goal.tenant_id = organization_record.id
      AND goal.scope_type = 'BRANCH'
    ON CONFLICT (tenant_id, goal_id, branch_id) DO NOTHING;

    UPDATE collection_goals
    SET scope_target_id = NULL
    WHERE tenant_id = organization_record.id
      AND scope_type = 'BRANCH'
      AND scope_target_id IS NOT NULL;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

ALTER TABLE collection_goals
  DROP CONSTRAINT IF EXISTS collection_goals_check2;
ALTER TABLE collection_goals
  ADD CONSTRAINT collection_goals_scope_shape_041 CHECK (
    (
      scope_type = 'ORGANIZATION'
      AND scope_user_id IS NULL AND scope_target_id IS NULL
      AND segment_id IS NULL AND product_id IS NULL
      AND geography = '{}'::jsonb
    )
    OR
    (
      scope_type IN ('COLLECTOR', 'USER')
      AND scope_user_id IS NOT NULL AND scope_target_id IS NULL
      AND segment_id IS NULL AND product_id IS NULL
      AND geography = '{}'::jsonb
    )
    OR
    (
      scope_type = 'TEAM'
      AND scope_user_id IS NULL AND scope_target_id IS NOT NULL
      AND segment_id IS NULL AND product_id IS NULL
      AND geography = '{}'::jsonb
    )
    OR
    (
      scope_type = 'BRANCH'
      AND scope_user_id IS NULL AND scope_target_id IS NULL
      AND segment_id IS NULL AND product_id IS NULL
      AND geography = '{}'::jsonb
    )
    OR
    (
      scope_type = 'SEGMENT'
      AND scope_user_id IS NULL AND scope_target_id IS NULL
      AND segment_id IS NOT NULL AND product_id IS NULL
      AND geography = '{}'::jsonb
    )
    OR
    (
      scope_type = 'PRODUCT'
      AND scope_user_id IS NULL AND scope_target_id IS NULL
      AND segment_id IS NULL AND product_id IS NOT NULL
      AND geography = '{}'::jsonb
    )
    OR
    (
      scope_type = 'GEOGRAPHY'
      AND scope_user_id IS NULL AND scope_target_id IS NULL
      AND segment_id IS NULL AND product_id IS NULL
      AND geography <> '{}'::jsonb
    )
  );

-- Destino BRANCH deja de depender del destino operativo genérico.
ALTER TABLE portfolio_assignment_jobs
  DROP CONSTRAINT IF EXISTS portfolio_assignment_jobs_check1;
ALTER TABLE portfolio_assignment_jobs
  ADD CONSTRAINT portfolio_assignment_jobs_destination_shape_041 CHECK (
    (assignment_type = 'USER' AND target_id IS NULL AND branch_id IS NULL)
    OR
    (assignment_type = 'BRANCH' AND target_id IS NULL AND branch_id IS NOT NULL)
    OR
    (
      assignment_type IN ('TEAM', 'ROUTE', 'CAMPAIGN')
      AND target_id IS NOT NULL AND branch_id IS NULL
    )
  ) NOT VALID;

ALTER TABLE loan_portfolio_assignments
  DROP CONSTRAINT IF EXISTS loan_portfolio_assignments_check1;
ALTER TABLE loan_portfolio_assignments
  ADD CONSTRAINT loan_portfolio_assignments_destination_shape_041 CHECK (
    (assignment_type = 'USER' AND target_id IS NULL AND branch_id IS NULL)
    OR
    (assignment_type = 'BRANCH' AND target_id IS NULL AND branch_id IS NOT NULL)
    OR
    (
      assignment_type IN ('TEAM', 'ROUTE', 'CAMPAIGN')
      AND target_id IS NOT NULL AND branch_id IS NULL
    )
  ) NOT VALID;

ALTER TABLE portfolio_assignment_jobs
  VALIDATE CONSTRAINT portfolio_assignment_jobs_destination_shape_041;
ALTER TABLE loan_portfolio_assignments
  VALIDATE CONSTRAINT loan_portfolio_assignments_destination_shape_041;

-- RLS para nuevas tablas.
DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'branches',
    'user_branch_assignments',
    'client_branch_transfers',
    'loan_branch_transfers',
    'collection_goal_branch_scopes'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', relation_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
       WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      relation_name
    );
  END LOOP;
END $$;

-- Permiso base para seleccionar sucursal autorizada. Gestión sigue explícita.
DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_record.id::text,
      true
    );
    UPDATE roles
    SET permissions = array_append(permissions, 'branches.view'),
        updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = organization_record.id
      AND is_system = true
      AND code IN ('ADMIN', 'COLLECTOR', 'VIEWER')
      AND NOT ('branches.view' = ANY(permissions));
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

INSERT INTO schema_migrations (version, name)
VALUES (41, 'relational_branches_and_branch_scope')
ON CONFLICT (version) DO NOTHING;

COMMIT;
