\set ON_ERROR_STOP on

BEGIN;

-- Compatibilidad incremental: los módulos existentes pueden omitir todavía la
-- sucursal al crear registros. PostgreSQL resuelve la sucursal histórica desde
-- el cliente, préstamo o sucursal principal del mismo tenant.
CREATE OR REPLACE FUNCTION set_client_branch_scope_042()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  default_branch_id uuid;
BEGIN
  IF NEW.origin_branch_id IS NULL OR NEW.servicing_branch_id IS NULL THEN
    SELECT branch.id
      INTO default_branch_id
    FROM branches AS branch
    WHERE branch.tenant_id = NEW.tenant_id
      AND branch.status = 'ACTIVE'
      AND branch.archived_at IS NULL
    ORDER BY branch.is_main DESC, branch.created_at
    LIMIT 1;

    IF default_branch_id IS NULL THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        CONSTRAINT = 'clients_active_branch_required_042',
        MESSAGE = 'No active branch is available for this tenant';
    END IF;

    NEW.origin_branch_id := COALESCE(NEW.origin_branch_id, default_branch_id);
    NEW.servicing_branch_id := COALESCE(
      NEW.servicing_branch_id,
      NEW.origin_branch_id,
      default_branch_id
    );
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS set_client_branch_scope_042 ON clients;
CREATE TRIGGER set_client_branch_scope_042
BEFORE INSERT ON clients
FOR EACH ROW
EXECUTE FUNCTION set_client_branch_scope_042();

CREATE OR REPLACE FUNCTION set_loan_branch_scope_042()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  customer_origin_branch_id uuid;
  customer_servicing_branch_id uuid;
  default_branch_id uuid;
BEGIN
  IF NEW.origin_branch_id IS NULL OR NEW.servicing_branch_id IS NULL THEN
    SELECT client.origin_branch_id, client.servicing_branch_id
      INTO customer_origin_branch_id, customer_servicing_branch_id
    FROM clients AS client
    WHERE client.tenant_id = NEW.tenant_id
      AND client.id = NEW.client_id;

    IF customer_servicing_branch_id IS NULL THEN
      SELECT branch.id
        INTO default_branch_id
      FROM branches AS branch
      WHERE branch.tenant_id = NEW.tenant_id
        AND branch.status = 'ACTIVE'
        AND branch.archived_at IS NULL
      ORDER BY branch.is_main DESC, branch.created_at
      LIMIT 1;
    END IF;

    NEW.origin_branch_id := COALESCE(
      NEW.origin_branch_id,
      customer_origin_branch_id,
      customer_servicing_branch_id,
      default_branch_id
    );
    NEW.servicing_branch_id := COALESCE(
      NEW.servicing_branch_id,
      customer_servicing_branch_id,
      NEW.origin_branch_id,
      default_branch_id
    );
  END IF;

  IF NEW.origin_branch_id IS NULL OR NEW.servicing_branch_id IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'loans_active_branch_required_042',
      MESSAGE = 'No active branch is available for this tenant';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS set_loan_branch_scope_042 ON loans;
CREATE TRIGGER set_loan_branch_scope_042
BEFORE INSERT ON loans
FOR EACH ROW
EXECUTE FUNCTION set_loan_branch_scope_042();

CREATE OR REPLACE FUNCTION set_loan_child_branch_scope_042()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  loan_origin_branch_id uuid;
  loan_servicing_branch_id uuid;
BEGIN
  IF NEW.servicing_branch_id IS NULL
     OR (
       TG_TABLE_NAME IN (
         'portfolio_aging_snapshot_loans',
         'collection_goal_portfolio_snapshots',
         'portfolio_rate_snapshot_loans'
       )
       AND NEW.origin_branch_id IS NULL
     ) THEN
    SELECT loan.origin_branch_id, loan.servicing_branch_id
      INTO loan_origin_branch_id, loan_servicing_branch_id
    FROM loans AS loan
    WHERE loan.tenant_id = NEW.tenant_id
      AND loan.id = NEW.loan_id;

    NEW.servicing_branch_id := COALESCE(
      NEW.servicing_branch_id,
      loan_servicing_branch_id
    );

    IF TG_TABLE_NAME IN (
      'portfolio_aging_snapshot_loans',
      'collection_goal_portfolio_snapshots',
      'portfolio_rate_snapshot_loans'
    ) THEN
      NEW.origin_branch_id := COALESCE(
        NEW.origin_branch_id,
        loan_origin_branch_id
      );
    END IF;
  END IF;

  IF NEW.servicing_branch_id IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'loan_child_branch_required_042',
      MESSAGE = 'The loan has no servicing branch';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS set_collection_action_branch_scope_042
  ON collection_actions;
CREATE TRIGGER set_collection_action_branch_scope_042
BEFORE INSERT ON collection_actions
FOR EACH ROW
EXECUTE FUNCTION set_loan_child_branch_scope_042();

DROP TRIGGER IF EXISTS set_payment_promise_branch_scope_042
  ON payment_promises;
CREATE TRIGGER set_payment_promise_branch_scope_042
BEFORE INSERT ON payment_promises
FOR EACH ROW
EXECUTE FUNCTION set_loan_child_branch_scope_042();

DROP TRIGGER IF EXISTS set_aging_snapshot_branch_scope_042
  ON portfolio_aging_snapshot_loans;
CREATE TRIGGER set_aging_snapshot_branch_scope_042
BEFORE INSERT ON portfolio_aging_snapshot_loans
FOR EACH ROW
EXECUTE FUNCTION set_loan_child_branch_scope_042();

DROP TRIGGER IF EXISTS set_goal_snapshot_branch_scope_042
  ON collection_goal_portfolio_snapshots;
CREATE TRIGGER set_goal_snapshot_branch_scope_042
BEFORE INSERT ON collection_goal_portfolio_snapshots
FOR EACH ROW
EXECUTE FUNCTION set_loan_child_branch_scope_042();

DROP TRIGGER IF EXISTS set_rate_snapshot_branch_scope_042
  ON portfolio_rate_snapshot_loans;
CREATE TRIGGER set_rate_snapshot_branch_scope_042
BEFORE INSERT ON portfolio_rate_snapshot_loans
FOR EACH ROW
EXECUTE FUNCTION set_loan_child_branch_scope_042();

INSERT INTO schema_migrations (version, name)
VALUES (42, 'branch_scope_defaults_for_incremental_compatibility')
ON CONFLICT (version) DO NOTHING;

COMMIT;
