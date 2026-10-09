-- Bitácora de auditoría de solo añadir para el rol de la aplicación (AUD-08.2)
-- y retención aprobada de 24 meses para la bitácora no contable (AUD-08.1).
--
-- El rol runtime deja de poder modificar o borrar `audit_logs`: su
-- `runtime-privileges.sql` le retira UPDATE, DELETE y TRUNCATE en cuanto esta
-- versión existe. Los dos borrados legítimos pasan a funciones del dueño del
-- esquema, acotadas:
--   * la purga por retención, sin parámetro de plazo (la política vive aquí)
--     y solo de la empresa de la transacción, nunca de la auditoría contable,
--     fiscal o de castigos (10 años, 144);
--   * el borrado de la auditoría de un cliente anonimizado o eliminado, solo
--     cuando ya existe su lápida (`client_lifecycle_tombstones`).
-- El dueño y los superusuarios conservan sus privilegios: no es WORM.
-- Sin cambios de tablas, datos ni semántica financiera.
\set ON_ERROR_STOP on
BEGIN;

CREATE OR REPLACE FUNCTION audit_retention_months_147() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 24 $$;

CREATE OR REPLACE FUNCTION audit_purge_expired_147(target_tenant_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  deleted integer;
BEGIN
  IF target_tenant_id IS NULL
     OR target_tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'AUDIT_RETENTION_TENANT_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM public.audit_logs
   WHERE tenant_id = target_tenant_id
     AND created_at < CURRENT_TIMESTAMP - make_interval(months => public.audit_retention_months_147())
     AND NOT (action LIKE 'ACCOUNTING\_%' OR action LIKE 'FISCAL\_%' OR action LIKE 'LOAN\_CHARGE\_OFF\_%'
              OR entity_type LIKE 'accounting-%' OR entity_type LIKE 'fiscal-%');
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END $$;

CREATE OR REPLACE FUNCTION audit_erase_client_147(target_client_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  current_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  deleted integer;
BEGIN
  IF current_tenant IS NULL OR target_client_id IS NULL THEN
    RAISE EXCEPTION 'AUDIT_ERASURE_TENANT_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.client_lifecycle_tombstones tombstone
     WHERE tombstone.tenant_id = current_tenant
       AND tombstone.client_id = target_client_id
       AND tombstone.operation IN ('ANONYMIZED', 'PURGED')
  ) THEN
    RAISE EXCEPTION 'AUDIT_ERASURE_REQUIRES_TOMBSTONE' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM public.audit_logs
   WHERE tenant_id = current_tenant
     AND entity_type = 'client'
     AND entity_id = target_client_id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END $$;

REVOKE ALL ON FUNCTION audit_purge_expired_147(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION audit_erase_client_147(uuid) FROM PUBLIC;

INSERT INTO schema_migrations(version,name) VALUES(147,'audit_append_only') ON CONFLICT(version) DO NOTHING;
COMMIT;
