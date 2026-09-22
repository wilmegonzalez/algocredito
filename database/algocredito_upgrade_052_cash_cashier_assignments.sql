-- PrestaFlow 052: perfil de cajero y oficial de caja.
-- Modela la asignación estructural de un cajero a su propia caja por
-- sucursal, un código de jornada rastreable por caja/cajero y los dos
-- nuevos permisos que separan "entregar/asignar fondo" (oficial) de
-- "operar la caja" (cajero). No modifica pagos, cierres ni reglas
-- financieras existentes.
BEGIN;

CREATE TABLE IF NOT EXISTS cash_register_assignments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  cash_register_id uuid NOT NULL,
  currency char(3) NOT NULL,
  cashier_user_id uuid NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  reason varchar(1000) NOT NULL,
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  disabled_by uuid,
  disabled_at timestamptz,
  disabled_reason varchar(1000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_register_assignments_register_fk_052
    FOREIGN KEY (tenant_id, cash_register_id, branch_id, currency)
    REFERENCES cash_registers(tenant_id, id, branch_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT cash_register_assignments_cashier_membership_fk_052
    FOREIGN KEY (tenant_id, cashier_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_register_assignments_assigned_by_membership_fk_052
    FOREIGN KEY (tenant_id, assigned_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_register_assignments_disabled_by_membership_fk_052
    FOREIGN KEY (tenant_id, disabled_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_register_assignments_currency_valid_052 CHECK (
    currency ~ '^[A-Z]{3}$'
  ),
  CONSTRAINT cash_register_assignments_status_valid_052 CHECK (
    status IN ('ACTIVE', 'INACTIVE')
  ),
  CONSTRAINT cash_register_assignments_reason_valid_052 CHECK (
    length(btrim(reason)) >= 5
  ),
  CONSTRAINT cash_register_assignments_disabled_state_052 CHECK (
    (
      status = 'ACTIVE'
      AND disabled_at IS NULL
      AND disabled_by IS NULL
      AND disabled_reason IS NULL
    )
    OR
    (
      status = 'INACTIVE'
      AND disabled_at IS NOT NULL
      AND disabled_by IS NOT NULL
      AND length(btrim(disabled_reason)) >= 5
    )
  )
);

-- Un cajero opera una sola caja propia a la vez y una caja tiene un solo
-- cajero activo a la vez. Reasignar exige desactivar la asignación previa;
-- nunca se borra el historial.
CREATE UNIQUE INDEX IF NOT EXISTS cash_register_assignments_one_active_register_052
  ON cash_register_assignments (tenant_id, cash_register_id)
  WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS cash_register_assignments_one_active_cashier_052
  ON cash_register_assignments (tenant_id, cashier_user_id, currency)
  WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS cash_register_assignments_scope_052
  ON cash_register_assignments (tenant_id, branch_id, status, cashier_user_id);
CREATE INDEX IF NOT EXISTS cash_register_assignments_register_052
  ON cash_register_assignments (tenant_id, cash_register_id, status);

DROP TRIGGER IF EXISTS cash_register_assignments_updated_at
  ON cash_register_assignments;
CREATE TRIGGER cash_register_assignments_updated_at
BEFORE UPDATE ON cash_register_assignments
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE cash_register_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_register_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cash_register_assignments;
CREATE POLICY tenant_isolation ON cash_register_assignments
USING (
  tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
)
WITH CHECK (
  tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
);
DROP POLICY IF EXISTS branch_scope_restriction_048 ON cash_register_assignments;
CREATE POLICY branch_scope_restriction_048 ON cash_register_assignments
AS RESTRICTIVE
USING (branch_scope_allows_043(branch_id))
WITH CHECK (branch_scope_allows_043(branch_id));

-- Código de jornada trazable por caja/cajero, independiente del id interno.
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS session_code varchar(40);

-- El backfill y los perfiles funcionales de cajero/oficial se aplican por
-- empresa: cash_sessions y roles fuerzan RLS y el rol de migración no tiene
-- BYPASSRLS, así que cada operación debe ejecutarse bajo el contexto de
-- tenant correspondiente (mismo patrón que la migración 049).
DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);

    UPDATE cash_sessions
    SET session_code = 'CAJ-LEGACY-' || upper(substr(id::text, 1, 8))
    WHERE tenant_id = organization_record.id
      AND session_code IS NULL;

    INSERT INTO roles
      (tenant_id, code, name, description, permissions, is_system, is_owner)
    VALUES
      (
        organization_record.id, 'CASHIER', 'Cajero',
        'Opera la caja que le asigna el oficial, registra movimientos y '
        || 'declara el cierre diario. No entrega su propio fondo inicial.',
        ARRAY[
          'dashboard.view', 'branches.view', 'cash.view',
          'cash.sessions.operate', 'cash.movements.create',
          'payments.view', 'payments.create', 'clients.view', 'loans.view'
        ]::text[], true, false
      ),
      (
        organization_record.id, 'CASH_OFFICER', 'Oficial de caja',
        'Habilita y fondea cajeros de su sucursal, supervisa jornadas y '
        || 'realiza el cuadre y cierre final.',
        ARRAY[
          'dashboard.view', 'branches.view', 'team.view',
          'cash.view', 'cash.cashiers.manage', 'cash.sessions.open',
          'cash.sessions.fund', 'cash.sessions.operate',
          'cash.sessions.review', 'cash.sessions.approve',
          'cash.sessions.reopen', 'cash.movements.create',
          'cash.movements.reverse', 'reports.view', 'cash.reports.view',
          'cash.reconciliation.approve-exception', 'payments.view'
        ]::text[], true, false
      )
    ON CONFLICT (tenant_id, code) DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

ALTER TABLE cash_sessions ALTER COLUMN session_code SET NOT NULL;

ALTER TABLE cash_sessions
  DROP CONSTRAINT IF EXISTS cash_sessions_session_code_format_052;
ALTER TABLE cash_sessions
  ADD CONSTRAINT cash_sessions_session_code_format_052 CHECK (
    session_code = upper(btrim(session_code))
    AND session_code ~ '^[A-Z0-9][A-Z0-9-]{3,39}$'
  );

ALTER TABLE cash_sessions
  DROP CONSTRAINT IF EXISTS cash_sessions_session_code_unique_052;
ALTER TABLE cash_sessions
  ADD CONSTRAINT cash_sessions_session_code_unique_052
  UNIQUE (tenant_id, session_code);

INSERT INTO schema_migrations (version, name)
VALUES (52, 'cash_cashier_assignments_and_officer_role')
ON CONFLICT (version) DO NOTHING;

COMMIT;
