-- AlgoCrédito 137: el precio anual de AlgoBack admite el redondeo de su
-- equivalente mensual.
--
-- La 111 exigía `price_yearly = round(price_yearly_per_month*12,2)`: el anual
-- tenía que salir del equivalente mensual. AlgoBack es la autoridad comercial
-- y publica los dos; cuando fija el anual (100) y deriva el equivalente
-- (100/12 = 8,33), 8,33 × 12 = 99,96 y la fila no se podía guardar. El
-- catálogo nuevo se rechazaba y AlgoCrédito seguía ofreciendo el anterior.
--
-- Ahora vale cualquiera de las dos derivaciones:
--   price_yearly = round(price_yearly_per_month*12,2)   (el anual sale del mensual)
--   price_yearly_per_month = round(price_yearly/12,2)   (el mensual sale del anual)
-- Sigue siendo una regla de coherencia entre dos números del mismo plan, no
-- un precio fijo. Aplica al catálogo y a los snapshots de entitlement, que
-- copian el plan confirmado.
--
-- Sin preflight: la condición nueva contiene a la anterior (A implica A o B),
-- así que ninguna fila que ya cumplía la 111 puede incumplir esta. El verify
-- lo comprueba igualmente sobre los datos.
--
-- Compatible hacia atrás: la restricción solo se relaja. El código anterior
-- escribe filas que cumplen la regla de la 111, que también cumplen esta.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE algoback_plan_catalog
  DROP CONSTRAINT IF EXISTS algoback_plan_catalog_price_yearly_111,
  DROP CONSTRAINT IF EXISTS algoback_plan_catalog_price_yearly_137;
ALTER TABLE algoback_plan_catalog
  ADD CONSTRAINT algoback_plan_catalog_price_yearly_137 CHECK (
    price_yearly>0 AND (
      price_yearly=round(price_yearly_per_month*12,2)
      OR price_yearly_per_month=round(price_yearly/12,2)
    )
  );

ALTER TABLE subscription_entitlement_snapshots
  DROP CONSTRAINT IF EXISTS subscription_entitlement_price_yearly_111,
  DROP CONSTRAINT IF EXISTS subscription_entitlement_price_yearly_137;
ALTER TABLE subscription_entitlement_snapshots
  ADD CONSTRAINT subscription_entitlement_price_yearly_137 CHECK (
    price_yearly>0 AND (
      price_yearly=round(price_yearly_per_month*12,2)
      OR price_yearly_per_month=round(price_yearly/12,2)
    )
  );

INSERT INTO schema_migrations(version,name)
VALUES(137,'algoback_annual_price_rounding') ON CONFLICT(version) DO NOTHING;
COMMIT;
