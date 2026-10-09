-- preflight-mode: read-only
\set ON_ERROR_STOP on
-- Auditoría 13.3 (RET-01): antes de permitir que la bandeja suelte su evento,
-- comprobar que la relación es la esperada y que ningún aviso apunta a un
-- evento de otra empresa. Solo lee; recorre empresas con su contexto (RLS).
DO $$
DECLARE
 fk record;
 organization_record record;
 foreign_links bigint;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version >= 149)
 OR to_regclass('public.notifications') IS NULL
 OR to_regclass('public.notification_outbox') IS NULL
 OR to_regclass('public.notification_push_deliveries') IS NULL THEN
  RAISE EXCEPTION 'Se requiere el schema 149 con la bandeja, el outbox y las entregas push';
 END IF;
 SELECT constraint_.conname, constraint_.confdeltype, constraint_.conkey, constraint_.confkey
   INTO fk
   FROM pg_constraint constraint_
  WHERE constraint_.conrelid = 'public.notifications'::regclass
    AND constraint_.confrelid = 'public.notification_outbox'::regclass
    AND constraint_.contype = 'f';
 IF fk.conname IS NULL
 OR fk.confdeltype NOT IN ('r', 'n')
 OR array_length(fk.conkey, 1) <> 1
 OR (SELECT attname FROM pg_attribute WHERE attrelid = 'public.notifications'::regclass AND attnum = fk.conkey[1]) <> 'outbox_id'
 OR (SELECT attname FROM pg_attribute WHERE attrelid = 'public.notification_outbox'::regclass AND attnum = fk.confkey[1]) <> 'id' THEN
  RAISE EXCEPTION 'La relación notifications.outbox_id → notification_outbox(id) no es la esperada';
 END IF;
 IF (SELECT count(*) FROM pg_constraint
      WHERE confrelid = 'public.notification_outbox'::regclass AND contype = 'f') <> 1 THEN
  RAISE EXCEPTION 'Otra tabla depende del outbox: revisar antes de desacoplar';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.notifications'::regclass AND contype = 'u'
        AND pg_get_constraintdef(oid) = 'UNIQUE (outbox_id, recipient_user_id)') THEN
  RAISE EXCEPTION 'Falta la unicidad por evento y destinatario de la bandeja';
 END IF;
 -- Un aviso cuyo evento no es visible en su propia empresa apunta a otra.
 FOR organization_record IN SELECT id FROM organizations LOOP
  PERFORM set_config('app.tenant_id', organization_record.id::text, true);
  SELECT count(*) INTO foreign_links
    FROM notifications notification
   WHERE notification.tenant_id = organization_record.id
     AND notification.outbox_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM notification_outbox outbox
                      WHERE outbox.id = notification.outbox_id
                        AND outbox.tenant_id = notification.tenant_id);
  IF foreign_links > 0 THEN
   RAISE EXCEPTION 'Hay % avisos de la empresa % que apuntan a un evento ajeno', foreign_links, organization_record.id;
  END IF;
 END LOOP;
 PERFORM set_config('app.tenant_id', '', true);
END $$;
