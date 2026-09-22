-- PrestaFlow 059: la moneda es una característica de la sucursal, no una
-- elección de quien administra a un usuario. Una sucursal opera en una moneda
-- y todo lo que cuelga de ella (cajas, bóvedas, asignaciones de oficial) la
-- hereda, en vez de pedirla suelta en cada formulario.
BEGIN;

ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS currency char(3);

-- Respaldo: la moneda con la que ya opera cada sucursal. Se toma de sus cajas
-- o bóvedas si existen (es el hecho consumado) y, si no tiene ninguna, de la
-- moneda de la empresa. branches está bajo RLS, así que el respaldo recorre
-- tenant por tenant fijando su contexto.
DO $backfill$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN SELECT id, currency FROM organizations LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    UPDATE branches AS branch
    SET currency = COALESCE(
      (
        SELECT register.currency FROM cash_registers AS register
        WHERE register.tenant_id = branch.tenant_id
          AND register.branch_id = branch.id
        ORDER BY register.is_default DESC, register.created_at
        LIMIT 1
      ),
      (
        SELECT vault.currency FROM cash_branch_vaults AS vault
        WHERE vault.tenant_id = branch.tenant_id
          AND vault.branch_id = branch.id
        LIMIT 1
      ),
      organization_record.currency
    )
    WHERE branch.tenant_id = organization_record.id
      AND branch.currency IS NULL;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$backfill$;

ALTER TABLE branches ALTER COLUMN currency SET NOT NULL;

ALTER TABLE branches DROP CONSTRAINT IF EXISTS branches_currency_valid_059;
ALTER TABLE branches ADD CONSTRAINT branches_currency_valid_059 CHECK (
  currency ~ '^[A-Z]{3}$'
);

-- Una sucursal nueva hereda la moneda de la empresa cuando no se indica.
CREATE OR REPLACE FUNCTION branch_currency_default_059() RETURNS trigger AS $$
BEGIN
  IF NEW.currency IS NULL THEN
    SELECT organization.currency INTO NEW.currency
    FROM organizations AS organization
    WHERE organization.id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS branch_currency_default_059 ON branches;
CREATE TRIGGER branch_currency_default_059
BEFORE INSERT ON branches
FOR EACH ROW EXECUTE FUNCTION branch_currency_default_059();

/**
 * Coherencia: una caja o una bóveda no puede operar en una moneda distinta a
 * la de su sucursal. Antes esto dependía de que cada formulario enviara el
 * valor correcto; ahora lo garantiza PostgreSQL.
 */
CREATE OR REPLACE FUNCTION assert_branch_currency_059() RETURNS trigger AS $$
DECLARE
  branch_currency char(3);
BEGIN
  SELECT branch.currency INTO branch_currency
  FROM branches AS branch
  WHERE branch.tenant_id = NEW.tenant_id AND branch.id = NEW.branch_id;

  IF branch_currency IS NOT NULL AND NEW.currency <> branch_currency THEN
    RAISE EXCEPTION 'CASH_BRANCH_CURRENCY_MISMATCH'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_registers_branch_currency_059 ON cash_registers;
CREATE TRIGGER cash_registers_branch_currency_059
BEFORE INSERT OR UPDATE OF currency, branch_id ON cash_registers
FOR EACH ROW EXECUTE FUNCTION assert_branch_currency_059();

DROP TRIGGER IF EXISTS cash_branch_vaults_branch_currency_059 ON cash_branch_vaults;
CREATE TRIGGER cash_branch_vaults_branch_currency_059
BEFORE INSERT OR UPDATE OF currency, branch_id ON cash_branch_vaults
FOR EACH ROW EXECUTE FUNCTION assert_branch_currency_059();

INSERT INTO schema_migrations (version, name)
VALUES (59, 'branch_currency')
ON CONFLICT (version) DO NOTHING;

COMMIT;
