-- AlgoCrédito 115: la bóveda abre y cierra el día, y el cierre de hoy es la
-- apertura esperada de mañana.
--
-- Hasta aquí existía un conteo puntual de bóveda y un cierre del día operativo
-- a nivel de empresa que podía forzarse. No existía el ciclo: nadie declaraba
-- con qué efectivo empieza la bóveda ni con cuál termina, de modo que «saldo
-- esperado de apertura» no tenía origen formal y un descuadre podía arrastrarse
-- de un día a otro sin que ninguna fila lo dijera.
--
-- El encadenamiento es la pieza que faltaba: para abrir el día hay que haber
-- cerrado el anterior, y lo declarado al cerrar tiene que coincidir con el
-- libro. Si no coincide es porque hay una diferencia sin resolver, y entonces
-- el día no abre. Resolver la diferencia publica su movimiento compensatorio y
-- vuelve a alinear las dos cifras; nunca se reescribe el cierre anterior.
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE IF NOT EXISTS cash_vault_days (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  vault_id uuid NOT NULL,
  currency char(3) NOT NULL,
  business_date date NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'OPEN',

  -- Apertura: esperado lo calcula el servidor desde el libro; declarado es el
  -- conteo físico a ciegas de quien abre.
  opening_expected numeric(18,2) NOT NULL,
  opening_declared numeric(18,2) NOT NULL,
  opening_difference numeric(18,2) NOT NULL,
  opening_difference_id uuid,
  opened_by uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,

  closing_expected numeric(18,2),
  closing_declared numeric(18,2),
  closing_difference numeric(18,2),
  closing_difference_id uuid,
  closed_by uuid,
  closed_at timestamptz,

  -- El día cerrado del que arrastra. Nulo solo en el primer día de la bóveda.
  previous_day_id uuid,
  notes varchar(1000),
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_vault_days_unique_115 UNIQUE (tenant_id, vault_id, business_date),
  CONSTRAINT cash_vault_days_idempotency_115
    UNIQUE (tenant_id, vault_id, idempotency_key),
  CONSTRAINT cash_vault_days_vault_fk_115
    FOREIGN KEY (tenant_id, vault_id)
    REFERENCES cash_branch_vaults(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_days_branch_fk_115
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_days_opener_fk_115
    FOREIGN KEY (tenant_id, opened_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_days_closer_fk_115
    FOREIGN KEY (tenant_id, closed_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_days_previous_fk_115
    FOREIGN KEY (tenant_id, previous_day_id)
    REFERENCES cash_vault_days(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_days_status_115 CHECK (
    status IN ('OPEN', 'CLOSING', 'CLOSED')
  ),
  CONSTRAINT cash_vault_days_currency_115 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT cash_vault_days_opening_nonnegative_115 CHECK (
    opening_expected >= 0 AND opening_declared >= 0
  ),
  CONSTRAINT cash_vault_days_opening_difference_115 CHECK (
    opening_difference = opening_declared - opening_expected
  ),
  -- Un día cerrado tiene las tres cifras del cierre y quien lo cerró; uno
  -- abierto no tiene ninguna. No hay estados a medias.
  CONSTRAINT cash_vault_days_closing_state_115 CHECK (
    (
      status IN ('OPEN', 'CLOSING')
      AND closing_expected IS NULL AND closing_declared IS NULL
      AND closing_difference IS NULL AND closed_by IS NULL AND closed_at IS NULL
    )
    OR (
      status = 'CLOSED'
      AND closing_expected IS NOT NULL AND closing_declared IS NOT NULL
      AND closing_difference = closing_declared - closing_expected
      AND closed_by IS NOT NULL AND closed_at IS NOT NULL
      AND closing_declared >= 0 AND closing_expected >= 0
    )
  )
);

-- Una bóveda tiene como mucho un día sin cerrar. Abrir el siguiente exige
-- haber cerrado el anterior, y eso se defiende aquí, no en la aplicación.
CREATE UNIQUE INDEX IF NOT EXISTS cash_vault_days_one_open_115
  ON cash_vault_days (tenant_id, vault_id)
  WHERE status <> 'CLOSED';
CREATE INDEX IF NOT EXISTS cash_vault_days_scope_115
  ON cash_vault_days (tenant_id, branch_id, business_date DESC, status);

ALTER TABLE cash_vault_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_vault_days FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cash_vault_days_tenant_115 ON cash_vault_days;
CREATE POLICY cash_vault_days_tenant_115 ON cash_vault_days
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

-- ---------------------------------------------------------------------------
-- Conteo por denominación de cada extremo del día.
--
-- `expected_quantity` lo escribe el servidor desde el inventario; quien cuenta
-- solo aporta `declared_quantity`.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_vault_day_count_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  vault_day_id uuid NOT NULL,
  phase varchar(8) NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  expected_quantity integer NOT NULL,
  declared_quantity integer NOT NULL,
  difference_quantity integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_vault_day_count_unique_115
    UNIQUE (tenant_id, vault_day_id, phase, denomination_id),
  CONSTRAINT cash_vault_day_count_day_fk_115
    FOREIGN KEY (tenant_id, vault_day_id)
    REFERENCES cash_vault_days(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_day_count_catalog_fk_115
    FOREIGN KEY (denomination_id, currency)
    REFERENCES currency_denominations(id, currency) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_day_count_phase_115 CHECK (phase IN ('OPENING', 'CLOSING')),
  CONSTRAINT cash_vault_day_count_nonnegative_115 CHECK (
    expected_quantity >= 0 AND declared_quantity >= 0
  ),
  CONSTRAINT cash_vault_day_count_difference_115 CHECK (
    difference_quantity = declared_quantity - expected_quantity
  )
);

CREATE INDEX IF NOT EXISTS cash_vault_day_count_scope_115
  ON cash_vault_day_count_lines (tenant_id, vault_day_id, phase);

ALTER TABLE cash_vault_day_count_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_vault_day_count_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cash_vault_day_count_lines_tenant_115 ON cash_vault_day_count_lines;
CREATE POLICY cash_vault_day_count_lines_tenant_115 ON cash_vault_day_count_lines
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

-- ---------------------------------------------------------------------------
-- Guardas: el conteo no se reescribe y el día solo avanza.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_vault_day_guard_115() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_VAULT_DAY_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.vault_id <> OLD.vault_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.currency <> OLD.currency
     OR NEW.business_date <> OLD.business_date
     OR NEW.opening_expected <> OLD.opening_expected
     OR NEW.opening_declared <> OLD.opening_declared
     OR NEW.opening_difference <> OLD.opening_difference
     OR NEW.opened_by <> OLD.opened_by
     OR NEW.opened_at <> OLD.opened_at
     OR NEW.previous_day_id IS DISTINCT FROM OLD.previous_day_id
     OR NEW.idempotency_key <> OLD.idempotency_key THEN
    RAISE EXCEPTION 'CASH_VAULT_DAY_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status = 'CLOSED' AND NEW.status <> 'CLOSED' THEN
    RAISE EXCEPTION 'CASH_VAULT_DAY_ALREADY_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'CLOSED' AND (
       NEW.closing_declared <> OLD.closing_declared
       OR NEW.closing_expected <> OLD.closing_expected
     ) THEN
    RAISE EXCEPTION 'CASH_VAULT_DAY_ALREADY_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'OPEN' AND NEW.status NOT IN ('OPEN', 'CLOSING', 'CLOSED') THEN
    RAISE EXCEPTION 'CASH_VAULT_DAY_INVALID_TRANSITION' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_vault_day_guard_115 ON cash_vault_days;
CREATE TRIGGER cash_vault_day_guard_115
BEFORE UPDATE OR DELETE ON cash_vault_days
FOR EACH ROW EXECUTE FUNCTION cash_vault_day_guard_115();

CREATE OR REPLACE FUNCTION cash_vault_day_count_guard_115() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_VAULT_DAY_COUNT_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'CASH_VAULT_DAY_COUNT_IMMUTABLE' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_vault_day_count_guard_115 ON cash_vault_day_count_lines;
CREATE TRIGGER cash_vault_day_count_guard_115
BEFORE UPDATE OR DELETE ON cash_vault_day_count_lines
FOR EACH ROW EXECUTE FUNCTION cash_vault_day_count_guard_115();

DROP TRIGGER IF EXISTS cash_vault_days_updated_at ON cash_vault_days;
CREATE TRIGGER cash_vault_days_updated_at
BEFORE UPDATE ON cash_vault_days
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO schema_migrations(version,name)
VALUES(115,'vault_business_day') ON CONFLICT(version) DO NOTHING;
COMMIT;
