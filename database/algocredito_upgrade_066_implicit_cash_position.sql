-- PrestaFlow 066: la posición de caja deja de administrarse a mano.
--
-- Hasta ahora, poner a alguien a cobrar exigía elegir una "caja" concreta
-- (Caja-1, Caja-2…). Esa entidad sigue existiendo porque la integridad de
-- sesiones, movimientos, entregas y cuadres cuelga de ella, pero nadie
-- debería tener que crearla ni escogerla: la posición operativa de un cajero
-- queda definida por empresa, sucursal, usuario cajero, sesión y fecha
-- operativa.
--
-- Este upgrade hace que la caja sea **implícita**:
--
--   1. Toda sucursal activa tiene garantizada su caja principal en su propia
--      moneda, creada por la base de datos, no por el usuario.
--   2. Una función resuelve —y crea si falta— esa caja, de modo que el
--      backend pueda asignar un cajero indicando solo la sucursal.
--   3. El disparador de siembra pasa a usar la moneda de la sucursal, no la
--      de la empresa: una sucursal en otra moneda ya no nacía sin caja.
--
-- Nada se borra ni se renombra. Las cajas existentes conservan su código, su
-- identificador y todas sus referencias históricas; las instalaciones que ya
-- crearon varias cajas por sucursal siguen pudiendo elegirlas explícitamente.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Resolución de la caja principal de una sucursal.
--
-- Devuelve la caja marcada por defecto y, si no hay ninguna, la crea. Es
-- idempotente: llamarla dos veces con los mismos datos devuelve la misma
-- caja. El bloqueo por fila de la sucursal serializa dos aperturas
-- simultáneas del mismo cajero para que no nazcan dos cajas gemelas.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION ensure_default_cash_register_066(
  target_tenant_id uuid,
  target_branch_id uuid,
  target_currency char(3),
  actor_user_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  register_id uuid;
  branch_currency char(3);
BEGIN
  SELECT branch.currency
    INTO branch_currency
  FROM branches AS branch
  WHERE branch.tenant_id = target_tenant_id
    AND branch.id = target_branch_id
  FOR UPDATE;

  IF branch_currency IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'La sucursal indicada no existe en esta empresa.';
  END IF;

  target_currency := COALESCE(target_currency, branch_currency);

  SELECT register.id
    INTO register_id
  FROM cash_registers AS register
  WHERE register.tenant_id = target_tenant_id
    AND register.branch_id = target_branch_id
    AND register.currency = target_currency
    AND register.status = 'ACTIVE'
    AND register.archived_at IS NULL
  ORDER BY register.is_default DESC, register.created_at
  LIMIT 1;

  IF register_id IS NOT NULL THEN
    RETURN register_id;
  END IF;

  INSERT INTO cash_registers (
    tenant_id, branch_id, code, name, register_type, currency,
    status, is_default, created_by
  )
  VALUES (
    target_tenant_id, target_branch_id,
    CASE
      WHEN target_currency = (
        SELECT organization.currency FROM organizations AS organization
        WHERE organization.id = target_tenant_id
      ) THEN 'PRINCIPAL'
      ELSE 'PRINCIPAL-' || target_currency
    END,
    'Caja principal', 'PHYSICAL', target_currency,
    'ACTIVE', true, actor_user_id
  )
  ON CONFLICT (tenant_id, branch_id, code) DO NOTHING
  RETURNING id INTO register_id;

  IF register_id IS NULL THEN
    -- Otra transacción la creó entre el SELECT y el INSERT.
    SELECT register.id
      INTO register_id
    FROM cash_registers AS register
    WHERE register.tenant_id = target_tenant_id
      AND register.branch_id = target_branch_id
      AND register.currency = target_currency
      AND register.status = 'ACTIVE'
      AND register.archived_at IS NULL
    ORDER BY register.is_default DESC, register.created_at
    LIMIT 1;
  END IF;

  RETURN register_id;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. Siembra por sucursal con la moneda correcta.
--
-- El 048 usaba la moneda de la empresa. Desde el 059 una sucursal puede
-- operar en otra moneda, y esas sucursales nacían sin caja: su primer cajero
-- fallaba al asignarse.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION seed_cash_register_for_branch_048()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status <> 'ACTIVE' OR NEW.archived_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  PERFORM ensure_default_cash_register_066(
    NEW.tenant_id, NEW.id, NEW.currency, NEW.created_by
  );
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------
-- 3. Reparación de instalaciones existentes.
--
-- El rol que aplica migraciones no evita la RLS, así que el contexto de
-- empresa se fija empresa por empresa antes de tocar sus filas.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  organization_record record;
  branch_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'true', true);
    PERFORM set_config('app.branch_all', 'true', true);
    PERFORM set_config('app.branch_ids', '', true);

    FOR branch_record IN
      SELECT branch.id, branch.currency, branch.created_by
      FROM branches AS branch
      WHERE branch.tenant_id = organization_record.id
        AND branch.status = 'ACTIVE'
        AND branch.archived_at IS NULL
      ORDER BY branch.id
    LOOP
      PERFORM ensure_default_cash_register_066(
        organization_record.id,
        branch_record.id,
        branch_record.currency,
        branch_record.created_by
      );
    END LOOP;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  PERFORM set_config('app.branch_scope_enabled', 'false', true);
  PERFORM set_config('app.branch_all', 'false', true);
END
$$;

-- ---------------------------------------------------------------------------
-- 4. Estado de cada secuencia del cajero.
--
-- Las dos secuencias ya eran independientes; faltaba poder suspender una sin
-- tocar la otra, y dejar constancia de quién movió el próximo número.
-- ---------------------------------------------------------------------------

ALTER TABLE cash_cashier_sequences
  ADD COLUMN IF NOT EXISTS income_status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS egress_status varchar(20) NOT NULL DEFAULT 'ACTIVE';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'cash_cashier_sequences_income_status_valid_066'
  ) THEN
    ALTER TABLE cash_cashier_sequences
      ADD CONSTRAINT cash_cashier_sequences_income_status_valid_066
      CHECK (income_status IN ('ACTIVE', 'SUSPENDED'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'cash_cashier_sequences_egress_status_valid_066'
  ) THEN
    ALTER TABLE cash_cashier_sequences
      ADD CONSTRAINT cash_cashier_sequences_egress_status_valid_066
      CHECK (egress_status IN ('ACTIVE', 'SUSPENDED'));
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 5. Un número consumido no vuelve nunca.
--
-- Configurar la secuencia desde Equipo solo puede adelantarla. Bajar el
-- próximo número reemitiría recibos ya entregados, así que la base lo impide
-- aunque la aplicación se equivoque.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION cash_cashier_sequence_monotonic_066()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.next_income_value < OLD.next_income_value THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'La secuencia de ingresos no puede retroceder: '
        || 'reutilizaría números ya emitidos.';
  END IF;
  IF NEW.next_egress_value < OLD.next_egress_value THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'La secuencia de egresos no puede retroceder: '
        || 'reutilizaría números ya emitidos.';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS cash_cashier_sequence_monotonic_066
  ON cash_cashier_sequences;
CREATE TRIGGER cash_cashier_sequence_monotonic_066
BEFORE UPDATE ON cash_cashier_sequences
FOR EACH ROW
EXECUTE FUNCTION cash_cashier_sequence_monotonic_066();

INSERT INTO schema_migrations (version, name)
VALUES (66, 'implicit_cash_position')
ON CONFLICT (version) DO NOTHING;

COMMIT;
