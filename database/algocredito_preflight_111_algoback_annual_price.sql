-- Read-only. Verifica que el catálogo proyectado puede conservar el precio anual autoritativo.
\set ON_ERROR_STOP on

SELECT external_plan_code,price_yearly_per_month
  FROM algoback_plan_catalog
 WHERE price_yearly_per_month IS NULL OR price_yearly_per_month<=0
 ORDER BY external_plan_code;

SELECT tenant_id,external_plan_code,price_yearly_per_month
  FROM subscription_entitlement_snapshots
 WHERE price_yearly_per_month IS NULL OR price_yearly_per_month<=0
 ORDER BY tenant_id,external_plan_code;
