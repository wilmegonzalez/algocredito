-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM schema_migrations
                 WHERE version = 150 OR (version > 150 AND name ~ '^baseline_v[0-9]{3,}$')) THEN
  RAISE EXCEPTION 'Desacople de la bandeja y el outbox no registrado';
 END IF;
 IF (SELECT count(*) FROM pg_constraint
      WHERE conrelid = 'public.notifications'::regclass
        AND confrelid = 'public.notification_outbox'::regclass AND contype = 'f'
        AND conname = 'notifications_outbox_id_fkey'
        AND confdeltype = 'n' AND NOT condeferrable
        AND pg_get_constraintdef(oid) = 'FOREIGN KEY (outbox_id) REFERENCES notification_outbox(id) ON DELETE SET NULL') <> 1
 OR (SELECT count(*) FROM pg_constraint
      WHERE confrelid = 'public.notification_outbox'::regclass AND contype = 'f') <> 1 THEN
  RAISE EXCEPTION 'La bandeja debe apuntar al outbox con ON DELETE SET NULL, una sola relación';
 END IF;
 IF (SELECT attnotnull FROM pg_attribute
      WHERE attrelid = 'public.notifications'::regclass AND attname = 'outbox_id') THEN
  RAISE EXCEPTION 'notifications.outbox_id debe admitir nulo';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.notifications'::regclass AND contype = 'u'
        AND pg_get_constraintdef(oid) = 'UNIQUE (outbox_id, recipient_user_id)') THEN
  RAISE EXCEPTION 'Se perdió la unicidad por evento y destinatario';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.notification_push_deliveries'::regclass
        AND confrelid = 'public.notifications'::regclass AND contype = 'f' AND confdeltype = 'c') THEN
  RAISE EXCEPTION 'La relación de las entregas push con la bandeja no debe cambiar';
 END IF;
 IF (SELECT count(*) FROM pg_class
      WHERE oid IN ('public.notifications'::regclass, 'public.notification_outbox'::regclass,
                    'public.notification_push_deliveries'::regclass)
        AND relrowsecurity AND relforcerowsecurity) <> 3 THEN
  RAISE EXCEPTION 'La bandeja, el outbox y las entregas conservan RLS forzada';
 END IF;
END $$;
