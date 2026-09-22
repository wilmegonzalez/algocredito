\set ON_ERROR_STOP on

BEGIN;

CREATE TABLE IF NOT EXISTS portfolio_aging_buckets (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code varchar(40) NOT NULL,
  name varchar(100) NOT NULL,
  min_days integer NOT NULL CHECK (min_days >= 0),
  max_days integer CHECK (max_days IS NULL OR max_days >= min_days),
  sort_order smallint NOT NULL CHECK (sort_order > 0),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, sort_order),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, updated_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CHECK (code = upper(code) AND code ~ '^[A-Z0-9_]{2,40}$'),
  CHECK (length(btrim(name)) BETWEEN 2 AND 100)
);

CREATE OR REPLACE FUNCTION validate_portfolio_aging_buckets()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  affected_tenant uuid := COALESCE(NEW.tenant_id, OLD.tenant_id);
  active_count integer;
  open_ended_count integer;
  invalid_ranges integer;
BEGIN
  SELECT COUNT(*),
         COUNT(*) FILTER (WHERE max_days IS NULL)
  INTO active_count, open_ended_count
  FROM portfolio_aging_buckets
  WHERE tenant_id = affected_tenant AND is_active = true;

  IF active_count = 0 OR open_ended_count <> 1 THEN
    RAISE EXCEPTION
      'La configuración de antigüedad requiere rangos activos y uno abierto.';
  END IF;

  SELECT COUNT(*)
  INTO invalid_ranges
  FROM (
    SELECT min_days, max_days,
           lag(max_days) OVER (ORDER BY min_days, sort_order) AS previous_max,
           row_number() OVER (ORDER BY min_days, sort_order) AS row_number
    FROM portfolio_aging_buckets
    WHERE tenant_id = affected_tenant AND is_active = true
  ) ranges
  WHERE (row_number = 1 AND min_days <> 0)
     OR (row_number > 1 AND previous_max IS NULL)
     OR (row_number > 1 AND min_days <> previous_max + 1);

  IF invalid_ranges > 0 THEN
    RAISE EXCEPTION
      'Los rangos de antigüedad deben iniciar en cero y ser continuos.';
  END IF;

  RETURN COALESCE(NEW, OLD);
END $$;

DROP TRIGGER IF EXISTS portfolio_aging_buckets_validate
  ON portfolio_aging_buckets;
CREATE CONSTRAINT TRIGGER portfolio_aging_buckets_validate
AFTER INSERT OR UPDATE OR DELETE ON portfolio_aging_buckets
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION validate_portfolio_aging_buckets();

DROP TRIGGER IF EXISTS portfolio_aging_buckets_updated_at
  ON portfolio_aging_buckets;
CREATE TRIGGER portfolio_aging_buckets_updated_at
BEFORE UPDATE ON portfolio_aging_buckets
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS portfolio_aging_snapshot_runs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  snapshot_date date NOT NULL,
  timezone varchar(80) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'COMPLETED'
    CHECK (status IN ('COMPLETED', 'REPLACED')),
  generated_by uuid,
  generated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, snapshot_date),
  FOREIGN KEY (tenant_id, generated_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS portfolio_aging_snapshot_loans (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  snapshot_run_id uuid NOT NULL,
  snapshot_date date NOT NULL,
  loan_id uuid NOT NULL,
  client_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  bucket_code varchar(40) NOT NULL,
  bucket_name varchar(100) NOT NULL,
  bucket_min_days integer NOT NULL CHECK (bucket_min_days >= 0),
  bucket_max_days integer,
  days_overdue integer NOT NULL CHECK (days_overdue >= 0),
  oldest_pending_due_date date,
  principal_balance numeric(14,2) NOT NULL CHECK (principal_balance >= 0),
  overdue_amount numeric(14,2) NOT NULL CHECK (overdue_amount >= 0),
  overdue_interest numeric(14,2) NOT NULL CHECK (overdue_interest >= 0),
  late_fee_amount numeric(14,2) NOT NULL CHECK (late_fee_amount >= 0),
  total_outstanding numeric(14,2) NOT NULL CHECK (total_outstanding >= 0),
  active_promises integer NOT NULL DEFAULT 0 CHECK (active_promises >= 0),
  broken_promises integer NOT NULL DEFAULT 0 CHECK (broken_promises >= 0),
  assigned_to uuid,
  product_id uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, snapshot_date, loan_id),
  FOREIGN KEY (tenant_id, snapshot_run_id)
    REFERENCES portfolio_aging_snapshot_runs(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, client_id)
    REFERENCES clients(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, assigned_to)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, product_id)
    REFERENCES loan_products(tenant_id, id) ON DELETE RESTRICT,
  CHECK (bucket_max_days IS NULL OR bucket_max_days >= bucket_min_days)
);

CREATE INDEX IF NOT EXISTS portfolio_aging_snapshot_history_idx
  ON portfolio_aging_snapshot_loans
  (tenant_id, snapshot_date DESC, currency, bucket_code);
CREATE INDEX IF NOT EXISTS portfolio_aging_snapshot_loan_idx
  ON portfolio_aging_snapshot_loans
  (tenant_id, loan_id, snapshot_date DESC);

DO $$
DECLARE
  tenant_record record;
BEGIN
  FOR tenant_record IN SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', tenant_record.id::text, true);
    INSERT INTO portfolio_aging_buckets (
      tenant_id, code, name, min_days, max_days, sort_order
    )
    VALUES
      (tenant_record.id, 'CURRENT', 'Al día', 0, 0, 1),
      (tenant_record.id, 'DAYS_1_30', '1 a 30 días', 1, 30, 2),
      (tenant_record.id, 'DAYS_31_60', '31 a 60 días', 31, 60, 3),
      (tenant_record.id, 'DAYS_61_90', '61 a 90 días', 61, 90, 4),
      (tenant_record.id, 'DAYS_91_120', '91 a 120 días', 91, 120, 5),
      (tenant_record.id, 'DAYS_121_PLUS', 'Más de 120 días', 121, NULL, 6)
    ON CONFLICT (tenant_id, code) DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

SET CONSTRAINTS portfolio_aging_buckets_validate IMMEDIATE;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'portfolio_aging_buckets',
    'portfolio_aging_snapshot_runs',
    'portfolio_aging_snapshot_loans'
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
VALUES (33, 'configurable_portfolio_aging_and_snapshots')
ON CONFLICT (version) DO NOTHING;

COMMIT;
