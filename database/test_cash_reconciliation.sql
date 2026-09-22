\set ON_ERROR_STOP on
\pset pager off

BEGIN;

CREATE TEMP TABLE _cash_test_tenant ON COMMIT DROP AS
SELECT id AS tenant_id
FROM organizations
ORDER BY created_at
LIMIT 1;

SELECT set_config(
  'app.tenant_id',
  (SELECT tenant_id::text FROM _cash_test_tenant),
  false
);
SELECT set_config('app.branch_scope_enabled', 'true', false);
SELECT set_config('app.branch_all', 'true', false);
SELECT set_config('app.branch_ids', '', false);

CREATE TEMP TABLE _cash_test_context ON COMMIT DROP AS
SELECT
  organization.id AS tenant_id,
  membership.user_id,
  branch.id AS branch_id,
  register.id AS register_id,
  register.currency,
  (CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date
    AS operational_date,
  gen_random_uuid() AS idempotency_key
FROM organizations AS organization
JOIN memberships AS membership
  ON membership.tenant_id = organization.id
 AND membership.is_active = true
JOIN roles AS role
  ON role.tenant_id = membership.tenant_id
 AND role.id = membership.role_id
 AND role.is_owner = true
JOIN branches AS branch
  ON branch.tenant_id = organization.id
 AND branch.status = 'ACTIVE'
 AND branch.archived_at IS NULL
JOIN cash_registers AS register
  ON register.tenant_id = branch.tenant_id
 AND register.branch_id = branch.id
 AND register.status = 'ACTIVE'
 AND register.archived_at IS NULL
WHERE NOT EXISTS (
  SELECT 1
  FROM cash_sessions AS active_session
  WHERE active_session.tenant_id = organization.id
    AND (
      active_session.cash_register_id = register.id
      OR (
        active_session.responsible_user_id = membership.user_id
        AND active_session.currency = register.currency
      )
    )
    AND active_session.status IN ('OPEN', 'REOPENED')
)
  AND organization.id = (SELECT tenant_id FROM _cash_test_tenant)
ORDER BY branch.is_main DESC, register.is_default DESC
LIMIT 1;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM _cash_test_context) THEN
    RAISE EXCEPTION
      'No existe una caja/propietario libre para la prueba transaccional';
  END IF;
END
$$;

CREATE TEMP TABLE _cash_test_session (
  id uuid NOT NULL
) ON COMMIT DROP;

WITH inserted AS (
  INSERT INTO cash_sessions (
    tenant_id,
    branch_id,
    cash_register_id,
    opened_by,
    responsible_user_id,
    currency,
    operational_date,
    opening_amount,
    status,
    idempotency_key
  )
  SELECT
    tenant_id,
    branch_id,
    register_id,
    user_id,
    user_id,
    currency,
    operational_date,
    125.25,
    'OPEN',
    idempotency_key
  FROM _cash_test_context
  RETURNING id
)
INSERT INTO _cash_test_session (id)
SELECT id FROM inserted;

DO $$
DECLARE
  context_row record;
BEGIN
  SELECT * INTO STRICT context_row FROM _cash_test_context;
  BEGIN
    INSERT INTO cash_sessions (
      tenant_id,
      branch_id,
      cash_register_id,
      opened_by,
      responsible_user_id,
      currency,
      operational_date,
      opening_amount,
      status,
      idempotency_key
    ) VALUES (
      context_row.tenant_id,
      context_row.branch_id,
      context_row.register_id,
      context_row.user_id,
      context_row.user_id,
      context_row.currency,
      context_row.operational_date,
      0,
      'OPEN',
      gen_random_uuid()
    );
    RAISE EXCEPTION 'La base permitió una segunda jornada incompatible';
  EXCEPTION
    WHEN unique_violation THEN NULL;
  END;
END
$$;

INSERT INTO cash_movements (
  tenant_id,
  branch_id,
  cash_session_id,
  movement_type,
  direction,
  category,
  amount,
  currency,
  operational_date,
  reason,
  created_by,
  idempotency_key
)
SELECT
  context.tenant_id,
  context.branch_id,
  session.id,
  'ADDITIONAL_FUND',
  'INFLOW',
  'Prueba controlada',
  50.75,
  context.currency,
  context.operational_date,
  'Prueba transaccional de caja',
  context.user_id,
  gen_random_uuid()
FROM _cash_test_context AS context
CROSS JOIN _cash_test_session AS session;

CREATE TEMP TABLE _cash_test_evidence (
  id uuid NOT NULL
) ON COMMIT DROP;

WITH stored AS (
  INSERT INTO stored_files (
    tenant_id,
    storage_key,
    original_name,
    mime_type,
    extension,
    byte_size,
    sha256,
    malware_scan_status,
    created_by
  )
  SELECT
    tenant_id,
    'cash-test/' || gen_random_uuid()::text,
    'evidencia-prueba.pdf',
    'application/pdf',
    '.pdf',
    32,
    encode(digest(gen_random_uuid()::text, 'sha256'), 'hex'),
    'CLEAN',
    user_id
  FROM _cash_test_context
  RETURNING tenant_id, id
), evidence AS (
  INSERT INTO cash_evidence_documents (
    tenant_id,
    branch_id,
    cash_session_id,
    file_id,
    purpose,
    status,
    attached_at,
    created_by
  )
  SELECT
    context.tenant_id,
    context.branch_id,
    session.id,
    stored.id,
    'MOVEMENT',
    'ATTACHED',
    CURRENT_TIMESTAMP,
    context.user_id
  FROM _cash_test_context AS context
  CROSS JOIN _cash_test_session AS session
  JOIN stored ON stored.tenant_id = context.tenant_id
  RETURNING id
)
INSERT INTO _cash_test_evidence (id)
SELECT id FROM evidence;

DO $$
DECLARE
  context_row record;
  session_id uuid;
BEGIN
  SELECT * INTO STRICT context_row FROM _cash_test_context;
  SELECT id INTO STRICT session_id FROM _cash_test_session;
  BEGIN
    INSERT INTO cash_movements (
      tenant_id,
      branch_id,
      cash_session_id,
      movement_type,
      direction,
      category,
      amount,
      currency,
      operational_date,
      reason,
      created_by,
      idempotency_key
    ) VALUES (
      context_row.tenant_id,
      context_row.branch_id,
      session_id,
      'FORMAL_ADJUSTMENT',
      'INFLOW',
      'Importe inválido',
      -1,
      context_row.currency,
      context_row.operational_date,
      'Debe fallar por importe negativo',
      context_row.user_id,
      gen_random_uuid()
    );
    RAISE EXCEPTION 'La base permitió un movimiento negativo';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;
END
$$;

CREATE TEMP TABLE _cash_other_tenant ON COMMIT DROP AS
SELECT id AS tenant_id
FROM organizations
WHERE id <> (SELECT tenant_id FROM _cash_test_context)
ORDER BY id
LIMIT 1;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM _cash_other_tenant) THEN
    RAISE EXCEPTION 'La prueba RLS necesita al menos dos tenants';
  END IF;
END
$$;

SELECT set_config(
  'app.tenant_id',
  (SELECT tenant_id::text FROM _cash_other_tenant),
  false
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM cash_sessions
    WHERE id = (SELECT id FROM _cash_test_session)
  ) THEN
    RAISE EXCEPTION 'RLS expuso una jornada de otro tenant';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM cash_evidence_documents
    WHERE id = (SELECT id FROM _cash_test_evidence)
  ) THEN
    RAISE EXCEPTION 'RLS expuso una evidencia de caja de otro tenant';
  END IF;
END
$$;

\echo 'Caja: apertura, duplicidad, importes, evidencia e aislamiento correctos.'
ROLLBACK;
