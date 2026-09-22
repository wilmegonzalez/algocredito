-- PrestaFlow 057: límites operativos configurables de Caja como políticas
-- empresariales versionadas (tenant, sucursal, bóveda, oficial, cajero,
-- moneda y tipo de operación), con límite por operación individual, total
-- diario y efectivo máximo bajo custodia. Excederlos nunca aprueba solo:
-- exige una solicitud de excepción autorizada por otro usuario, con motivo,
-- reautenticación y auditoría. La resolución del límite y el consumo de la
-- excepción ocurren en PostgreSQL, dentro de la misma transacción financiera.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Políticas de límite. Cada cambio inserta una versión nueva (historial
-- completo, igual que cash_custody_policy_versions); nunca se edita el monto
-- de una versión vigente.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_limit_policies (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  scope_type varchar(20) NOT NULL,
  branch_id uuid,
  vault_id uuid,
  subject_user_id uuid,
  currency char(3) NOT NULL,
  operation_type varchar(40) NOT NULL,
  max_single_amount numeric(18,2),
  max_daily_total numeric(18,2),
  max_custody_cash numeric(18,2),
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  version integer NOT NULL DEFAULT 1,
  previous_version_id uuid,
  effective_from date NOT NULL,
  effective_until date,
  change_reason varchar(1000) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  disabled_by uuid,
  disabled_at timestamptz,
  disabled_reason varchar(1000),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_limit_policies_branch_fk_057
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_policies_vault_fk_057
    FOREIGN KEY (tenant_id, vault_id)
    REFERENCES cash_branch_vaults(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_policies_subject_membership_fk_057
    FOREIGN KEY (tenant_id, subject_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_policies_created_by_membership_fk_057
    FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_policies_disabled_by_membership_fk_057
    FOREIGN KEY (tenant_id, disabled_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_policies_previous_fk_057
    FOREIGN KEY (tenant_id, previous_version_id)
    REFERENCES cash_limit_policies(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_policies_scope_valid_057 CHECK (
    scope_type IN ('TENANT', 'BRANCH', 'VAULT', 'OFFICER', 'CASHIER')
  ),
  -- Cada alcance define exactamente qué columnas lo identifican: así el
  -- resolvedor nunca depende de filas ambiguas.
  CONSTRAINT cash_limit_policies_scope_shape_057 CHECK (
    (scope_type = 'TENANT'
      AND branch_id IS NULL AND vault_id IS NULL AND subject_user_id IS NULL)
    OR (scope_type = 'BRANCH'
      AND branch_id IS NOT NULL AND vault_id IS NULL AND subject_user_id IS NULL)
    OR (scope_type = 'VAULT'
      AND branch_id IS NOT NULL AND vault_id IS NOT NULL AND subject_user_id IS NULL)
    OR (scope_type IN ('OFFICER', 'CASHIER')
      AND subject_user_id IS NOT NULL AND vault_id IS NULL)
  ),
  CONSTRAINT cash_limit_policies_operation_valid_057 CHECK (
    operation_type IN (
      'ANY', 'PAYMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'FUND_DELIVERY',
      'FUND_RETURN', 'VAULT_FUND', 'VAULT_WITHDRAWAL', 'CUSTODY_OPEN'
    )
  ),
  CONSTRAINT cash_limit_policies_status_valid_057 CHECK (
    status IN ('ACTIVE', 'INACTIVE')
  ),
  CONSTRAINT cash_limit_policies_currency_valid_057 CHECK (
    currency ~ '^[A-Z]{3}$'
  ),
  CONSTRAINT cash_limit_policies_amounts_valid_057 CHECK (
    (max_single_amount IS NULL OR max_single_amount >= 0)
    AND (max_daily_total IS NULL OR max_daily_total >= 0)
    AND (max_custody_cash IS NULL OR max_custody_cash >= 0)
  ),
  -- Una política sin ningún tope no restringe nada: se rechaza para que no
  -- exista la ilusión de un límite configurado.
  CONSTRAINT cash_limit_policies_at_least_one_057 CHECK (
    max_single_amount IS NOT NULL
    OR max_daily_total IS NOT NULL
    OR max_custody_cash IS NOT NULL
  ),
  -- El efectivo máximo bajo custodia solo tiene sentido donde hay bóveda u
  -- oficial responsable de ella.
  CONSTRAINT cash_limit_policies_custody_scope_057 CHECK (
    max_custody_cash IS NULL
    OR scope_type IN ('TENANT', 'BRANCH', 'VAULT', 'OFFICER')
  ),
  CONSTRAINT cash_limit_policies_validity_valid_057 CHECK (
    effective_until IS NULL OR effective_until >= effective_from
  ),
  CONSTRAINT cash_limit_policies_reason_valid_057 CHECK (
    length(btrim(change_reason)) >= 5
  ),
  CONSTRAINT cash_limit_policies_disabled_shape_057 CHECK (
    (status = 'ACTIVE' AND disabled_by IS NULL AND disabled_at IS NULL)
    OR (status = 'INACTIVE' AND disabled_by IS NOT NULL
        AND disabled_at IS NOT NULL
        AND length(btrim(coalesce(disabled_reason, ''))) >= 5)
  )
);

-- Una sola política activa por alcance exacto + moneda + tipo de operación.
-- El historial queda en las versiones INACTIVE, que nunca se borran.
CREATE UNIQUE INDEX IF NOT EXISTS cash_limit_policies_one_active_tenant_057
  ON cash_limit_policies (tenant_id, currency, operation_type)
  WHERE status = 'ACTIVE' AND scope_type = 'TENANT';
CREATE UNIQUE INDEX IF NOT EXISTS cash_limit_policies_one_active_branch_057
  ON cash_limit_policies (tenant_id, branch_id, currency, operation_type)
  WHERE status = 'ACTIVE' AND scope_type = 'BRANCH';
CREATE UNIQUE INDEX IF NOT EXISTS cash_limit_policies_one_active_vault_057
  ON cash_limit_policies (tenant_id, vault_id, currency, operation_type)
  WHERE status = 'ACTIVE' AND scope_type = 'VAULT';
CREATE UNIQUE INDEX IF NOT EXISTS cash_limit_policies_one_active_subject_057
  ON cash_limit_policies (
    tenant_id, scope_type, subject_user_id, currency, operation_type
  )
  WHERE status = 'ACTIVE' AND scope_type IN ('OFFICER', 'CASHIER');

CREATE INDEX IF NOT EXISTS cash_limit_policies_lookup_057
  ON cash_limit_policies (
    tenant_id, currency, operation_type, status, effective_from
  );

-- ---------------------------------------------------------------------------
-- 2. Solicitudes de excepción. Exceder un límite nunca aprueba solo: crea una
-- solicitud que debe autorizar otro usuario, con motivo y reautenticación.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_limit_exception_requests (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  vault_id uuid,
  policy_id uuid NOT NULL,
  currency char(3) NOT NULL,
  operation_type varchar(40) NOT NULL,
  limit_kind varchar(20) NOT NULL,
  limit_amount numeric(18,2) NOT NULL,
  requested_amount numeric(18,2) NOT NULL,
  difference_amount numeric(18,2) NOT NULL,
  subject_user_id uuid NOT NULL,
  operational_date date NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING',
  request_reason varchar(1000) NOT NULL,
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by uuid,
  decided_at timestamptz,
  decision_reason varchar(1000),
  reauthenticated_at timestamptz,
  consumed_at timestamptz,
  consumed_operation_type varchar(40),
  consumed_operation_id uuid,
  cancelled_by uuid,
  cancelled_at timestamptz,
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_limit_exception_idempotency_unique_057
    UNIQUE (tenant_id, requested_by, idempotency_key),
  CONSTRAINT cash_limit_exception_branch_fk_057
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_exception_vault_fk_057
    FOREIGN KEY (tenant_id, vault_id)
    REFERENCES cash_branch_vaults(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_exception_policy_fk_057
    FOREIGN KEY (tenant_id, policy_id)
    REFERENCES cash_limit_policies(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_exception_subject_membership_fk_057
    FOREIGN KEY (tenant_id, subject_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_exception_requested_by_membership_fk_057
    FOREIGN KEY (tenant_id, requested_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_exception_decided_by_membership_fk_057
    FOREIGN KEY (tenant_id, decided_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_exception_cancelled_by_membership_fk_057
    FOREIGN KEY (tenant_id, cancelled_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_limit_exception_status_valid_057 CHECK (
    status IN ('PENDING', 'APPROVED', 'REJECTED', 'CONSUMED', 'CANCELLED')
  ),
  CONSTRAINT cash_limit_exception_kind_valid_057 CHECK (
    limit_kind IN ('SINGLE', 'DAILY', 'CUSTODY_CASH')
  ),
  CONSTRAINT cash_limit_exception_operation_valid_057 CHECK (
    operation_type IN (
      'PAYMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'FUND_DELIVERY',
      'FUND_RETURN', 'VAULT_FUND', 'VAULT_WITHDRAWAL', 'CUSTODY_OPEN'
    )
  ),
  CONSTRAINT cash_limit_exception_currency_valid_057 CHECK (
    currency ~ '^[A-Z]{3}$'
  ),
  -- Límite configurado, monto solicitado y diferencia quedan explícitos y
  -- son aritméticamente consistentes: la diferencia nunca se recalcula en
  -- Angular ni se guarda con otro valor.
  CONSTRAINT cash_limit_exception_amounts_valid_057 CHECK (
    limit_amount >= 0
    AND requested_amount > limit_amount
    AND difference_amount = requested_amount - limit_amount
  ),
  CONSTRAINT cash_limit_exception_reason_valid_057 CHECK (
    length(btrim(request_reason)) >= 5
  ),
  -- Prohibición absoluta de autoaprobación: ni quien la solicita ni quien
  -- ejecutará la operación pueden decidirla.
  CONSTRAINT cash_limit_exception_no_self_approval_057 CHECK (
    decided_by IS NULL
    OR (decided_by <> requested_by AND decided_by <> subject_user_id)
  ),
  -- Decidir exige autor, momento, motivo y reautenticación confirmada.
  CONSTRAINT cash_limit_exception_decision_shape_057 CHECK (
    (status IN ('PENDING', 'CANCELLED')
      AND decided_by IS NULL AND decided_at IS NULL
      AND reauthenticated_at IS NULL)
    OR (status IN ('APPROVED', 'REJECTED', 'CONSUMED')
      AND decided_by IS NOT NULL AND decided_at IS NOT NULL
      AND reauthenticated_at IS NOT NULL
      AND length(btrim(coalesce(decision_reason, ''))) >= 5)
  ),
  CONSTRAINT cash_limit_exception_consumption_shape_057 CHECK (
    (status <> 'CONSUMED'
      AND consumed_at IS NULL AND consumed_operation_id IS NULL
      AND consumed_operation_type IS NULL)
    OR (status = 'CONSUMED'
      AND consumed_at IS NOT NULL AND consumed_operation_id IS NOT NULL
      AND consumed_operation_type IS NOT NULL)
  ),
  CONSTRAINT cash_limit_exception_cancellation_shape_057 CHECK (
    (status <> 'CANCELLED' AND cancelled_by IS NULL AND cancelled_at IS NULL)
    OR (status = 'CANCELLED'
      AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL)
  )
);

-- Una excepción autorizada se consume exactamente una vez: la operación que
-- la usó queda registrada y no puede repetirse con la misma autorización.
CREATE UNIQUE INDEX IF NOT EXISTS cash_limit_exception_one_consumption_057
  ON cash_limit_exception_requests (
    tenant_id, consumed_operation_type, consumed_operation_id
  )
  WHERE consumed_operation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS cash_limit_exception_pending_057
  ON cash_limit_exception_requests (
    tenant_id, branch_id, status, operational_date
  );
CREATE INDEX IF NOT EXISTS cash_limit_exception_subject_057
  ON cash_limit_exception_requests (
    tenant_id, subject_user_id, status, operational_date
  );

DROP TRIGGER IF EXISTS cash_limit_exception_requests_updated_at
  ON cash_limit_exception_requests;
CREATE TRIGGER cash_limit_exception_requests_updated_at
BEFORE UPDATE ON cash_limit_exception_requests
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Guardas de transición: los hechos económicos de una solicitud nunca se
-- reescriben, y una decisión tomada no se vuelve a tomar.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_limit_exception_guard_057() RETURNS trigger AS $$
BEGIN
  IF NEW.policy_id <> OLD.policy_id
     OR NEW.limit_amount <> OLD.limit_amount
     OR NEW.requested_amount <> OLD.requested_amount
     OR NEW.difference_amount <> OLD.difference_amount
     OR NEW.limit_kind <> OLD.limit_kind
     OR NEW.operation_type <> OLD.operation_type
     OR NEW.currency <> OLD.currency
     OR NEW.subject_user_id <> OLD.subject_user_id
     OR NEW.requested_by <> OLD.requested_by
     OR NEW.operational_date <> OLD.operational_date THEN
    RAISE EXCEPTION 'CASH_LIMIT_EXCEPTION_IMMUTABLE'
      USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status <> NEW.status THEN
    IF OLD.status = 'PENDING'
       AND NEW.status NOT IN ('APPROVED', 'REJECTED', 'CANCELLED') THEN
      RAISE EXCEPTION 'CASH_LIMIT_EXCEPTION_INVALID_TRANSITION'
        USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status = 'APPROVED' AND NEW.status <> 'CONSUMED' THEN
      RAISE EXCEPTION 'CASH_LIMIT_EXCEPTION_INVALID_TRANSITION'
        USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status IN ('REJECTED', 'CONSUMED', 'CANCELLED') THEN
      RAISE EXCEPTION 'CASH_LIMIT_EXCEPTION_ALREADY_CLOSED'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_limit_exception_guard_057
  ON cash_limit_exception_requests;
CREATE TRIGGER cash_limit_exception_guard_057
BEFORE UPDATE ON cash_limit_exception_requests
FOR EACH ROW EXECUTE FUNCTION cash_limit_exception_guard_057();

-- ---------------------------------------------------------------------------
-- 4. Resolución del límite efectivo, en PostgreSQL y dentro de la misma
-- transacción financiera que la operación.
--
-- Todos los alcances que apliquen se acumulan y gana el MÁS RESTRICTIVO (el
-- menor), no el más específico: así un tope de empresa nunca puede quedar
-- anulado por una política de sucursal o de cajero más permisiva. Devuelve
-- también la política responsable, para que la solicitud de excepción cite
-- exactamente el límite configurado que se excedió.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_effective_limit_057(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_vault_id uuid,
  p_subject_user_id uuid,
  p_currency char(3),
  p_operation_type varchar(40),
  p_limit_kind varchar(20),
  p_operational_date date
) RETURNS TABLE (policy_id uuid, limit_amount numeric) AS $$
  SELECT policy.id, amount.value
  FROM cash_limit_policies AS policy
  CROSS JOIN LATERAL (
    SELECT CASE p_limit_kind
      WHEN 'SINGLE' THEN policy.max_single_amount
      WHEN 'DAILY' THEN policy.max_daily_total
      WHEN 'CUSTODY_CASH' THEN policy.max_custody_cash
    END AS value
  ) AS amount
  WHERE policy.tenant_id = p_tenant_id
    AND policy.status = 'ACTIVE'
    AND policy.currency = p_currency
    AND policy.operation_type IN ('ANY', p_operation_type)
    AND policy.effective_from <= p_operational_date
    AND (policy.effective_until IS NULL
         OR policy.effective_until >= p_operational_date)
    AND amount.value IS NOT NULL
    AND (
      policy.scope_type = 'TENANT'
      OR (policy.scope_type = 'BRANCH' AND policy.branch_id = p_branch_id)
      OR (policy.scope_type = 'VAULT' AND policy.vault_id = p_vault_id)
      OR (policy.scope_type IN ('OFFICER', 'CASHIER')
          AND policy.subject_user_id = p_subject_user_id)
    )
  ORDER BY amount.value ASC, policy.created_at DESC
  LIMIT 1;
$$ LANGUAGE sql STABLE;

-- ---------------------------------------------------------------------------
-- 5. Total diario ya ejecutado por alcance, derivado siempre de los libros
-- reales (nunca un contador mutable que pueda desincronizarse). Las
-- operaciones reversadas, anuladas o rechazadas no consumen cupo.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_daily_operation_total_057(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_subject_user_id uuid,
  p_currency char(3),
  p_operation_type varchar(40),
  p_operational_date date
) RETURNS numeric AS $$
  SELECT coalesce(sum(total), 0)::numeric FROM (
    SELECT coalesce(sum(payment.amount), 0) AS total
    FROM payments AS payment
    WHERE p_operation_type = 'PAYMENT'
      AND payment.tenant_id = p_tenant_id
      AND payment.collection_branch_id = p_branch_id
      AND payment.collected_by = p_subject_user_id
      AND payment.currency = p_currency
      AND payment.operational_date = p_operational_date
      AND payment.method = 'CASH'
      AND payment.status = 'CONFIRMED'

    UNION ALL

    SELECT coalesce(sum(movement.amount), 0)
    FROM cash_movements AS movement
    JOIN cash_sessions AS session
      ON session.tenant_id = movement.tenant_id
     AND session.id = movement.cash_session_id
    WHERE p_operation_type IN ('CASH_INFLOW', 'CASH_OUTFLOW')
      AND movement.tenant_id = p_tenant_id
      AND movement.branch_id = p_branch_id
      AND session.responsible_user_id = p_subject_user_id
      AND movement.currency = p_currency
      AND movement.operational_date = p_operational_date
      AND movement.status = 'POSTED'
      AND movement.direction = CASE p_operation_type
            WHEN 'CASH_INFLOW' THEN 'INFLOW' ELSE 'OUTFLOW' END

    UNION ALL

    SELECT coalesce(sum(delivery.amount), 0)
    FROM cash_fund_deliveries AS delivery
    WHERE p_operation_type IN ('FUND_DELIVERY', 'FUND_RETURN')
      AND delivery.tenant_id = p_tenant_id
      AND delivery.branch_id = p_branch_id
      AND delivery.currency = p_currency
      AND delivery.operational_date = p_operational_date
      AND delivery.status IN ('PENDING_CONFIRMATION', 'CONFIRMED')
      AND delivery.direction = CASE p_operation_type
            WHEN 'FUND_DELIVERY' THEN 'OFFICER_TO_CASHIER'
            ELSE 'CASHIER_TO_OFFICER' END
      AND CASE p_operation_type
            WHEN 'FUND_DELIVERY' THEN delivery.officer_user_id
            ELSE delivery.cashier_user_id
          END = p_subject_user_id

    UNION ALL

    SELECT coalesce(sum(movement.amount), 0)
    FROM cash_vault_movements AS movement
    WHERE p_operation_type IN ('VAULT_FUND', 'VAULT_WITHDRAWAL')
      AND movement.tenant_id = p_tenant_id
      AND movement.branch_id = p_branch_id
      AND movement.created_by = p_subject_user_id
      AND movement.currency = p_currency
      AND movement.operational_date = p_operational_date
      AND movement.status = 'POSTED'
      AND movement.movement_type = CASE p_operation_type
            WHEN 'VAULT_FUND' THEN 'FUND_IN' ELSE 'WITHDRAWAL' END

    UNION ALL

    SELECT coalesce(sum(custody.allocated_amount), 0)
    FROM cash_officer_custodies AS custody
    WHERE p_operation_type = 'CUSTODY_OPEN'
      AND custody.tenant_id = p_tenant_id
      AND custody.branch_id = p_branch_id
      AND custody.officer_user_id = p_subject_user_id
      AND custody.currency = p_currency
      AND custody.operational_date = p_operational_date
      AND custody.status <> 'CANCELLED'
  ) AS totals;
$$ LANGUAGE sql STABLE;

-- ---------------------------------------------------------------------------
-- 6. RLS: mismo aislamiento de tenant y sucursal que el resto de Caja. Las
-- políticas de alcance de empresa (branch_id NULL) son visibles desde
-- cualquier sucursal autorizada, porque aplican a todas.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'cash_limit_policies',
    'cash_limit_exception_requests'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', relation_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (
         tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
       )
       WITH CHECK (
         tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
       )',
      relation_name
    );
    EXECUTE format(
      'DROP POLICY IF EXISTS branch_scope_restriction_057 ON %I',
      relation_name
    );
    EXECUTE format(
      'CREATE POLICY branch_scope_restriction_057 ON %I
       AS RESTRICTIVE
       USING (branch_id IS NULL OR branch_scope_allows_043(branch_id))
       WITH CHECK (branch_id IS NULL OR branch_scope_allows_043(branch_id))',
      relation_name
    );
  END LOOP;
END
$$;

INSERT INTO schema_migrations (version, name)
VALUES (57, 'cash_operational_limits')
ON CONFLICT (version) DO NOTHING;

COMMIT;
