\set ON_ERROR_STOP on
\pset pager off

\echo 'AlgoCredito 049 - diagnóstico previo de caja y conciliación'
\echo 'Este archivo no modifica datos.'

\echo ''
\echo 'Estructuras de caja preexistentes'
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND (
    table_name ILIKE '%cash%'
    OR table_name ILIKE '%reconcil%'
    OR table_name ILIKE '%deposit%'
  )
ORDER BY table_name;

\echo ''
\echo 'Pagos por método, estado y moneda'
SELECT
  payment.tenant_id,
  payment.currency,
  payment.method,
  payment.status,
  count(*) AS payments,
  coalesce(sum(payment.amount), 0)::numeric(18,2) AS amount
FROM payments AS payment
GROUP BY
  payment.tenant_id,
  payment.currency,
  payment.method,
  payment.status
ORDER BY
  payment.tenant_id,
  payment.currency,
  payment.method,
  payment.status;

\echo ''
\echo 'Pagos sin datos de atribución operativa suficientes'
SELECT
  payment.tenant_id,
  count(*) FILTER (WHERE payment.collection_branch_id IS NULL) AS without_branch,
  count(*) FILTER (WHERE payment.recorded_by IS NULL) AS without_recorder,
  count(*) FILTER (
    WHERE payment.collected_by IS NULL
      AND payment.responsible_user_id IS NULL
  ) AS without_collector_or_responsible
FROM payments AS payment
GROUP BY payment.tenant_id
ORDER BY payment.tenant_id;

\echo ''
\echo 'Sucursales activas que recibirán una caja predeterminada'
SELECT
  branch.tenant_id,
  branch.id AS branch_id,
  branch.code,
  branch.name,
  organization.currency
FROM branches AS branch
JOIN organizations AS organization
  ON organization.id = branch.tenant_id
WHERE branch.status = 'ACTIVE'
  AND branch.archived_at IS NULL
ORDER BY branch.tenant_id, branch.is_main DESC, branch.name;

\echo ''
\echo 'El upgrade no inventará sesiones históricas. Los pagos existentes quedarán marcados como legacy sin sesión.'
