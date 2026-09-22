-- PrestaFlow 086: índices de cobertura para el Dashboard.
--
-- El Dashboard tardaba 555 ms de punta a punta y la SQL se llevaba unos
-- 190 ms de eso. Casi toda esa SQL era una sola consulta —la de importes por
-- moneda— que sumaba cartera, mora e ingresos del mes. Medido sobre la
-- empresa de referencia (20 000 clientes, 30 000 préstamos, 360 000 cuotas y
-- 120 000 pagos), con caché caliente y repitiendo cada medición:
--
--   antes: 160 ms, 191 ms, 206 ms
--   ahora: 115 ms, 116 ms, 116 ms
--
-- Dos cosas la frenaban y las dos se arreglan aquí.
--
-- 1. La suma de pagos por préstamo leía el índice y luego iba a la tabla a
--    buscar el importe, 120 000 veces:
--
--      Bitmap Heap Scan on payments (rows=120000)
--
--    El índice ya existía —`idx_payments_confirmed_loan_created`— pero no
--    llevaba `amount`, así que el salto al heap era obligatorio.
--
-- 2. Las cuotas vencidas se resolvían con un recorrido secuencial completo
--    que descartaba más de la mitad de lo que leía:
--
--      Parallel Seq Scan on installments
--      Rows Removed by Filter: 66129
--
--    También existía un índice parcial —`idx_installments_pending_due_069`—
--    y también le faltaban las columnas de importe.
--
-- En los dos casos la corrección es la misma: añadir las columnas al índice
-- con INCLUDE para que la lectura no tenga que bajar a la tabla. El índice
-- nuevo contiene al viejo (mismas columnas de búsqueda, en el mismo orden, y
-- el mismo filtro parcial), de modo que ninguna consulta que usara el viejo
-- pierde su camino. Por eso el viejo se retira: mantener los dos duplicaría
-- el coste de escritura de `payments`, que es la tabla que más se escribe.
--
-- Es aditiva sobre los datos: crea y retira índices, no toca ninguna fila.
--
-- CREATE INDEX CONCURRENTLY no puede ir dentro de una transacción, así que
-- esta migración no abre BEGIN. Si algo falla a medio camino, PostgreSQL
-- deja el índice marcado como inválido y basta con volver a ejecutarla: los
-- pasos son idempotentes y el índice inválido se elimina antes de rehacerlo.
\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- payments: el importe dentro del índice
-- ---------------------------------------------------------------------------
DROP INDEX CONCURRENTLY IF EXISTS idx_payments_confirmed_loan_amount_086;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_payments_confirmed_loan_amount_086
  ON payments (tenant_id, loan_id, created_at DESC, id DESC)
  INCLUDE (amount)
  WHERE status = 'CONFIRMED';

COMMENT ON INDEX idx_payments_confirmed_loan_amount_086 IS
  'Pagos confirmados por préstamo con el importe incluido. Sustituye a '
  'idx_payments_confirmed_loan_created: mismas columnas de búsqueda más '
  'amount, para que el Dashboard no salte a la tabla 120 000 veces.';

-- El índice anterior queda contenido en el nuevo y se retira para no pagar
-- dos veces el coste de escritura en la tabla de pagos.
DROP INDEX CONCURRENTLY IF EXISTS idx_payments_confirmed_loan_created;

-- ---------------------------------------------------------------------------
-- installments: los importes dentro del índice
-- ---------------------------------------------------------------------------
DROP INDEX CONCURRENTLY IF EXISTS idx_installments_pending_amounts_086;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_installments_pending_amounts_086
  ON installments (tenant_id, due_date, loan_id)
  INCLUDE (total_amount, paid_amount)
  WHERE is_active = true AND status <> 'PAID';

COMMENT ON INDEX idx_installments_pending_amounts_086 IS
  'Cuotas vivas no pagadas por fecha, con los importes incluidos. Sustituye '
  'a idx_installments_pending_due_069: evita el recorrido secuencial que '
  'descartaba 66 129 filas de las que leía.';

DROP INDEX CONCURRENTLY IF EXISTS idx_installments_pending_due_069;

-- Sin estadísticas frescas el planificador puede seguir eligiendo el plan
-- viejo aunque el índice nuevo ya exista.
ANALYZE payments;
ANALYZE installments;

INSERT INTO schema_migrations (version, name)
VALUES (86, 'dashboard_covering_indexes')
ON CONFLICT (version) DO NOTHING;
