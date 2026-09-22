-- Consultas que consumen la base (requiere pg_stat_statements).
--
--   psql "$DATABASE_URL" -f ops/slow-queries.sql
--
-- Necesita `shared_preload_libraries = 'pg_stat_statements'` en el servidor y
-- `CREATE EXTENSION pg_stat_statements` en la base (lo hace el rol de
-- migraciones si tiene permiso; si no, un superusuario). Cada bloque ordena
-- por un criterio distinto: tiempo total (qué gasta la base), tiempo medio
-- (qué siente el usuario), lecturas (qué toca más bloques) y archivos
-- temporales (qué ordena en disco). `queryid` identifica la consulta
-- normalizada; con él se busca el texto completo.
\set ON_ERROR_STOP on
\set limite 15

\echo '=== Por tiempo total ==='
SELECT queryid, calls,
       round(total_exec_time::numeric / 1000, 1)        AS total_s,
       round(mean_exec_time::numeric, 1)                AS mean_ms,
       round(max_exec_time::numeric, 1)                 AS max_ms,
       rows,
       shared_blks_hit + shared_blks_read               AS shared_blks,
       temp_blks_written                                AS temp_blks,
       round(wal_bytes / 1024 / 1024, 1)                AS wal_mb,
       left(regexp_replace(query, '\s+', ' ', 'g'), 110) AS query
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND query NOT ILIKE '%pg_stat_statements%'
ORDER BY total_exec_time DESC
LIMIT :limite;

\echo '=== Por tiempo medio (mínimo 20 llamadas) ==='
SELECT queryid, calls, round(mean_exec_time::numeric, 1) AS mean_ms,
       round(stddev_exec_time::numeric, 1) AS stddev_ms, rows,
       left(regexp_replace(query, '\s+', ' ', 'g'), 110) AS query
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND calls >= 20 AND query NOT ILIKE '%pg_stat_statements%'
ORDER BY mean_exec_time DESC
LIMIT :limite;

\echo '=== Por bloques leídos de disco ==='
SELECT queryid, calls, shared_blks_read, shared_blks_hit,
       round(100.0 * shared_blks_hit / NULLIF(shared_blks_hit + shared_blks_read, 0), 1) AS hit_pct,
       left(regexp_replace(query, '\s+', ' ', 'g'), 110) AS query
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
ORDER BY shared_blks_read DESC
LIMIT :limite;

\echo '=== Con archivos temporales (ordenan o agrupan en disco: subir work_mem o revisar el plan) ==='
SELECT queryid, calls, temp_blks_written, temp_blks_read,
       round(mean_exec_time::numeric, 1) AS mean_ms,
       left(regexp_replace(query, '\s+', ' ', 'g'), 110) AS query
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND temp_blks_written > 0
ORDER BY temp_blks_written DESC
LIMIT :limite;

\echo '=== Texto completo de una consulta:  SELECT query FROM pg_stat_statements WHERE queryid = <id>; ==='
