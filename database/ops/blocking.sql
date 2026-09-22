-- ¿Quién bloquea a quién? (leer con cualquier rol que vea pg_stat_activity)
--
--   psql "$DATABASE_URL" -f ops/blocking.sql
--
-- Una fila por sesión bloqueada: su PID, quién la bloquea, cuánto lleva
-- esperando, la edad de la transacción del bloqueador, ambas consultas y el
-- cerrojo. Vacío = nadie espera a nadie.
\set ON_ERROR_STOP on
SELECT
  blocked.pid                                  AS blocked_pid,
  blocked.usename                              AS blocked_user,
  now() - blocked.query_start                  AS blocked_for,
  blocked.wait_event_type || '/' || blocked.wait_event AS wait,
  left(regexp_replace(blocked.query, '\s+', ' ', 'g'), 120) AS blocked_query,
  blocker.pid                                  AS blocker_pid,
  blocker.usename                              AS blocker_user,
  blocker.state                                AS blocker_state,
  now() - blocker.xact_start                   AS blocker_xact_age,
  left(regexp_replace(blocker.query, '\s+', ' ', 'g'), 120) AS blocker_query,
  waiting.locktype,
  waiting.mode                                 AS wanted_mode,
  waiting.relation::regclass                   AS relation
FROM pg_stat_activity AS blocked
JOIN pg_locks AS waiting
  ON waiting.pid = blocked.pid AND NOT waiting.granted
JOIN LATERAL unnest(pg_blocking_pids(blocked.pid)) AS b(pid) ON true
JOIN pg_stat_activity AS blocker ON blocker.pid = b.pid
WHERE blocked.datname = current_database()
ORDER BY blocked_for DESC;

-- Transacciones abiertas sin hacer nada: retienen cerrojos y frenan VACUUM.
SELECT pid, usename, application_name, now() - xact_start AS xact_age,
       now() - state_change AS idle_for,
       left(regexp_replace(query, '\s+', ' ', 'g'), 120) AS last_query
FROM pg_stat_activity
WHERE datname = current_database()
  AND state = 'idle in transaction'
ORDER BY xact_start;
