-- PrestaFlow 061: arqueos sorpresa de cajeros, oficiales de caja y bóvedas.
--
-- Un supervisor autorizado solicita un conteo físico sin cerrar la jornada. El
-- arqueo bloquea temporalmente nuevas operaciones sobre el objetivo mientras
-- se cuenta, compara el efectivo esperado contra el declarado por moneda y
-- denominación, y envía cualquier diferencia al flujo existente de sobrantes y
-- faltantes. Nunca corrige movimientos confirmados.
BEGIN;

CREATE TABLE IF NOT EXISTS cash_audits (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  audit_code varchar(40) NOT NULL,
  audit_type varchar(20) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'OPEN',
  result varchar(20),

  branch_id uuid NOT NULL,
  vault_id uuid,
  cash_register_id uuid,
  cash_session_id uuid,
  custodian_user_id uuid,
  currency char(3) NOT NULL,
  operational_date date NOT NULL,

  -- La hora la fija el backend con CURRENT_TIMESTAMP: el objetivo del arqueo
  -- nunca la conoce por anticipado ni puede influir en ella.
  started_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  declared_at timestamptz,
  resolved_at timestamptz,

  -- Bloqueo temporal de nuevas operaciones mientras se cuenta.
  operations_locked boolean NOT NULL DEFAULT true,
  lock_released_at timestamptz,

  expected_amount numeric(18,2),
  declared_amount numeric(18,2),
  difference_amount numeric(18,2),

  observations varchar(2000),
  evidence_urls uuid[] NOT NULL DEFAULT '{}',
  resolution_notes varchar(2000),

  requested_by uuid NOT NULL,
  declared_by uuid,
  resolved_by uuid,
  reauthenticated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  difference_id uuid,
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_audits_code_unique_061 UNIQUE (tenant_id, audit_code),
  CONSTRAINT cash_audits_idempotency_unique_061
    UNIQUE (tenant_id, requested_by, idempotency_key),
  CONSTRAINT cash_audits_branch_fk_061
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_audits_vault_fk_061
    FOREIGN KEY (tenant_id, vault_id)
    REFERENCES cash_branch_vaults(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_audits_register_fk_061
    FOREIGN KEY (tenant_id, cash_register_id)
    REFERENCES cash_registers(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_audits_session_fk_061
    FOREIGN KEY (tenant_id, cash_session_id)
    REFERENCES cash_sessions(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_audits_custodian_membership_fk_061
    FOREIGN KEY (tenant_id, custodian_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_audits_requested_by_membership_fk_061
    FOREIGN KEY (tenant_id, requested_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_audits_declared_by_membership_fk_061
    FOREIGN KEY (tenant_id, declared_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_audits_resolved_by_membership_fk_061
    FOREIGN KEY (tenant_id, resolved_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,

  CONSTRAINT cash_audits_type_valid_061 CHECK (
    audit_type IN ('CASHIER', 'OFFICER', 'VAULT')
  ),
  CONSTRAINT cash_audits_status_valid_061 CHECK (
    status IN ('OPEN', 'DECLARED', 'RESOLVED', 'CANCELLED')
  ),
  CONSTRAINT cash_audits_result_valid_061 CHECK (
    result IS NULL OR result IN ('APPROVED', 'OBSERVED', 'ESCALATED')
  ),
  CONSTRAINT cash_audits_currency_valid_061 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT cash_audits_code_format_061 CHECK (
    audit_code = upper(btrim(audit_code))
    AND audit_code ~ '^[A-Z0-9][A-Z0-9-]{3,39}$'
  ),
  -- Cada tipo de arqueo apunta a su objetivo concreto.
  CONSTRAINT cash_audits_target_valid_061 CHECK (
    (audit_type = 'CASHIER'
      AND cash_register_id IS NOT NULL AND custodian_user_id IS NOT NULL)
    OR (audit_type = 'OFFICER'
      AND custodian_user_id IS NOT NULL AND vault_id IS NOT NULL)
    OR (audit_type = 'VAULT' AND vault_id IS NOT NULL)
  ),
  -- Separación de funciones: quien supervisa nunca es el custodio contado.
  CONSTRAINT cash_audits_separation_of_duties_061 CHECK (
    custodian_user_id IS NULL OR custodian_user_id <> requested_by
  ),
  CONSTRAINT cash_audits_declaration_shape_061 CHECK (
    (status = 'OPEN' AND declared_at IS NULL AND declared_by IS NULL
      AND declared_amount IS NULL)
    OR (status = 'CANCELLED')
    OR (status IN ('DECLARED', 'RESOLVED')
      AND declared_at IS NOT NULL AND declared_by IS NOT NULL
      AND declared_amount IS NOT NULL AND expected_amount IS NOT NULL
      AND difference_amount IS NOT NULL)
  ),
  CONSTRAINT cash_audits_resolution_shape_061 CHECK (
    (status <> 'RESOLVED' AND result IS NULL AND resolved_by IS NULL)
    OR (status = 'RESOLVED' AND result IS NOT NULL
      AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL)
  ),
  -- El resultado y la diferencia tienen que ser coherentes: un arqueo con
  -- diferencia no puede cerrarse como aprobado sin observación.
  CONSTRAINT cash_audits_difference_result_061 CHECK (
    status <> 'RESOLVED'
    OR difference_amount = 0
    OR result IN ('OBSERVED', 'ESCALATED')
  ),
  -- Toda diferencia distinta de cero va al flujo de sobrantes y faltantes.
  CONSTRAINT cash_audits_difference_routed_061 CHECK (
    status <> 'RESOLVED'
    OR difference_amount = 0
    OR difference_id IS NOT NULL
  ),
  CONSTRAINT cash_audits_evidence_limit_061 CHECK (
    array_length(evidence_urls, 1) IS NULL OR array_length(evidence_urls, 1) <= 10
  )
);

-- Un solo arqueo abierto por objetivo: dos supervisores no cuentan lo mismo a
-- la vez ni se pisan el bloqueo.
CREATE UNIQUE INDEX IF NOT EXISTS cash_audits_one_open_register_061
  ON cash_audits (tenant_id, cash_register_id)
  WHERE status IN ('OPEN', 'DECLARED') AND cash_register_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS cash_audits_one_open_vault_061
  ON cash_audits (tenant_id, vault_id)
  WHERE status IN ('OPEN', 'DECLARED') AND vault_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS cash_audits_one_open_custodian_061
  ON cash_audits (tenant_id, custodian_user_id)
  WHERE status IN ('OPEN', 'DECLARED') AND custodian_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS cash_audits_scope_061
  ON cash_audits (tenant_id, branch_id, status, operational_date);

DROP TRIGGER IF EXISTS cash_audits_updated_at ON cash_audits;
CREATE TRIGGER cash_audits_updated_at
BEFORE UPDATE ON cash_audits
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Conteo por denominación: esperado, declarado y diferencia.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_audit_denomination_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  audit_id uuid NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  expected_quantity integer NOT NULL DEFAULT 0,
  declared_quantity integer NOT NULL DEFAULT 0,
  difference_quantity integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_audit_lines_unique_061 UNIQUE (tenant_id, audit_id, denomination_id),
  CONSTRAINT cash_audit_lines_audit_fk_061
    FOREIGN KEY (tenant_id, audit_id)
    REFERENCES cash_audits(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_audit_lines_denomination_fk_061
    FOREIGN KEY (denomination_id)
    REFERENCES currency_denominations(id) ON DELETE RESTRICT,
  CONSTRAINT cash_audit_lines_quantities_valid_061 CHECK (
    expected_quantity >= 0 AND declared_quantity >= 0
    AND difference_quantity = declared_quantity - expected_quantity
  ),
  CONSTRAINT cash_audit_lines_currency_valid_061 CHECK (currency ~ '^[A-Z]{3}$')
);

-- ---------------------------------------------------------------------------
-- Participantes y su aceptación firmada del resultado.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_audit_participants (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  audit_id uuid NOT NULL,
  user_id uuid NOT NULL,
  participant_role varchar(20) NOT NULL,
  accepted_at timestamptz,
  acceptance_note varchar(1000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_audit_participants_unique_061
    UNIQUE (tenant_id, audit_id, user_id),
  CONSTRAINT cash_audit_participants_audit_fk_061
    FOREIGN KEY (tenant_id, audit_id)
    REFERENCES cash_audits(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_audit_participants_membership_fk_061
    FOREIGN KEY (tenant_id, user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_audit_participants_role_valid_061 CHECK (
    participant_role IN ('SUPERVISOR', 'CUSTODIAN', 'WITNESS')
  )
);

CREATE INDEX IF NOT EXISTS cash_audit_participants_by_audit_061
  ON cash_audit_participants (tenant_id, audit_id);

-- ---------------------------------------------------------------------------
-- El flujo de sobrantes y faltantes ya existente acepta ahora diferencias
-- originadas en un arqueo, además de las del cierre de jornada. Las filas
-- actuales conservan su origen de cierre intacto.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_reconciliation_differences
  ALTER COLUMN closure_id DROP NOT NULL;
ALTER TABLE cash_reconciliation_differences
  ALTER COLUMN closure_line_id DROP NOT NULL;
ALTER TABLE cash_reconciliation_differences
  ADD COLUMN IF NOT EXISTS audit_id uuid;

ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_reconciliation_audit_fk_061;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_reconciliation_audit_fk_061
  FOREIGN KEY (tenant_id, audit_id)
  REFERENCES cash_audits(tenant_id, id) ON DELETE RESTRICT;

-- Una diferencia nace de un cierre o de un arqueo, nunca de ninguno ni de los
-- dos: así el origen siempre es rastreable.
ALTER TABLE cash_reconciliation_differences
  DROP CONSTRAINT IF EXISTS cash_reconciliation_origin_valid_061;
ALTER TABLE cash_reconciliation_differences
  ADD CONSTRAINT cash_reconciliation_origin_valid_061 CHECK (
    (closure_id IS NOT NULL AND closure_line_id IS NOT NULL AND audit_id IS NULL)
    OR (closure_id IS NULL AND closure_line_id IS NULL AND audit_id IS NOT NULL)
  );

CREATE INDEX IF NOT EXISTS cash_reconciliation_by_audit_061
  ON cash_reconciliation_differences (tenant_id, audit_id)
  WHERE audit_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Bloqueo temporal: mientras exista un arqueo abierto sobre una caja o una
-- bóveda, ninguna operación nueva puede tocar ese objetivo.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_audit_lock_active_061(
  p_tenant_id uuid,
  p_cash_register_id uuid,
  p_vault_id uuid,
  p_custodian_user_id uuid
) RETURNS boolean AS $$
  SELECT EXISTS (
    SELECT 1 FROM cash_audits
    WHERE tenant_id = p_tenant_id
      AND status IN ('OPEN', 'DECLARED')
      AND operations_locked = true
      AND (
        (p_cash_register_id IS NOT NULL AND cash_register_id = p_cash_register_id)
        OR (p_vault_id IS NOT NULL AND vault_id = p_vault_id)
        OR (p_custodian_user_id IS NOT NULL AND custodian_user_id = p_custodian_user_id)
      )
  );
$$ LANGUAGE sql STABLE;

/**
 * Guardas del arqueo: los hechos del conteo nunca se reescriben y el avance de
 * estado solo ocurre en el orden previsto. Un supervisor no puede "ajustar" un
 * arqueo declarado para que cuadre.
 */
CREATE OR REPLACE FUNCTION cash_audit_guard_061() RETURNS trigger AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.audit_type <> OLD.audit_type
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.currency <> OLD.currency
     OR NEW.operational_date <> OLD.operational_date
     OR NEW.requested_by <> OLD.requested_by
     OR NEW.custodian_user_id IS DISTINCT FROM OLD.custodian_user_id
     OR NEW.started_at <> OLD.started_at THEN
    RAISE EXCEPTION 'CASH_AUDIT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  -- Una vez declarado el conteo, sus montos son un hecho: no se editan para
  -- hacerlos coincidir con lo esperado.
  IF OLD.status IN ('DECLARED', 'RESOLVED') THEN
    IF NEW.declared_amount IS DISTINCT FROM OLD.declared_amount
       OR NEW.expected_amount IS DISTINCT FROM OLD.expected_amount
       OR NEW.difference_amount IS DISTINCT FROM OLD.difference_amount THEN
      RAISE EXCEPTION 'CASH_AUDIT_COUNT_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF OLD.status <> NEW.status THEN
    IF OLD.status = 'OPEN' AND NEW.status NOT IN ('DECLARED', 'CANCELLED') THEN
      RAISE EXCEPTION 'CASH_AUDIT_INVALID_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status = 'DECLARED' AND NEW.status <> 'RESOLVED' THEN
      RAISE EXCEPTION 'CASH_AUDIT_INVALID_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status IN ('RESOLVED', 'CANCELLED') THEN
      RAISE EXCEPTION 'CASH_AUDIT_ALREADY_CLOSED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_audit_guard_061 ON cash_audits;
CREATE TRIGGER cash_audit_guard_061
BEFORE UPDATE ON cash_audits
FOR EACH ROW EXECUTE FUNCTION cash_audit_guard_061();

/**
 * Las líneas del conteo se escriben una vez, al declarar. Modificarlas o
 * borrarlas después sería reescribir el arqueo.
 */
CREATE OR REPLACE FUNCTION cash_audit_lines_immutable_061() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'CASH_AUDIT_LINES_IMMUTABLE' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_audit_lines_immutable_061
  ON cash_audit_denomination_lines;
CREATE TRIGGER cash_audit_lines_immutable_061
BEFORE UPDATE OR DELETE ON cash_audit_denomination_lines
FOR EACH ROW EXECUTE FUNCTION cash_audit_lines_immutable_061();

-- ---------------------------------------------------------------------------
-- RLS: tenant y sucursal, igual que el resto de Caja.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'cash_audits',
    'cash_audit_denomination_lines',
    'cash_audit_participants'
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

DROP POLICY IF EXISTS branch_scope_restriction_061 ON cash_audits;
CREATE POLICY branch_scope_restriction_061 ON cash_audits
  AS RESTRICTIVE
  USING (branch_scope_allows_043(branch_id))
  WITH CHECK (branch_scope_allows_043(branch_id));

INSERT INTO schema_migrations (version, name)
VALUES (61, 'cash_surprise_audits')
ON CONFLICT (version) DO NOTHING;

COMMIT;
