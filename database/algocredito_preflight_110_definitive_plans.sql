-- Read-only. Inventario de dependencias históricas antes de aplicar 110.
\set ON_ERROR_STOP on

SELECT p.code,
       count(DISTINCT s.id) AS subscriptions,
       count(DISTINCT spp.id) AS store_products,
       count(DISTINCT snapshot.id) AS entitlement_snapshots
  FROM plans p
  LEFT JOIN subscriptions s ON s.plan_id=p.id
  LEFT JOIN plan_store_products spp ON spp.plan_id=p.id
  LEFT JOIN subscription_entitlement_snapshots snapshot ON snapshot.local_plan_id=p.id
 WHERE p.code IN ('STARTER','PRO','BUSINESS')
 GROUP BY p.code
 ORDER BY p.code;

SELECT external_plan_code,status,count(*) AS mappings
  FROM algoback_plan_mappings
 WHERE external_plan_code IN ('emprendedor','profesional','empresarial')
 GROUP BY external_plan_code,status
 ORDER BY external_plan_code,status;

SELECT requested_plan,pending_plan,provisioning_status,count(*) AS links
  FROM algoback_subscription_links
 WHERE requested_plan='emprendedor' OR pending_plan='emprendedor'
 GROUP BY requested_plan,pending_plan,provisioning_status
 ORDER BY requested_plan,pending_plan,provisioning_status;
