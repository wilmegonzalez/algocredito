-- PrestaFlow 070: función operativa "Oficial de negocios", historial de
-- responsables y transferencia de cartera.
--
-- Problema que corrige
-- --------------------
-- Hasta ahora, quién podía recibir clientes o préstamos se deducía del rol
-- (`roles.code = 'COLLECTOR'`) o de un permiso suelto (`portfolio.assigned`).
-- Eso mezcla dos cosas distintas:
--
--   * Los **roles y permisos** dicen qué acciones puede ejecutar alguien.
--   * La **función operativa** dice si ese alguien es responsable de cartera.
--
-- Con el modelo anterior, cambiar un rol borraba al usuario de los selectores
-- de oficial aunque siguiera atendiendo a sus clientes, y cualquier rol con
-- `portfolio.assigned` aparecía como candidato a recibir cartera sin que
-- nadie lo hubiera nombrado oficial.
--
-- Esta migración separa ambos ejes. La función operativa de negocio pasa a
-- ser una asignación explícita y auditada, igual que ya lo eran Cajero
-- (`cash_register_assignments`) y Oficial de caja (`cash_officer_assignments`).
--
-- Por qué una tabla nueva y no una columna en `memberships`
-- ---------------------------------------------------------
-- `memberships.operational_type` es un único valor (General/Cajero/Oficial de
-- caja) y esa exclusividad es deliberada: separa funciones de caja
-- incompatibles entre sí. Oficial de negocios es un eje **independiente**: un
-- cajero de una empresa pequeña también puede llevar cartera. Modelarlo como
-- otro valor de la misma columna haría imposible esa combinación legítima y
-- rompería la incompatibilidad Cajero/Oficial de caja que ya se aplica.
--
-- Las sucursales donde puede recibir cartera **no** se duplican aquí: son las
-- que ya tiene autorizadas en `user_branch_assignments`.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Asignación operativa de Oficial de negocios.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business_officer_assignments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  officer_user_id uuid NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  reason varchar(1000) NOT NULL,
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  effective_until date,
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  disabled_by uuid,
  disabled_at timestamptz,
  disabled_reason varchar(1000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT business_officer_assignments_officer_membership_fk_070
    FOREIGN KEY (tenant_id, officer_user_id)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT business_officer_assignments_assigned_by_membership_fk_070
    FOREIGN KEY (tenant_id, assigned_by)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT business_officer_assignments_disabled_by_membership_fk_070
    FOREIGN KEY (tenant_id, disabled_by)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT business_officer_assignments_status_valid_070 CHECK (
    status IN ('ACTIVE', 'INACTIVE')
  ),
  CONSTRAINT business_officer_assignments_reason_valid_070 CHECK (
    length(btrim(reason)) >= 5
  ),
  CONSTRAINT business_officer_assignments_disabled_state_070 CHECK (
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
  CONSTRAINT business_officer_assignments_vigencia_070 CHECK (
    effective_until IS NULL OR effective_until >= effective_from
  )
);

-- Un usuario tiene como máximo una asignación activa. Retirarlo la
-- desactiva; nunca la borra, para que el historial quede completo.
CREATE UNIQUE INDEX IF NOT EXISTS business_officer_assignments_one_active_070
  ON business_officer_assignments (tenant_id, officer_user_id)
  WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS business_officer_assignments_lookup_070
  ON business_officer_assignments (tenant_id, status, officer_user_id);

DROP TRIGGER IF EXISTS business_officer_assignments_updated_at
  ON business_officer_assignments;
CREATE TRIGGER business_officer_assignments_updated_at
BEFORE UPDATE ON business_officer_assignments
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE business_officer_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_officer_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON business_officer_assignments;
CREATE POLICY tenant_isolation ON business_officer_assignments
USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Sin política restrictiva por sucursal a propósito: el perfil pertenece al
-- usuario, no a una sucursal. Sus sucursales autorizadas ya viven en
-- `user_branch_assignments`, que sí está acotada. Ponerla aquí escondería el
-- perfil de un administrador con alcance de una sola sucursal.

-- ---------------------------------------------------------------------------
-- 2. Historial de responsables (clientes y préstamos en una sola traza).
--
-- `loan_portfolio_assignments` (migración 034) ya guarda asignaciones, pero
-- exige `job_id`: es la traza de las campañas de segmentación, no del
-- responsable de un expediente. Esta tabla es la traza del oficial de
-- registro, que también cubre clientes y las asignaciones hechas a mano.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS portfolio_officer_history (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entity_kind varchar(10) NOT NULL,
  client_id uuid,
  loan_id uuid,
  branch_id uuid NOT NULL,
  previous_officer_user_id uuid,
  officer_user_id uuid,
  transfer_id uuid,
  starts_on date NOT NULL DEFAULT CURRENT_DATE,
  ends_on date,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  reason varchar(1000) NOT NULL,
  changed_by uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_by uuid,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT portfolio_officer_history_kind_valid_070 CHECK (
    entity_kind IN ('CLIENT', 'LOAN')
  ),
  CONSTRAINT portfolio_officer_history_target_valid_070 CHECK (
    (entity_kind = 'CLIENT' AND client_id IS NOT NULL AND loan_id IS NULL)
    OR
    (entity_kind = 'LOAN' AND loan_id IS NOT NULL AND client_id IS NOT NULL)
  ),
  CONSTRAINT portfolio_officer_history_status_valid_070 CHECK (
    status IN ('ACTIVE', 'ENDED')
  ),
  CONSTRAINT portfolio_officer_history_ended_state_070 CHECK (
    (status = 'ACTIVE' AND ends_on IS NULL AND ended_at IS NULL AND ended_by IS NULL)
    OR
    (status = 'ENDED' AND ends_on IS NOT NULL AND ended_at IS NOT NULL)
  ),
  CONSTRAINT portfolio_officer_history_period_valid_070 CHECK (
    ends_on IS NULL OR ends_on >= starts_on
  ),
  CONSTRAINT portfolio_officer_history_reason_valid_070 CHECK (
    length(btrim(reason)) >= 5
  ),
  CONSTRAINT portfolio_officer_history_client_fk_070
    FOREIGN KEY (tenant_id, client_id)
    REFERENCES clients (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT portfolio_officer_history_loan_fk_070
    FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT portfolio_officer_history_branch_fk_070
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT portfolio_officer_history_officer_membership_fk_070
    FOREIGN KEY (tenant_id, officer_user_id)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT portfolio_officer_history_previous_membership_fk_070
    FOREIGN KEY (tenant_id, previous_officer_user_id)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT portfolio_officer_history_changed_by_membership_fk_070
    FOREIGN KEY (tenant_id, changed_by)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT portfolio_officer_history_ended_by_membership_fk_070
    FOREIGN KEY (tenant_id, ended_by)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT
);

-- Un solo tramo vigente por expediente: el historial es una línea de tiempo
-- sin solapes, no una pila de filas sueltas.
CREATE UNIQUE INDEX IF NOT EXISTS portfolio_officer_history_one_active_client_070
  ON portfolio_officer_history (tenant_id, client_id)
  WHERE status = 'ACTIVE' AND entity_kind = 'CLIENT';
CREATE UNIQUE INDEX IF NOT EXISTS portfolio_officer_history_one_active_loan_070
  ON portfolio_officer_history (tenant_id, loan_id)
  WHERE status = 'ACTIVE' AND entity_kind = 'LOAN';
CREATE INDEX IF NOT EXISTS portfolio_officer_history_client_timeline_070
  ON portfolio_officer_history (tenant_id, client_id, starts_on DESC);
CREATE INDEX IF NOT EXISTS portfolio_officer_history_loan_timeline_070
  ON portfolio_officer_history (tenant_id, loan_id, starts_on DESC);
CREATE INDEX IF NOT EXISTS portfolio_officer_history_officer_070
  ON portfolio_officer_history (tenant_id, officer_user_id, status);
CREATE INDEX IF NOT EXISTS portfolio_officer_history_transfer_070
  ON portfolio_officer_history (tenant_id, transfer_id);

ALTER TABLE portfolio_officer_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE portfolio_officer_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON portfolio_officer_history;
CREATE POLICY tenant_isolation ON portfolio_officer_history
USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS branch_scope_restriction_070 ON portfolio_officer_history;
CREATE POLICY branch_scope_restriction_070 ON portfolio_officer_history
AS RESTRICTIVE
USING (branch_scope_allows_043(branch_id))
WITH CHECK (branch_scope_allows_043(branch_id));

-- ---------------------------------------------------------------------------
-- 3. Transferencias de cartera (la operación completa, no cada expediente).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS portfolio_transfers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  idempotency_key varchar(120) NOT NULL,
  source_officer_user_id uuid NOT NULL,
  target_officer_user_id uuid NOT NULL,
  scope varchar(20) NOT NULL,
  branch_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  reason varchar(1000) NOT NULL,
  authorized_by uuid NOT NULL,
  operational_date date NOT NULL,
  clients_transferred integer NOT NULL DEFAULT 0,
  loans_transferred integer NOT NULL DEFAULT 0,
  promises_transferred integer NOT NULL DEFAULT 0,
  actions_transferred integer NOT NULL DEFAULT 0,
  status varchar(20) NOT NULL DEFAULT 'COMPLETED',
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT portfolio_transfers_scope_valid_070 CHECK (
    scope IN ('ALL', 'BRANCH', 'SELECTION')
  ),
  CONSTRAINT portfolio_transfers_status_valid_070 CHECK (
    status IN ('COMPLETED', 'FAILED')
  ),
  CONSTRAINT portfolio_transfers_reason_valid_070 CHECK (
    length(btrim(reason)) >= 5
  ),
  CONSTRAINT portfolio_transfers_distinct_officers_070 CHECK (
    source_officer_user_id <> target_officer_user_id
  ),
  CONSTRAINT portfolio_transfers_counts_valid_070 CHECK (
    clients_transferred >= 0 AND loans_transferred >= 0
    AND promises_transferred >= 0 AND actions_transferred >= 0
  ),
  CONSTRAINT portfolio_transfers_result_object_070 CHECK (
    jsonb_typeof(result) = 'object'
  ),
  CONSTRAINT portfolio_transfers_source_membership_fk_070
    FOREIGN KEY (tenant_id, source_officer_user_id)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT portfolio_transfers_target_membership_fk_070
    FOREIGN KEY (tenant_id, target_officer_user_id)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT portfolio_transfers_authorized_by_membership_fk_070
    FOREIGN KEY (tenant_id, authorized_by)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS portfolio_transfers_source_070
  ON portfolio_transfers (tenant_id, source_officer_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS portfolio_transfers_target_070
  ON portfolio_transfers (tenant_id, target_officer_user_id, created_at DESC);

ALTER TABLE portfolio_officer_history
  DROP CONSTRAINT IF EXISTS portfolio_officer_history_transfer_fk_070;
ALTER TABLE portfolio_officer_history
  ADD CONSTRAINT portfolio_officer_history_transfer_fk_070
    FOREIGN KEY (tenant_id, transfer_id)
    REFERENCES portfolio_transfers (tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE portfolio_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE portfolio_transfers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON portfolio_transfers;
CREATE POLICY tenant_isolation ON portfolio_transfers
USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 4. Revisión administrativa del backfill.
--
-- Quien parecía cobrador por su rol pero no tiene cartera asignada **no**
-- recibe el perfil automáticamente: se anota aquí para que la empresa
-- decida. Inventar la función operativa de alguien es peor que dejarla
-- vacía.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business_officer_backfill_review (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  signal varchar(60) NOT NULL,
  role_codes text[] NOT NULL DEFAULT '{}'::text[],
  clients_assigned integer NOT NULL DEFAULT 0,
  active_loans_assigned integer NOT NULL DEFAULT 0,
  resolution varchar(20) NOT NULL DEFAULT 'PENDING',
  resolved_by uuid,
  resolved_at timestamptz,
  notes varchar(1000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, user_id),
  CONSTRAINT business_officer_backfill_review_resolution_valid_070 CHECK (
    resolution IN ('PENDING', 'APPROVED', 'DISMISSED')
  ),
  CONSTRAINT business_officer_backfill_review_user_membership_fk_070
    FOREIGN KEY (tenant_id, user_id)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT business_officer_backfill_review_resolved_by_membership_fk_070
    FOREIGN KEY (tenant_id, resolved_by)
    REFERENCES memberships (tenant_id, user_id) ON DELETE RESTRICT
);

ALTER TABLE business_officer_backfill_review ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_officer_backfill_review FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON business_officer_backfill_review;
CREATE POLICY tenant_isolation ON business_officer_backfill_review
USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 5. Elegibilidad: una sola definición, consultable desde SQL.
--
-- No es SECURITY DEFINER. `FORCE ROW LEVEL SECURITY` no se salta ni siendo
-- dueño de la tabla, así que declararla SECURITY DEFINER daría una falsa
-- sensación de privilegio y devolvería cero filas. Corre con los permisos de
-- quien llama, dentro de su contexto de tenant.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION business_officer_is_eligible_070(
  target_tenant_id uuid,
  target_user_id uuid,
  target_branch_id uuid DEFAULT NULL
) RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM business_officer_assignments AS assignment
    JOIN memberships AS member
      ON member.tenant_id = assignment.tenant_id
     AND member.user_id = assignment.officer_user_id
    JOIN users AS account ON account.id = member.user_id
    WHERE assignment.tenant_id = target_tenant_id
      AND assignment.officer_user_id = target_user_id
      AND assignment.status = 'ACTIVE'
      AND assignment.effective_from <= CURRENT_DATE
      AND (assignment.effective_until IS NULL
           OR assignment.effective_until >= CURRENT_DATE)
      AND member.is_active = true
      AND account.is_active = true
      AND (
        target_branch_id IS NULL
        OR EXISTS (
          SELECT 1 FROM user_branch_assignments AS branch_link
          WHERE branch_link.tenant_id = target_tenant_id
            AND branch_link.user_id = target_user_id
            AND branch_link.branch_id = target_branch_id
            AND branch_link.revoked_at IS NULL
        )
      )
  )
$$;

COMMENT ON FUNCTION business_officer_is_eligible_070(uuid, uuid, uuid) IS
  'Elegibilidad para recibir cartera: perfil Oficial de negocios activo y '
  'vigente, cuenta activa y autorización de sucursal. Nunca mira roles ni '
  'permisos: eso decide qué puede hacer, no de quién es responsable.';

-- ---------------------------------------------------------------------------
-- 6. Backfill seguro, por tenant.
--
-- El rol de migración no tiene BYPASSRLS y estas tablas fuerzan RLS, así que
-- cada empresa se procesa dentro de su propio contexto (mismo patrón que las
-- migraciones 049, 052, 055 y 056).
--
-- Inequívoco  = el usuario **ya tiene cartera asignada**. No se está
--               adivinando su función: se está registrando la que ejerce.
-- Ambiguo     = parece cobrador por su rol o permiso, pero no tiene cartera.
--               Va al informe de revisión, sin perfil.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  organization_record record;
  owner_user_id uuid;
BEGIN
  FOR organization_record IN SELECT id FROM organizations ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);

    SELECT member.user_id INTO owner_user_id
    FROM memberships AS member
    JOIN roles AS role
      ON role.tenant_id = member.tenant_id AND role.id = member.role_id
    WHERE member.tenant_id = organization_record.id
      AND role.is_owner = true
    ORDER BY member.created_at
    LIMIT 1;

    IF owner_user_id IS NULL THEN
      CONTINUE;
    END IF;

    -- 6.1 Perfil para quien ya lleva cartera.
    INSERT INTO business_officer_assignments (
      tenant_id, officer_user_id, status, reason, effective_from, assigned_by
    )
    SELECT organization_record.id, holder.user_id, 'ACTIVE',
           'Migración 070: ya era responsable de cartera antes de existir el '
           || 'perfil de Oficial de negocios.',
           CURRENT_DATE, owner_user_id
    FROM (
      SELECT DISTINCT member.user_id
      FROM memberships AS member
      WHERE member.tenant_id = organization_record.id
        AND member.is_active = true
        AND (
          EXISTS (
            SELECT 1 FROM clients
            WHERE tenant_id = organization_record.id
              AND assigned_to = member.user_id
              AND is_archived = false
          )
          OR EXISTS (
            SELECT 1 FROM loans
            WHERE tenant_id = organization_record.id
              AND assigned_to = member.user_id
          )
        )
    ) AS holder
    ON CONFLICT DO NOTHING;

    -- 6.2 Informe de revisión para los casos ambiguos.
    INSERT INTO business_officer_backfill_review (
      tenant_id, user_id, signal, role_codes,
      clients_assigned, active_loans_assigned
    )
    SELECT organization_record.id, candidate.user_id,
           'ROLE_OR_PERMISSION_ONLY', candidate.role_codes, 0, 0
    FROM (
      SELECT member.user_id,
             array_agg(DISTINCT role.code) AS role_codes
      FROM memberships AS member
      JOIN roles AS role
        ON role.tenant_id = member.tenant_id AND role.id = member.role_id
      WHERE member.tenant_id = organization_record.id
        AND member.is_active = true
        AND (role.code = 'COLLECTOR'
             OR 'portfolio.assigned' = ANY(role.permissions))
        AND NOT EXISTS (
          SELECT 1 FROM business_officer_assignments AS existing
          WHERE existing.tenant_id = organization_record.id
            AND existing.officer_user_id = member.user_id
        )
      GROUP BY member.user_id
    ) AS candidate
    ON CONFLICT (tenant_id, user_id) DO NOTHING;

    -- 6.3 Historial inicial: el responsable actual pasa a ser el primer
    -- tramo vigente. Sin esto, el historial nacería vacío y la asignación
    -- vigente no tendría de dónde venir.
    INSERT INTO portfolio_officer_history (
      tenant_id, entity_kind, client_id, loan_id, branch_id,
      previous_officer_user_id, officer_user_id, starts_on, status,
      reason, changed_by, changed_at
    )
    SELECT organization_record.id, 'CLIENT', customer.id, NULL,
           customer.servicing_branch_id, NULL, customer.assigned_to,
           customer.created_at::date, 'ACTIVE',
           'Registro inicial del historial de responsables (migración 070).',
           owner_user_id, customer.created_at
    FROM clients AS customer
    WHERE customer.tenant_id = organization_record.id
      AND customer.assigned_to IS NOT NULL
    ON CONFLICT DO NOTHING;

    INSERT INTO portfolio_officer_history (
      tenant_id, entity_kind, client_id, loan_id, branch_id,
      previous_officer_user_id, officer_user_id, starts_on, status,
      reason, changed_by, changed_at
    )
    SELECT organization_record.id, 'LOAN', loan.client_id, loan.id,
           loan.servicing_branch_id, NULL, loan.assigned_to,
           loan.created_at::date, 'ACTIVE',
           'Registro inicial del historial de responsables (migración 070).',
           owner_user_id, loan.created_at
    FROM loans AS loan
    WHERE loan.tenant_id = organization_record.id
      AND loan.assigned_to IS NOT NULL
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  PERFORM set_config('app.branch_scope_enabled', 'false', true);
END
$$;

-- ---------------------------------------------------------------------------
-- 7. Barrera en base de datos: quien recibe cartera debe ser elegible.
--
-- La aplicación ya lo valida; esto lo vuelve imposible de saltar por otra
-- vía. Solo mira asignaciones **nuevas o cambiadas**: no invalida los datos
-- históricos ya escritos ni los que quedaron sin oficial.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION enforce_portfolio_officer_eligibility_070()
RETURNS trigger AS $$
DECLARE
  target_branch uuid;
BEGIN
  IF NEW.assigned_to IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to THEN
    RETURN NEW;
  END IF;

  target_branch := NEW.servicing_branch_id;

  IF NOT business_officer_is_eligible_070(NEW.tenant_id, NEW.assigned_to, target_branch) THEN
    RAISE EXCEPTION 'PORTFOLIO_OFFICER_NOT_ELIGIBLE'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS clients_portfolio_officer_eligibility_070 ON clients;
CREATE TRIGGER clients_portfolio_officer_eligibility_070
BEFORE INSERT OR UPDATE OF assigned_to ON clients
FOR EACH ROW EXECUTE FUNCTION enforce_portfolio_officer_eligibility_070();

DROP TRIGGER IF EXISTS loans_portfolio_officer_eligibility_070 ON loans;
CREATE TRIGGER loans_portfolio_officer_eligibility_070
BEFORE INSERT OR UPDATE OF assigned_to ON loans
FOR EACH ROW EXECUTE FUNCTION enforce_portfolio_officer_eligibility_070();

INSERT INTO schema_migrations (version, name)
VALUES (70, 'business_officer_and_portfolio_transfer')
ON CONFLICT (version) DO NOTHING;

COMMIT;
