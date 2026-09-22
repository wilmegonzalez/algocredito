-- PrestaFlow 056: separa tipo operativo (General/Cajero/Oficial de caja) de
-- roles y permisos (RBAC). Agrega asignación operativa de oficial (mirror de
-- cash_register_assignments), impide perfil dual cajero+oficial salvo
-- excepción explícita, y separa la secuencia de cajero en ingresos/egresos.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Tipo operativo explícito en memberships (nunca inferido de rol/permiso).
-- ---------------------------------------------------------------------------
ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS operational_type varchar(20) NOT NULL DEFAULT 'GENERAL';

ALTER TABLE memberships
  DROP CONSTRAINT IF EXISTS memberships_operational_type_valid_056;
ALTER TABLE memberships
  ADD CONSTRAINT memberships_operational_type_valid_056 CHECK (
    operational_type IN ('GENERAL', 'CASHIER', 'CASH_OFFICER')
  );

CREATE INDEX IF NOT EXISTS memberships_operational_type_056
  ON memberships (tenant_id, operational_type);

-- Backfill: solo clasifica lo que ya es inequívoco por asignación explícita
-- existente (cash_register_assignments). Nada se infiere de roles: quien no
-- tenga asignación activa queda en GENERAL para revisión administrativa.
-- Por tenant porque memberships/cash_register_assignments fuerzan RLS y el
-- rol de migración no tiene BYPASSRLS (mismo patrón que 049/052/055).
DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN SELECT id FROM organizations ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    UPDATE memberships AS m
    SET operational_type = 'CASHIER'
    FROM cash_register_assignments AS a
    WHERE a.tenant_id = m.tenant_id
      AND a.tenant_id = organization_record.id
      AND a.cashier_user_id = m.user_id
      AND a.status = 'ACTIVE'
      AND m.operational_type = 'GENERAL';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

-- ---------------------------------------------------------------------------
-- 2. Asignación operativa de oficial de caja (mismo patrón que la de cajero).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_officer_assignments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  vault_id uuid NOT NULL,
  officer_user_id uuid NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  reason varchar(1000) NOT NULL,
  dual_profile_exception boolean NOT NULL DEFAULT false,
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  disabled_by uuid,
  disabled_at timestamptz,
  disabled_reason varchar(1000),
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  effective_until date,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_officer_assignments_vault_fk_056
    FOREIGN KEY (tenant_id, vault_id)
    REFERENCES cash_branch_vaults (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_assignments_officer_membership_fk_056
    FOREIGN KEY (tenant_id, officer_user_id)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_assignments_assigned_by_membership_fk_056
    FOREIGN KEY (tenant_id, assigned_by)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_assignments_disabled_by_membership_fk_056
    FOREIGN KEY (tenant_id, disabled_by)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_assignments_status_valid_056 CHECK (
    status IN ('ACTIVE', 'INACTIVE')
  ),
  CONSTRAINT cash_officer_assignments_reason_valid_056 CHECK (
    length(btrim(reason)) >= 5
  ),
  CONSTRAINT cash_officer_assignments_disabled_state_056 CHECK (
    (
      status = 'ACTIVE'
      AND disabled_at IS NULL AND disabled_by IS NULL AND disabled_reason IS NULL
    )
    OR
    (
      status = 'INACTIVE'
      AND disabled_at IS NOT NULL AND disabled_by IS NOT NULL
      AND length(btrim(disabled_reason)) >= 5
    )
  ),
  CONSTRAINT cash_officer_assignments_vigencia_056 CHECK (
    effective_until IS NULL OR effective_until >= effective_from
  )
);

-- Un oficial administra una sola bóveda a la vez; reasignar exige desactivar
-- primero. Nunca se borra el historial.
CREATE UNIQUE INDEX IF NOT EXISTS cash_officer_assignments_one_active_056
  ON cash_officer_assignments (tenant_id, officer_user_id)
  WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS cash_officer_assignments_scope_056
  ON cash_officer_assignments (tenant_id, branch_id, vault_id, status);

DROP TRIGGER IF EXISTS cash_officer_assignments_updated_at
  ON cash_officer_assignments;
CREATE TRIGGER cash_officer_assignments_updated_at
BEFORE UPDATE ON cash_officer_assignments
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE cash_officer_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_officer_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cash_officer_assignments;
CREATE POLICY tenant_isolation ON cash_officer_assignments
USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS branch_scope_restriction_056 ON cash_officer_assignments;
CREATE POLICY branch_scope_restriction_056 ON cash_officer_assignments
AS RESTRICTIVE
USING (branch_scope_allows_043(branch_id))
WITH CHECK (branch_scope_allows_043(branch_id));

-- ---------------------------------------------------------------------------
-- 3. Prohíbe perfil dual cajero+oficial activo simultáneo, salvo excepción
-- explícita (dual_profile_exception, gobernada por permiso sensible en la
-- capa de aplicación). Aplica en ambas tablas para que valga sin importar el
-- orden de asignación.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_register_assignments
  ADD COLUMN IF NOT EXISTS dual_profile_exception boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION prevent_dual_cash_profile_056() RETURNS trigger AS $$
DECLARE
  conflict_exists boolean;
BEGIN
  IF NEW.status <> 'ACTIVE' OR NEW.dual_profile_exception THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'cash_register_assignments' THEN
    SELECT EXISTS (
      SELECT 1 FROM cash_officer_assignments
      WHERE tenant_id = NEW.tenant_id AND officer_user_id = NEW.cashier_user_id
        AND status = 'ACTIVE' AND NOT dual_profile_exception
    ) INTO conflict_exists;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM cash_register_assignments
      WHERE tenant_id = NEW.tenant_id AND cashier_user_id = NEW.officer_user_id
        AND status = 'ACTIVE' AND NOT dual_profile_exception
    ) INTO conflict_exists;
  END IF;
  IF conflict_exists THEN
    RAISE EXCEPTION 'CASH_DUAL_PROFILE_DENIED'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_register_assignments_dual_profile_056
  ON cash_register_assignments;
CREATE TRIGGER cash_register_assignments_dual_profile_056
BEFORE INSERT OR UPDATE ON cash_register_assignments
FOR EACH ROW EXECUTE FUNCTION prevent_dual_cash_profile_056();

DROP TRIGGER IF EXISTS cash_officer_assignments_dual_profile_056
  ON cash_officer_assignments;
CREATE TRIGGER cash_officer_assignments_dual_profile_056
BEFORE INSERT OR UPDATE ON cash_officer_assignments
FOR EACH ROW EXECUTE FUNCTION prevent_dual_cash_profile_056();

-- ---------------------------------------------------------------------------
-- 4. Secuencias separadas de ingresos y egresos (antes una sola secuencia).
-- ---------------------------------------------------------------------------
ALTER TABLE cash_cashier_sequences
  ADD COLUMN IF NOT EXISTS prefix_income varchar(12),
  ADD COLUMN IF NOT EXISTS next_income_value integer,
  ADD COLUMN IF NOT EXISTS prefix_egress varchar(12),
  ADD COLUMN IF NOT EXISTS next_egress_value integer;

DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN SELECT id FROM organizations ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    UPDATE cash_cashier_sequences
    SET prefix_income = COALESCE(prefix_income, prefix),
        next_income_value = COALESCE(next_income_value, next_value),
        prefix_egress = COALESCE(prefix_egress, 'EG'),
        next_egress_value = COALESCE(next_egress_value, 1)
    WHERE tenant_id = organization_record.id
      AND (prefix_income IS NULL OR next_income_value IS NULL
        OR prefix_egress IS NULL OR next_egress_value IS NULL);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

ALTER TABLE cash_cashier_sequences
  ALTER COLUMN prefix_income SET NOT NULL,
  ALTER COLUMN prefix_income SET DEFAULT 'CJ',
  ALTER COLUMN next_income_value SET NOT NULL,
  ALTER COLUMN next_income_value SET DEFAULT 1,
  ALTER COLUMN prefix_egress SET NOT NULL,
  ALTER COLUMN prefix_egress SET DEFAULT 'EG',
  ALTER COLUMN next_egress_value SET NOT NULL,
  ALTER COLUMN next_egress_value SET DEFAULT 1;

ALTER TABLE cash_cashier_sequences
  DROP CONSTRAINT IF EXISTS cash_cashier_sequences_prefix_income_format_056;
ALTER TABLE cash_cashier_sequences
  ADD CONSTRAINT cash_cashier_sequences_prefix_income_format_056 CHECK (
    prefix_income = upper(btrim(prefix_income)) AND prefix_income ~ '^[A-Z0-9]{1,12}$'
  );
ALTER TABLE cash_cashier_sequences
  DROP CONSTRAINT IF EXISTS cash_cashier_sequences_prefix_egress_format_056;
ALTER TABLE cash_cashier_sequences
  ADD CONSTRAINT cash_cashier_sequences_prefix_egress_format_056 CHECK (
    prefix_egress = upper(btrim(prefix_egress)) AND prefix_egress ~ '^[A-Z0-9]{1,12}$'
  );
ALTER TABLE cash_cashier_sequences
  DROP CONSTRAINT IF EXISTS cash_cashier_sequences_next_income_positive_056;
ALTER TABLE cash_cashier_sequences
  ADD CONSTRAINT cash_cashier_sequences_next_income_positive_056 CHECK (
    next_income_value >= 1
  );
ALTER TABLE cash_cashier_sequences
  DROP CONSTRAINT IF EXISTS cash_cashier_sequences_next_egress_positive_056;
ALTER TABLE cash_cashier_sequences
  ADD CONSTRAINT cash_cashier_sequences_next_egress_positive_056 CHECK (
    next_egress_value >= 1
  );

-- Columnas legadas (prefix/next_value) quedan retiradas: session_code (la
-- apertura de jornada es una recepción de fondo, un evento de ingreso) y
-- todo movimiento pasan a usar prefix_income/prefix_egress explícitamente.
ALTER TABLE cash_cashier_sequences DROP COLUMN IF EXISTS prefix;
ALTER TABLE cash_cashier_sequences DROP COLUMN IF EXISTS next_value;

-- ---------------------------------------------------------------------------
-- 5. Trazabilidad: cada movimiento/entrega/pago en efectivo conserva el
-- código de secuencia (ingreso o egreso) usado, generado en backend.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_movements ADD COLUMN IF NOT EXISTS sequence_code varchar(60);
ALTER TABLE cash_fund_deliveries ADD COLUMN IF NOT EXISTS sequence_code varchar(60);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS cash_sequence_code varchar(60);

INSERT INTO schema_migrations (version, name)
VALUES (56, 'operational_type_separation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
