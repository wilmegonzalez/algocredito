\set ON_ERROR_STOP on
\set QUIET on

BEGIN;

SELECT
  gen_random_uuid() AS tenant_a,
  gen_random_uuid() AS tenant_b,
  gen_random_uuid() AS user_a,
  gen_random_uuid() AS user_b,
  gen_random_uuid() AS role_a,
  gen_random_uuid() AS role_b,
  gen_random_uuid() AS client_a,
  gen_random_uuid() AS client_b,
  gen_random_uuid() AS loan_a,
  gen_random_uuid() AS loan_b,
  gen_random_uuid() AS payment_confirmed,
  gen_random_uuid() AS payment_voided,
  gen_random_uuid() AS idempotency_key
\gset

INSERT INTO organizations (id, name, slug, currency, timezone)
VALUES
  (:'tenant_a', 'Prueba financiera A', 'financial-sql-a-' || :'tenant_a', 'DOP', 'America/Santo_Domingo'),
  (:'tenant_b', 'Prueba financiera B', 'financial-sql-b-' || :'tenant_b', 'DOP', 'America/Santo_Domingo');

INSERT INTO users (id, name, email, password_hash)
VALUES
  (:'user_a', 'Owner SQL A', 'sql-a-' || :'user_a' || '@example.test', 'integration-test'),
  (:'user_b', 'Owner SQL B', 'sql-b-' || :'user_b' || '@example.test', 'integration-test');

SELECT set_config('app.tenant_id', :'tenant_a', true);
INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
VALUES (:'role_a', :'tenant_a', 'OWNER', 'Propietario', ARRAY['*'], true, true);
INSERT INTO memberships (tenant_id, user_id, role, role_id)
VALUES (:'tenant_a', :'user_a', 'OWNER', :'role_a');
INSERT INTO clients
  (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
   reviewed_at, approval_status, status)
VALUES
  (:'client_a', :'tenant_a', 'Cliente', 'SQL A', '8095550101',
   :'user_a', :'user_a', CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE');
INSERT INTO loans
  (id, tenant_id, client_id, loan_number, principal, annual_interest_rate,
   installment_count, frequency, disbursement_date, first_payment_date,
   total_interest, total_payable, status, created_by, currency)
VALUES
  (:'loan_a', :'tenant_a', :'client_a', 'SQL-A-' || left(:'loan_a', 8),
   200, 12, 2, 'MONTHLY', DATE '2026-07-01', DATE '2026-08-01',
   20, 220, 'ACTIVE', :'user_a', 'DOP');
INSERT INTO installments
  (tenant_id, loan_id, installment_number, due_date, principal_amount,
   interest_amount, total_amount, paid_amount, balance_after, status)
VALUES
  (:'tenant_a', :'loan_a', 1, DATE '2026-08-01', 100, 10, 110, 0, 110, 'PENDING'),
  (:'tenant_a', :'loan_a', 2, DATE '2026-09-01', 100, 10, 110, 0, 0, 'PENDING');

INSERT INTO payments
  (id, tenant_id, loan_id, receipt_number, amount, payment_date, method,
   received_by, currency, idempotency_key, request_fingerprint, status,
   classification, operational_date, balance_before, balance_after)
VALUES
  (:'payment_confirmed', :'tenant_a', :'loan_a',
   'SQL-C-' || left(:'payment_confirmed', 8), 30.10,
   '2026-07-25T23:59:59-04:00', 'CASH', :'user_a', 'DOP',
   :'idempotency_key', repeat('a', 64), 'CONFIRMED',
   'INSTALLMENT_PARTIAL', DATE '2026-07-25', 220, 189.90);

INSERT INTO payments
  (id, tenant_id, loan_id, receipt_number, amount, payment_date, method,
   received_by, currency, idempotency_key, request_fingerprint, status,
   classification, operational_date, balance_before, balance_after,
   voided_at, voided_by, void_reason)
VALUES
  (:'payment_voided', :'tenant_a', :'loan_a',
   'SQL-V-' || left(:'payment_voided', 8), 99.90,
   '2026-07-25T23:59:59-04:00', 'CASH', :'user_a', 'DOP',
   gen_random_uuid(), repeat('b', 64), 'VOIDED',
   'INSTALLMENT_PARTIAL', DATE '2026-07-25', 220, 120.10,
   CURRENT_TIMESTAMP, :'user_a', 'Reversión de prueba');

DO $$
DECLARE
  confirmed_total numeric(14,2);
  before_midnight date;
  at_midnight date;
BEGIN
  SELECT COALESCE(SUM(amount), 0)
  INTO confirmed_total
  FROM payments
  WHERE tenant_id = current_setting('app.tenant_id')::uuid
    AND status = 'CONFIRMED';
  IF confirmed_total <> 30.10 THEN
    RAISE EXCEPTION 'Los pagos anulados alteraron el saldo: %', confirmed_total;
  END IF;

  SELECT
    ('2026-07-26T03:59:59Z'::timestamptz AT TIME ZONE 'America/Santo_Domingo')::date,
    ('2026-07-26T04:00:00Z'::timestamptz AT TIME ZONE 'America/Santo_Domingo')::date
  INTO before_midnight, at_midnight;
  IF before_midnight <> DATE '2026-07-25' OR at_midnight <> DATE '2026-07-26' THEN
    RAISE EXCEPTION 'La fecha operativa no respetó la zona horaria';
  END IF;

  BEGIN
    PERFORM 'CANCELLED'::loan_status;
    RAISE EXCEPTION 'CANCELLED fue aceptado indebidamente';
  EXCEPTION WHEN invalid_text_representation THEN
    NULL;
  END;

  IF 'CANCELED'::loan_status <> 'CANCELED'::loan_status THEN
    RAISE EXCEPTION 'CANCELED no está disponible';
  END IF;

  BEGIN
    INSERT INTO payments
      (tenant_id, loan_id, receipt_number, amount, payment_date, method,
       received_by, currency, idempotency_key, request_fingerprint, status,
       classification, operational_date, balance_before, balance_after)
    SELECT tenant_id, loan_id, 'SQL-DUP-' || left(gen_random_uuid()::text, 8),
           amount, payment_date, method, received_by, currency,
           idempotency_key, request_fingerprint, status, classification,
           operational_date, balance_before, balance_after
    FROM payments
    WHERE tenant_id = current_setting('app.tenant_id')::uuid
      AND status = 'CONFIRMED'
    ORDER BY created_at
    LIMIT 1;
    RAISE EXCEPTION 'La idempotencia permitió un pago duplicado';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE installments
    SET paid_amount = 25, status = 'PARTIAL'
    WHERE tenant_id = current_setting('app.tenant_id')::uuid
      AND installment_number = 1;
    UPDATE payments
    SET amount = -1
    WHERE tenant_id = current_setting('app.tenant_id')::uuid
      AND status = 'CONFIRMED';
    RAISE EXCEPTION 'La restricción monetaria no provocó rollback';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  IF EXISTS (
    SELECT 1
    FROM installments
    WHERE tenant_id = current_setting('app.tenant_id')::uuid
      AND installment_number = 1
      AND (paid_amount <> 0 OR status <> 'PENDING')
  ) THEN
    RAISE EXCEPTION 'Una mutación parcial sobrevivió al rollback';
  END IF;
END $$;

SELECT set_config('app.tenant_id', :'tenant_b', true);
INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
VALUES (:'role_b', :'tenant_b', 'OWNER', 'Propietario', ARRAY['*'], true, true);
INSERT INTO memberships (tenant_id, user_id, role, role_id)
VALUES (:'tenant_b', :'user_b', 'OWNER', :'role_b');
INSERT INTO clients
  (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
   reviewed_at, approval_status, status)
VALUES
  (:'client_b', :'tenant_b', 'Cliente', 'SQL B', '8095550102',
   :'user_b', :'user_b', CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE');
INSERT INTO loans
  (id, tenant_id, client_id, loan_number, principal, annual_interest_rate,
   installment_count, frequency, disbursement_date, first_payment_date,
   total_interest, total_payable, status, created_by, currency)
VALUES
  (:'loan_b', :'tenant_b', :'client_b', 'SQL-B-' || left(:'loan_b', 8),
   200, 12, 2, 'MONTHLY', DATE '2026-07-01', DATE '2026-08-01',
   20, 220, 'ACTIVE', :'user_b', 'DOP');

SELECT set_config('app.tenant_id', :'tenant_a', true);
SELECT count(*) = 0 AS tenant_isolated
FROM loans
WHERE tenant_id = :'tenant_b'
  AND id = :'loan_b'
\gset

\if :tenant_isolated
\else
  \echo 'FALLO: RLS permitió consultar un préstamo de otra empresa'
  \quit 1
\endif

ROLLBACK;

\set QUIET off
\echo 'OK: integridad financiera PostgreSQL (estados, CONFIRMED, idempotencia, zona horaria y RLS)'
