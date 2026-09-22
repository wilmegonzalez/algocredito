-- verify-mode: fixtures
--
-- Esta verificación **escribe filas de prueba** para ejercitar el esquema, así
-- que NO se ejecuta automáticamente sobre la base de producción: dejaría
-- clientes, sucursales o cuadres inventados entre los de verdad.
--
-- Se ejecuta a mano sobre una base desechable, o desde las pruebas del
-- backend, que levantan la suya.

\set ON_ERROR_STOP on
\pset pager off

\echo 'AlgoCredito 027 - verificacion de notificaciones y reportes'

SELECT organization.id AS tenant_id,
       membership.user_id AS current_user_id,
       (CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date AS operational_date,
       ((CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date - 30) AS from_date
FROM organizations organization
JOIN memberships membership ON membership.tenant_id = organization.id
WHERE organization.is_active = true
  AND membership.is_active = true
ORDER BY organization.created_at
LIMIT 1
\gset

SELECT set_config('app.tenant_id', :'tenant_id', false);

BEGIN;

SELECT 'verify-027-' || gen_random_uuid()::text AS dedupe_key
\gset

INSERT INTO notification_outbox (
  tenant_id, event_type, aggregate_type, title, body, deduplication_key
)
VALUES (
  :'tenant_id', 'PAYMENT_RECEIVED', 'verification',
  'Verificacion temporal', 'Este registro se revierte al finalizar.',
  :'dedupe_key'
)
ON CONFLICT (tenant_id, deduplication_key) DO NOTHING;

INSERT INTO notification_outbox (
  tenant_id, event_type, aggregate_type, title, body, deduplication_key
)
VALUES (
  :'tenant_id', 'PAYMENT_RECEIVED', 'verification',
  'Verificacion temporal', 'Este registro se revierte al finalizar.',
  :'dedupe_key'
)
ON CONFLICT (tenant_id, deduplication_key) DO NOTHING;

SELECT 1 / CASE WHEN COUNT(*) = 1 THEN 1 ELSE 0 END AS outbox_deduplication_ok
FROM notification_outbox
WHERE tenant_id = :'tenant_id'
  AND deduplication_key = :'dedupe_key';

SELECT 1 / CASE WHEN relrowsecurity AND relforcerowsecurity THEN 1 ELSE 0 END
  AS notifications_rls_ok
FROM pg_class
WHERE oid = 'notifications'::regclass;

ROLLBACK;

\echo 'Consulta real del reporte de cobradores'

WITH scoped_loans AS (
  SELECT loan.*
  FROM loans loan
  WHERE loan.tenant_id = :'tenant_id'
),
assigned AS (
  SELECT assigned_to,
         COUNT(*)::int AS loans,
         COUNT(DISTINCT client_id)::int AS clients
  FROM scoped_loans
  WHERE assigned_to IS NOT NULL
  GROUP BY assigned_to
),
collected AS (
  SELECT payment.received_by AS user_id, payment.currency,
         SUM(payment.amount) AS amount, COUNT(*)::int AS payments
  FROM payments payment
  JOIN scoped_loans loan ON loan.id = payment.loan_id
  WHERE payment.tenant_id = :'tenant_id'
    AND payment.status = 'CONFIRMED'
    AND payment.operational_date BETWEEN :'from_date'::date
                                     AND :'operational_date'::date
  GROUP BY payment.received_by, payment.currency
),
overdue AS (
  SELECT loan.assigned_to AS user_id, loan.currency,
         SUM(GREATEST(installment.total_amount - installment.paid_amount, 0))
           AS amount
  FROM installments installment
  JOIN scoped_loans loan ON loan.id = installment.loan_id
  WHERE installment.tenant_id = :'tenant_id'
    AND installment.is_active = true
    AND installment.due_date < :'operational_date'::date
    AND installment.total_amount > installment.paid_amount
    AND loan.assigned_to IS NOT NULL
  GROUP BY loan.assigned_to, loan.currency
),
active_members AS (
  SELECT user_account.id, user_account.name,
         COALESCE(assigned.loans, 0)::int AS loans,
         COALESCE(assigned.clients, 0)::int AS clients
  FROM memberships membership
  JOIN users user_account ON user_account.id = membership.user_id
  JOIN roles role
    ON role.tenant_id = membership.tenant_id
   AND role.id = membership.role_id
  LEFT JOIN assigned ON assigned.assigned_to = user_account.id
  WHERE membership.tenant_id = :'tenant_id'
    AND membership.is_active = true
    AND role.code IN ('OWNER', 'ADMIN', 'COLLECTOR')
)
SELECT member.id, member.name,
       member.loans AS assigned_loans,
       member.clients AS assigned_clients,
       COALESCE(currency.value, organization.currency) AS currency,
       ROUND(COALESCE(collected.amount, 0), 2)::text AS collected,
       COALESCE(collected.payments, 0)::int AS payments,
       ROUND(COALESCE(overdue.amount, 0), 2)::text AS overdue
FROM active_members member
JOIN organizations organization ON organization.id = :'tenant_id'
LEFT JOIN LATERAL (
  SELECT item.currency AS value
  FROM collected item WHERE item.user_id = member.id
  UNION
  SELECT item.currency
  FROM overdue item WHERE item.user_id = member.id
) currency ON true
LEFT JOIN collected
  ON collected.user_id = member.id
 AND collected.currency = currency.value
LEFT JOIN overdue
  ON overdue.user_id = member.id
 AND overdue.currency = currency.value
ORDER BY COALESCE(collected.amount, 0) DESC, member.name;

\echo 'Totales confirmados por moneda; pagos anulados se muestran por separado'

SELECT payment.currency,
       COALESCE(SUM(payment.amount) FILTER (
         WHERE payment.status = 'CONFIRMED'
           AND payment.operational_date BETWEEN :'from_date'::date
                                            AND :'operational_date'::date
       ), 0)::text AS confirmed_total,
       COALESCE(SUM(payment.amount) FILTER (
         WHERE payment.status = 'VOIDED'
       ), 0)::text AS voided_total
FROM payments payment
WHERE payment.tenant_id = :'tenant_id'
GROUP BY payment.currency
ORDER BY payment.currency;

\echo 'Verificacion 027 completada; no se conservaron datos temporales.'
