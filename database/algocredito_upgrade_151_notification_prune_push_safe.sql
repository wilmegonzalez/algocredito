-- Auditoría 13.4 (PUSH-03), autorización limitada del usuario: la poda de la
-- bandeja `prune_notifications_075` borraba los avisos más viejos y, por la
-- clave en cascada de las entregas push, también entregas que todavía debían
-- enviarse o reintentarse. Se corrige la propia función, que vuelve a ser la
-- única autoridad de la poda (la aplicación la llama).
--
-- Solo cambia esta función: misma firma, mismo retorno (lo realmente
-- borrado), SECURITY INVOKER (la RLS de la bandeja se aplica), search_path
-- fijo y sin EXECUTE para PUBLIC; el runtime lo recibe de
-- runtime-privileges.sql como cualquier función de la aplicación. Sin tablas,
-- datos, permisos de negocio ni otras funciones.
\set ON_ERROR_STOP on
BEGIN;
CREATE OR REPLACE FUNCTION prune_notifications_075(
  target_tenant_id uuid,
  target_user_id uuid,
  keep_count integer DEFAULT 100
) RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  removed integer;
BEGIN
  -- Los keep_count más recientes por fecha e id, como siempre, salvo los
  -- avisos con una entrega push que todavía debe enviarse o reintentarse
  -- (PENDING, PROCESSING o FAILED con menos de 8 intentos): la clave de la
  -- entrega la borraría en cascada. Esos quedan por encima del límite hasta
  -- que su entrega termine o venza. Un aviso bloqueado por otra poda
  -- simultánea se salta.
  DELETE FROM notifications
  WHERE id IN (
    SELECT candidate.id
      FROM notifications candidate
     WHERE candidate.id IN (
             SELECT ranked.id FROM notifications ranked
              WHERE ranked.tenant_id = target_tenant_id
                AND ranked.recipient_user_id = target_user_id
              ORDER BY ranked.created_at DESC, ranked.id DESC
              OFFSET GREATEST(keep_count, 0))
       AND NOT EXISTS (
             SELECT 1 FROM notification_push_deliveries delivery
              WHERE delivery.tenant_id = candidate.tenant_id
                AND delivery.notification_id = candidate.id
                AND (delivery.status IN ('PENDING', 'PROCESSING')
                  OR (delivery.status = 'FAILED' AND delivery.attempts < 8)))
     FOR UPDATE OF candidate SKIP LOCKED);
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;
COMMENT ON FUNCTION prune_notifications_075(uuid, uuid, integer) IS
  'Conserva las N notificaciones más recientes de un destinatario y borra el '
  'resto, salvo avisos con entregas push pendientes, en proceso o con '
  'reintentos (151). Solo afecta a la bandeja: ningún dato financiero, de '
  'auditoría o de caja depende de esta tabla.';
REVOKE ALL ON FUNCTION prune_notifications_075(uuid, uuid, integer) FROM PUBLIC;
INSERT INTO schema_migrations(version, name) VALUES (151, 'notification_prune_push_safe')
 ON CONFLICT (version) DO NOTHING;
COMMIT;
