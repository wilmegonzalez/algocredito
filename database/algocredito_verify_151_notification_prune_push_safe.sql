-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM schema_migrations
                 WHERE version = 151 OR (version > 151 AND name ~ '^baseline_v[0-9]{3,}$')) THEN
  RAISE EXCEPTION 'Poda segura de la bandeja no registrada';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc
      WHERE oid = 'public.prune_notifications_075(uuid,uuid,integer)'::regprocedure
        AND prorettype = 'integer'::regtype AND NOT prosecdef
        AND md5(prosrc) = 'e30eb1cbcad926364971fb7c4204bde0'
        AND proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp']) THEN
  RAISE EXCEPTION 'prune_notifications_075 debe ser la poda segura, SECURITY INVOKER y con search_path fijo';
 END IF;
 -- Sin comprobación de EXECUTE: la instalación limpia y el restore verifican
 -- antes de otorgar privilegios, y el REVOKE a PUBLIC lo reaplica
 -- runtime-privileges.sql (lo comprueba upgrade-150-151.test.sh).
 IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.notification_push_deliveries'::regclass
        AND confrelid = 'public.notifications'::regclass AND contype = 'f' AND confdeltype = 'c')
 OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.notifications'::regclass
        AND relrowsecurity AND relforcerowsecurity) THEN
  RAISE EXCEPTION 'La bandeja y sus entregas conservan su relación y su RLS forzada';
 END IF;
END $$;
