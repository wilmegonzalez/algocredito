-- Auditoría 13.3 (RET-01), autorización explícita y limitada del usuario:
-- un aviso de la bandeja ya no impide purgar su evento del outbox. La clave
-- pasa de ON DELETE RESTRICT a ON DELETE SET NULL y la columna admite nulo.
--
-- Nulo significa que la referencia al evento operacional original ya no está
-- disponible porque el outbox cumplió su retención; no concede nada. El aviso
-- conserva por sí mismo título, texto, recurso, metadata, fecha, destinatario
-- y empresa; el acceso lo siguen decidiendo destinatario y recurso.
--
-- Sin tablas, sin borrados, sin backfill y sin cambios de RLS, permisos,
-- índices ni de la relación de las entregas push. La unicidad
-- (outbox_id, recipient_user_id) se conserva: los avisos nuevos siempre
-- nacen con su evento. Repetible: si la clave ya es SET NULL no la toca.
\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE
 fk record;
BEGIN
 SELECT constraint_.conname, constraint_.confdeltype
   INTO fk
   FROM pg_constraint constraint_
  WHERE constraint_.conrelid = 'public.notifications'::regclass
    AND constraint_.confrelid = 'public.notification_outbox'::regclass
    AND constraint_.contype = 'f';
 IF fk.conname IS NULL THEN
  RAISE EXCEPTION 'Falta la relación de la bandeja con el outbox';
 END IF;
 IF fk.confdeltype <> 'n' THEN
  -- Misma columna, mismo nombre, no diferible como antes; solo cambia la
  -- acción al borrar. La validación recorre los avisos existentes.
  EXECUTE format(
   'ALTER TABLE public.notifications DROP CONSTRAINT %I, '
   'ADD CONSTRAINT notifications_outbox_id_fkey FOREIGN KEY (outbox_id) '
   'REFERENCES public.notification_outbox(id) ON DELETE SET NULL',
   fk.conname);
 END IF;
END $$;
ALTER TABLE public.notifications ALTER COLUMN outbox_id DROP NOT NULL;
COMMENT ON COLUMN public.notifications.outbox_id IS
 'Evento del outbox que originó el aviso. Nulo cuando ese evento se purgó por retención: el aviso conserva su contenido y no concede acceso por sí mismo.';
INSERT INTO schema_migrations(version, name) VALUES (150, 'notification_outbox_detach')
 ON CONFLICT (version) DO NOTHING;
COMMIT;
