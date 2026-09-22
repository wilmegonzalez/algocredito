-- verify-mode: read-only
\set ON_ERROR_STOP on

SELECT CASE
         WHEN is_nullable = 'YES'
         THEN 'OK: la sesión de captura puede expirar sin borrar la ubicación'
         ELSE 'FALLO: auth_session_id todavía bloquea la retención de sesiones'
       END AS session_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'geolocation_records'
  AND column_name = 'auth_session_id';

SELECT CASE
         WHEN constraint_row.confdeltype = 'n'
          AND pg_get_constraintdef(constraint_row.oid)
                LIKE '%ON DELETE SET NULL (auth_session_id)%'
         THEN 'OK: al purgar la sesión solo se separa auth_session_id'
         ELSE 'FALLO: la FK no conserva correctamente la evidencia geográfica'
       END AS session_delete_rule
FROM pg_constraint AS constraint_row
WHERE constraint_row.conrelid = 'geolocation_records'::regclass
  AND constraint_row.conname =
    'geolocation_records_tenant_id_auth_session_id_fkey';

SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM schema_migrations WHERE version = 92
         )
         THEN 'OK: esquema incluye la versión 92'
         ELSE 'FALLO: la migración 92 no quedó registrada'
       END AS version;
