-- AlgoCrédito 114: la bóveda pasa a llevar custodia física por denominación.
--
-- Hasta aquí la bóveda solo sabía cuánto dinero tenía, no en qué billetes. El
-- cajero sí llevaba inventario (cash_denomination_movements), de modo que un
-- arqueo de caja podía detectar una composición equivocada y uno de bóveda no:
-- un billete de 2000 de más compensado por dos de 1000 de menos cuadraba el
-- total y nadie lo veía. Peor, el arqueo de bóveda recibía del cliente la
-- cantidad que decía esperar, así que el control cuadraba por construcción.
--
-- Desde aquí, todo movimiento de bóveda declara sus billetes, el servidor suma
-- el valor facial del catálogo y exige que coincida con el importe. Las dos
-- cifras —monto e inventario— dejan de poder contradecirse.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- Trazabilidad del origen en el libro de bóveda.
--
-- Hasta ahora, dado un movimiento de bóveda, la transferencia o el expediente
-- que lo produjo solo se reconstruía leyendo el texto del motivo. El libro del
-- cajero ya llevaba source_type/source_id; la bóveda no.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_vault_movements
  ADD COLUMN IF NOT EXISTS source_type varchar(40),
  ADD COLUMN IF NOT EXISTS source_id uuid,
  -- Falso solo para los movimientos anteriores a esta migración, que no
  -- pueden tener desglose porque nunca se pidió. No se inventa uno.
  ADD COLUMN IF NOT EXISTS denominated boolean NOT NULL DEFAULT true;

UPDATE cash_vault_movements SET denominated = false WHERE created_at < CURRENT_TIMESTAMP;

ALTER TABLE cash_vault_movements
  DROP CONSTRAINT IF EXISTS cash_vault_movements_source_valid_114;
ALTER TABLE cash_vault_movements
  ADD CONSTRAINT cash_vault_movements_source_valid_114 CHECK (
    source_type IS NULL OR source_type IN (
      'VAULT_FUNDING',
      'VAULT_WITHDRAWAL',
      'OFFICER_ALLOCATION',
      'OFFICER_RETURN',
      'CASH_TRANSFER',
      'DIFFERENCE_COMPENSATION',
      'VAULT_DAY_ADJUSTMENT'
    )
  );

CREATE INDEX IF NOT EXISTS cash_vault_movements_source_114
  ON cash_vault_movements (tenant_id, source_type, source_id);

-- ---------------------------------------------------------------------------
-- Libro de billetes de la bóveda.
--
-- Misma forma que el del cajero: una fila por denominación y sentido, con su
-- origen. El inventario es la suma, nunca un campo que alguien escriba.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_vault_denomination_movements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  vault_id uuid NOT NULL,
  vault_movement_id uuid NOT NULL,
  denomination_id uuid NOT NULL,
  currency char(3) NOT NULL,
  direction varchar(4) NOT NULL,
  quantity integer NOT NULL,
  source_type varchar(40) NOT NULL,
  source_id uuid,
  operational_date date NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CONSTRAINT cash_vault_denomination_lines_unique_114
    UNIQUE (tenant_id, vault_movement_id, denomination_id),
  CONSTRAINT cash_vault_denomination_movement_fk_114
    FOREIGN KEY (tenant_id, vault_movement_id)
    REFERENCES cash_vault_movements(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_denomination_vault_fk_114
    FOREIGN KEY (tenant_id, vault_id)
    REFERENCES cash_branch_vaults(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_denomination_branch_fk_114
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_denomination_catalog_fk_114
    FOREIGN KEY (denomination_id, currency)
    REFERENCES currency_denominations(id, currency) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_denomination_creator_fk_114
    FOREIGN KEY (tenant_id, created_by)
    REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT cash_vault_denomination_direction_114 CHECK (
    direction IN ('IN', 'OUT')
  ),
  -- Nunca una cantidad negativa ni cero: un billete que no se mueve no tiene
  -- fila. El sentido lo lleva `direction`, no el signo.
  CONSTRAINT cash_vault_denomination_quantity_114 CHECK (quantity > 0),
  CONSTRAINT cash_vault_denomination_source_114 CHECK (
    source_type IN (
      'VAULT_FUNDING',
      'VAULT_WITHDRAWAL',
      'OFFICER_ALLOCATION',
      'OFFICER_RETURN',
      'CASH_TRANSFER',
      'DIFFERENCE_COMPENSATION',
      'VAULT_DAY_ADJUSTMENT'
    )
  )
);

CREATE INDEX IF NOT EXISTS cash_vault_denomination_inventory_114
  ON cash_vault_denomination_movements (tenant_id, vault_id, denomination_id);
CREATE INDEX IF NOT EXISTS cash_vault_denomination_source_114
  ON cash_vault_denomination_movements (tenant_id, source_type, source_id);

ALTER TABLE cash_vault_denomination_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_vault_denomination_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cash_vault_denomination_movements_tenant_114
  ON cash_vault_denomination_movements;
CREATE POLICY cash_vault_denomination_movements_tenant_114
  ON cash_vault_denomination_movements
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

-- ---------------------------------------------------------------------------
-- El desglose es inmutable, igual que el movimiento del que cuelga.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_vault_denomination_guard_114() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_VAULT_DENOMINATION_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'CASH_VAULT_DENOMINATION_IMMUTABLE' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_vault_denomination_guard_114
  ON cash_vault_denomination_movements;
CREATE TRIGGER cash_vault_denomination_guard_114
BEFORE UPDATE OR DELETE ON cash_vault_denomination_movements
FOR EACH ROW EXECUTE FUNCTION cash_vault_denomination_guard_114();

-- ---------------------------------------------------------------------------
-- El importe y el desglose son la misma cantidad contada dos veces.
--
-- Se comprueba al final de la transacción, no en el INSERT: el movimiento se
-- escribe antes que sus líneas, así que en ese instante todavía no cuadra.
-- Diferido, la única forma de que un movimiento denominado llegue a existir
-- sin desglose —o con uno que no suma— es que la transacción entera falle.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_vault_movement_denomination_sum_114() RETURNS trigger AS $$
DECLARE
  desglose numeric(18,2);
BEGIN
  IF NEW.denominated IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(denomination.face_value * line.quantity), 0)
    INTO desglose
    FROM cash_vault_denomination_movements line
    JOIN currency_denominations denomination
      ON denomination.id = line.denomination_id
   WHERE line.tenant_id = NEW.tenant_id
     AND line.vault_movement_id = NEW.id;

  IF desglose <> NEW.amount THEN
    RAISE EXCEPTION 'CASH_VAULT_DENOMINATION_SUM_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_vault_movement_denomination_sum_114 ON cash_vault_movements;
CREATE CONSTRAINT TRIGGER cash_vault_movement_denomination_sum_114
AFTER INSERT ON cash_vault_movements
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION cash_vault_movement_denomination_sum_114();

-- ---------------------------------------------------------------------------
-- Inventario derivado. Ninguna fila lo guarda.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_vault_inventory_114(
  p_tenant_id uuid,
  p_vault_id uuid
) RETURNS TABLE (
  denomination_id uuid,
  face_value numeric(18,2),
  kind varchar(10),
  currency char(3),
  quantity integer
) AS $$
  SELECT denomination.id,
         denomination.face_value,
         denomination.kind,
         denomination.currency,
         coalesce(sum(
           CASE WHEN line.direction = 'IN' THEN line.quantity ELSE -line.quantity END
         ), 0)::int
    FROM currency_denominations denomination
    JOIN cash_vault_denomination_movements line
      ON line.denomination_id = denomination.id
     AND line.tenant_id = p_tenant_id
     AND line.vault_id = p_vault_id
   GROUP BY denomination.id, denomination.face_value, denomination.kind,
            denomination.currency
  HAVING coalesce(sum(
           CASE WHEN line.direction = 'IN' THEN line.quantity ELSE -line.quantity END
         ), 0) <> 0
   ORDER BY denomination.face_value DESC;
$$ LANGUAGE sql STABLE;

INSERT INTO schema_migrations(version,name)
VALUES(114,'vault_denomination_inventory') ON CONFLICT(version) DO NOTHING;
COMMIT;
