-- PrestaFlow 075: la bandeja de notificaciones conserva las 100 últimas.
--
-- Una notificación es un aviso, no un registro contable: cuando el usuario
-- ya la vio, o cuando quedó muy atrás en la lista, no aporta nada y solo
-- hace crecer la tabla sin límite. El historial que sí importa —pagos,
-- auditoría, movimientos de caja, historial de responsables— vive en sus
-- propias tablas y **esta migración no lo toca**.
--
-- La poda se hace por destinatario, no por empresa: cada persona conserva
-- sus 100 avisos más recientes.
--
-- Migración estructural más una limpieza acotada a `notifications`. El
-- recorte inicial elimina avisos antiguos ya superados; es el efecto que se
-- busca y no afecta a ningún dato financiero.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Índice que hace barata la poda y el listado por persona.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS notifications_recipient_recent_075
  ON notifications (tenant_id, recipient_user_id, created_at DESC, id DESC);

-- ---------------------------------------------------------------------------
-- 2. Poda: deja las 100 más recientes de cada destinatario.
--
-- No es SECURITY DEFINER. `notifications` fuerza RLS y eso no se salta ni
-- siendo dueño de la tabla, así que declararlo solo daría una falsa
-- sensación de privilegio. Corre con los permisos de quien llama, dentro de
-- su propio contexto de empresa.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION prune_notifications_075(
  target_tenant_id uuid,
  target_user_id uuid,
  keep_count integer DEFAULT 100
) RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  removed integer;
BEGIN
  DELETE FROM notifications
  WHERE tenant_id = target_tenant_id
    AND recipient_user_id = target_user_id
    AND id IN (
      SELECT id FROM notifications
      WHERE tenant_id = target_tenant_id
        AND recipient_user_id = target_user_id
      ORDER BY created_at DESC, id DESC
      OFFSET GREATEST(keep_count, 0)
    );
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;

COMMENT ON FUNCTION prune_notifications_075(uuid, uuid, integer) IS
  'Conserva las N notificaciones más recientes de un destinatario y borra '
  'el resto. Solo afecta a la bandeja de avisos: ningún dato financiero, '
  'de auditoría o de caja depende de esta tabla.';

-- ---------------------------------------------------------------------------
-- 3. Recorte inicial de lo ya acumulado, empresa por empresa.
--
-- El rol de migración no tiene BYPASSRLS y la tabla fuerza RLS, así que
-- cada empresa se procesa en su propio contexto (mismo patrón que 049, 052,
-- 055, 056 y 070).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  organization_record record;
  recipient_record record;
  removed_total integer := 0;
  removed integer;
BEGIN
  FOR organization_record IN SELECT id FROM organizations ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    FOR recipient_record IN
      SELECT recipient_user_id
      FROM notifications
      WHERE tenant_id = organization_record.id
      GROUP BY recipient_user_id
      HAVING COUNT(*) > 100
    LOOP
      removed := prune_notifications_075(
        organization_record.id, recipient_record.recipient_user_id, 100
      );
      removed_total := removed_total + removed;
    END LOOP;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  IF removed_total > 0 THEN
    RAISE NOTICE 'Notificaciones antiguas retiradas: %', removed_total;
  END IF;
END
$$;

INSERT INTO schema_migrations (version, name)
VALUES (75, 'notification_retention')
ON CONFLICT (version) DO NOTHING;

COMMIT;
