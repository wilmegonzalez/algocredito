-- Salud general: conexiones, caché, WAL, checkpoints, tamaño, deadlocks.
--
--   psql "$DATABASE_URL" -f ops/health.sql
--
-- Cifras de referencia: cache hit > 99 % en una base que cabe en memoria;
-- checkpoints «requested» (por volumen) por encima de los «timed» (por
-- tiempo) significa max_wal_size corto; conexiones cerca de max_connections
-- significa que el pool de la aplicación o los procesos son demasiados.
\set ON_ERROR_STOP on

\echo '=== Base ==='
SELECT current_database() AS base, version() AS version,
       pg_size_pretty(pg_database_size(current_database())) AS tamano,
       (SELECT setting FROM pg_settings WHERE name = 'max_connections') AS max_connections,
       (SELECT setting FROM pg_settings WHERE name = 'shared_buffers') AS shared_buffers_8k,
       (SELECT setting FROM pg_settings WHERE name = 'work_mem') AS work_mem_kb,
       (SELECT stats_reset FROM pg_stat_database WHERE datname = current_database()) AS stats_desde;

\echo '=== Conexiones por estado y aplicación ==='
SELECT application_name, state, COUNT(*) AS conexiones,
       max(now() - state_change) AS mas_antigua
FROM pg_stat_activity
WHERE datname = current_database()
GROUP BY application_name, state
ORDER BY conexiones DESC;

\echo '=== Caché, temporales, deadlocks, conflictos ==='
SELECT round(100.0 * blks_hit / NULLIF(blks_hit + blks_read, 0), 2) AS cache_hit_pct,
       blks_read, temp_files, pg_size_pretty(temp_bytes) AS temp_bytes,
       deadlocks, conflicts, xact_commit, xact_rollback,
       tup_returned, tup_fetched, tup_inserted, tup_updated, tup_deleted
FROM pg_stat_database
WHERE datname = current_database();

\echo '=== Checkpoints y WAL ==='
SELECT num_timed AS checkpoints_por_tiempo, num_requested AS checkpoints_por_volumen,
       round(write_time / 1000) AS write_s, round(sync_time / 1000) AS sync_s,
       buffers_written
FROM pg_stat_checkpointer;
SELECT wal_records, wal_fpi AS full_page_images, pg_size_pretty(wal_bytes) AS wal_bytes,
       wal_buffers_full
FROM pg_stat_wal;

\echo '=== Tablas más grandes ==='
SELECT relname AS tabla, pg_size_pretty(pg_total_relation_size(relid)) AS total,
       pg_size_pretty(pg_relation_size(relid)) AS datos,
       pg_size_pretty(pg_indexes_size(relid)) AS indices, n_live_tup AS filas
FROM pg_stat_user_tables
ORDER BY pg_total_relation_size(relid) DESC
LIMIT 15;
