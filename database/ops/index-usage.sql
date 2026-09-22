-- Índices: uso, tamaño, escrituras y redundancia.
--
--   psql "$DATABASE_URL" -f ops/index-usage.sql
--
-- `idx_scan = 0` en una instalación pequeña o reciente no significa que el
-- índice sobre: las estadísticas se reinician con cada `pg_stat_reset()` y
-- muchos índices existen para restricciones (únicos, claves foráneas) o para
-- consultas mensuales. Antes de retirar uno: que no sea único, que lleve
-- meses sin uso (`stats_reset` de pg_stat_database) y que ninguna consulta
-- de reportes lo necesite. Los duplicados sí se retiran sin más.
\set ON_ERROR_STOP on

\echo '=== Índices por tamaño, con su uso ==='
SELECT s.relname AS tabla, s.indexrelname AS indice,
       pg_size_pretty(pg_relation_size(s.indexrelid)) AS tamano,
       s.idx_scan AS lecturas, s.idx_tup_read AS tuplas_leidas,
       t.n_tup_ins + t.n_tup_upd + t.n_tup_del AS escrituras_tabla,
       i.indisunique AS unico, i.indpred IS NOT NULL AS parcial
FROM pg_stat_user_indexes s
JOIN pg_index i ON i.indexrelid = s.indexrelid
JOIN pg_stat_user_tables t ON t.relid = s.relid
ORDER BY pg_relation_size(s.indexrelid) DESC
LIMIT 40;

\echo '=== Índices sin ninguna lectura desde el último reinicio de estadísticas (excluye únicos) ==='
SELECT s.relname AS tabla, s.indexrelname AS indice,
       pg_size_pretty(pg_relation_size(s.indexrelid)) AS tamano,
       t.n_tup_ins + t.n_tup_upd + t.n_tup_del AS escrituras_tabla
FROM pg_stat_user_indexes s
JOIN pg_index i ON i.indexrelid = s.indexrelid
JOIN pg_stat_user_tables t ON t.relid = s.relid
WHERE s.idx_scan = 0 AND NOT i.indisunique
ORDER BY pg_relation_size(s.indexrelid) DESC;

\echo '=== Índices cuyas columnas son prefijo de otro índice de la misma tabla (candidatos a duplicado) ==='
WITH idx AS (
  SELECT i.indexrelid, i.indrelid, c.relname AS tabla, ic.relname AS indice,
         (i.indkey::int2[])[0:i.indnkeyatts - 1] AS claves, i.indisunique AS unico,
         pg_get_expr(i.indpred, i.indrelid) AS predicado
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indrelid
  JOIN pg_class ic ON ic.oid = i.indexrelid
  WHERE c.relnamespace = 'public'::regnamespace AND i.indexprs IS NULL
)
SELECT a.tabla, a.indice AS redundante, b.indice AS cubierto_por,
       pg_size_pretty(pg_relation_size(a.indexrelid)) AS tamano
FROM idx a
JOIN idx b ON a.indrelid = b.indrelid AND a.indexrelid <> b.indexrelid
WHERE b.claves[0:array_length(a.claves, 1) - 1] = a.claves
  AND NOT a.unico
  AND a.predicado IS NOT DISTINCT FROM b.predicado
  AND (array_length(b.claves, 1) > array_length(a.claves, 1) OR b.unico OR a.indice > b.indice)
ORDER BY 1, 2;

\echo '=== Recorridos secuenciales por tabla (un seq_scan que crece en una tabla grande = índice que falta) ==='
SELECT relname AS tabla, seq_scan, seq_tup_read, idx_scan,
       n_live_tup AS filas, pg_size_pretty(pg_relation_size(relid)) AS tamano
FROM pg_stat_user_tables
WHERE n_live_tup > 10000
ORDER BY seq_tup_read DESC
LIMIT 20;
