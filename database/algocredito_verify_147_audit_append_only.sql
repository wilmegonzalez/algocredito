-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE target text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=147 OR (version>147 AND name ~ '^baseline_v[0-9]{3,}$')) THEN
  RAISE EXCEPTION 'FALLO 147: migration no registrada';
 END IF;
 IF audit_retention_months_147() <> 24 THEN
  RAISE EXCEPTION 'FALLO 147: la retención aprobada de la bitácora es de 24 meses';
 END IF;
 FOREACH target IN ARRAY ARRAY['audit_purge_expired_147(uuid)','audit_erase_client_147(uuid)'] LOOP
  IF to_regprocedure(target) IS NULL THEN
   RAISE EXCEPTION 'FALLO 147: función % ausente', target;
  END IF;
  IF NOT (SELECT prosecdef AND proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp']
            FROM pg_proc WHERE oid = to_regprocedure(target)) THEN
   RAISE EXCEPTION 'FALLO 147: % debe ser SECURITY DEFINER con search_path fijo', target;
  END IF;
  -- EXECUTE de PUBLIC: un baseline restaurado con --no-privileges lo recupera
  -- y lib/runtime-privileges.sql lo vuelve a retirar (deployment-contract y
  -- upgrade-146-147 lo comprueban), igual que las funciones 074 y 124.
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='audit_logs'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
  RAISE EXCEPTION 'FALLO 147: RLS de audit_logs debe conservarse';
 END IF;
END $$;
