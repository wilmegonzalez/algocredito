-- Tuplas muertas, hinchazón y estado de autovacuum.
--
--   psql "$DATABASE_URL" -f ops/bloat-and-vacuum.sql
--
-- La hinchazón se estima desde estadísticas (sin pgstattuple): sirve para
-- ordenar por dónde mirar, no como cifra exacta. No programes VACUUM FULL ni
-- REINDEX por un porcentaje: un VACUUM normal a tiempo (autovacuum bien
-- ajustado) evita que haga falta. `xid_age` por encima de ~1.000 millones
-- exige atención inmediata (wraparound).
\set ON_ERROR_STOP on

\echo '=== Tuplas muertas y último vacuum/analyze ==='
SELECT relname AS tabla, n_live_tup AS vivas, n_dead_tup AS muertas,
       round(100.0 * n_dead_tup / NULLIF(n_live_tup + n_dead_tup, 0), 1) AS muertas_pct,
       n_tup_upd AS updates, n_tup_hot_upd AS hot_updates,
       round(100.0 * n_tup_hot_upd / NULLIF(n_tup_upd, 0), 1) AS hot_pct,
       last_autovacuum, last_autoanalyze, autovacuum_count, autoanalyze_count
FROM pg_stat_user_tables
ORDER BY n_dead_tup DESC
LIMIT 25;

\echo '=== Hinchazón estimada de tablas (> 1 MB) ==='
SELECT c.relname AS tabla,
       pg_size_pretty(pg_relation_size(c.oid)) AS tamano,
       pg_size_pretty(pg_total_relation_size(c.oid)) AS con_indices,
       round(100.0 * s.n_dead_tup / NULLIF(s.n_live_tup + s.n_dead_tup, 0), 1) AS muertas_pct,
       c.reloptions
FROM pg_class c
JOIN pg_stat_user_tables s ON s.relid = c.oid
WHERE c.relkind = 'r' AND pg_relation_size(c.oid) > 1024 * 1024
ORDER BY pg_relation_size(c.oid) DESC;

\echo '=== Edad de transacción (wraparound) ==='
SELECT datname, age(datfrozenxid) AS xid_age,
       round(100.0 * age(datfrozenxid) / 2000000000, 2) AS pct_hacia_wraparound
FROM pg_database
WHERE datname = current_database();

\echo '=== Autovacuum en curso ==='
SELECT pid, now() - xact_start AS running, left(query, 120) AS query
FROM pg_stat_activity
WHERE backend_type = 'autovacuum worker';
