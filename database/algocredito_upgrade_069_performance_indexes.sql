-- PrestaFlow 069: índices que faltaban, encontrados midiendo con volumen.
--
-- Medido con 5.000 clientes, 6.000 préstamos, 72.000 cuotas y 33.600 pagos
-- (`prestaflow_perf_seed.sql` + `prestaflow_perf_bench.sql`). Cada índice de
-- aquí corrige un `Seq Scan` observado en el plan, no una sospecha.
--
-- Ninguno cambia el comportamiento: solo el camino por el que PostgreSQL
-- llega a las mismas filas.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Distribución de un pago.
--
-- El detector de inconsistencias comprueba, por cada pago confirmado, si
-- tiene distribución. Sin índice por `payment_id` eso era un `Seq Scan` de
-- `payment_allocations` **repetido una vez por pago**: con 33.600 pagos el
-- plan mostraba `loops=33600`. Es el hallazgo más caro de la medición.
--
-- El índice existente (`payment_allocations_goal_payment_idx`) empieza por
-- otra columna, así que no sirve para buscar por pago.
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_payment_allocations_tenant_payment_069
  ON payment_allocations (tenant_id, payment_id);

-- ---------------------------------------------------------------------------
-- 2. Listado de clientes.
--
-- La pantalla ordena por fecha de alta descendente y pagina. Sin este índice
-- el plan hacía `Seq Scan` de la tabla entera para devolver 25 filas.
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_clients_tenant_created_069
  ON clients (tenant_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 3. Cuotas vencidas.
--
-- El centro de tareas y la cartera cuentan las cuotas activas sin pagar y
-- vencidas. `idx_installments_due` no cubría el filtro por estado, así que
-- el conteo escaneaba las 72.000 cuotas.
--
-- Índice parcial: solo indexa lo que se consulta, y no crece con las cuotas
-- ya pagadas, que son la mayoría en una cartera sana.
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_installments_pending_due_069
  ON installments (tenant_id, due_date, loan_id)
  WHERE is_active = true AND status <> 'PAID';

-- ---------------------------------------------------------------------------
-- 4. Recibo de un pago.
--
-- El detector busca, por cada pago, si tiene recibo. Mismo patrón que el
-- punto 1.
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_payment_receipts_tenant_payment_069
  ON payment_receipts (tenant_id, payment_id);

-- ---------------------------------------------------------------------------
-- 5. Desembolso confirmado de un préstamo.
--
-- La comprobación «préstamo activo sin desembolso confirmado» recorría los
-- desembolsos por préstamo. Parcial, porque solo interesan los vigentes.
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_loan_disbursements_confirmed_069
  ON loan_disbursements (tenant_id, loan_id)
  WHERE status = 'CONFIRMED' AND reversed_at IS NULL;

INSERT INTO schema_migrations (version, name)
VALUES (69, 'performance_indexes_from_load_testing')
ON CONFLICT (version) DO NOTHING;

COMMIT;

-- Los índices nuevos no se usan hasta que el planificador conoce su forma.
ANALYZE payment_allocations;
ANALYZE clients;
ANALYZE installments;
ANALYZE payment_receipts;
ANALYZE loan_disbursements;
