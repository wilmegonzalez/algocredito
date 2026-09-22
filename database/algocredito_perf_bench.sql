-- AlgoCredito: medición de las consultas que más se usan.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -v tenant="'<uuid-de-la-empresa>'" -f algocredito_perf_bench.sql
--
-- Mide con `EXPLAIN (ANALYZE, BUFFERS)` sobre datos ya cargados. Lo que se
-- vigila es el tiempo de ejecución y, sobre todo, que no aparezca un
-- `Seq Scan` sobre las tablas grandes: un escaneo completo que hoy tarda
-- 40 ms tardará 4 s cuando la cartera crezca diez veces.
\set ON_ERROR_STOP on
\timing on

SELECT set_config('app.tenant_id', :tenant, false),
       set_config('app.branch_scope_enabled', 'true', false),
       set_config('app.branch_all', 'true', false),
       set_config('app.branch_ids', '', false);

\echo ''
\echo '=== 1. Listado de clientes paginado ==='
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT customer.id, customer.first_name, customer.last_name, customer.phone,
       branch.name AS branch_name
FROM clients AS customer
LEFT JOIN branches AS branch
  ON branch.tenant_id = customer.tenant_id
 AND branch.id = customer.servicing_branch_id
WHERE customer.tenant_id = :tenant::uuid
ORDER BY customer.created_at DESC
LIMIT 25;

\echo ''
\echo '=== 2. Cartera vencida (la consulta más cara de cobranza) ==='
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT loan.loan_number, installment.installment_number,
       installment.due_date,
       (installment.total_amount - installment.paid_amount) AS pendiente
FROM installments AS installment
JOIN loans AS loan
  ON loan.tenant_id = installment.tenant_id AND loan.id = installment.loan_id
WHERE installment.tenant_id = :tenant::uuid
  AND installment.is_active = true
  AND installment.status <> 'PAID'
  AND installment.due_date < CURRENT_DATE
ORDER BY installment.due_date
LIMIT 100;

\echo ''
\echo '=== 3. Pagos de un período amplio ==='
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT payment.operational_date, payment.currency,
       SUM(payment.amount) AS total, COUNT(*) AS cantidad
FROM payments AS payment
WHERE payment.tenant_id = :tenant::uuid
  AND payment.status = 'CONFIRMED'
  AND payment.operational_date >= CURRENT_DATE - 365
GROUP BY payment.operational_date, payment.currency
ORDER BY payment.operational_date DESC;

\echo ''
\echo '=== 4. Centro de tareas (una sola consulta, sin N+1) ==='
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT
  (SELECT COUNT(*)::int FROM clients
    WHERE tenant_id = :tenant::uuid AND approval_status = 'PENDING_APPROVAL')
    AS clientes_pendientes,
  (SELECT COUNT(*)::int FROM loans
    WHERE tenant_id = :tenant::uuid AND status = 'PENDING_APPROVAL')
    AS prestamos_pendientes,
  (SELECT COUNT(*)::int FROM installments
    WHERE tenant_id = :tenant::uuid AND is_active = true
      AND status <> 'PAID' AND due_date < CURRENT_DATE)
    AS cuotas_vencidas;

\echo ''
\echo '=== 5. Detector de inconsistencias sobre toda la cartera ==='
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT COUNT(*) FROM detect_financial_inconsistencies_067(:tenant::uuid);

\echo ''
\echo '=== 6. Exportación de pagos (con su tope) ==='
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT payment.receipt_number, payment.operational_date, loan.loan_number,
       payment.amount, payment.status
FROM payments AS payment
JOIN loans AS loan
  ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
WHERE payment.tenant_id = :tenant::uuid
ORDER BY payment.operational_date DESC, payment.created_at DESC
LIMIT 10000;

\echo ''
\echo '=== Escaneos secuenciales sobre las tablas grandes ==='
-- Un `seq_scan` que crece en estas tablas es la señal temprana de que falta
-- un índice: hoy se nota poco, con diez veces más datos se nota mucho.
SELECT relname AS tabla, seq_scan AS escaneos_completos,
       idx_scan AS por_indice, n_live_tup AS filas
FROM pg_stat_user_tables
WHERE relname IN ('clients', 'loans', 'installments', 'payments')
ORDER BY relname;

\echo ''
\echo '=== 7. Listado de préstamos paginado (antes no tenía tope) ==='
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT loan.id, loan.loan_number,
       COALESCE((
         SELECT SUM(payment.amount) FROM payments AS payment
          WHERE payment.tenant_id = loan.tenant_id
            AND payment.loan_id = loan.id
            AND payment.status = 'CONFIRMED'
       ), 0)::float AS pagado
FROM loans AS loan
JOIN clients AS customer
  ON customer.id = loan.client_id AND customer.tenant_id = loan.tenant_id
WHERE loan.tenant_id = :tenant::uuid
ORDER BY loan.created_at DESC, loan.id DESC
LIMIT 25 OFFSET 0;

\echo ''
\echo '=== 8. Bandeja de trabajo: cuotas vencidas ==='
-- Sin el `WITH scope` que escondía las constantes al planificador. La
-- diferencia no es el índice —existe desde el 069— sino que se pueda usar.
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF)
SELECT installment.id, loan.loan_number, installment.due_date
FROM installments AS installment
JOIN loans AS loan
  ON loan.tenant_id = installment.tenant_id
 AND loan.id = installment.loan_id
 AND loan.status::text IN ('DISBURSED', 'ACTIVE', 'DEFAULTED')
JOIN clients AS customer
  ON customer.id = loan.client_id AND customer.tenant_id = loan.tenant_id
WHERE installment.tenant_id = :tenant::uuid
  AND installment.is_active = true
  AND installment.status <> 'PAID'
  AND installment.total_amount > installment.paid_amount
  AND installment.due_date < CURRENT_DATE
ORDER BY installment.due_date
LIMIT 20;
