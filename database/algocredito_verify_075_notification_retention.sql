-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 075: retención de notificaciones.
\set ON_ERROR_STOP on

SELECT 'migracion_075' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 75;

SELECT 'indice_075' AS check, count(*) AS found, 1 AS expected
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname = 'notifications_recipient_recent_075';

-- La poda corre con los permisos de quien llama: FORCE RLS no se salta ni
-- siendo dueño de la tabla.
SELECT 'poda_no_definer_075' AS check, count(*) AS found, 1 AS expected
FROM pg_proc
WHERE proname = 'prune_notifications_075' AND prosecdef = false;

-- Nadie conserva más de 100 avisos.
SELECT 'limite_respetado_075' AS check,
       COALESCE(MAX(total), 0) AS found, 100 AS expected_max
FROM (
  SELECT COUNT(*) AS total
  FROM notifications
  GROUP BY tenant_id, recipient_user_id
) AS bandeja;

-- La poda solo alcanza a la bandeja de avisos: ninguna tabla financiera,
-- de auditoría o de caja aparece en su definición.
SELECT 'alcance_limitado_075' AS check, count(*) AS found, 1 AS expected
FROM pg_proc
WHERE proname = 'prune_notifications_075'
  AND prosrc LIKE '%notifications%'
  AND prosrc NOT LIKE '%payments%'
  AND prosrc NOT LIKE '%audit_logs%'
  AND prosrc NOT LIKE '%cash_%'
  AND prosrc NOT LIKE '%loans%';
