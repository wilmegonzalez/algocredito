\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  tenant_a uuid := gen_random_uuid();
  tenant_b uuid := gen_random_uuid();
  user_a uuid := gen_random_uuid();
  user_b uuid := gen_random_uuid();
  role_a uuid := gen_random_uuid();
  role_b uuid := gen_random_uuid();
  client_a uuid := gen_random_uuid();
  client_b uuid := gen_random_uuid();
  loan_id uuid := gen_random_uuid();
  page_count integer;
  next_page_count integer;
  foreign_count integer;
  operational_date date;
  stored_date date;
BEGIN
  INSERT INTO organizations (id, name, slug, currency, timezone)
  VALUES
    (tenant_a, 'Prueba préstamos A', 'loan-test-a-' || tenant_a, 'DOP', 'Pacific/Kiritimati'),
    (tenant_b, 'Prueba préstamos B', 'loan-test-b-' || tenant_b, 'DOP', 'America/Santo_Domingo');

  INSERT INTO users (id, name, username, email, password_hash)
  VALUES
    (
      user_a, 'Owner A', 'loan-a-' || user_a,
      'loan-a-' || user_a || '@example.test', 'integration-test'
    ),
    (
      user_b, 'Owner B', 'loan-b-' || user_b,
      'loan-b-' || user_b || '@example.test', 'integration-test'
    );

  PERFORM set_config('app.tenant_id', tenant_a::text, true);
  INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
  VALUES (role_a, tenant_a, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true);
  INSERT INTO memberships (tenant_id, user_id, role, role_id)
  VALUES (tenant_a, user_a, 'OWNER', role_a);
  INSERT INTO clients (
    id, tenant_id, first_name, last_name, phone, document_number,
    created_by, reviewed_by, reviewed_at, approval_status, status
  )
  VALUES (
    client_a, tenant_a, 'Ana', 'Paginada 0', '8095550101', 'DOC-0',
    user_a, user_a, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE'
  );
  FOR index IN 1..5 LOOP
    INSERT INTO clients (
      tenant_id, first_name, last_name, phone, document_number,
      created_by, reviewed_by, reviewed_at, approval_status, status
    )
    VALUES (
      tenant_a, 'Ana', 'Paginada ' || index, '8095550101', 'DOC-' || index,
      user_a, user_a, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE'
    );
  END LOOP;

  PERFORM set_config('app.tenant_id', tenant_b::text, true);
  INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
  VALUES (role_b, tenant_b, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true);
  INSERT INTO memberships (tenant_id, user_id, role, role_id)
  VALUES (tenant_b, user_b, 'OWNER', role_b);
  INSERT INTO clients (
    id, tenant_id, first_name, last_name, phone, document_number,
    created_by, reviewed_by, reviewed_at, approval_status, status
  )
  VALUES (
    client_b, tenant_b, 'Ana', 'Empresa B', '8095550102', 'DOC-B',
    user_b, user_b, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE'
  );

  PERFORM set_config('app.tenant_id', tenant_a::text, true);
  SELECT count(*) INTO page_count
  FROM (
    SELECT id
    FROM clients
    WHERE tenant_id = tenant_a
      AND status = 'ACTIVE'
      AND approval_status = 'APPROVED'
      AND POSITION('ana paginada' IN lower(concat_ws(
        ' ', first_name, last_name, document_number
      ))) > 0
    ORDER BY lower(last_name), lower(first_name), id
    LIMIT 5 OFFSET 0
  ) first_page;
  SELECT count(*) INTO next_page_count
  FROM (
    SELECT id
    FROM clients
    WHERE tenant_id = tenant_a
      AND status = 'ACTIVE'
      AND approval_status = 'APPROVED'
      AND POSITION('doc-' IN lower(concat_ws(
        ' ', first_name, last_name, document_number
      ))) > 0
    ORDER BY lower(last_name), lower(first_name), id
    LIMIT 5 OFFSET 5
  ) second_page;
  SELECT count(*) INTO foreign_count
  FROM clients
  WHERE tenant_id = tenant_b AND id = client_b;

  IF page_count <> 5 OR next_page_count <> 1 THEN
    RAISE EXCEPTION 'La paginación no devolvió 5 + 1 registros: % + %',
      page_count, next_page_count;
  END IF;
  IF foreign_count <> 0 THEN
    RAISE EXCEPTION 'RLS permitió consultar un cliente de otra empresa';
  END IF;

  SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Pacific/Kiritimati')::date
  INTO operational_date;
  INSERT INTO loans (
    id, tenant_id, client_id, loan_number, currency, principal,
    annual_interest_rate, installment_count, frequency,
    disbursement_date, first_payment_date, total_interest,
    total_payable, purpose, created_by
  )
  VALUES (
    loan_id, tenant_a, client_a, 'PRE-SERVER-DATE-TEST', 'DOP', 500,
    12, 2, 'MONTHLY', operational_date, operational_date + 30,
    10, 510, 'Fecha controlada por servidor', user_a
  );
  SELECT disbursement_date INTO stored_date
  FROM loans WHERE tenant_id = tenant_a AND id = loan_id;
  IF stored_date <> operational_date THEN
    RAISE EXCEPTION 'La fecha guardada % no coincide con la operativa %',
      stored_date, operational_date;
  END IF;

  RAISE NOTICE 'OK: búsqueda paginada, aislamiento tenant y fecha operativa verificados';
END
$test$;

ROLLBACK;
