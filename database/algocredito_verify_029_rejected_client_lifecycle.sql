-- verify-mode: fixtures
--
-- Esta verificación **escribe filas de prueba** para ejercitar el esquema, así
-- que NO se ejecuta automáticamente sobre la base de producción: dejaría
-- clientes, sucursales o cuadres inventados entre los de verdad.
--
-- Se ejecuta a mano sobre una base desechable, o desde las pruebas del
-- backend, que levantan la suya.

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

SELECT organization.id::text AS tenant_id,
       organization.current_policy_version_id::text AS policy_id
FROM organizations organization
WHERE organization.current_policy_version_id IS NOT NULL
ORDER BY organization.created_at
LIMIT 1
\gset

SELECT set_config('app.tenant_id', :'tenant_id', true);

SELECT membership.user_id::text AS actor_id
FROM memberships membership
JOIN roles role
  ON role.tenant_id=membership.tenant_id
 AND role.id=membership.role_id
WHERE membership.tenant_id=:'tenant_id'
  AND membership.is_active=true
  AND role.is_owner=true
LIMIT 1
\gset

SELECT gen_random_uuid()::text AS archive_client_id,
       gen_random_uuid()::text AS protected_client_id,
       gen_random_uuid()::text AS file_id,
       gen_random_uuid()::text AS tombstone_id
\gset

SELECT set_config('verify.archive_client_id', :'archive_client_id', true),
       set_config('verify.protected_client_id', :'protected_client_id', true),
       set_config('verify.tombstone_id', :'tombstone_id', true);

INSERT INTO clients (
  id,tenant_id,first_name,last_name,phone,status,approval_status,
  created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot
)
VALUES
  (
    :'archive_client_id', :'tenant_id', 'Verificación', 'Archivo',
    '8095550101', 'INACTIVE', 'REJECTED', :'actor_id', :'actor_id',
    CURRENT_TIMESTAMP, :'policy_id', '{}'::jsonb
  ),
  (
    :'protected_client_id', :'tenant_id', 'Verificación', 'Protegido',
    '8095550102', 'INACTIVE', 'REJECTED', :'actor_id', :'actor_id',
    CURRENT_TIMESTAMP, :'policy_id', '{}'::jsonb
  );

UPDATE clients
SET is_archived=true,
    archived_at=CURRENT_TIMESTAMP,
    archived_by=:'actor_id',
    archive_reason='Verificación controlada de archivado.'
WHERE tenant_id=:'tenant_id' AND id=:'archive_client_id';

DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM clients
    WHERE id=current_setting('verify.archive_client_id')::uuid
      AND is_archived=true
  ) THEN
    RAISE EXCEPTION 'El archivado no persistió dentro de la transacción';
  END IF;
END
$verify$;

UPDATE clients
SET is_archived=false,
    archived_at=NULL,
    archived_by=NULL,
    archive_reason=NULL
WHERE tenant_id=:'tenant_id' AND id=:'archive_client_id';

INSERT INTO stored_files (
  id,tenant_id,storage_key,original_name,mime_type,extension,
  byte_size,sha256,malware_scan_status,created_by
)
VALUES (
  :'file_id', :'tenant_id',
  'verify-029/' || :'file_id' || '.pdf',
  'verificacion.pdf', 'application/pdf', 'pdf',
  10, repeat('d',64), 'SKIPPED_DEVELOPMENT', :'actor_id'
);

INSERT INTO client_identity_documents (
  tenant_id,client_id,file_id,document_type,side,version,created_by
)
VALUES (
  :'tenant_id', :'protected_client_id', :'file_id',
  'CEDULA', 'FRONT', 1, :'actor_id'
);

DO $verify$
BEGIN
  BEGIN
    DELETE FROM clients
    WHERE id=current_setting('verify.protected_client_id')::uuid;
    RAISE EXCEPTION 'La FK permitió eliminar un cliente con documento';
  EXCEPTION
    WHEN foreign_key_violation THEN NULL;
  END;
END
$verify$;

DELETE FROM clients
WHERE tenant_id=:'tenant_id' AND id=:'archive_client_id';

INSERT INTO client_lifecycle_tombstones (
  id,tenant_id,client_id,operation,performed_by,reason
)
VALUES (
  :'tombstone_id', :'tenant_id', :'archive_client_id',
  'PURGED', :'actor_id',
  'Verificación de conservación mínima sin datos personales.'
);

DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM client_lifecycle_tombstones
    WHERE id=current_setting('verify.tombstone_id')::uuid
      AND operation='PURGED'
      AND length(reason) >= 10
  ) THEN
    RAISE EXCEPTION 'No se conservó la tumba mínima';
  END IF;
END
$verify$;

ROLLBACK;

\echo 'Verificación 029 correcta: archivo, restauración, FK y tumba mínima.'
