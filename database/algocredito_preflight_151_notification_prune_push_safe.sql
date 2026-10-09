-- preflight-mode: read-only
\set ON_ERROR_STOP on
-- Auditoría 13.4: solo se reemplaza la poda si es la original de la 075 (o ya
-- la de la 151). Una definición distinta la cambió otra tarea: detenerse.
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version >= 150)
 OR to_regprocedure('public.prune_notifications_075(uuid,uuid,integer)') IS NULL
 OR to_regclass('public.notification_push_deliveries') IS NULL THEN
  RAISE EXCEPTION 'Se requiere el schema 150 con la poda de la bandeja y las entregas push';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc
      WHERE oid = 'public.prune_notifications_075(uuid,uuid,integer)'::regprocedure
        AND prorettype = 'integer'::regtype AND NOT prosecdef
        AND md5(prosrc) IN ('0187c7f65228f51e1710b7a0a4985600', 'e30eb1cbcad926364971fb7c4204bde0')) THEN
  RAISE EXCEPTION 'prune_notifications_075 no es la definición esperada: revisar antes de reemplazarla';
 END IF;
 IF EXISTS (SELECT 1 FROM pg_depend
      WHERE refobjid = 'public.prune_notifications_075(uuid,uuid,integer)'::regprocedure) THEN
  RAISE EXCEPTION 'Otro objeto depende de prune_notifications_075';
 END IF;
END $$;
