-- AlgoCrédito 132: función operativa única e identidad permanente de Cajero.
-- RBAC permanece independiente. Tablas de Caja/Cartera conservan su historia;
-- esta tabla es la proyección canónica de función efectiva.
\set ON_ERROR_STOP on
BEGIN;

-- Repetir preflight dentro de transacción: nunca confiar solo en ejecución
-- manual previa.
DO $$
DECLARE conflicto record;
BEGIN
  SELECT * INTO conflicto FROM (
    WITH funciones AS (
      SELECT tenant_id, cashier_user_id AS user_id, 'CASHIER'::text AS function_code,
             effective_from, effective_until
        FROM cash_register_assignments WHERE status = 'ACTIVE'
      UNION ALL
      SELECT tenant_id, officer_user_id, 'CASH_OFFICER', effective_from, effective_until
        FROM cash_officer_assignments WHERE status = 'ACTIVE'
      UNION ALL
      SELECT tenant_id, officer_user_id, 'BUSINESS_OFFICER', effective_from, effective_until
        FROM business_officer_assignments WHERE status = 'ACTIVE'
    )
    SELECT a.tenant_id, a.user_id, a.function_code AS function_a,
           b.function_code AS function_b
      FROM funciones a JOIN funciones b
        ON b.tenant_id = a.tenant_id AND b.user_id = a.user_id
       AND a.function_code < b.function_code
       AND daterange(a.effective_from, COALESCE(a.effective_until + 1, 'infinity'::date), '[)')
           && daterange(b.effective_from, COALESCE(b.effective_until + 1, 'infinity'::date), '[)')
    LIMIT 1
  ) detalle;
  IF FOUND THEN
    RAISE EXCEPTION 'OPERATIONAL_FUNCTION_CONFLICT_132'
      USING ERRCODE = 'P0001', DETAIL = format('tenant=%s user=%s functions=%s/%s',
        conflicto.tenant_id, conflicto.user_id, conflicto.function_a, conflicto.function_b);
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS operational_function_assignments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  function_code varchar(24) NOT NULL,
  branch_id uuid,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  effective_until date,
  reason varchar(1000) NOT NULL,
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_by uuid,
  ended_at timestamptz,
  ended_reason varchar(1000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT operational_function_assignment_user_fk_132
    FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT operational_function_assignment_branch_fk_132
    FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT operational_function_assignment_actor_fk_132
    FOREIGN KEY (tenant_id, assigned_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT operational_function_assignment_ended_by_fk_132
    FOREIGN KEY (tenant_id, ended_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT operational_function_assignment_function_132 CHECK (
    function_code IN ('GENERAL', 'CASHIER', 'CASH_OFFICER', 'BUSINESS_OFFICER')
  ),
  CONSTRAINT operational_function_assignment_status_132 CHECK (
    status IN ('ACTIVE', 'INACTIVE')
  ),
  CONSTRAINT operational_function_assignment_branch_132 CHECK (
    (function_code = 'GENERAL' AND branch_id IS NULL)
    OR (function_code IN ('CASHIER', 'CASH_OFFICER') AND branch_id IS NOT NULL)
    OR function_code = 'BUSINESS_OFFICER'
  ),
  CONSTRAINT operational_function_assignment_dates_132 CHECK (
    effective_until IS NULL OR effective_until >= effective_from
  ),
  CONSTRAINT operational_function_assignment_reason_132 CHECK (length(btrim(reason)) >= 5),
  CONSTRAINT operational_function_assignment_end_state_132 CHECK (
    (status = 'ACTIVE' AND ended_by IS NULL AND ended_at IS NULL AND ended_reason IS NULL)
    OR (status = 'INACTIVE' AND ended_by IS NOT NULL AND ended_at IS NOT NULL
        AND ended_reason IS NOT NULL AND length(btrim(ended_reason)) >= 5)
  )
);

CREATE INDEX IF NOT EXISTS operational_function_assignments_lookup_132
  ON operational_function_assignments (tenant_id, user_id, status, effective_from);

-- Advisory lock por tenant/person + overlap check: concurrency-safe sin
-- depender de extensión opcional btree_gist.
CREATE OR REPLACE FUNCTION operational_function_assignment_guard_132()
RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'ACTIVE' THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended(NEW.tenant_id::text || ':' || NEW.user_id::text, 0)
    );
    IF EXISTS (
      SELECT 1
        FROM operational_function_assignments current_assignment
       WHERE current_assignment.tenant_id = NEW.tenant_id
         AND current_assignment.user_id = NEW.user_id
         AND current_assignment.status = 'ACTIVE'
         AND current_assignment.id <> NEW.id
         AND daterange(current_assignment.effective_from,
                       COALESCE(current_assignment.effective_until + 1, 'infinity'::date), '[)')
             && daterange(NEW.effective_from,
                          COALESCE(NEW.effective_until + 1, 'infinity'::date), '[)')
    ) THEN
      RAISE EXCEPTION 'OPERATIONAL_FUNCTION_OVERLAP_132'
        USING ERRCODE = '23P01',
              DETAIL = 'Una persona solo puede tener una función operativa efectiva en un intervalo.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS operational_function_assignment_guard_132
  ON operational_function_assignments;
CREATE TRIGGER operational_function_assignment_guard_132
BEFORE INSERT OR UPDATE ON operational_function_assignments
FOR EACH ROW EXECUTE FUNCTION operational_function_assignment_guard_132();

DROP TRIGGER IF EXISTS operational_function_assignments_updated_at_132
  ON operational_function_assignments;
CREATE TRIGGER operational_function_assignments_updated_at_132
BEFORE UPDATE ON operational_function_assignments
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Identidad humana permanente de Cajero, separada de asignaciones y de
-- secuencias de recibos/movimientos.
CREATE TABLE IF NOT EXISTS cashier_identity_counters_132 (
  tenant_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE RESTRICT,
  next_value integer NOT NULL DEFAULT 1,
  CONSTRAINT cashier_identity_counter_positive_132 CHECK (next_value BETWEEN 1 AND 1000000)
);

CREATE TABLE IF NOT EXISTS cashier_identities_132 (
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  cashier_code varchar(9) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, user_id),
  UNIQUE (tenant_id, cashier_code),
  CONSTRAINT cashier_identity_user_fk_132
    FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cashier_identity_code_132 CHECK (cashier_code ~ '^CJ-[0-9]{6}$')
);

CREATE OR REPLACE FUNCTION ensure_cashier_identity_132(
  p_tenant_id uuid,
  p_user_id uuid
) RETURNS varchar AS $$
DECLARE
  existing_code varchar(9);
  value_to_use integer;
  generated_code varchar(9);
BEGIN
  SELECT cashier_code INTO existing_code
    FROM cashier_identities_132
   WHERE tenant_id = p_tenant_id AND user_id = p_user_id
   FOR UPDATE;
  IF existing_code IS NOT NULL THEN RETURN existing_code; END IF;

  INSERT INTO cashier_identity_counters_132(tenant_id, next_value)
  VALUES (p_tenant_id, 1)
  ON CONFLICT (tenant_id) DO NOTHING;
  SELECT next_value INTO value_to_use
    FROM cashier_identity_counters_132
   WHERE tenant_id = p_tenant_id
   FOR UPDATE;
  IF value_to_use > 999999 THEN
    RAISE EXCEPTION 'CASHIER_IDENTITY_SEQUENCE_EXHAUSTED_132' USING ERRCODE = '22003';
  END IF;
  generated_code := 'CJ-' || lpad(value_to_use::text, 6, '0');
  INSERT INTO cashier_identities_132(tenant_id, user_id, cashier_code)
  VALUES (p_tenant_id, p_user_id, generated_code);
  UPDATE cashier_identity_counters_132
     SET next_value = value_to_use + 1
   WHERE tenant_id = p_tenant_id;
  RETURN generated_code;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- RLS tenant + branch scope. General no tiene sucursal operativa.
ALTER TABLE operational_function_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE operational_function_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON operational_function_assignments;
CREATE POLICY tenant_isolation ON operational_function_assignments
USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS branch_scope_restriction_132 ON operational_function_assignments;
CREATE POLICY branch_scope_restriction_132 ON operational_function_assignments
AS RESTRICTIVE
USING (branch_id IS NULL OR branch_scope_allows_043(branch_id))
WITH CHECK (branch_id IS NULL OR branch_scope_allows_043(branch_id));

ALTER TABLE cashier_identity_counters_132 ENABLE ROW LEVEL SECURITY;
ALTER TABLE cashier_identity_counters_132 FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cashier_identity_counters_132;
CREATE POLICY tenant_isolation ON cashier_identity_counters_132
USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE cashier_identities_132 ENABLE ROW LEVEL SECURITY;
ALTER TABLE cashier_identities_132 FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cashier_identities_132;
CREATE POLICY tenant_isolation ON cashier_identities_132
USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- La migración es una operación administrativa de backfill. Se conserva RLS
-- habilitado y FORCE se restaura inmediatamente después; no se expone a la
-- aplicación ni se usa como vía de acceso normal.
ALTER TABLE operational_function_assignments NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cashier_identity_counters_132 NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cashier_identities_132 NO FORCE ROW LEVEL SECURITY;

-- Legacy projection accepts new canonical function; canonical table remains
-- authority for effective function.
ALTER TABLE memberships DROP CONSTRAINT IF EXISTS memberships_operational_type_valid_056;
ALTER TABLE memberships DROP CONSTRAINT IF EXISTS memberships_operational_type_valid_132;
ALTER TABLE memberships ADD CONSTRAINT memberships_operational_type_valid_132 CHECK (
  operational_type IN ('GENERAL', 'CASHIER', 'CASH_OFFICER', 'BUSINESS_OFFICER')
);

-- Preserve historical assignments from each domain. IDs stay new because the
-- old tables remain domain-owned historical evidence.
INSERT INTO operational_function_assignments (
  tenant_id, user_id, function_code, branch_id, status, effective_from,
  effective_until, reason, assigned_by, assigned_at, ended_by, ended_at, ended_reason
)
SELECT tenant_id, cashier_user_id, 'CASHIER', branch_id, status,
       effective_from, COALESCE(effective_until, disabled_at::date), reason,
       assigned_by, assigned_at, disabled_by, disabled_at, disabled_reason
  FROM cash_register_assignments
ON CONFLICT DO NOTHING;

INSERT INTO operational_function_assignments (
  tenant_id, user_id, function_code, branch_id, status, effective_from,
  effective_until, reason, assigned_by, assigned_at, ended_by, ended_at, ended_reason
)
SELECT tenant_id, officer_user_id, 'CASH_OFFICER', branch_id, status,
       effective_from, COALESCE(effective_until, disabled_at::date), reason,
       assigned_by, assigned_at, disabled_by, disabled_at, disabled_reason
  FROM cash_officer_assignments
ON CONFLICT DO NOTHING;

INSERT INTO operational_function_assignments (
  tenant_id, user_id, function_code, branch_id, status, effective_from,
  effective_until, reason, assigned_by, assigned_at, ended_by, ended_at,
  ended_reason
)
SELECT tenant_id, officer_user_id, 'BUSINESS_OFFICER', NULL, status,
       effective_from, COALESCE(effective_until, disabled_at::date), reason,
       assigned_by, assigned_at, disabled_by, disabled_at, disabled_reason
  FROM business_officer_assignments
ON CONFLICT DO NOTHING;

-- Users without active specialized function get explicit GENERAL. Existing
-- specialized active assignment wins; no role/permission inference.
INSERT INTO operational_function_assignments (
  tenant_id, user_id, function_code, status, effective_from, reason, assigned_by
)
SELECT m.tenant_id, m.user_id, 'GENERAL', 'ACTIVE', CURRENT_DATE,
       'Función general inicial del modelo 132', m.user_id
  FROM memberships m
 WHERE NOT EXISTS (
   SELECT 1 FROM operational_function_assignments a
    WHERE a.tenant_id = m.tenant_id AND a.user_id = m.user_id AND a.status = 'ACTIVE'
 )
ON CONFLICT DO NOTHING;

UPDATE memberships m
   SET operational_type = COALESCE(active.function_code, 'GENERAL')
  FROM (
    SELECT DISTINCT ON (tenant_id, user_id) tenant_id, user_id, function_code
      FROM operational_function_assignments
     WHERE status = 'ACTIVE'
     ORDER BY tenant_id, user_id, effective_from DESC, assigned_at DESC
  ) active
 WHERE active.tenant_id = m.tenant_id AND active.user_id = m.user_id;

-- Existing Cajeros preserve one identity forever; deterministic backfill by
-- earliest assignment, then user UUID. New identities use locked counter.
DO $$
DECLARE empresa record; persona record; n integer;
BEGIN
  FOR empresa IN SELECT id FROM organizations ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    INSERT INTO cashier_identity_counters_132(tenant_id, next_value)
    VALUES (empresa.id, 1) ON CONFLICT (tenant_id) DO NOTHING;
    n := 0;
    FOR persona IN
      SELECT DISTINCT ON (a.user_id) a.user_id
        FROM operational_function_assignments a
       WHERE a.tenant_id = empresa.id AND a.function_code = 'CASHIER'
       ORDER BY a.user_id, a.effective_from, a.assigned_at
    LOOP
      IF NOT EXISTS (SELECT 1 FROM cashier_identities_132 i
                      WHERE i.tenant_id = empresa.id AND i.user_id = persona.user_id) THEN
        n := n + 1;
        IF n > 999999 THEN RAISE EXCEPTION 'CASHIER_IDENTITY_SEQUENCE_EXHAUSTED_132'; END IF;
        INSERT INTO cashier_identities_132(tenant_id, user_id, cashier_code)
        VALUES (empresa.id, persona.user_id, 'CJ-' || lpad(n::text, 6, '0'));
      END IF;
    END LOOP;
    UPDATE cashier_identity_counters_132 SET next_value = GREATEST(next_value, n + 1)
     WHERE tenant_id = empresa.id;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

ALTER TABLE operational_function_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE cashier_identity_counters_132 FORCE ROW LEVEL SECURITY;
ALTER TABLE cashier_identities_132 FORCE ROW LEVEL SECURITY;

INSERT INTO schema_migrations(version, name)
VALUES (132, 'operational_function_and_cashier_identity')
ON CONFLICT (version) DO NOTHING;
COMMIT;
