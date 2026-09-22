-- PrestaFlow 080: los índices que necesitan los listados paginados.
--
-- Paginar de verdad cambia lo que la base tiene que hacer. Antes el listado
-- de préstamos pedía las 30 000 filas de la empresa: daba igual el orden,
-- había que leerlas todas. Ahora pide 25 y el orden decide si se leen 25 o
-- se ordenan 30 000 para tirar 29 975.
--
-- Medido sobre una empresa sembrada con 20 000 clientes, 30 000 préstamos,
-- 360 000 cuotas y 120 000 pagos. Sin este índice:
--
--   Parallel Seq Scan on loans (rows=15000 loops=2)
--   Sort Method: quicksort  Memory: 3378kB
--   Execution Time: 13.596 ms
--
-- Con él, el recorrido se detiene en la fila 25:
--
--   Index Scan using idx_loans_tenant_created_080 (rows=25)
--   Execution Time: 1.549 ms
--
-- Es aditiva: crea un índice si no existe y no toca ninguna fila.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- loans (tenant_id, created_at DESC, id DESC)
--
-- El orden del listado de préstamos, que es también el del desempate: sin
-- `id` en el índice, dos préstamos creados en el mismo instante pueden
-- cambiar de sitio entre una página y la siguiente, y uno de los dos no se
-- ve nunca mientras el otro sale dos veces.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_loans_tenant_created_080
  ON loans (tenant_id, created_at DESC, id DESC);

COMMENT ON INDEX idx_loans_tenant_created_080 IS
  'Orden del listado de préstamos. Justificado por EXPLAIN: sin él se '
  'ordenaban 30 000 filas para devolver 25.';

INSERT INTO schema_migrations (version, name)
VALUES (80, 'listing_indexes')
ON CONFLICT (version) DO NOTHING;

COMMIT;
