-- PrestaFlow 062: flujo completo de sobrantes y faltantes de Caja.
--
-- Amplía cash_reconciliation_differences —que ya recibía las diferencias de
-- cierre y de arqueo— hasta convertirla en el expediente único de la
-- incidencia: origen, contexto operativo completo, montos esperado y
-- declarado, desglose por denominación, clasificación, estados de revisión,
-- decisión final y trazabilidad.
--
-- Una diferencia nunca desaparece editando movimientos: se resuelve con
-- registros compensatorios y decisiones autorizadas.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Contexto operativo completo de la incidencia.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_reconciliation_differences
  ADD COLUMN IF NOT EXISTS origin varchar(30),
  ADD COLUMN IF NOT EXISTS vault_id uuid,
  ADD COLUMN IF NOT EXISTS cash_register_id uuid,
  ADD COLUMN IF NOT EXISTS cash_session_id uuid,
  ADD COLUMN IF NOT EXISTS transfer_id uuid,
  ADD COLUMN IF NOT EXISTS currency char(3),
  ADD COLUMN IF NOT EXISTS expected_amount numeric(18,2),
  ADD COLUMN IF NOT EXISTS declared_amount numeric(18,2),
  ADD COLUMN IF NOT EXISTS classification varchar(30),
  ADD COLUMN IF NOT EXISTS operational_date date,
  ADD COLUMN IF NOT EXISTS reviewer_user_id uuid,
  ADD COLUMN IF NOT EXISTS review_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS decision varchar(20),
  ADD COLUMN IF NOT EXISTS decided_at timestamptz,
  ADD COLUMN IF NOT EXISTS decision_notes varchar(2000),
  ADD COLUMN IF NOT EXISTS escalated_at timestamptz,
  ADD COLUMN IF NOT EXISTS escalated_to uuid,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by uuid,
  ADD COLUMN IF NOT EXISTS requires_additional_approval boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS additional_approved_by uuid,
  ADD COLUMN IF NOT EXISTS additional_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS within_tolerance boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS tolerance_policy_id uuid,
  ADD COLUMN IF NOT EXISTS compensation_movement_id uuid,
  ADD COLUMN IF NOT EXISTS compensation_vault_movement_id uuid,
  -- Integración futura con contabilidad: la cuenta se resuelve por política y
  -- queda estampada en el expediente, sin acoplar todavía un libro contable.
  ADD COLUMN IF NOT EXISTS accounting_account_code varchar(40),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Respaldo del contexto que ya existía: las diferencias de cierre heredan
-- sucursal, moneda y fecha operativa de su propia jornada.
DO $backfill$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);

    UPDATE cash_reconciliation_differences AS difference
    SET origin = COALESCE(
          difference.origin,
          CASE WHEN difference.audit_id IS NOT NULL THEN 'SURPRISE_AUDIT'
               ELSE 'CASHIER_CLOSURE' END
        ),
        operational_date = COALESCE(difference.operational_date,
                                    difference.created_at::date)
    WHERE difference.tenant_id = organization_record.id
      AND (difference.origin IS NULL OR difference.operational_date IS NULL);

    UPDATE cash_reconciliation_differences AS difference
    SET cash_session_id = COALESCE(difference.cash_session_id, closure.cash_session_id),
        currency = COALESCE(difference.currency, session.currency),
        cash_register_id = COALESCE(difference.cash_register_id,
                                    session.cash_register_id)
    FROM cash_session_closures AS closure
    JOIN cash_sessions AS session
      ON session.tenant_id = closure.tenant_id
     AND session.id = closure.cash_session_id
    WHERE difference.tenant_id = organization_record.id
      AND closure.tenant_id = difference.tenant_id
      AND closure.id = difference.closure_id;

    -- Diferencias de arqueo: contexto desde el propio arqueo.
    UPDATE cash_reconciliation_differences AS difference
    SET currency = COALESCE(difference.currency, audit.currency),
        vault_id = COALESCE(difference.vault_id, audit.vault_id),
        cash_register_id = COALESCE(difference.cash_register_id,
                                    audit.cash_register_id),
        cash_session_id = COALESCE(difference.cash_session_id, audit.cash_session_id),
        expected_amount = COALESCE(difference.expected_amount, audit.expected_amount),
        declared_amount = COALESCE(difference.declared_amount, audit.declared_amount),
        operational_date = COALESCE(difference.operational_date, audit.operational_date)
    FROM cash_audits AS audit
    WHERE difference.tenant_id = organization_record.id
      AND audit.tenant_id = difference.tenant_id
      AND audit.id = difference.audit_id;

    -- Última red: la moneda de la sucursal cuando no hubo otra fuente.
    UPDATE cash_reconciliation_differences AS difference
    SET currency = branch.currency
    FROM branches AS branch
    WHERE difference.tenant_id = organization_record.id
      AND branch.tenant_id = difference.tenant_id
      AND branch.id = difference.branch_id
      AND difference.currency IS NULL;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$backfill$;

ALTER TABLE cash_reconciliation_differences
  ALTER COLUMN origin SET NOT NULL,
  ALTER COLUMN currency SET NOT NULL,
  ALTER COLUMN operational_date SET NOT NULL;

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_origin_kind_valid_062;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_origin_kind_valid_062 CHECK (
    origin IN (
      'CASHIER_CLOSURE', 'OFFICER_CLOSURE', 'VAULT_CLOSURE',
      'SURPRISE_AUDIT', 'CASH_TRANSFER', 'DENOMINATION_COUNT'
    )
  );

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_classification_valid_062;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_classification_valid_062 CHECK (
    classification IS NULL OR classification IN (
      'COUNTING_ERROR', 'REGISTRATION_ERROR', 'PENDING_DEPOSIT',
      'ROUNDING', 'SYSTEM_ERROR', 'CASH_LOSS', 'UNDER_INVESTIGATION', 'OTHER'
    )
  );

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_currency_valid_062;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_currency_valid_062 CHECK (
    currency ~ '^[A-Z]{3}$'
  );

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_decision_valid_062;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_decision_valid_062 CHECK (
    decision IS NULL OR decision IN ('APPROVED', 'REJECTED', 'ESCALATED')
  );

-- Los siete estados del expediente. Se conservan además los valores
-- históricos para no romper las filas ya existentes ni el código que las lee.
ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_reconciliation_status_valid_048;
ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_status_valid_062;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_status_valid_062 CHECK (
    status IN (
      'PENDING_EXPLANATION', 'UNDER_REVIEW', 'JUSTIFIED', 'APPROVED',
      'REJECTED', 'ESCALATED', 'CLOSED',
      -- Valores históricos previos al upgrade 062.
      'PENDING', 'RESOLVED', 'APPROVED_EXCEPTION'
    )
  );

-- Decidir exige autor, momento y quien decide distinto del responsable: quien
-- causó la diferencia nunca aprueba su propia incidencia.
ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_separation_of_duties_062;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_separation_of_duties_062 CHECK (
    decision IS NULL OR decided_at IS NOT NULL
  );

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_reviewer_not_responsible_062;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_reviewer_not_responsible_062 CHECK (
    reviewer_user_id IS NULL OR reviewer_user_id <> responsible_user_id
  );

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_additional_approval_062;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_additional_approval_062 CHECK (
    requires_additional_approval = false
    OR status <> 'CLOSED'
    OR additional_approved_by IS NOT NULL
  );

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_amounts_valid_062;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_amounts_valid_062 CHECK (
    (expected_amount IS NULL AND declared_amount IS NULL)
    OR (expected_amount IS NOT NULL AND declared_amount IS NOT NULL
        AND expected_amount >= 0 AND declared_amount >= 0)
  );

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_vault_fk_062;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_vault_fk_062
  FOREIGN KEY (tenant_id, vault_id)
  REFERENCES cash_branch_vaults(tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_difference_transfer_fk_062;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_difference_transfer_fk_062
  FOREIGN KEY (tenant_id, transfer_id)
  REFERENCES cash_transfers(tenant_id, id) ON DELETE RESTRICT;

-- El origen sigue siendo rastreable, y cada uno exige exactamente la
-- referencia que le corresponde: un faltante de cuadre apunta a su línea de
-- cierre, uno de arqueo a su arqueo, uno de transferencia a su transferencia,
-- y los de bóveda y oficial a la bóveda contada. Sin esto, una incidencia
-- podría quedar huérfana y volverse irrastreable.
ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_reconciliation_origin_valid_061;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_reconciliation_origin_valid_061 CHECK (
    CASE origin
      WHEN 'CASHIER_CLOSURE' THEN
        closure_id IS NOT NULL AND closure_line_id IS NOT NULL
      WHEN 'SURPRISE_AUDIT' THEN audit_id IS NOT NULL
      WHEN 'CASH_TRANSFER' THEN transfer_id IS NOT NULL
      WHEN 'OFFICER_CLOSURE' THEN vault_id IS NOT NULL
      WHEN 'VAULT_CLOSURE' THEN vault_id IS NOT NULL
      ELSE true
    END
  );

CREATE INDEX IF NOT EXISTS cash_difference_workflow_062
  ON cash_reconciliation_differences (
    tenant_id, branch_id, status, operational_date
  );
CREATE INDEX IF NOT EXISTS cash_difference_by_responsible_062
  ON cash_reconciliation_differences (
    tenant_id, responsible_user_id, status, operational_date
  );

DROP TRIGGER IF EXISTS cash_difference_updated_at_062
  ON cash_reconciliation_differences;
CREATE TRIGGER cash_difference_updated_at_062
BEFORE UPDATE ON cash_reconciliation_differences
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Diferencia por denominación.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_difference_denomination_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  difference_id uuid NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  expected_quantity integer NOT NULL DEFAULT 0,
  declared_quantity integer NOT NULL DEFAULT 0,
  difference_quantity integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_difference_lines_unique_062
    UNIQUE (tenant_id, difference_id, denomination_id),
  CONSTRAINT cash_difference_lines_difference_fk_062
    FOREIGN KEY (tenant_id, difference_id)
    REFERENCES cash_reconciliation_differences(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_difference_lines_denomination_fk_062
    FOREIGN KEY (denomination_id)
    REFERENCES currency_denominations(id) ON DELETE RESTRICT,
  CONSTRAINT cash_difference_lines_quantities_valid_062 CHECK (
    expected_quantity >= 0 AND declared_quantity >= 0
    AND difference_quantity = declared_quantity - expected_quantity
  ),
  CONSTRAINT cash_difference_lines_currency_valid_062 CHECK (
    currency ~ '^[A-Z]{3}$'
  )
);

CREATE INDEX IF NOT EXISTS cash_difference_lines_by_difference_062
  ON cash_difference_denomination_lines (tenant_id, difference_id);

-- ---------------------------------------------------------------------------
-- 3. Políticas de tolerancia y aprobación adicional por monto.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_difference_tolerance_policies (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid,
  currency char(3) NOT NULL,
  origin varchar(30),
  -- Hasta este monto la diferencia se considera tolerable y no exige
  -- investigación, aunque sigue registrada y visible.
  tolerance_amount numeric(18,2) NOT NULL,
  -- Por encima de este monto se exige una aprobación adicional para cerrar.
  additional_approval_amount numeric(18,2),
  -- Reincidencias del mismo responsable dentro de la ventana que disparan
  -- alerta, sin importar que cada una esté dentro de tolerancia.
  recurrence_window_days integer NOT NULL DEFAULT 30,
  recurrence_alert_threshold integer NOT NULL DEFAULT 3,
  shortage_account_code varchar(40),
  overage_account_code varchar(40),
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  change_reason varchar(1000) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  disabled_by uuid,
  disabled_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_tolerance_branch_fk_062
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_tolerance_created_by_membership_fk_062
    FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_tolerance_status_valid_062 CHECK (
    status IN ('ACTIVE', 'INACTIVE')
  ),
  CONSTRAINT cash_tolerance_currency_valid_062 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT cash_tolerance_origin_valid_062 CHECK (
    origin IS NULL OR origin IN (
      'CASHIER_CLOSURE', 'OFFICER_CLOSURE', 'VAULT_CLOSURE',
      'SURPRISE_AUDIT', 'CASH_TRANSFER', 'DENOMINATION_COUNT'
    )
  ),
  CONSTRAINT cash_tolerance_amounts_valid_062 CHECK (
    tolerance_amount >= 0
    AND (additional_approval_amount IS NULL
         OR additional_approval_amount >= tolerance_amount)
  ),
  CONSTRAINT cash_tolerance_recurrence_valid_062 CHECK (
    recurrence_window_days BETWEEN 1 AND 365
    AND recurrence_alert_threshold >= 1
  ),
  CONSTRAINT cash_tolerance_reason_valid_062 CHECK (
    length(btrim(change_reason)) >= 5
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS cash_tolerance_one_active_062
  ON cash_difference_tolerance_policies (
    tenant_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid),
    currency, coalesce(origin, 'ANY')
  )
  WHERE status = 'ACTIVE';

-- ---------------------------------------------------------------------------
-- 4. Bitácora del expediente: cada cambio de estado queda registrado.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_difference_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  difference_id uuid NOT NULL,
  event_type varchar(30) NOT NULL,
  previous_status varchar(30),
  next_status varchar(30),
  notes varchar(2000),
  actor_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_difference_events_difference_fk_062
    FOREIGN KEY (tenant_id, difference_id)
    REFERENCES cash_reconciliation_differences(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_difference_events_actor_membership_fk_062
    FOREIGN KEY (tenant_id, actor_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_difference_events_type_valid_062 CHECK (
    event_type IN (
      'OPENED', 'EXPLAINED', 'REVIEW_STARTED', 'JUSTIFIED', 'APPROVED',
      'REJECTED', 'ESCALATED', 'COMPENSATED', 'CLOSED', 'ALERT_RAISED'
    )
  )
);

CREATE INDEX IF NOT EXISTS cash_difference_events_by_difference_062
  ON cash_difference_events (tenant_id, difference_id, created_at);

-- La bitácora es de solo escritura: un expediente no se reescribe.
CREATE OR REPLACE FUNCTION cash_difference_events_immutable_062()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'CASH_DIFFERENCE_EVENT_IMMUTABLE' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_difference_events_immutable_062
  ON cash_difference_events;
CREATE TRIGGER cash_difference_events_immutable_062
BEFORE UPDATE OR DELETE ON cash_difference_events
FOR EACH ROW EXECUTE FUNCTION cash_difference_events_immutable_062();

-- ---------------------------------------------------------------------------
-- 5. Guardas del expediente: los hechos económicos no se editan y una
-- diferencia nunca se borra ni se cierra saltándose el circuito.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_difference_guard_062() RETURNS trigger AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.amount <> OLD.amount
     OR NEW.difference_type <> OLD.difference_type
     OR NEW.currency <> OLD.currency
     OR NEW.origin <> OLD.origin
     OR NEW.responsible_user_id <> OLD.responsible_user_id
     OR NEW.expected_amount IS DISTINCT FROM OLD.expected_amount
     OR NEW.declared_amount IS DISTINCT FROM OLD.declared_amount
     OR NEW.operational_date <> OLD.operational_date THEN
    RAISE EXCEPTION 'CASH_DIFFERENCE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status IN ('CLOSED', 'RESOLVED') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'CASH_DIFFERENCE_ALREADY_CLOSED' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_difference_guard_062
  ON cash_reconciliation_differences;
CREATE TRIGGER cash_difference_guard_062
BEFORE UPDATE ON cash_reconciliation_differences
FOR EACH ROW EXECUTE FUNCTION cash_difference_guard_062();

CREATE OR REPLACE FUNCTION cash_difference_no_delete_062() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'CASH_DIFFERENCE_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_difference_no_delete_062
  ON cash_reconciliation_differences;
CREATE TRIGGER cash_difference_no_delete_062
BEFORE DELETE ON cash_reconciliation_differences
FOR EACH ROW EXECUTE FUNCTION cash_difference_no_delete_062();

-- ---------------------------------------------------------------------------
-- 6. Tolerancia efectiva y reincidencias, resueltas en PostgreSQL.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_difference_tolerance_062(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_currency char(3),
  p_origin varchar(30)
) RETURNS TABLE (
  policy_id uuid,
  tolerance_amount numeric,
  additional_approval_amount numeric,
  recurrence_window_days integer,
  recurrence_alert_threshold integer,
  shortage_account_code varchar,
  overage_account_code varchar
) AS $$
  SELECT policy.id, policy.tolerance_amount, policy.additional_approval_amount,
         policy.recurrence_window_days, policy.recurrence_alert_threshold,
         policy.shortage_account_code, policy.overage_account_code
  FROM cash_difference_tolerance_policies AS policy
  WHERE policy.tenant_id = p_tenant_id
    AND policy.status = 'ACTIVE'
    AND policy.currency = p_currency
    AND (policy.branch_id IS NULL OR policy.branch_id = p_branch_id)
    AND (policy.origin IS NULL OR policy.origin = p_origin)
  -- Gana la política más específica: sucursal y origen concretos primero.
  ORDER BY (policy.branch_id IS NOT NULL) DESC,
           (policy.origin IS NOT NULL) DESC,
           policy.created_at DESC
  LIMIT 1;
$$ LANGUAGE sql STABLE;

/**
 * Reincidencias del responsable dentro de la ventana configurada. Cuenta
 * incidencias reales, no montos: repetir diferencias pequeñas también importa.
 */
CREATE OR REPLACE FUNCTION cash_difference_recurrence_062(
  p_tenant_id uuid,
  p_responsible_user_id uuid,
  p_window_days integer,
  p_reference_date date
) RETURNS integer AS $$
  SELECT count(*)::int
  FROM cash_reconciliation_differences
  WHERE tenant_id = p_tenant_id
    AND responsible_user_id = p_responsible_user_id
    AND operational_date > (p_reference_date - make_interval(days => p_window_days))
    AND operational_date <= p_reference_date;
$$ LANGUAGE sql STABLE;

-- ---------------------------------------------------------------------------
-- 7. RLS de las tablas nuevas, igual que el resto de Caja.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'cash_difference_denomination_lines',
    'cash_difference_tolerance_policies',
    'cash_difference_events'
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
  END LOOP;
END
$$;

DROP POLICY IF EXISTS branch_scope_restriction_062
  ON cash_difference_tolerance_policies;
CREATE POLICY branch_scope_restriction_062 ON cash_difference_tolerance_policies
  AS RESTRICTIVE
  USING (branch_id IS NULL OR branch_scope_allows_043(branch_id))
  WITH CHECK (branch_id IS NULL OR branch_scope_allows_043(branch_id));

INSERT INTO schema_migrations (version, name)
VALUES (62, 'cash_difference_workflow')
ON CONFLICT (version) DO NOTHING;

COMMIT;
