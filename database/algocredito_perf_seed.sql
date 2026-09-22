-- AlgoCredito: carga de volumen para medir rendimiento.
--
-- Crea una empresa dedicada con datos representativos y la deja marcada con
-- el prefijo `perf-` para poder retirarla después. **No toca ninguna otra
-- empresa**: todo cuelga de un tenant nuevo.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f algocredito_perf_seed.sql
--
-- Volumen por defecto: 3 sucursales, 5.000 clientes, 6.000 préstamos,
-- 72.000 cuotas, ~34.000 pagos con su distribución y recibo, y ~100.000
-- filas de auditoría. Se ajusta con variables de psql:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -v client_count=20000 -v loan_count=30000 -f algocredito_perf_seed.sql
--
-- Cada ejecución crea una empresa nueva: ejecutarlo varias veces con
-- tamaños distintos deja una empresa grande y varias pequeñas, que es como
-- se ve una instalación real.
\set ON_ERROR_STOP on
\if :{?client_count} \else \set client_count 5000 \endif
\if :{?loan_count} \else \set loan_count 6000 \endif
\if :{?branch_count} \else \set branch_count 3 \endif

BEGIN;

SELECT set_config('perf.client_count', :'client_count', true),
       set_config('perf.loan_count', :'loan_count', true),
       set_config('perf.branch_count', :'branch_count', true);

DO $$
DECLARE
  -- Volumen. Subirlo multiplica el tiempo de carga, no el de las consultas.
  client_count    int := current_setting('perf.client_count')::int;
  loan_count      int := current_setting('perf.loan_count')::int;
  branch_count    int := current_setting('perf.branch_count')::int;

  perf_tenant     uuid := gen_random_uuid();
  owner_id        uuid := gen_random_uuid();
  role_id         uuid := gen_random_uuid();
  policy_id       uuid := gen_random_uuid();
  product_id      uuid := gen_random_uuid();
  suffix          text := substr(gen_random_uuid()::text, 1, 8);
  main_branch     uuid;
  branch_ids      uuid[];
  started         timestamptz := clock_timestamp();
BEGIN
  INSERT INTO organizations (id, name, slug, currency, timezone)
  VALUES (perf_tenant, 'Rendimiento ' || suffix, 'perf-' || suffix,
          'DOP', 'America/Santo_Domingo');

  PERFORM set_config('app.tenant_id', perf_tenant::text, true);
  PERFORM set_config('app.branch_scope_enabled', 'true', true);
  PERFORM set_config('app.branch_all', 'true', true);
  PERFORM set_config('app.branch_ids', '', true);

  INSERT INTO users (id, name, username, email, password_hash)
  VALUES (owner_id, 'Propietario rendimiento', 'perf-' || suffix,
          'perf-' || suffix || '@example.test', 'perf-seed');

  INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
  VALUES (role_id, perf_tenant, 'OWNER', 'Propietario',
          ARRAY['*']::text[], true, true);

  INSERT INTO memberships (tenant_id, user_id, role, role_id)
  VALUES (perf_tenant, owner_id, 'OWNER', role_id);

  INSERT INTO tenant_policy_versions (
    id, tenant_id, version, config, config_hash, change_reason, created_by
  ) VALUES (
    policy_id, perf_tenant, 1, '{}'::jsonb, repeat('a', 64),
    'Carga de rendimiento', owner_id
  );
  UPDATE organizations SET current_policy_version_id = policy_id
  WHERE id = perf_tenant;

  SELECT id INTO main_branch FROM branches
  WHERE tenant_id = perf_tenant AND is_main = true;

  -- Sucursales adicionales: medir con una sola no prueba el filtrado.
  FOR index IN 2..branch_count LOOP
    INSERT INTO branches (
      tenant_id, code, name, status, is_main, timezone, created_by
    ) VALUES (
      perf_tenant, 'PERF' || index, 'Sucursal ' || index, 'ACTIVE', false,
      'America/Santo_Domingo', owner_id
    );
  END LOOP;
  SELECT array_agg(id) INTO branch_ids FROM branches WHERE tenant_id = perf_tenant;

  INSERT INTO loan_products (
    id, tenant_id, name, minimum_amount, maximum_amount,
    annual_interest_rate, calculation_method,
    minimum_installments, maximum_installments, allowed_frequencies,
    created_by, updated_by
  ) VALUES (
    product_id, perf_tenant, 'Producto rendimiento', 100, 1000000,
    24, 'FLAT_INTEREST', 1, 60, ARRAY['MONTHLY']::text[], owner_id, owner_id
  );

  RAISE NOTICE 'Sembrando % clientes...', client_count;
  INSERT INTO clients (
    tenant_id, first_name, last_name, phone, status, approval_status,
    created_by, reviewed_by, reviewed_at, policy_version_id, policy_snapshot,
    servicing_branch_id, origin_branch_id
  )
  SELECT perf_tenant,
         'Cliente' || serie,
         'Apellido' || serie,
         '809' || lpad((5550000 + serie % 9999)::text, 7, '0'),
         'ACTIVE', 'APPROVED', owner_id, owner_id, CURRENT_TIMESTAMP,
         policy_id, '{}'::jsonb,
         branch_ids[1 + (serie % branch_count)],
         branch_ids[1 + (serie % branch_count)]
  FROM generate_series(1, client_count) AS serie;

  RAISE NOTICE 'Sembrando % préstamos...', loan_count;
  INSERT INTO loans (
    tenant_id, client_id, loan_number, currency, principal,
    annual_interest_rate, installment_count, frequency,
    planned_first_payment_date, total_interest, total_payable, status,
    created_by, product_id, product_snapshot, policy_version_id,
    policy_snapshot, servicing_branch_id, origin_branch_id,
    disbursement_date
  )
  SELECT perf_tenant, customer.id,
         'PERF-' || suffix || '-' || serie,
         'DOP', 10000 + (serie % 50) * 1000,
         24, 12, 'MONTHLY',
         (CURRENT_DATE - ((serie % 400))::int + 30),
         2400, 12400 + (serie % 50) * 1000,
         (ARRAY['ACTIVE','ACTIVE','ACTIVE','PAID','DEFAULTED'])[1 + (serie % 5)]::loan_status,
         owner_id, product_id, '{}'::jsonb, policy_id, '{}'::jsonb,
         customer.servicing_branch_id, customer.origin_branch_id,
         (CURRENT_DATE - ((serie % 400))::int)
  FROM generate_series(1, loan_count) AS serie
  JOIN (
    -- Reparto de préstamos entre clientes por posición. Un OFFSET por
    -- préstamo recorría la tabla de clientes una vez por préstamo: con
    -- 30.000 préstamos y 20.000 clientes eran cientos de millones de filas.
    SELECT id, servicing_branch_id, origin_branch_id,
           row_number() OVER (ORDER BY id) - 1 AS posicion
    FROM clients
    WHERE tenant_id = perf_tenant
  ) AS customer ON customer.posicion = serie % client_count;

  RAISE NOTICE 'Sembrando desembolsos...';
  -- Sin desembolso confirmado, el análisis de cartera y los reportes no
  -- consideran vivo el préstamo: medirlos sin esto mide una cartera vacía.
  INSERT INTO loan_disbursements (
    tenant_id, loan_id, idempotency_key, request_hash, operational_date,
    disbursed_by, status
  )
  SELECT loan.tenant_id, loan.id, gen_random_uuid(), repeat('a', 64),
         loan.disbursement_date, owner_id, 'CONFIRMED'
  FROM loans AS loan
  WHERE loan.tenant_id = perf_tenant AND loan.status <> 'PENDING_APPROVAL';

  RAISE NOTICE 'Sembrando cuotas...';
  INSERT INTO installments (
    tenant_id, loan_id, installment_number, due_date, principal_amount,
    interest_amount, total_amount, paid_amount, balance_after, status
  )
  -- La última cuota absorbe el resto de la división, igual que hace el motor
  -- de amortización de la aplicación. Repartir `principal / 12` a secas deja
  -- un descuadre de centavos —64.000 / 12 redondeado y multiplicado por doce
  -- da 63.999,96— y esa diferencia luego aparece en cualquier auditoría de
  -- integridad como si la aplicación estuviera calculando mal.
  SELECT loan.tenant_id, loan.id, cuota,
         loan.disbursement_date + (cuota * 30),
         CASE WHEN cuota < 12 THEN ROUND(loan.principal / 12, 2)
              ELSE loan.principal - ROUND(loan.principal / 12, 2) * 11 END,
         CASE WHEN cuota < 12 THEN ROUND(loan.total_interest / 12, 2)
              ELSE loan.total_interest - ROUND(loan.total_interest / 12, 2) * 11 END,
         CASE WHEN cuota < 12 THEN ROUND(loan.total_payable / 12, 2)
              ELSE loan.total_payable - ROUND(loan.total_payable / 12, 2) * 11 END,
         CASE WHEN loan.status <> 'PAID' THEN 0
              WHEN cuota < 12 THEN ROUND(loan.total_payable / 12, 2)
              ELSE loan.total_payable - ROUND(loan.total_payable / 12, 2) * 11 END,
         0,
         (CASE WHEN loan.status = 'PAID' THEN 'PAID' ELSE 'PENDING' END)::installment_status
  FROM loans AS loan
  CROSS JOIN generate_series(1, 12) AS cuota
  WHERE loan.tenant_id = perf_tenant;

  RAISE NOTICE 'Sembrando pagos...';
  INSERT INTO payments (
    tenant_id, loan_id, receipt_number, currency, amount, payment_date,
    method, payment_type, received_by, recorded_by, status, classification,
    operational_date, balance_before, balance_after,
    payment_channel, cash_link_status, synchronized_at, collection_branch_id
  )
  SELECT serie_pago.tenant_id, serie_pago.id,
         -- `receipt_number` es varchar(32): el número corto basta y es único
         -- dentro de la empresa de prueba.
         'PF' || lpad(serie_pago.n::text, 12, '0'),
         'DOP', serie_pago.total_payable / 12,
         CURRENT_TIMESTAMP - (serie_pago.pago * interval '30 days'),
         'CASH', 'INSTALLMENT', owner_id, owner_id, 'CONFIRMED',
         'INSTALLMENT_REGULAR',
         (CURRENT_DATE - (serie_pago.pago * 30)),
         serie_pago.total_payable,
         serie_pago.total_payable - (serie_pago.total_payable / 12),
         'IN_PERSON', 'DIRECT_OWNER', CURRENT_TIMESTAMP,
         serie_pago.servicing_branch_id
  FROM (
    SELECT loan.*, pago,
           row_number() OVER (ORDER BY loan.id, pago) AS n
    FROM loans AS loan
    CROSS JOIN generate_series(1, 7) AS pago
    WHERE loan.tenant_id = perf_tenant
      AND loan.status IN ('ACTIVE', 'PAID')
  ) AS serie_pago
  CROSS JOIN LATERAL (SELECT serie_pago.pago AS pago) AS p;

  RAISE NOTICE 'Sembrando distribuciones y recibos...';
  -- Cada pago confirmado deja su distribución por componente sobre la cuota
  -- del mismo número, y su recibo: son las tablas que leen el detalle del
  -- préstamo, la mora, la cartera vencida y los reportes.
  INSERT INTO payment_allocations (
    tenant_id, payment_id, installment_id, installment_number_snapshot,
    amount, principal_amount, interest_amount, late_fee_amount,
    charges_amount, other_amount
  )
  SELECT pago.tenant_id, pago.id, cuota.id, cuota.installment_number,
         pago.amount,
         ROUND(pago.amount * 0.85, 2),
         pago.amount - ROUND(pago.amount * 0.85, 2),
         0, 0, 0
  FROM payments AS pago
  JOIN installments AS cuota
    ON cuota.tenant_id = pago.tenant_id
   AND cuota.loan_id = pago.loan_id
   AND cuota.installment_number = (
     SELECT COUNT(*) FROM payments previo
      WHERE previo.tenant_id = pago.tenant_id
        AND previo.loan_id = pago.loan_id
        AND previo.operational_date <= pago.operational_date
   )
  WHERE pago.tenant_id = perf_tenant;

  INSERT INTO payment_receipts (tenant_id, payment_id, receipt_number, snapshot)
  SELECT pago.tenant_id, pago.id, pago.receipt_number,
         jsonb_build_object(
           'receiptNumber', pago.receipt_number,
           'amount', pago.amount,
           'allocation', jsonb_build_object(
             'capital', ROUND(pago.amount * 0.85, 2),
             'interest', pago.amount - ROUND(pago.amount * 0.85, 2),
             'lateFee', 0, 'charges', 0, 'other', 0
           )
         )
  FROM payments AS pago
  WHERE pago.tenant_id = perf_tenant;

  RAISE NOTICE 'Sembrando auditoría...';
  -- Tres eventos por pago, con acciones reales del producto (la prueba de
  -- auditoría exige que toda acción tenga nombre en español). La auditoría
  -- es la tabla que más crece y la que primero enseña un índice que falta.
  INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, metadata, created_at, branch_id)
  SELECT pago.tenant_id, owner_id,
         (ARRAY['PAYMENT_RECEIVED', 'PAYMENT_RECEIVED', 'PAYMENT_VOIDED'])[evento],
         'payment', pago.id,
         jsonb_build_object('amount', pago.amount, 'loanId', pago.loan_id),
         pago.payment_date + (evento * interval '1 minute'),
         pago.collection_branch_id
  FROM payments AS pago
  CROSS JOIN generate_series(1, 3) AS evento
  WHERE pago.tenant_id = perf_tenant;

  RAISE NOTICE 'Empresa de rendimiento: %', perf_tenant;
  RAISE NOTICE 'Carga completada en %', clock_timestamp() - started;
END
$$;

COMMIT;

-- Sin estadísticas frescas el planificador elige mal y la medición miente.
ANALYZE clients;
ANALYZE loans;
ANALYZE installments;
ANALYZE payments;
ANALYZE payment_allocations;
ANALYZE payment_receipts;
ANALYZE audit_logs;

\echo ''
\echo '=== Volumen cargado ==='
-- La seguridad por fila esconde la empresa recién creada hasta fijarla.
SELECT set_config('app.tenant_id', perf.id::text, false)
FROM organizations AS perf WHERE perf.slug LIKE 'perf-%'
ORDER BY perf.created_at DESC LIMIT 1;
SELECT
  (SELECT COUNT(*)::int FROM clients WHERE tenant_id = perf.id) AS clientes,
  (SELECT COUNT(*)::int FROM loans WHERE tenant_id = perf.id) AS prestamos,
  (SELECT COUNT(*)::int FROM installments WHERE tenant_id = perf.id) AS cuotas,
  (SELECT COUNT(*)::int FROM payments WHERE tenant_id = perf.id) AS pagos,
  (SELECT COUNT(*)::int FROM payment_allocations WHERE tenant_id = perf.id) AS distribuciones,
  (SELECT COUNT(*)::int FROM audit_logs WHERE tenant_id = perf.id) AS auditoria,
  (SELECT COUNT(*)::int FROM branches WHERE tenant_id = perf.id) AS sucursales,
  perf.id AS tenant
FROM organizations AS perf
WHERE perf.slug LIKE 'perf-%'
ORDER BY perf.created_at DESC
LIMIT 1;
