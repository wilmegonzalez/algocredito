-- AlgoCredito 104: la auditoría deja de ser una sola lista.
--
-- POR QUÉ
--
-- La auditoría servía el mismo listado a quien revisa operaciones financieras
-- y a quien investiga un incidente de accesos. En una base de trabajo, 364 de
-- 430 eventos eran renovaciones de sesión: el desembolso, la condonación y el
-- cambio de configuración quedaban sepultados entre ruido de protocolo.
--
-- La pantalla ahora se divide en cuatro revisiones —interna, seguridad,
-- administración y plataforma— y cada una pide su permiso. Esta migración
-- reparte esos permisos nuevos.
--
-- QUÉ NO CAMBIA
--
-- Nada de lo que se registra. `audit_logs` no se toca: ni sus columnas, ni sus
-- filas, ni cómo se escriben. La clasificación se calcula al leer, de modo que
-- un evento de hace un mes se reparte igual que uno de hoy y no hay ningún
-- dato histórico que reinterpretar ni migrar.
--
-- QUIÉN RECIBE QUÉ
--
-- El propietario ya tenía '*' y no necesita nada. Al administrador se le dan
-- las dos secciones nuevas porque es quien responde por accesos y por la
-- plataforma. A los demás roles del sistema no se les da ninguna: quien audita
-- préstamos no pasa a leer desde qué dirección entra cada compañero solo
-- porque esta migración se aplique.
\set ON_ERROR_STOP on

BEGIN;

/*
 * El reparto recorre empresa por empresa fijando `app.tenant_id`.
 *
 * `roles` tiene RLS forzado y el rol que aplica migraciones no la evade: un
 * UPDATE sin contexto de empresa afecta a cero filas, termina sin error y deja
 * la migración marcada como aplicada sin haber hecho nada.
 */
DO $$
DECLARE
  empresa record;
BEGIN
  FOR empresa IN SELECT organization.id FROM organizations AS organization ORDER BY organization.id
  LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);

    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(permissions || ARRAY[
        'audit.security.view', 'audit.system.view'
      ]::text[]) AS permission
      ORDER BY permission
    ), updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = empresa.id
      AND is_system = true
      AND code = 'ADMIN'
      /*
       * Solo si ya podía auditar. Un administrador al que le hubieran quitado
       * la auditoría no la recupera por la puerta de atrás.
       */
      AND 'audit.view' = ANY(permissions);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (104, 'audit_section_permissions')
ON CONFLICT (version) DO NOTHING;

COMMIT;
