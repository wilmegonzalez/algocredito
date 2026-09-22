-- AlgoCrédito 122: cierre de período, dimensión de sucursal por línea y
-- conciliación de caja por roles.
--
-- Fase 3 de contabilidad. Deja el mayor listo para auditarse:
--
--   1. Períodos con máquina de estados formal: OPEN → CLOSING → CLOSED, y
--      CLOSED → REOPENED (con motivo) → CLOSING → CLOSED. Toda transición
--      queda en `accounting_period_transitions` con actor, motivo y momento.
--      Un período CLOSED nunca vuelve a OPEN; solo se reabre con motivo. La
--      base rechaza cualquier UPDATE que no pase por la función de
--      transición (`accounting_period_transition_122`), que es el flujo
--      formal: registra actor, motivo y rastro, y es lo único que la guarda
--      admite. Un asiento solo entra en un período OPEN o REOPENED.
--   2. Cada línea de asiento lleva su sucursal (`branch_id`): el medio de
--      cobro está donde se cobró y la cartera donde vive el préstamo; un
--      traspaso de bóveda a bóveda baja la caja de la sucursal origen y sube
--      la de destino. Antes solo el asiento tenía sucursal y la conciliación
--      por sucursal era imposible de cuadrar.
--   3. Roles técnicos de caja física (`VAULT_CASH_CONTROL`,
--      `CASHIER_CASH_CONTROL`, `OFFICER_CASH_CONTROL`), sembrados desde las
--      cuentas controladas por Caja que el alta creó (1100, 1105, 1108), para
--      que la conciliación de caja no dependa de un código fijo.
--   4. `EMPLOYEE_ADVANCES_RECEIVABLE` deja de ser asignable: el otorgamiento
--      del adelanto no pasa por caja ni banco, así que acreditar esa cuenta
--      en el devengo produciría un activo negativo imposible. El descuento
--      del adelanto se acredita al neto por pagar (la obligación antes de
--      compensar adelantos) y el bloqueo queda documentado.
--
-- Convierte datos de todas las empresas: las tablas con FORCE ROW LEVEL
-- SECURITY se suspenden mientras dura la transacción y se restablecen al
-- final (patrón de la 120/121).
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 0. RLS forzada suspendida en las tablas que se leen o convierten.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_periods NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_entries NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_lines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_chart_of_accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_account_roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE branches NO FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 1. Períodos: estados, rastro de transiciones, función de transición.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS closing_started_at timestamptz;
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS closing_started_by uuid;
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS reopened_at timestamptz;
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS reopened_by uuid;
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS reopened_reason varchar(500);
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS reopen_count integer NOT NULL DEFAULT 0;
ALTER TABLE accounting_periods DROP CONSTRAINT IF EXISTS accounting_period_status_valid_063;
ALTER TABLE accounting_periods DROP CONSTRAINT IF EXISTS accounting_period_status_valid_122;
ALTER TABLE accounting_periods ADD CONSTRAINT accounting_period_status_valid_122 CHECK (
  status IN ('OPEN', 'CLOSING', 'CLOSED', 'REOPENED')
);
ALTER TABLE accounting_periods DROP CONSTRAINT IF EXISTS accounting_period_closed_fields_063;
ALTER TABLE accounting_periods DROP CONSTRAINT IF EXISTS accounting_period_shape_122;
ALTER TABLE accounting_periods ADD CONSTRAINT accounting_period_shape_122 CHECK (
  (status = 'OPEN' AND closed_by IS NULL AND closed_at IS NULL AND closed_reason IS NULL
     AND closing_started_at IS NULL AND reopened_at IS NULL)
  OR (status = 'CLOSING' AND closed_at IS NULL AND closing_started_at IS NOT NULL
     AND closing_started_by IS NOT NULL)
  OR (status = 'CLOSED' AND closed_by IS NOT NULL AND closed_at IS NOT NULL
     AND length(btrim(closed_reason)) >= 3)
  OR (status = 'REOPENED' AND closed_at IS NULL AND reopened_at IS NOT NULL
     AND reopened_by IS NOT NULL AND length(btrim(reopened_reason)) >= 3
     AND reopen_count >= 1)
);

CREATE TABLE IF NOT EXISTS accounting_period_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  period_id uuid NOT NULL,
  previous_status varchar(10) NOT NULL,
  next_status varchar(10) NOT NULL,
  actor_id uuid NOT NULL,
  reason varchar(500) NOT NULL,
  preflight jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  CONSTRAINT accounting_period_transition_period_fk_122
    FOREIGN KEY (tenant_id, period_id)
    REFERENCES accounting_periods (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_period_transition_reason_122 CHECK (length(btrim(reason)) >= 3),
  CONSTRAINT accounting_period_transition_preflight_122 CHECK (jsonb_typeof(preflight) = 'object')
);
-- Dos transiciones en la misma transacción (CLOSING y CLOSED) tienen que
-- ordenarse: `clock_timestamp()` avanza dentro de la transacción.
ALTER TABLE accounting_period_transitions ALTER COLUMN created_at SET DEFAULT clock_timestamp();
CREATE INDEX IF NOT EXISTS accounting_period_transitions_period_122
  ON accounting_period_transitions (tenant_id, period_id, created_at DESC);
ALTER TABLE accounting_period_transitions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS accounting_period_transitions_tenant_122 ON accounting_period_transitions;
CREATE POLICY accounting_period_transitions_tenant_122 ON accounting_period_transitions
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

-- Las transiciones se registran de una vez; nunca se editan ni se borran.
CREATE OR REPLACE FUNCTION accounting_period_transition_guard_122() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ACCOUNTING_PERIOD_TRANSITION_IMMUTABLE' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_period_transition_guard_122 ON accounting_period_transitions;
CREATE TRIGGER accounting_period_transition_guard_122
BEFORE UPDATE OR DELETE ON accounting_period_transitions
FOR EACH ROW EXECUTE FUNCTION accounting_period_transition_guard_122();

-- La guarda del período: identidad inmutable, transiciones cerradas, y
-- ningún cambio de estado fuera de la función de transición (que deja el
-- testigo `app.accounting_period_workflow` en la transacción).
CREATE OR REPLACE FUNCTION accounting_period_guard_122() RETURNS trigger AS $$
DECLARE
  testigo text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.period_start <> OLD.period_start
     OR NEW.period_end <> OLD.period_end
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status = OLD.status THEN
    IF NEW.closed_at IS DISTINCT FROM OLD.closed_at
       OR NEW.closed_by IS DISTINCT FROM OLD.closed_by
       OR NEW.closed_reason IS DISTINCT FROM OLD.closed_reason
       OR NEW.reopened_at IS DISTINCT FROM OLD.reopened_at
       OR NEW.reopened_by IS DISTINCT FROM OLD.reopened_by
       OR NEW.reopened_reason IS DISTINCT FROM OLD.reopened_reason
       OR NEW.reopen_count <> OLD.reopen_count THEN
      RAISE EXCEPTION 'ACCOUNTING_PERIOD_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  testigo := current_setting('app.accounting_period_workflow', true);
  IF testigo IS DISTINCT FROM 'accounting_period_transition_122' THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El estado de un período solo cambia por la función de transición, con actor y motivo.';
  END IF;
  IF NOT (
       (OLD.status IN ('OPEN', 'REOPENED') AND NEW.status = 'CLOSING')
    OR (OLD.status = 'CLOSING' AND NEW.status IN ('CLOSED', 'OPEN', 'REOPENED'))
    OR (OLD.status = 'CLOSED' AND NEW.status = 'REOPENED')
  ) THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_INVALID_TRANSITION'
      USING ERRCODE = 'P0001',
            DETAIL = OLD.status || ' → ' || NEW.status || ' no es una transición del período.';
  END IF;
  IF OLD.status = 'CLOSED' AND NEW.status = 'REOPENED'
     AND (NEW.reopened_reason IS NULL OR length(btrim(NEW.reopened_reason)) < 3) THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_REOPEN_REASON_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_period_guard_122 ON accounting_periods;
CREATE TRIGGER accounting_period_guard_122
BEFORE UPDATE OR DELETE ON accounting_periods
FOR EACH ROW EXECUTE FUNCTION accounting_period_guard_122();

-- El flujo formal. Devuelve el estado resultante; registra la transición.
-- `p_preflight` guarda lo que se comprobó al cerrar (bloqueadores vacíos).
CREATE OR REPLACE FUNCTION accounting_period_transition_122(
  p_tenant_id uuid,
  p_period_id uuid,
  p_next_status varchar,
  p_actor_id uuid,
  p_reason varchar,
  p_preflight jsonb DEFAULT '{}'::jsonb
) RETURNS varchar AS $$
DECLARE
  actual accounting_periods%ROWTYPE;
BEGIN
  SELECT * INTO actual FROM accounting_periods
   WHERE tenant_id = p_tenant_id AND id = p_period_id FOR UPDATE;
  IF actual.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_REASON_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  PERFORM set_config('app.accounting_period_workflow', 'accounting_period_transition_122', true);
  IF p_next_status = 'CLOSING' THEN
    UPDATE accounting_periods
       SET status = 'CLOSING', closing_started_at = CURRENT_TIMESTAMP, closing_started_by = p_actor_id
     WHERE tenant_id = p_tenant_id AND id = p_period_id;
  ELSIF p_next_status = 'CLOSED' THEN
    UPDATE accounting_periods
       SET status = 'CLOSED', closed_by = p_actor_id, closed_at = CURRENT_TIMESTAMP,
           closed_reason = p_reason, reopened_at = NULL, reopened_by = NULL, reopened_reason = NULL
     WHERE tenant_id = p_tenant_id AND id = p_period_id;
  ELSIF p_next_status = 'OPEN' THEN
    -- Solo desde CLOSING (cierre abortado): vuelve tal como estaba.
    UPDATE accounting_periods
       SET status = 'OPEN', closing_started_at = NULL, closing_started_by = NULL
     WHERE tenant_id = p_tenant_id AND id = p_period_id;
  ELSIF p_next_status = 'REOPENED' AND actual.status = 'CLOSING' THEN
    -- Cierre abortado de un período reabierto: vuelve a REOPENED sin contar
    -- otra reapertura.
    UPDATE accounting_periods
       SET status = 'REOPENED', closing_started_at = NULL, closing_started_by = NULL
     WHERE tenant_id = p_tenant_id AND id = p_period_id;
  ELSIF p_next_status = 'REOPENED' THEN
    UPDATE accounting_periods
       SET status = 'REOPENED', reopened_at = CURRENT_TIMESTAMP, reopened_by = p_actor_id,
           reopened_reason = p_reason, reopen_count = reopen_count + 1,
           closed_by = NULL, closed_at = NULL, closed_reason = NULL,
           closing_started_at = NULL, closing_started_by = NULL
     WHERE tenant_id = p_tenant_id AND id = p_period_id;
  ELSE
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_INVALID_TRANSITION' USING ERRCODE = 'P0001';
  END IF;
  PERFORM set_config('app.accounting_period_workflow', '', true);
  INSERT INTO accounting_period_transitions
    (tenant_id, period_id, previous_status, next_status, actor_id, reason, preflight)
  VALUES (p_tenant_id, p_period_id, actual.status, p_next_status, p_actor_id, p_reason, coalesce(p_preflight, '{}'::jsonb));
  RETURN p_next_status;
END;
$$ LANGUAGE plpgsql;

-- Un asiento solo entra en un período OPEN o REOPENED: ni en cierre ni cerrado.
CREATE OR REPLACE FUNCTION accounting_entry_period_open_122() RETURNS trigger AS $$
DECLARE
  period_status varchar(10);
BEGIN
  SELECT status INTO period_status
    FROM accounting_periods
   WHERE tenant_id = NEW.tenant_id AND id = NEW.period_id;
  IF period_status IS NULL OR period_status NOT IN ('OPEN', 'REOPENED') THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_CLOSED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El período contable del asiento está ' || coalesce(period_status, 'ausente') || '.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_entry_period_open_063 ON accounting_journal_entries;
DROP TRIGGER IF EXISTS accounting_entry_period_open_122 ON accounting_journal_entries;
CREATE TRIGGER accounting_entry_period_open_122
BEFORE INSERT ON accounting_journal_entries
FOR EACH ROW EXECUTE FUNCTION accounting_entry_period_open_122();

-- ---------------------------------------------------------------------------
-- 2. Sucursal por línea.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_journal_lines ADD COLUMN IF NOT EXISTS branch_id uuid;
-- Las líneas son inmutables (063). Rellenar la columna nueva desde la
-- sucursal del asiento no reinterpreta nada: es la misma información que ya
-- tenía el asiento, ahora en cada línea. La guarda se suspende solo para eso.
ALTER TABLE accounting_journal_lines DISABLE TRIGGER accounting_line_no_update_063;
UPDATE accounting_journal_lines AS linea
   SET branch_id = asiento.branch_id
  FROM accounting_journal_entries AS asiento
 WHERE asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
   AND linea.branch_id IS NULL;
-- El UPDATE deja pendiente la comprobación diferida de balance (120): se
-- ejecuta ahora (las líneas siguen cuadrando) para poder alterar la tabla.
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE accounting_journal_lines ENABLE TRIGGER accounting_line_no_update_063;
ALTER TABLE accounting_journal_lines ALTER COLUMN branch_id SET NOT NULL;
ALTER TABLE accounting_journal_lines DROP CONSTRAINT IF EXISTS accounting_line_branch_fk_122;
ALTER TABLE accounting_journal_lines ADD CONSTRAINT accounting_line_branch_fk_122
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS accounting_lines_branch_account_122
  ON accounting_journal_lines (tenant_id, branch_id, account_id);
ALTER TABLE accounting_event_components ADD COLUMN IF NOT EXISTS branch_id uuid;
ALTER TABLE accounting_event_components DROP CONSTRAINT IF EXISTS accounting_component_branch_fk_122;
ALTER TABLE accounting_event_components ADD CONSTRAINT accounting_component_branch_fk_122
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- 3. Roles técnicos de caja física.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_account_roles DROP CONSTRAINT IF EXISTS accounting_role_code_valid_121;
ALTER TABLE accounting_account_roles DROP CONSTRAINT IF EXISTS accounting_role_code_valid_122;
ALTER TABLE accounting_account_roles ADD CONSTRAINT accounting_role_code_valid_122 CHECK (role_code IN (
  'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_INCOME', 'LATE_FEE_INCOME',
  'OTHER_CHARGE_INCOME', 'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL',
  'PAYMENT_CARD_CONTROL',
  'WORKOUT_CAPITALIZATION', 'WORKOUT_PRINCIPAL_WRITEDOWN',
  'PAYROLL_EXPENSE', 'PAYROLL_NET_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE',
  'EMPLOYEE_ADVANCES_RECEIVABLE',
  'VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL', 'OFFICER_CASH_CONTROL'
));
INSERT INTO accounting_account_roles (
  tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by
)
SELECT cuenta.tenant_id, NULL, rol.codigo, moneda.currency, cuenta.id,
       'Rol técnico de caja física (122): cuenta del alta.',
       coalesce(
         cuenta.created_by,
         (SELECT user_id FROM memberships WHERE tenant_id = cuenta.tenant_id AND role = 'OWNER' ORDER BY created_at LIMIT 1),
         (SELECT user_id FROM memberships WHERE tenant_id = cuenta.tenant_id ORDER BY created_at LIMIT 1)
       )
  FROM accounting_chart_of_accounts cuenta
  JOIN (VALUES ('1100', 'VAULT_CASH_CONTROL'), ('1105', 'CASHIER_CASH_CONTROL'), ('1108', 'OFFICER_CASH_CONTROL'))
       AS rol (code, codigo) ON rol.code = cuenta.code
  JOIN (SELECT DISTINCT tenant_id, currency FROM branches) moneda ON moneda.tenant_id = cuenta.tenant_id
 WHERE cuenta.controlled_by = 'CASH' AND cuenta.is_active AND cuenta.allows_posting
   AND NOT EXISTS (
     SELECT 1 FROM accounting_account_roles existente
      WHERE existente.tenant_id = cuenta.tenant_id AND existente.role_code = rol.codigo
        AND existente.currency = moneda.currency AND existente.branch_id IS NULL
        AND existente.status = 'ACTIVE'
   )
   AND EXISTS (SELECT 1 FROM memberships WHERE tenant_id = cuenta.tenant_id);

-- ---------------------------------------------------------------------------
-- 4. RLS forzada de vuelta.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_periods FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_chart_of_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_account_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE branches FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_period_transitions FORCE ROW LEVEL SECURITY;

INSERT INTO schema_migrations(version,name)
VALUES(122,'accounting_period_close') ON CONFLICT(version) DO NOTHING;
COMMIT;
