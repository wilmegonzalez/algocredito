-- verify-mode: fixtures
--
-- Esta verificación **escribe filas de prueba** para ejercitar el esquema, así
-- que NO se ejecuta automáticamente sobre la base de producción: dejaría
-- clientes, sucursales o cuadres inventados entre los de verdad.
--
-- Se ejecuta a mano sobre una base desechable, o desde las pruebas del
-- backend, que levantan la suya.

\set ON_ERROR_STOP on
\pset pager off
\echo 'AlgoCredito 026 - verificación transaccional PostgreSQL real'

BEGIN;

CREATE TEMP TABLE verify_026_ids (
  key text PRIMARY KEY,
  value uuid NOT NULL
);
INSERT INTO verify_026_ids (key, value) VALUES
  ('tenant_a', gen_random_uuid()),
  ('tenant_b', gen_random_uuid()),
  ('owner_a', gen_random_uuid()),
  ('owner_b', gen_random_uuid()),
  ('role_a', gen_random_uuid()),
  ('role_b', gen_random_uuid()),
  ('client_a', gen_random_uuid()),
  ('product_a', gen_random_uuid()),
  ('product_b', gen_random_uuid()),
  ('loan_a', gen_random_uuid()),
  ('offline_id', gen_random_uuid()),
  ('operation_id', gen_random_uuid());

INSERT INTO organizations (id, name, slug, currency, timezone)
SELECT value, 'Verificación 026 A', 'verify-026-a-' || left(value::text, 8),
       'DOP', 'America/Santo_Domingo'
FROM verify_026_ids WHERE key='tenant_a'
UNION ALL
SELECT value, 'Verificación 026 B', 'verify-026-b-' || left(value::text, 8),
       'USD', 'UTC'
FROM verify_026_ids WHERE key='tenant_b';

INSERT INTO users (id, name, username, email, password_hash)
SELECT value, 'Owner prueba A', 'verify-a-' || left(value::text, 8),
       'verify-a-' || left(value::text, 8) || '@example.test', 'integration-test'
FROM verify_026_ids WHERE key='owner_a'
UNION ALL
SELECT value, 'Owner prueba B', 'verify-b-' || left(value::text, 8),
       'verify-b-' || left(value::text, 8) || '@example.test', 'integration-test'
FROM verify_026_ids WHERE key='owner_b';

SELECT set_config(
  'app.tenant_id',
  (SELECT value::text FROM verify_026_ids WHERE key='tenant_a'),
  true
);

INSERT INTO roles (
  id, tenant_id, code, name, permissions, is_system, is_owner
)
SELECT
  (SELECT value FROM verify_026_ids WHERE key='role_a'),
  (SELECT value FROM verify_026_ids WHERE key='tenant_a'),
  'OWNER', 'Propietario', ARRAY['*']::text[], true, true;
INSERT INTO memberships (tenant_id,user_id,role,role_id)
SELECT
  (SELECT value FROM verify_026_ids WHERE key='tenant_a'),
  (SELECT value FROM verify_026_ids WHERE key='owner_a'),
  'OWNER',
  (SELECT value FROM verify_026_ids WHERE key='role_a');
INSERT INTO clients (
  id, tenant_id, document_type, document_number,
  first_name, last_name, phone, status, approval_status,
  created_by, reviewed_by, reviewed_at
)
SELECT
  (SELECT value FROM verify_026_ids WHERE key='client_a'),
  (SELECT value FROM verify_026_ids WHERE key='tenant_a'),
  'CEDULA', '40200026001', 'Cliente', 'Verificación', '8095550260',
  'ACTIVE', 'APPROVED',
  (SELECT value FROM verify_026_ids WHERE key='owner_a'),
  (SELECT value FROM verify_026_ids WHERE key='owner_a'),
  CURRENT_TIMESTAMP;
INSERT INTO loan_products (
  id, tenant_id, name, minimum_amount, maximum_amount,
  annual_interest_rate, calculation_method, minimum_installments,
  maximum_installments, allowed_frequencies,
  created_by, updated_by
)
SELECT
  (SELECT value FROM verify_026_ids WHERE key='product_a'),
  (SELECT value FROM verify_026_ids WHERE key='tenant_a'),
  'Producto aislado', 1000, 100000, 20, 'FRENCH_AMORTIZATION',
  1, 24, ARRAY['MONTHLY']::text[],
  (SELECT value FROM verify_026_ids WHERE key='owner_a'),
  (SELECT value FROM verify_026_ids WHERE key='owner_a');
INSERT INTO loans (
  id, tenant_id, product_id, product_snapshot, calculation_method,
  client_id, loan_number, currency, principal, annual_interest_rate,
  installment_count, frequency, planned_first_payment_date,
  total_interest, total_payable, status, created_by
)
SELECT
  (SELECT value FROM verify_026_ids WHERE key='loan_a'),
  (SELECT value FROM verify_026_ids WHERE key='tenant_a'),
  (SELECT value FROM verify_026_ids WHERE key='product_a'),
  '{"name":"Producto aislado","version":1,"annualInterestRate":20}'::jsonb,
  'FRENCH_AMORTIZATION',
  (SELECT value FROM verify_026_ids WHERE key='client_a'),
  'PRE-VERIFY-026', 'DOP', 10000, 20, 12, 'MONTHLY',
  '2026-08-26', 1100, 11100, 'DRAFT',
  (SELECT value FROM verify_026_ids WHERE key='owner_a');
UPDATE loan_products
SET annual_interest_rate=35, version=2
WHERE tenant_id=(SELECT value FROM verify_026_ids WHERE key='tenant_a')
  AND id=(SELECT value FROM verify_026_ids WHERE key='product_a');

DO $verify$
BEGIN
  IF (
    SELECT product_snapshot->>'annualInterestRate'
    FROM loans
    WHERE id=(SELECT value FROM verify_026_ids WHERE key='loan_a')
  ) <> '20' THEN
    RAISE EXCEPTION 'El snapshot histórico cambió con el producto';
  END IF;
END
$verify$;

INSERT INTO collection_actions (
  tenant_id,loan_id,client_id,action_type,outcome,
  operational_date,offline_id,recorded_by
)
SELECT
  (SELECT value FROM verify_026_ids WHERE key='tenant_a'),
  (SELECT value FROM verify_026_ids WHERE key='loan_a'),
  (SELECT value FROM verify_026_ids WHERE key='client_a'),
  'CALL','Contacto','2026-07-26',
  (SELECT value FROM verify_026_ids WHERE key='offline_id'),
  (SELECT value FROM verify_026_ids WHERE key='owner_a');
DO $verify$
BEGIN
  BEGIN
    INSERT INTO collection_actions (
      tenant_id,loan_id,client_id,action_type,outcome,
      operational_date,offline_id,recorded_by
    )
    SELECT
      (SELECT value FROM verify_026_ids WHERE key='tenant_a'),
      (SELECT value FROM verify_026_ids WHERE key='loan_a'),
      (SELECT value FROM verify_026_ids WHERE key='client_a'),
      'CALL','Reintento','2026-07-26',
      (SELECT value FROM verify_026_ids WHERE key='offline_id'),
      (SELECT value FROM verify_026_ids WHERE key='owner_a');
    RAISE EXCEPTION 'La idempotencia offline permitió duplicado';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END
$verify$;

INSERT INTO financial_reversals (
  tenant_id,operation_type,operation_id,compensating_reference,
  reason,previous_snapshot,resulting_snapshot,reversed_by
)
SELECT
  (SELECT value FROM verify_026_ids WHERE key='tenant_a'),
  'OTHER',
  (SELECT value FROM verify_026_ids WHERE key='operation_id'),
  'REV-VERIFY-026','Corrección controlada',
  '{"status":"CONFIRMED"}'::jsonb,'{"status":"REVERSED"}'::jsonb,
  (SELECT value FROM verify_026_ids WHERE key='owner_a');
DO $verify$
BEGIN
  BEGIN
    INSERT INTO financial_reversals (
      tenant_id,operation_type,operation_id,compensating_reference,
      reason,previous_snapshot,resulting_snapshot,reversed_by
    )
    SELECT
      (SELECT value FROM verify_026_ids WHERE key='tenant_a'),
      'OTHER',
      (SELECT value FROM verify_026_ids WHERE key='operation_id'),
      'REV2-VERIFY-026','Segundo reverso',
      '{}'::jsonb,'{}'::jsonb,
      (SELECT value FROM verify_026_ids WHERE key='owner_a');
    RAISE EXCEPTION 'Se permitió doble reversión';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END
$verify$;

SELECT set_config(
  'app.tenant_id',
  (SELECT value::text FROM verify_026_ids WHERE key='tenant_b'),
  true
);
INSERT INTO roles (
  id, tenant_id, code, name, permissions, is_system, is_owner
)
SELECT
  (SELECT value FROM verify_026_ids WHERE key='role_b'),
  (SELECT value FROM verify_026_ids WHERE key='tenant_b'),
  'OWNER', 'Propietario', ARRAY['*']::text[], true, true;
INSERT INTO memberships (tenant_id,user_id,role,role_id)
SELECT
  (SELECT value FROM verify_026_ids WHERE key='tenant_b'),
  (SELECT value FROM verify_026_ids WHERE key='owner_b'),
  'OWNER',
  (SELECT value FROM verify_026_ids WHERE key='role_b');
INSERT INTO loan_products (
  id, tenant_id, name, minimum_amount, maximum_amount,
  annual_interest_rate, calculation_method, minimum_installments,
  maximum_installments, allowed_frequencies,
  created_by, updated_by
)
SELECT
  (SELECT value FROM verify_026_ids WHERE key='product_b'),
  (SELECT value FROM verify_026_ids WHERE key='tenant_b'),
  'Producto aislado', 500, 50000, 10, 'FLAT_INTEREST',
  1, 12, ARRAY['WEEKLY']::text[],
  (SELECT value FROM verify_026_ids WHERE key='owner_b'),
  (SELECT value FROM verify_026_ids WHERE key='owner_b');

DO $verify$
BEGIN
  IF EXISTS (
    SELECT 1 FROM loan_products
    WHERE id=(SELECT value FROM verify_026_ids WHERE key='product_a')
  ) THEN
    RAISE EXCEPTION 'RLS mostró producto de otro tenant';
  END IF;
END
$verify$;

ROLLBACK;
\echo 'OK: snapshot, nombres por tenant, RLS, idempotencia y doble reversión validados.'
