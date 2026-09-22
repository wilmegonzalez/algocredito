-- PrestaFlow 092: desacopla evidencia geográfica de sesiones efímeras.
--
-- Una captura conserva actor, dispositivo, fecha, fuente y demás evidencia
-- aunque la sesión de autenticación alcance su plazo de retención. La sesión
-- sirve para acreditar el contexto de captura mientras existe; no debe impedir
-- su propia purga ni provocar la eliminación de la evidencia geográfica.
\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE geolocation_records
  ALTER COLUMN auth_session_id DROP NOT NULL;

ALTER TABLE geolocation_records
  DROP CONSTRAINT IF EXISTS geolocation_records_tenant_id_auth_session_id_fkey;

ALTER TABLE geolocation_records
  ADD CONSTRAINT geolocation_records_tenant_id_auth_session_id_fkey
    FOREIGN KEY (tenant_id, auth_session_id)
    REFERENCES auth_sessions (tenant_id, id)
    ON DELETE SET NULL (auth_session_id);

COMMENT ON COLUMN geolocation_records.auth_session_id IS
  'Sesión autorizada usada al capturar. Se vuelve NULL cuando la sesión vence '
  'y se purga; la evidencia histórica, el actor y el dispositivo se conservan.';

INSERT INTO schema_migrations (version, name)
VALUES (92, 'geolocation_session_retention')
ON CONFLICT (version) DO NOTHING;

COMMIT;
