\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS province varchar(120),
  ADD COLUMN IF NOT EXISTS municipality varchar(120),
  ADD COLUMN IF NOT EXISTS sector varchar(160);

CREATE TABLE IF NOT EXISTS portfolio_segments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name varchar(120) NOT NULL,
  description varchar(500),
  criteria jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(criteria) = 'object'),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archived_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, updated_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CHECK (length(btrim(name)) BETWEEN 2 AND 120)
);

CREATE UNIQUE INDEX IF NOT EXISTS portfolio_segments_tenant_name_key
  ON portfolio_segments (tenant_id, lower(name))
  WHERE is_active = true;
CREATE INDEX IF NOT EXISTS portfolio_segments_tenant_active_idx
  ON portfolio_segments (tenant_id, is_active, updated_at DESC);

CREATE TABLE IF NOT EXISTS portfolio_targets (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  target_type varchar(20) NOT NULL CHECK (
    target_type IN ('TEAM', 'BRANCH', 'ROUTE', 'CAMPAIGN')
  ),
  code varchar(60),
  name varchar(140) NOT NULL,
  description varchar(500),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archived_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, updated_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CHECK (length(btrim(name)) BETWEEN 2 AND 140)
);

CREATE UNIQUE INDEX IF NOT EXISTS portfolio_targets_tenant_name_key
  ON portfolio_targets (tenant_id, target_type, lower(name))
  WHERE is_active = true;
CREATE UNIQUE INDEX IF NOT EXISTS portfolio_targets_tenant_code_key
  ON portfolio_targets (tenant_id, target_type, upper(code))
  WHERE is_active = true AND code IS NOT NULL;
CREATE INDEX IF NOT EXISTS portfolio_targets_tenant_active_idx
  ON portfolio_targets (tenant_id, target_type, is_active, name);

CREATE TABLE IF NOT EXISTS portfolio_target_members (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  target_id uuid NOT NULL,
  user_id uuid NOT NULL,
  member_role varchar(30) NOT NULL DEFAULT 'MEMBER'
    CHECK (member_role IN ('LEAD', 'MEMBER')),
  is_active boolean NOT NULL DEFAULT true,
  added_by uuid NOT NULL,
  added_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  removed_by uuid,
  removed_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, target_id, user_id),
  FOREIGN KEY (tenant_id, target_id)
    REFERENCES portfolio_targets(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, added_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, removed_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CHECK (
    (is_active AND removed_at IS NULL AND removed_by IS NULL)
    OR
    (NOT is_active AND removed_at IS NOT NULL AND removed_by IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS portfolio_target_members_user_idx
  ON portfolio_target_members (tenant_id, user_id, is_active, target_id);

CREATE TABLE IF NOT EXISTS portfolio_assignment_jobs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  segment_id uuid,
  selection_mode varchar(20) NOT NULL CHECK (
    selection_mode IN ('FILTER', 'SELECTED')
  ),
  criteria jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(criteria) = 'object'),
  selected_loan_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  assignment_type varchar(20) NOT NULL CHECK (
    assignment_type IN ('USER', 'TEAM', 'BRANCH', 'ROUTE', 'CAMPAIGN')
  ),
  responsible_user_id uuid NOT NULL,
  target_id uuid,
  starts_on date NOT NULL,
  ends_on date,
  reason varchar(1000) NOT NULL,
  idempotency_key varchar(160) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'PARTIAL', 'FAILED')
  ),
  total_count integer NOT NULL DEFAULT 0 CHECK (total_count >= 0),
  processed_count integer NOT NULL DEFAULT 0 CHECK (processed_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  result jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(result) = 'object'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at timestamptz,
  completed_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, segment_id)
    REFERENCES portfolio_segments(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, responsible_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, target_id)
    REFERENCES portfolio_targets(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CHECK (length(btrim(reason)) BETWEEN 5 AND 1000),
  CHECK (
    (assignment_type = 'USER' AND target_id IS NULL)
    OR
    (assignment_type <> 'USER' AND target_id IS NOT NULL)
  ),
  CHECK (
    (selection_mode = 'SELECTED' AND cardinality(selected_loan_ids) >= 1)
    OR selection_mode = 'FILTER'
  )
);

CREATE INDEX IF NOT EXISTS portfolio_assignment_jobs_queue_idx
  ON portfolio_assignment_jobs (tenant_id, status, created_at)
  WHERE status IN ('PENDING', 'PROCESSING');
CREATE INDEX IF NOT EXISTS portfolio_assignment_jobs_actor_idx
  ON portfolio_assignment_jobs (tenant_id, created_by, created_at DESC);

CREATE TABLE IF NOT EXISTS portfolio_assignment_job_items (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  job_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED')),
  assignment_id uuid,
  error_code varchar(80),
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, job_id, loan_id),
  FOREIGN KEY (tenant_id, job_id)
    REFERENCES portfolio_assignment_jobs(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS portfolio_assignment_job_items_queue_idx
  ON portfolio_assignment_job_items (tenant_id, job_id, status, created_at)
  WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS loan_portfolio_assignments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  job_id uuid NOT NULL,
  assignment_type varchar(20) NOT NULL CHECK (
    assignment_type IN ('USER', 'TEAM', 'BRANCH', 'ROUTE', 'CAMPAIGN')
  ),
  responsible_user_id uuid NOT NULL,
  target_id uuid,
  previous_responsible_user_id uuid,
  previous_target_id uuid,
  starts_on date NOT NULL,
  ends_on date,
  status varchar(20) NOT NULL CHECK (
    status IN ('SCHEDULED', 'ACTIVE', 'ENDED', 'CANCELED')
  ),
  reason varchar(1000) NOT NULL,
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_by uuid,
  ended_at timestamptz,
  end_reason varchar(1000),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, job_id)
    REFERENCES portfolio_assignment_jobs(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, responsible_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, previous_responsible_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, target_id)
    REFERENCES portfolio_targets(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, previous_target_id)
    REFERENCES portfolio_targets(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, assigned_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, ended_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CHECK (length(btrim(reason)) BETWEEN 5 AND 1000),
  CHECK (
    (assignment_type = 'USER' AND target_id IS NULL)
    OR
    (assignment_type <> 'USER' AND target_id IS NOT NULL)
  ),
  CHECK (
    (status IN ('ACTIVE', 'SCHEDULED')
      AND ended_at IS NULL AND ended_by IS NULL)
    OR
    (status IN ('ENDED', 'CANCELED')
      AND ended_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS loan_portfolio_assignments_one_active_idx
  ON loan_portfolio_assignments (tenant_id, loan_id)
  WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS loan_portfolio_assignments_one_scheduled_idx
  ON loan_portfolio_assignments (tenant_id, loan_id)
  WHERE status = 'SCHEDULED';
CREATE INDEX IF NOT EXISTS loan_portfolio_assignments_history_idx
  ON loan_portfolio_assignments (tenant_id, loan_id, assigned_at DESC);
CREATE INDEX IF NOT EXISTS loan_portfolio_assignments_responsible_idx
  ON loan_portfolio_assignments
  (tenant_id, responsible_user_id, status, starts_on, ends_on);
CREATE INDEX IF NOT EXISTS loan_portfolio_assignments_target_idx
  ON loan_portfolio_assignments
  (tenant_id, target_id, status, starts_on, ends_on)
  WHERE target_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'portfolio_assignment_job_items_assignment_fk'
  ) THEN
    ALTER TABLE portfolio_assignment_job_items
      ADD CONSTRAINT portfolio_assignment_job_items_assignment_fk
      FOREIGN KEY (tenant_id, assignment_id)
      REFERENCES loan_portfolio_assignments(tenant_id, id)
      ON DELETE RESTRICT;
  END IF;
END $$;

DROP TRIGGER IF EXISTS portfolio_segments_updated_at ON portfolio_segments;
CREATE TRIGGER portfolio_segments_updated_at
BEFORE UPDATE ON portfolio_segments
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS portfolio_targets_updated_at ON portfolio_targets;
CREATE TRIGGER portfolio_targets_updated_at
BEFORE UPDATE ON portfolio_targets
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'portfolio_segments',
    'portfolio_targets',
    'portfolio_target_members',
    'portfolio_assignment_jobs',
    'portfolio_assignment_job_items',
    'loan_portfolio_assignments'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
       WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      table_name
    );
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (34, 'portfolio_segmentation_targets_and_assignment_history')
ON CONFLICT (version) DO NOTHING;

COMMIT;
