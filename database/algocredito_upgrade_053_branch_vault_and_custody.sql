-- PrestaFlow 053: bóveda por sucursal, política de custodia del oficial y
-- catálogo de denominaciones.
--
-- Modelo:
--   currency_denominations   catálogo global de billetes/monedas por moneda.
--   cash_custody_policy_versions  porcentaje de custodia del oficial,
--                             versionado y auditado por tenant (60% inicial).
--   cash_branch_vaults       identidad de la bóveda, una por tenant+sucursal+
--                             moneda, totalmente aislada entre sucursales.
--   cash_vault_movements     libro mayor append-only de la bóveda (fondeo,
--                             asignación a custodia del oficial, devolución,
--                             retiro, ajuste). El saldo de la bóveda siempre
--                             se calcula desde este libro, nunca se guarda
--                             como contador mutable.
--   cash_officer_custodies   sesión de custodia del oficial: snapshot del
--                             saldo de bóveda al abrir y del porcentaje
--                             vigente, con su propio ciclo de estados.
--   cash_cashier_sequences   contador de secuencia propio por cajero,
--                             configurable e incrementado bajo bloqueo para
--                             evitar duplicados en concurrencia.
BEGIN;

-- ---------------------------------------------------------------------------
-- Catálogo global de denominaciones físicas por moneda.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS currency_denominations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  currency char(3) NOT NULL,
  face_value numeric(18,2) NOT NULL,
  kind varchar(10) NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (id, currency),
  CONSTRAINT currency_denominations_unique_053
    UNIQUE (currency, face_value),
  CONSTRAINT currency_denominations_currency_valid_053 CHECK (
    currency ~ '^[A-Z]{3}$'
  ),
  CONSTRAINT currency_denominations_face_value_positive_053 CHECK (
    face_value > 0
  ),
  CONSTRAINT currency_denominations_kind_valid_053 CHECK (
    kind IN ('BILL', 'COIN')
  )
);
CREATE INDEX IF NOT EXISTS currency_denominations_scope_053
  ON currency_denominations (currency, is_active, face_value DESC);

INSERT INTO currency_denominations (currency, face_value, kind)
VALUES
  ('DOP', 2000, 'BILL'), ('DOP', 1000, 'BILL'), ('DOP', 500, 'BILL'),
  ('DOP', 200, 'BILL'), ('DOP', 100, 'BILL'), ('DOP', 50, 'BILL'),
  ('DOP', 25, 'COIN'), ('DOP', 10, 'COIN'), ('DOP', 5, 'COIN'),
  ('DOP', 1, 'COIN'),
  ('USD', 100, 'BILL'), ('USD', 50, 'BILL'), ('USD', 20, 'BILL'),
  ('USD', 10, 'BILL'), ('USD', 5, 'BILL'), ('USD', 1, 'BILL'),
  ('USD', 0.25, 'COIN'), ('USD', 0.10, 'COIN'), ('USD', 0.05, 'COIN'),
  ('USD', 0.01, 'COIN')
ON CONFLICT (currency, face_value) DO NOTHING;

DROP TRIGGER IF EXISTS currency_denominations_updated_at
  ON currency_denominations;
CREATE TRIGGER currency_denominations_updated_at
BEFORE UPDATE ON currency_denominations
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Política de custodia del oficial: porcentaje de la bóveda que administra,
-- versionada y auditada por tenant.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_custody_policy_versions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  version integer NOT NULL,
  officer_allocation_percent numeric(5,2) NOT NULL,
  is_current boolean NOT NULL DEFAULT true,
  change_reason varchar(1000) NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_custody_policy_versions_unique_053
    UNIQUE (tenant_id, version),
  CONSTRAINT cash_custody_policy_versions_created_by_membership_fk_053
    FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_custody_policy_versions_percent_valid_053 CHECK (
    officer_allocation_percent > 0 AND officer_allocation_percent <= 100
  ),
  CONSTRAINT cash_custody_policy_versions_reason_valid_053 CHECK (
    length(btrim(change_reason)) >= 5
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS cash_custody_policy_versions_one_current_053
  ON cash_custody_policy_versions (tenant_id)
  WHERE is_current = true;

CREATE OR REPLACE FUNCTION create_default_custody_policy_for_tenant_053()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM set_config('app.tenant_id', NEW.id::text, true);
  INSERT INTO cash_custody_policy_versions (
    tenant_id, version, officer_allocation_percent, is_current, change_reason
  ) VALUES (
    NEW.id, 1, 60.00, true,
    'Política inicial: 60% de la bóveda bajo custodia operativa del oficial de caja.'
  )
  ON CONFLICT (tenant_id, version) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS create_default_custody_policy_053 ON organizations;
CREATE TRIGGER create_default_custody_policy_053
AFTER INSERT ON organizations
FOR EACH ROW EXECUTE FUNCTION create_default_custody_policy_for_tenant_053();

-- El trigger anterior solo cubre altas futuras. Las empresas ya existentes
-- reciben aquí la misma política inicial del 60%, respetando RLS por tenant.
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
    INSERT INTO cash_custody_policy_versions (
      tenant_id, version, officer_allocation_percent, is_current, change_reason
    ) VALUES (
      organization_record.id, 1, 60.00, true,
      'Política inicial: 60% de la bóveda bajo custodia operativa del oficial de caja.'
    )
    ON CONFLICT (tenant_id, version) DO NOTHING;

    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(permissions || ARRAY['cash.custody.open']::text[]) AS permission
    ),
    updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = organization_record.id
      AND is_system = true
      AND code = 'CASH_OFFICER';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

-- ---------------------------------------------------------------------------
-- Bóveda por sucursal: identidad únicamente. El saldo se deriva siempre del
-- libro mayor cash_vault_movements.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_branch_vaults (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_branch_vaults_unique_053
    UNIQUE (tenant_id, branch_id, currency),
  CONSTRAINT cash_branch_vaults_branch_fk_053
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_branch_vaults_created_by_membership_fk_053
    FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_branch_vaults_currency_valid_053 CHECK (
    currency ~ '^[A-Z]{3}$'
  ),
  CONSTRAINT cash_branch_vaults_status_valid_053 CHECK (
    status IN ('ACTIVE', 'INACTIVE')
  )
);

DROP TRIGGER IF EXISTS cash_branch_vaults_updated_at ON cash_branch_vaults;
CREATE TRIGGER cash_branch_vaults_updated_at
BEFORE UPDATE ON cash_branch_vaults
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Libro mayor de la bóveda: fondeo, asignación a custodia del oficial,
-- devolución de custodia, retiros y ajustes formales. Append-only; un
-- movimiento publicado se revierte, nunca se borra ni se edita.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_vault_movements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  vault_id uuid NOT NULL,
  currency char(3) NOT NULL,
  movement_type varchar(30) NOT NULL,
  direction varchar(10) NOT NULL,
  amount numeric(18,2) NOT NULL,
  operational_date date NOT NULL,
  reason varchar(1000) NOT NULL,
  related_custody_id uuid,
  status varchar(20) NOT NULL DEFAULT 'POSTED',
  original_movement_id uuid,
  reversed_at timestamptz,
  reversed_by uuid,
  reversal_reason varchar(1000),
  created_by uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_vault_movements_idempotency_unique_053
    UNIQUE (tenant_id, vault_id, idempotency_key),
  CONSTRAINT cash_vault_movements_vault_fk_053
    FOREIGN KEY (tenant_id, vault_id)
    REFERENCES cash_branch_vaults(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_movements_creator_membership_fk_053
    FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_movements_reverser_membership_fk_053
    FOREIGN KEY (tenant_id, reversed_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_movements_original_fk_053
    FOREIGN KEY (tenant_id, original_movement_id)
    REFERENCES cash_vault_movements(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_movements_currency_valid_053 CHECK (
    currency ~ '^[A-Z]{3}$'
  ),
  CONSTRAINT cash_vault_movements_type_valid_053 CHECK (
    movement_type IN (
      'FUND_IN', 'ALLOCATE_TO_OFFICER', 'RETURN_FROM_OFFICER',
      'WITHDRAWAL', 'FORMAL_ADJUSTMENT'
    )
  ),
  CONSTRAINT cash_vault_movements_direction_valid_053 CHECK (
    direction IN ('INFLOW', 'OUTFLOW')
  ),
  CONSTRAINT cash_vault_movements_amount_positive_053 CHECK (amount > 0),
  CONSTRAINT cash_vault_movements_status_valid_053 CHECK (
    status IN ('POSTED', 'REVERSED')
  ),
  CONSTRAINT cash_vault_movements_reason_valid_053 CHECK (
    length(btrim(reason)) >= 5
  ),
  CONSTRAINT cash_vault_movements_reversal_state_053 CHECK (
    (
      status = 'POSTED'
      AND reversed_at IS NULL AND reversed_by IS NULL
      AND reversal_reason IS NULL
    )
    OR
    (
      status = 'REVERSED'
      AND reversed_at IS NOT NULL AND reversed_by IS NOT NULL
      AND length(btrim(reversal_reason)) >= 5
    )
  )
);
CREATE INDEX IF NOT EXISTS cash_vault_movements_scope_053
  ON cash_vault_movements (
    tenant_id, branch_id, vault_id, operational_date, status
  );
CREATE INDEX IF NOT EXISTS cash_vault_movements_custody_053
  ON cash_vault_movements (tenant_id, related_custody_id)
  WHERE related_custody_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Custodia del oficial de caja: fondo operativo bajo su responsabilidad,
-- calculado desde la bóveda y el porcentaje vigente al abrir.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_officer_custodies (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  vault_id uuid NOT NULL,
  officer_user_id uuid NOT NULL,
  currency char(3) NOT NULL,
  operational_date date NOT NULL,
  custody_code varchar(40) NOT NULL,
  policy_version_id uuid NOT NULL,
  vault_balance_at_open numeric(18,2) NOT NULL,
  allocation_percent numeric(5,2) NOT NULL,
  allocated_amount numeric(18,2) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'OPEN',
  opened_by uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  submitted_at timestamptz,
  reviewed_by uuid,
  reviewed_at timestamptz,
  closed_at timestamptz,
  closing_reason varchar(1000),
  rejection_reason varchar(1000),
  reopened_at timestamptz,
  reopened_by uuid,
  reopen_reason varchar(1000),
  last_activity_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, branch_id, currency),
  CONSTRAINT cash_officer_custodies_code_unique_053
    UNIQUE (tenant_id, custody_code),
  CONSTRAINT cash_officer_custodies_idempotency_unique_053
    UNIQUE (tenant_id, officer_user_id, idempotency_key),
  CONSTRAINT cash_officer_custodies_vault_fk_053
    FOREIGN KEY (tenant_id, vault_id)
    REFERENCES cash_branch_vaults(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_custodies_policy_fk_053
    FOREIGN KEY (tenant_id, policy_version_id)
    REFERENCES cash_custody_policy_versions(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_custodies_officer_membership_fk_053
    FOREIGN KEY (tenant_id, officer_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_custodies_opened_by_membership_fk_053
    FOREIGN KEY (tenant_id, opened_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_custodies_reviewer_membership_fk_053
    FOREIGN KEY (tenant_id, reviewed_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_custodies_reopener_membership_fk_053
    FOREIGN KEY (tenant_id, reopened_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_officer_custodies_currency_valid_053 CHECK (
    currency ~ '^[A-Z]{3}$'
  ),
  CONSTRAINT cash_officer_custodies_code_format_053 CHECK (
    custody_code = upper(btrim(custody_code))
    AND custody_code ~ '^[A-Z0-9][A-Z0-9-]{3,39}$'
  ),
  CONSTRAINT cash_officer_custodies_amounts_valid_053 CHECK (
    vault_balance_at_open >= 0
    AND allocated_amount >= 0
    AND allocation_percent > 0 AND allocation_percent <= 100
  ),
  CONSTRAINT cash_officer_custodies_status_valid_053 CHECK (
    status IN (
      'OPEN', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED',
      'REOPENED', 'CLOSED', 'CANCELLED'
    )
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS cash_officer_custodies_one_active_vault_053
  ON cash_officer_custodies (tenant_id, vault_id)
  WHERE status IN ('OPEN', 'REOPENED');
CREATE UNIQUE INDEX IF NOT EXISTS cash_officer_custodies_one_active_officer_053
  ON cash_officer_custodies (tenant_id, officer_user_id, currency)
  WHERE status IN ('OPEN', 'REOPENED');
CREATE INDEX IF NOT EXISTS cash_officer_custodies_scope_053
  ON cash_officer_custodies (
    tenant_id, branch_id, operational_date DESC, status
  );

DROP TRIGGER IF EXISTS cash_officer_custodies_updated_at
  ON cash_officer_custodies;
CREATE TRIGGER cash_officer_custodies_updated_at
BEFORE UPDATE ON cash_officer_custodies
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Secuencia propia por cajero: contador incremental protegido con bloqueo de
-- fila para evitar duplicidades en concurrencia. El prefijo es configurable
-- desde el perfil del cajero (asignación operativa).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_cashier_sequences (
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  cashier_user_id uuid NOT NULL,
  prefix varchar(12) NOT NULL DEFAULT 'CJ',
  next_value integer NOT NULL DEFAULT 1,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, cashier_user_id),
  CONSTRAINT cash_cashier_sequences_membership_fk_053
    FOREIGN KEY (tenant_id, cashier_user_id)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_cashier_sequences_updated_by_membership_fk_053
    FOREIGN KEY (tenant_id, updated_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_cashier_sequences_prefix_format_053 CHECK (
    prefix = upper(btrim(prefix)) AND prefix ~ '^[A-Z0-9]{1,12}$'
  ),
  CONSTRAINT cash_cashier_sequences_next_value_positive_053 CHECK (
    next_value >= 1
  )
);

DROP TRIGGER IF EXISTS cash_cashier_sequences_updated_at
  ON cash_cashier_sequences;
CREATE TRIGGER cash_cashier_sequences_updated_at
BEFORE UPDATE ON cash_cashier_sequences
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS: aislamiento de tenant y de sucursal, igual que el resto de caja.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'cash_custody_policy_versions',
    'cash_branch_vaults',
    'cash_vault_movements',
    'cash_officer_custodies',
    'cash_cashier_sequences'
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

DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'cash_branch_vaults',
    'cash_vault_movements',
    'cash_officer_custodies'
  ]
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS branch_scope_restriction_053 ON %I',
      relation_name
    );
    EXECUTE format(
      'CREATE POLICY branch_scope_restriction_053 ON %I
       AS RESTRICTIVE
       USING (branch_scope_allows_043(branch_id))
       WITH CHECK (branch_scope_allows_043(branch_id))',
      relation_name
    );
  END LOOP;
END
$$;

-- currency_denominations es catálogo global de referencia (no tenant-owned);
-- de solo lectura para todos los tenants autenticados y sin RLS por tenant.

INSERT INTO schema_migrations (version, name)
VALUES (53, 'branch_vault_and_custody_policy')
ON CONFLICT (version) DO NOTHING;

COMMIT;
