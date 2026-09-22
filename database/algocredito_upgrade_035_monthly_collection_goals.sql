\set ON_ERROR_STOP on

BEGIN;

CREATE TABLE IF NOT EXISTS collection_goals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name varchar(140) NOT NULL,
  period_month date NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  metric_type varchar(50) NOT NULL CHECK (metric_type IN (
    'TOTAL_COLLECTED',
    'PRINCIPAL_RECOVERED',
    'INTEREST_COLLECTED',
    'LATE_FEE_RECOVERED',
    'PAYMENT_COUNT',
    'LOANS_REGULARIZED',
    'CLIENTS_CONTACTED',
    'PROMISES_KEPT',
    'OVERDUE_PORTFOLIO_RECOVERED',
    'AGING_BALANCE_REDUCTION'
  )),
  target_value numeric(18,2) NOT NULL CHECK (target_value > 0),
  scope_type varchar(30) NOT NULL CHECK (scope_type IN (
    'ORGANIZATION',
    'BRANCH',
    'TEAM',
    'COLLECTOR',
    'USER',
    'SEGMENT',
    'PRODUCT',
    'GEOGRAPHY'
  )),
  scope_user_id uuid,
  scope_target_id uuid,
  segment_id uuid,
  product_id uuid,
  geography jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(geography) = 'object'),
  metric_config jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metric_config) = 'object'),
  scope_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(scope_snapshot) = 'object'),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (
    status IN ('DRAFT', 'ACTIVE', 'CLOSED', 'CANCELED')
  ),
  observations varchar(2000),
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  activated_at timestamptz,
  closed_at timestamptz,
  closed_by uuid,
  final_value numeric(18,2),
  final_result jsonb,
  canceled_at timestamptz,
  canceled_by uuid,
  cancel_reason varchar(1000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, scope_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, scope_target_id)
    REFERENCES portfolio_targets(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, segment_id)
    REFERENCES portfolio_segments(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, product_id)
    REFERENCES loan_products(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, updated_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, closed_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, canceled_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CHECK (length(btrim(name)) BETWEEN 2 AND 140),
  CHECK (period_month = date_trunc('month', period_month)::date),
  CHECK (
    starts_on >= period_month
    AND ends_on >= starts_on
    AND ends_on < (period_month + INTERVAL '1 month')::date
  ),
  CHECK (
    metric_type NOT IN (
      'PAYMENT_COUNT',
      'LOANS_REGULARIZED',
      'CLIENTS_CONTACTED',
      'PROMISES_KEPT'
    )
    OR target_value = trunc(target_value)
  ),
  CHECK (
    (scope_type = 'ORGANIZATION'
      AND scope_user_id IS NULL AND scope_target_id IS NULL
      AND segment_id IS NULL AND product_id IS NULL
      AND geography = '{}'::jsonb)
    OR
    (scope_type IN ('COLLECTOR', 'USER')
      AND scope_user_id IS NOT NULL AND scope_target_id IS NULL
      AND segment_id IS NULL AND product_id IS NULL
      AND geography = '{}'::jsonb)
    OR
    (scope_type IN ('BRANCH', 'TEAM')
      AND scope_user_id IS NULL AND scope_target_id IS NOT NULL
      AND segment_id IS NULL AND product_id IS NULL
      AND geography = '{}'::jsonb)
    OR
    (scope_type = 'SEGMENT'
      AND scope_user_id IS NULL AND scope_target_id IS NULL
      AND segment_id IS NOT NULL AND product_id IS NULL
      AND geography = '{}'::jsonb)
    OR
    (scope_type = 'PRODUCT'
      AND scope_user_id IS NULL AND scope_target_id IS NULL
      AND segment_id IS NULL AND product_id IS NOT NULL
      AND geography = '{}'::jsonb)
    OR
    (scope_type = 'GEOGRAPHY'
      AND scope_user_id IS NULL AND scope_target_id IS NULL
      AND segment_id IS NULL AND product_id IS NULL
      AND geography <> '{}'::jsonb)
  ),
  CHECK (
    (status = 'DRAFT'
      AND activated_at IS NULL AND closed_at IS NULL
      AND canceled_at IS NULL AND final_value IS NULL AND final_result IS NULL)
    OR
    (status = 'ACTIVE'
      AND activated_at IS NOT NULL AND closed_at IS NULL
      AND canceled_at IS NULL AND final_value IS NULL AND final_result IS NULL)
    OR
    (status = 'CLOSED'
      AND activated_at IS NOT NULL AND closed_at IS NOT NULL
      AND closed_by IS NOT NULL AND final_value IS NOT NULL
      AND final_result IS NOT NULL AND canceled_at IS NULL)
    OR
    (status = 'CANCELED'
      AND canceled_at IS NOT NULL AND canceled_by IS NOT NULL
      AND length(btrim(cancel_reason)) >= 5)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS collection_goals_tenant_month_name_key
  ON collection_goals (tenant_id, period_month, lower(name))
  WHERE status <> 'CANCELED';
CREATE INDEX IF NOT EXISTS collection_goals_tenant_period_idx
  ON collection_goals (tenant_id, period_month DESC, status, currency);
CREATE INDEX IF NOT EXISTS collection_goals_user_scope_idx
  ON collection_goals (tenant_id, scope_user_id, period_month DESC)
  WHERE scope_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS collection_goals_target_scope_idx
  ON collection_goals (tenant_id, scope_target_id, period_month DESC)
  WHERE scope_target_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS collection_goal_portfolio_snapshots (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  goal_id uuid NOT NULL,
  snapshot_date date NOT NULL,
  loan_id uuid NOT NULL,
  client_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  responsible_user_id uuid,
  assignment_target_id uuid,
  product_id uuid,
  province varchar(120),
  municipality varchar(120),
  sector varchar(160),
  baseline_bucket_code varchar(60) NOT NULL,
  baseline_days_overdue integer NOT NULL CHECK (baseline_days_overdue >= 0),
  baseline_principal_balance numeric(14,2) NOT NULL
    CHECK (baseline_principal_balance >= 0),
  baseline_overdue_amount numeric(14,2) NOT NULL
    CHECK (baseline_overdue_amount >= 0),
  baseline_total_outstanding numeric(14,2) NOT NULL
    CHECK (baseline_total_outstanding >= 0),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, goal_id, loan_id),
  FOREIGN KEY (tenant_id, goal_id)
    REFERENCES collection_goals(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, client_id)
    REFERENCES clients(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, responsible_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, assignment_target_id)
    REFERENCES portfolio_targets(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, product_id)
    REFERENCES loan_products(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS collection_goal_portfolio_goal_idx
  ON collection_goal_portfolio_snapshots
  (tenant_id, goal_id, responsible_user_id, assignment_target_id);
CREATE INDEX IF NOT EXISTS collection_goal_portfolio_loan_idx
  ON collection_goal_portfolio_snapshots (tenant_id, loan_id, goal_id);

CREATE TABLE IF NOT EXISTS collection_goal_progress_snapshots (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  goal_id uuid NOT NULL,
  snapshot_date date NOT NULL,
  actual_value numeric(18,2) NOT NULL CHECK (actual_value >= 0),
  target_value numeric(18,2) NOT NULL CHECK (target_value > 0),
  breakdown jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(breakdown) = 'array'),
  adjustments jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(adjustments) = 'object'),
  calculation_details jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(calculation_details) = 'object'),
  is_final boolean NOT NULL DEFAULT false,
  calculated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, goal_id, snapshot_date),
  FOREIGN KEY (tenant_id, goal_id)
    REFERENCES collection_goals(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS collection_goal_progress_history_idx
  ON collection_goal_progress_snapshots
  (tenant_id, goal_id, snapshot_date DESC);

-- Consultas reales del módulo filtran primero por tenant, período y estado.
CREATE INDEX IF NOT EXISTS payments_goal_period_idx
  ON payments (
    tenant_id, currency, operational_date, loan_id, received_by
  )
  INCLUDE (amount, created_at)
  WHERE status = 'CONFIRMED';
CREATE INDEX IF NOT EXISTS payments_goal_voided_idx
  ON payments (
    tenant_id, currency, operational_date, voided_at, loan_id
  )
  INCLUDE (amount)
  WHERE status = 'VOIDED';
CREATE INDEX IF NOT EXISTS payment_allocations_goal_payment_idx
  ON payment_allocations (tenant_id, payment_id)
  INCLUDE (
    principal_amount, interest_amount, late_fee_amount,
    charges_amount, other_amount
  );
CREATE INDEX IF NOT EXISTS collection_actions_goal_period_idx
  ON collection_actions (
    tenant_id, operational_date, loan_id, recorded_by
  );
CREATE INDEX IF NOT EXISTS payment_promises_goal_resolution_idx
  ON payment_promises (tenant_id, status, resolved_at, loan_id)
  WHERE status = 'KEPT';

DROP TRIGGER IF EXISTS collection_goals_updated_at ON collection_goals;
CREATE TRIGGER collection_goals_updated_at
BEFORE UPDATE ON collection_goals
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'collection_goals',
    'collection_goal_portfolio_snapshots',
    'collection_goal_progress_snapshots'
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

DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN
    SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);
    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(
        permissions || ARRAY['collection-goals.view']::text[]
      ) permission
      ORDER BY permission
    )
    WHERE tenant_id = organization_id
      AND code IN ('ADMIN', 'COLLECTOR');
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (35, 'monthly_collection_goals_and_progress')
ON CONFLICT (version) DO NOTHING;

COMMIT;
