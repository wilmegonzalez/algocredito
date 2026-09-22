-- PrestaFlow 078: índices justificados por medición, no por sospecha.
--
-- Cada índice de este archivo sale de un `EXPLAIN (ANALYZE, BUFFERS)` sobre
-- una empresa sembrada con volumen realista —20 000 clientes, 30 000
-- préstamos, 360 000 cuotas, 120 000 pagos—, porque con los cientos de filas
-- de una instalación de pruebas el planificador siempre elige recorrido
-- secuencial y ninguna medición significa nada.
--
-- No se añade ningún índice "por si acaso": un índice de más cuesta espacio y
-- ralentiza cada escritura.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- loans (tenant_id, client_id)
--
-- Evidencia: el listado de clientes calcula por cada cliente su cantidad de
-- préstamos y su saldo vivo. Sin este índice el plan usaba
-- `loans_tenant_servicing_branch_041` y filtraba después:
--
--   Index Scan using loans_tenant_origin_branch_041 on loans
--     Rows Removed by Filter: 29999   (loops=200)
--
-- Es decir, recorría los 30 000 préstamos de la empresa y descartaba 29 999,
-- doscientas veces seguidas: seis millones de filas examinadas para pintar
-- una página. El mismo acceso aparece en la ficha del cliente y en cualquier
-- consulta que parta de un cliente para llegar a sus créditos.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_loans_tenant_client_078
  ON loans (tenant_id, client_id);

COMMENT ON INDEX idx_loans_tenant_client_078 IS
  'Préstamos de un cliente. Justificado por EXPLAIN: sin él, el listado de '
  'clientes descartaba 29 999 filas por cada cliente mostrado.';

INSERT INTO schema_migrations (version, name)
VALUES (78, 'performance_indexes')
ON CONFLICT (version) DO NOTHING;

COMMIT;
