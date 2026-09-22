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

\echo 'AlgoCredito 030 - verificacion de preferencias de notificaciones'

SELECT organization.id AS tenant_id, membership.user_id AS user_id
FROM organizations organization
JOIN memberships membership ON membership.tenant_id = organization.id
WHERE organization.is_active = true
  AND membership.is_active = true
ORDER BY organization.created_at, membership.user_id
LIMIT 1
\gset

SELECT set_config('app.tenant_id', :'tenant_id', false);

BEGIN;

INSERT INTO notification_user_preferences (
  tenant_id, user_id, event_type, enabled
)
VALUES (
  :'tenant_id', :'user_id', 'INSTALLMENT_DUE_SOON', false
)
ON CONFLICT (tenant_id, user_id, event_type)
DO UPDATE SET enabled = EXCLUDED.enabled;

SELECT 1 / CASE WHEN COUNT(*) = 1 AND bool_and(enabled = false)
  THEN 1 ELSE 0 END AS personal_preference_ok
FROM notification_user_preferences
WHERE tenant_id = :'tenant_id'
  AND user_id = :'user_id'
  AND event_type = 'INSTALLMENT_DUE_SOON';

DO $$
BEGIN
  BEGIN
    UPDATE notification_event_settings
    SET enabled = false
    WHERE tenant_id = current_setting('app.tenant_id')::uuid
      AND event_type = 'PASSWORD_CHANGED';
    RAISE EXCEPTION 'La base permitió desactivar un evento obligatorio.';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;
END $$;

SELECT 1 / CASE WHEN relrowsecurity AND relforcerowsecurity
  THEN 1 ELSE 0 END AS preference_rls_ok
FROM pg_class
WHERE oid = 'notification_user_preferences'::regclass;

SELECT 1 / CASE WHEN COUNT(*) >= 6 THEN 1 ELSE 0 END
  AS mandatory_events_ok
FROM notification_event_settings
WHERE tenant_id = :'tenant_id'
  AND is_mandatory = true
  AND enabled = true;

ROLLBACK;

\echo 'Verificacion 030 correcta: preferencia, obligatoriedad y RLS.'
