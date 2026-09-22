\set ON_ERROR_STOP on
\pset pager off

\echo 'AlgoCredito 038 - prueba transaccional de metas mensuales'

BEGIN;

DO $$
DECLARE
  tenant_a uuid := gen_random_uuid();
  tenant_b uuid := gen_random_uuid();
  owner_a uuid := gen_random_uuid();
  collector_a uuid := gen_random_uuid();
  owner_b uuid := gen_random_uuid();
  owner_role_a uuid := gen_random_uuid();
  collector_role_a uuid := gen_random_uuid();
  owner_role_b uuid := gen_random_uuid();
  policy_a uuid := gen_random_uuid();
  customer_a uuid := gen_random_uuid();
  loan_a uuid := gen_random_uuid();
  retroactive_loan uuid := gen_random_uuid();
  goal_a uuid := gen_random_uuid();
  goal_b uuid := gen_random_uuid();
  confirmed_payment uuid := gen_random_uuid();
  retroactive_payment uuid := gen_random_uuid();
  voided_payment uuid := gen_random_uuid();
  suffix text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  total_collected numeric;
  principal_collected numeric;
  owner_amount numeric;
  collector_amount numeric;
  reversed_amount numeric;
  visible_ids uuid[];
  duplicate_blocked boolean := false;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 38) THEN
    RAISE EXCEPTION 'Aplica primero las migraciones hasta la 038.';
  END IF;

  INSERT INTO organizations (id, name, slug, currency, timezone)
  VALUES
    (tenant_a, 'Prueba metas A', 'goals-a-' || suffix, 'DOP',
     'America/Santo_Domingo'),
    (tenant_b, 'Prueba metas B', 'goals-b-' || suffix, 'USD', 'UTC');

  INSERT INTO users (id, name, username, email, password_hash)
  VALUES
    (owner_a, 'Owner A', 'goala' || suffix,
     'goala' || suffix || '@example.test', 'integration-test'),
    (collector_a, 'Cobrador A', 'goalc' || suffix,
     'goalc' || suffix || '@example.test', 'integration-test'),
    (owner_b, 'Owner B', 'goalb' || suffix,
     'goalb' || suffix || '@example.test', 'integration-test');

  PERFORM set_config('app.tenant_id', tenant_a::text, true);
  INSERT INTO roles
    (id, tenant_id, code, name, permissions, is_system, is_owner)
  VALUES
    (owner_role_a, tenant_a, 'OWNER', 'Propietario',
     ARRAY['*']::text[], true, true),
    (collector_role_a, tenant_a, 'COLLECTOR', 'Cobrador',
     ARRAY['collection-goals.view', 'portfolio.assigned']::text[],
     true, false);
  INSERT INTO memberships (tenant_id, user_id, role, role_id)
  VALUES
    (tenant_a, owner_a, 'OWNER', owner_role_a),
    (tenant_a, collector_a, 'COLLECTOR', collector_role_a);
  INSERT INTO tenant_policy_versions (
    id, tenant_id, version, config, config_hash, change_reason, created_by
  ) VALUES (
    policy_a, tenant_a, 1, '{}'::jsonb, repeat('a', 64),
    'Política de prueba para metas', owner_a
  );
  UPDATE organizations
  SET current_policy_version_id = policy_a
  WHERE id = tenant_a;
  INSERT INTO clients (
    id, tenant_id, first_name, last_name, phone, status, approval_status,
    created_by, reviewed_by, reviewed_at, policy_version_id, policy_snapshot
  ) VALUES (
    customer_a, tenant_a, 'Cliente', 'Meta', '8095553000', 'ACTIVE',
    'APPROVED', owner_a, owner_a, CURRENT_TIMESTAMP, policy_a, '{}'::jsonb
  );
  INSERT INTO loans (
    id, tenant_id, client_id, loan_number, currency, principal,
    annual_interest_rate, installment_count, frequency,
    planned_first_payment_date, total_interest, total_payable, status,
    created_by, assigned_to, product_snapshot, policy_version_id,
    policy_snapshot
  ) VALUES
    (
      loan_a, tenant_a, customer_a, 'PRE-GOAL-' || suffix, 'DOP', 1000,
      12, 2, 'MONTHLY', '2026-07-15', 100, 1100, 'ACTIVE',
      owner_a, collector_a, '{}'::jsonb, policy_a, '{}'::jsonb
    ),
    (
      retroactive_loan, tenant_a, customer_a, 'PRE-RETRO-' || suffix,
      'DOP', 800, 12, 2, 'MONTHLY', '2026-07-10', 80, 880, 'PAID',
      owner_a, collector_a, '{}'::jsonb, policy_a, '{}'::jsonb
    );
  INSERT INTO collection_goals (
    id, tenant_id, name, period_month, currency, metric_type, target_value,
    scope_type, scope_snapshot, starts_on, ends_on, status, created_by,
    updated_by, activated_at, created_at
  ) VALUES (
    goal_a, tenant_a, 'Cobro julio', '2026-07-01', 'DOP',
    'TOTAL_COLLECTED', 500, 'ORGANIZATION',
    '{"baselineLoanCount":1}'::jsonb, '2026-07-01', '2026-07-31',
    'ACTIVE', owner_a, owner_a, '2026-07-30T14:00:00Z',
    '2026-07-30T14:00:00Z'
  );
  INSERT INTO collection_goal_portfolio_snapshots (
    tenant_id, goal_id, snapshot_date, loan_id, client_id, currency,
    responsible_user_id, baseline_bucket_code, baseline_days_overdue,
    baseline_principal_balance, baseline_overdue_amount,
    baseline_total_outstanding
  ) VALUES (
    tenant_a, goal_a, '2026-07-01', loan_a, customer_a, 'DOP',
    owner_a, 'DAYS_1_30', 5, 1000, 200, 1100
  );

  BEGIN
    INSERT INTO collection_goal_portfolio_snapshots (
      tenant_id, goal_id, snapshot_date, loan_id, client_id, currency,
      responsible_user_id, baseline_bucket_code, baseline_days_overdue,
      baseline_principal_balance, baseline_overdue_amount,
      baseline_total_outstanding
    ) VALUES (
      tenant_a, goal_a, '2026-07-01', loan_a, customer_a, 'DOP',
      owner_a, 'DAYS_1_30', 5, 1000, 200, 1100
    );
  EXCEPTION WHEN unique_violation THEN
    duplicate_blocked := true;
  END;
  IF NOT duplicate_blocked THEN
    RAISE EXCEPTION 'El snapshot permitió duplicar un préstamo en la meta.';
  END IF;

  INSERT INTO payments (
    id, tenant_id, loan_id, receipt_number, amount, payment_date, method,
    received_by, currency, status, operational_date, balance_before,
    balance_after, created_at, recorded_by, collected_by,
    responsible_user_id, collector_is_recorder, attribution_source,
    attribution_reason
  ) VALUES
    (confirmed_payment, tenant_a, loan_a, 'REC-A-' || suffix, 100,
     '2026-07-10T14:00:00Z', 'CASH', owner_a, 'DOP', 'CONFIRMED',
     '2026-07-10', 1100, 1000, '2026-07-10T14:00:00Z',
     owner_a, owner_a, owner_a, true, 'RECORDER_CONFIRMED',
     'El propietario registró y recibió el pago'),
    (retroactive_payment, tenant_a, retroactive_loan,
     'REC-RETRO-' || suffix, 80, '2026-07-05T14:00:00Z', 'TRANSFER',
     owner_a, 'DOP', 'CONFIRMED', '2026-07-05', 880, 800,
     '2026-07-05T14:00:00Z', owner_a, collector_a, collector_a, false,
     'EXPLICIT_COLLECTOR',
     'El propietario registró el pago recibido por el cobrador'),
    (voided_payment, tenant_a, loan_a, 'REC-V-' || suffix, 50,
     '2026-07-11T14:00:00Z', 'CASH', owner_a, 'DOP', 'CONFIRMED',
     '2026-07-11', 1000, 950, '2026-07-11T14:00:00Z',
     owner_a, owner_a, owner_a, true, 'RECORDER_CONFIRMED',
     'El propietario registró y recibió el pago');
  UPDATE payments
  SET status = 'VOIDED', voided_at = '2026-08-02T14:00:00Z',
      voided_by = owner_a, void_reason = 'Reverso posterior al cierre'
  WHERE tenant_id = tenant_a AND id = voided_payment;
  INSERT INTO payment_allocations (
    tenant_id, payment_id, amount, principal_amount, interest_amount,
    late_fee_amount, charges_amount, other_amount
  ) VALUES
    (tenant_a, confirmed_payment, 100, 70, 20, 10, 0, 0),
    (tenant_a, retroactive_payment, 80, 60, 15, 0, 5, 0),
    (tenant_a, voided_payment, 50, 40, 5, 5, 0, 0);

  SELECT COALESCE(SUM(payment.amount), 0),
         COALESCE(SUM(allocation.principal_amount), 0),
         COALESCE(SUM(payment.amount)
           FILTER (WHERE payment.collected_by = owner_a), 0),
         COALESCE(SUM(payment.amount)
           FILTER (WHERE payment.collected_by = collector_a), 0)
  INTO total_collected, principal_collected, owner_amount, collector_amount
  FROM collection_goals goal
  JOIN payments payment
    ON payment.tenant_id = goal.tenant_id
   AND payment.currency = goal.currency
  JOIN payment_allocations allocation
    ON allocation.tenant_id = payment.tenant_id
   AND allocation.payment_id = payment.id
  WHERE goal.tenant_id = tenant_a AND goal.id = goal_a
    AND payment.status = 'CONFIRMED'
    AND payment.operational_date BETWEEN goal.starts_on AND goal.ends_on;

  IF total_collected <> 180 OR principal_collected <> 130 THEN
    RAISE EXCEPTION
      'Conteo financiero incorrecto: total %, capital %.',
      total_collected, principal_collected;
  END IF;
  IF owner_amount <> 100 OR collector_amount <> 80 THEN
    RAISE EXCEPTION
      'Atribución incorrecta: propietario %, cobrador %.',
      owner_amount, collector_amount;
  END IF;

  SELECT COALESCE(SUM(payment.amount), 0)
  INTO reversed_amount
  FROM collection_goals goal
  JOIN payments payment
    ON payment.tenant_id = goal.tenant_id
   AND payment.currency = goal.currency
  WHERE goal.tenant_id = tenant_a AND goal.id = goal_a
    AND payment.status = 'VOIDED'
    AND payment.operational_date BETWEEN '2026-07-01' AND '2026-07-31'
    AND payment.created_at <= '2026-08-01T00:00:00Z'
    AND payment.voided_at > '2026-08-01T00:00:00Z';
  IF reversed_amount <> 50 THEN
    RAISE EXCEPTION 'No se detectó el reverso posterior al cierre.';
  END IF;

  PERFORM set_config('app.tenant_id', tenant_b::text, true);
  INSERT INTO roles
    (id, tenant_id, code, name, permissions, is_system, is_owner)
  VALUES (
    owner_role_b, tenant_b, 'OWNER', 'Propietario',
    ARRAY['*']::text[], true, true
  );
  INSERT INTO memberships (tenant_id, user_id, role, role_id)
  VALUES (tenant_b, owner_b, 'OWNER', owner_role_b);
  INSERT INTO collection_goals (
    id, tenant_id, name, period_month, currency, metric_type, target_value,
    scope_type, scope_snapshot, starts_on, ends_on, status, created_by,
    updated_by
  ) VALUES (
    goal_b, tenant_b, 'Meta B', '2026-07-01', 'USD', 'PAYMENT_COUNT', 10,
    'ORGANIZATION', '{}'::jsonb, '2026-07-01', '2026-07-31', 'DRAFT',
    owner_b, owner_b
  );
  SELECT array_agg(id ORDER BY id) INTO visible_ids FROM collection_goals;
  IF visible_ids IS DISTINCT FROM ARRAY[goal_b]::uuid[] THEN
    RAISE EXCEPTION 'RLS expuso metas de otra empresa al tenant B.';
  END IF;

  PERFORM set_config('app.tenant_id', tenant_a::text, true);
  SELECT array_agg(id ORDER BY id) INTO visible_ids FROM collection_goals;
  IF visible_ids IS DISTINCT FROM ARRAY[goal_a]::uuid[] THEN
    RAISE EXCEPTION 'RLS expuso metas de otra empresa al tenant A.';
  END IF;
END $$;

ROLLBACK;

\echo 'Prueba 038 completada: retroactividad, atribución, reversos, snapshot y RLS.'
