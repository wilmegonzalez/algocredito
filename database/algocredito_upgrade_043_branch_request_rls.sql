\set ON_ERROR_STOP on

BEGIN;

-- La sucursal complementa, nunca reemplaza, la política tenant_isolation.
-- Fuera de un request con contexto de sucursal (migraciones/jobs internos), el
-- comportamiento histórico por tenant se conserva.
CREATE OR REPLACE FUNCTION branch_scope_allows_043(resource_branch_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
  SELECT
    COALESCE(
      NULLIF(current_setting('app.branch_scope_enabled', true), ''),
      'false'
    ) <> 'true'
    OR COALESCE(
      NULLIF(current_setting('app.branch_all', true), ''),
      'false'
    ) = 'true'
    OR resource_branch_id = ANY(
      COALESCE(
        string_to_array(
          NULLIF(current_setting('app.branch_ids', true), ''),
          ','
        )::uuid[],
        '{}'::uuid[]
      )
    )
$$;

DO $$
DECLARE
  relation_name text;
  branch_column text;
BEGIN
  FOR relation_name, branch_column IN
    SELECT *
    FROM (VALUES
      ('clients', 'servicing_branch_id'),
      ('loans', 'servicing_branch_id'),
      ('payments', 'collection_branch_id'),
      ('collection_actions', 'servicing_branch_id'),
      ('payment_promises', 'servicing_branch_id'),
      ('portfolio_aging_snapshot_loans', 'servicing_branch_id'),
      ('collection_goal_portfolio_snapshots', 'servicing_branch_id'),
      ('portfolio_rate_snapshot_loans', 'servicing_branch_id')
    ) AS scoped(relation_name, branch_column)
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS branch_scope_restriction_043 ON %I',
      relation_name
    );
    EXECUTE format(
      'CREATE POLICY branch_scope_restriction_043 ON %I
       AS RESTRICTIVE
       USING (branch_scope_allows_043(%I))
       WITH CHECK (branch_scope_allows_043(%I))',
      relation_name,
      branch_column,
      branch_column
    );
  END LOOP;
END
$$;

-- El pago conserva la sucursal de recepción. Si el flujo legado no la envía,
-- se toma la sucursal administradora del préstamo en ese instante.
CREATE OR REPLACE FUNCTION set_payment_collection_branch_043()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.collection_branch_id IS NULL THEN
    SELECT loan.servicing_branch_id
      INTO NEW.collection_branch_id
    FROM loans AS loan
    WHERE loan.tenant_id = NEW.tenant_id
      AND loan.id = NEW.loan_id;

    NEW.collection_branch_source := COALESCE(
      NEW.collection_branch_source,
      'LOAN_SERVICING_BRANCH'
    );
  END IF;

  IF NEW.collection_branch_id IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'payments_collection_branch_required_043',
      MESSAGE = 'The payment has no collection branch';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS set_payment_collection_branch_043 ON payments;
CREATE TRIGGER set_payment_collection_branch_043
BEFORE INSERT ON payments
FOR EACH ROW
EXECUTE FUNCTION set_payment_collection_branch_043();

INSERT INTO schema_migrations (version, name)
VALUES (43, 'branch_request_context_and_restrictive_rls')
ON CONFLICT (version) DO NOTHING;

COMMIT;
