\set ON_ERROR_STOP on
\pset pager off

BEGIN;

DO $$
DECLARE
  tenant_a uuid := gen_random_uuid();
  tenant_b uuid := gen_random_uuid();
  owner_a uuid := gen_random_uuid();
  owner_b uuid := gen_random_uuid();
  collector_a uuid := gen_random_uuid();
  owner_role_a uuid := gen_random_uuid();
  owner_role_b uuid := gen_random_uuid();
  collector_role_a uuid := gen_random_uuid();
  policy_a uuid := gen_random_uuid();
  policy_b uuid := gen_random_uuid();
  client_a uuid := gen_random_uuid();
  loan_a uuid := gen_random_uuid();
  main_a uuid;
  north_a uuid;
  main_b uuid;
  suffix text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  affected integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 47) THEN
    RAISE EXCEPTION 'Apply branch migrations 041 through 047 first';
  END IF;

  INSERT INTO organizations (id, name, slug, currency, timezone)
  VALUES (
    tenant_a, 'Prueba sucursales A', 'branch-test-a-' || suffix,
    'DOP', 'America/Santo_Domingo'
  );
  PERFORM set_config('app.tenant_id', tenant_a::text, true);
  PERFORM set_config('app.branch_scope_enabled', 'true', true);
  PERFORM set_config('app.branch_all', 'true', true);
  PERFORM set_config('app.branch_ids', '', true);

  INSERT INTO users (id, name, username, email, password_hash)
  VALUES
    (
      owner_a, 'Owner A', 'owner-a-' || suffix,
      'owner-a-' || suffix || '@example.test', 'integration-test'
    ),
    (
      collector_a, 'Cobrador A', 'collector-a-' || suffix,
      'collector-a-' || suffix || '@example.test', 'integration-test'
    );
  INSERT INTO roles (
    id, tenant_id, code, name, permissions, is_system, is_owner
  )
  VALUES
    (
      owner_role_a, tenant_a, 'OWNER', 'Propietario',
      ARRAY['*']::text[], true, true
    ),
    (
      collector_role_a, tenant_a, 'COLLECTOR', 'Cobrador',
      ARRAY['branches.view', 'clients.view', 'loans.view']::text[],
      true, false
    );
  INSERT INTO memberships (tenant_id, user_id, role, role_id)
  VALUES
    (tenant_a, owner_a, 'OWNER', owner_role_a),
    (tenant_a, collector_a, 'COLLECTOR', collector_role_a);
  INSERT INTO tenant_policy_versions (
    id, tenant_id, version, config, config_hash, is_current,
    change_reason, created_by
  )
  VALUES (
    policy_a, tenant_a, 1, '{}'::jsonb, repeat('0', 64), true,
    'Política de prueba de sucursales', owner_a
  );
  UPDATE organizations
  SET current_policy_version_id = policy_a
  WHERE id = tenant_a;

  SELECT branch.id INTO STRICT main_a
  FROM branches AS branch
  WHERE branch.tenant_id = tenant_a
    AND branch.is_main = true
    AND branch.status = 'ACTIVE';

  SELECT COUNT(*)::int INTO affected
  FROM user_branch_assignments AS assignment
  WHERE assignment.tenant_id = tenant_a
    AND assignment.branch_id = main_a
    AND assignment.revoked_at IS NULL;
  IF affected <> 2 THEN
    RAISE EXCEPTION 'Expected two automatic main-branch assignments, got %',
      affected;
  END IF;

  INSERT INTO branches (
    tenant_id, code, name, status, is_main, timezone, created_by
  )
  VALUES (
    tenant_a, 'NORTE', 'Sucursal Norte', 'ACTIVE', false,
    'America/Santo_Domingo', owner_a
  )
  RETURNING id INTO north_a;

  BEGIN
    INSERT INTO branches (
      tenant_id, code, name, status, is_main, timezone, created_by
    )
    VALUES (
      tenant_a, 'NORTE', 'Duplicada', 'ACTIVE', false,
      'America/Santo_Domingo', owner_a
    );
    RAISE EXCEPTION 'Duplicate branch code was accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  INSERT INTO clients (
    id, tenant_id, first_name, last_name, phone, status,
    approval_status, created_by, reviewed_by, reviewed_at,
    policy_version_id, policy_snapshot
  )
  VALUES (
    client_a, tenant_a, 'Cliente', 'Sucursal', '8095551000',
    'ACTIVE', 'APPROVED', owner_a, owner_a, CURRENT_TIMESTAMP,
    policy_a, '{}'::jsonb
  );
  IF NOT EXISTS (
    SELECT 1 FROM clients
    WHERE tenant_id = tenant_a AND id = client_a
      AND origin_branch_id = main_a
      AND servicing_branch_id = main_a
  ) THEN
    RAISE EXCEPTION 'Client did not inherit main branch';
  END IF;

  INSERT INTO loans (
    id, tenant_id, client_id, loan_number, currency, principal,
    annual_interest_rate, installment_count, frequency,
    planned_first_payment_date, total_interest, total_payable, status,
    created_by, product_snapshot, policy_version_id, policy_snapshot
  )
  VALUES (
    loan_a, tenant_a, client_a, 'PRE-BR-' || suffix, 'DOP', 1000,
    12, 2, 'MONTHLY', CURRENT_DATE, 100, 1100, 'DRAFT',
    owner_a, '{}'::jsonb, policy_a, '{}'::jsonb
  );
  IF NOT EXISTS (
    SELECT 1 FROM loans
    WHERE tenant_id = tenant_a AND id = loan_a
      AND origin_branch_id = main_a
      AND servicing_branch_id = main_a
  ) THEN
    RAISE EXCEPTION 'Loan did not inherit the client branch';
  END IF;

  INSERT INTO payments (
    tenant_id, loan_id, receipt_number, amount, payment_date, method,
    received_by, recorded_by, currency, operational_date,
    balance_before, balance_after, collection_branch_id,
    collection_branch_source
  )
  VALUES (
    tenant_a, loan_a, 'REC-BR-' || suffix, 100, CURRENT_TIMESTAMP,
    'CASH', owner_a, owner_a, 'DOP', CURRENT_DATE, 1100, 1000,
    north_a, 'EXPLICIT'
  );
  IF NOT EXISTS (
    SELECT 1 FROM payments
    WHERE tenant_id = tenant_a
      AND loan_id = loan_a
      AND collection_branch_id = north_a
      AND collection_branch_source = 'EXPLICIT'
  ) THEN
    RAISE EXCEPTION 'Payment did not preserve collection branch';
  END IF;

  INSERT INTO audit_logs (
    tenant_id, user_id, action, entity_type, entity_id, metadata, branch_id
  )
  VALUES
    (
      tenant_a, owner_a, 'BRANCH_TEST_MAIN', 'loan', loan_a,
      '{}'::jsonb, main_a
    ),
    (
      tenant_a, owner_a, 'BRANCH_TEST_NORTH', 'loan', loan_a,
      '{}'::jsonb, north_a
    ),
    (
      tenant_a, owner_a, 'BRANCH_TEST_GLOBAL', 'user', owner_a,
      '{}'::jsonb, NULL
    );

  PERFORM set_config('app.branch_all', 'false', true);
  PERFORM set_config('app.branch_ids', main_a::text, true);
  SELECT COUNT(*)::int INTO affected
  FROM audit_logs
  WHERE tenant_id = tenant_a
    AND action LIKE 'BRANCH_TEST_%';
  IF affected <> 2 THEN
    RAISE EXCEPTION
      'Branch audit RLS expected main plus global events, got %',
      affected;
  END IF;
  PERFORM set_config('app.branch_all', 'true', true);
  PERFORM set_config('app.branch_ids', '', true);

  INSERT INTO client_branch_transfers (
    tenant_id, client_id, previous_branch_id, new_branch_id,
    effective_date, reason, transferred_by
  )
  VALUES (
    tenant_a, client_a, main_a, north_a, CURRENT_DATE,
    'Transferencia de prueba', owner_a
  );
  UPDATE clients
  SET servicing_branch_id = north_a
  WHERE tenant_id = tenant_a AND id = client_a;

  PERFORM set_config('app.branch_all', 'false', true);
  PERFORM set_config('app.branch_ids', main_a::text, true);
  SELECT COUNT(*)::int INTO affected
  FROM clients WHERE tenant_id = tenant_a AND id = client_a;
  IF affected <> 0 THEN
    RAISE EXCEPTION 'Branch RLS exposed a client from another branch';
  END IF;

  PERFORM set_config('app.branch_ids', north_a::text, true);
  SELECT COUNT(*)::int INTO affected
  FROM clients WHERE tenant_id = tenant_a AND id = client_a;
  IF affected <> 1 THEN
    RAISE EXCEPTION 'Branch RLS hid an authorized client';
  END IF;

  INSERT INTO organizations (id, name, slug, currency, timezone)
  VALUES (
    tenant_b, 'Prueba sucursales B', 'branch-test-b-' || suffix,
    'USD', 'UTC'
  );
  PERFORM set_config('app.tenant_id', tenant_b::text, true);
  PERFORM set_config('app.branch_all', 'true', true);
  PERFORM set_config('app.branch_ids', '', true);

  INSERT INTO users (id, name, username, email, password_hash)
  VALUES (
    owner_b, 'Owner B', 'owner-b-' || suffix,
    'owner-b-' || suffix || '@example.test', 'integration-test'
  );
  INSERT INTO roles (
    id, tenant_id, code, name, permissions, is_system, is_owner
  )
  VALUES (
    owner_role_b, tenant_b, 'OWNER', 'Propietario',
    ARRAY['*']::text[], true, true
  );
  INSERT INTO memberships (tenant_id, user_id, role, role_id)
  VALUES (tenant_b, owner_b, 'OWNER', owner_role_b);
  INSERT INTO tenant_policy_versions (
    id, tenant_id, version, config, config_hash, is_current,
    change_reason, created_by
  )
  VALUES (
    policy_b, tenant_b, 1, '{}'::jsonb, repeat('0', 64), true,
    'Política de prueba de sucursales', owner_b
  );
  UPDATE organizations
  SET current_policy_version_id = policy_b
  WHERE id = tenant_b;

  SELECT branch.id INTO STRICT main_b
  FROM branches AS branch
  WHERE branch.tenant_id = tenant_b AND branch.is_main = true;
  IF main_b = main_a THEN
    RAISE EXCEPTION 'Tenants unexpectedly share their main branch';
  END IF;

  INSERT INTO branches (
    tenant_id, code, name, status, is_main, timezone, created_by
  )
  VALUES (
    tenant_b, 'NORTE', 'Sucursal Norte B', 'ACTIVE', false, 'UTC', owner_b
  );

  BEGIN
    INSERT INTO clients (
      tenant_id, first_name, last_name, phone, status, approval_status,
      origin_branch_id, servicing_branch_id, created_by,
      policy_version_id, policy_snapshot
    )
    VALUES (
      tenant_b, 'Cruce', 'Inválido', '8090000000', 'ACTIVE',
      'APPROVED', north_a, north_a, owner_b, policy_b, '{}'::jsonb
    );
    RAISE EXCEPTION 'Cross-tenant branch relation was accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;
END
$$;

SELECT 'Prueba PostgreSQL de sucursales completada.' AS result;

ROLLBACK;
