-- AlgoCredito 105: la suscripción vuelve a ser cosa del propietario.
--
-- POR QUÉ
--
-- La pantalla de suscripción enseña el plan, la tarjeta guardada y el historial
-- de facturas. Eso es dinero de la empresa, no operación diaria. El rol de
-- administrador la traía concedida por omisión, de modo que cualquiera con ese
-- rol —que en la práctica es todo el que administra usuarios o productos— veía
-- los últimos dígitos de la tarjeta y lo que se ha pagado.
--
-- `subscription.manage` ya estaba reservado al propietario. Esto pone `.view`
-- en el mismo sitio: mirarla y cambiarla son la misma información.
--
-- QUÉ NO CAMBIA
--
-- Nada de la operación. Los avisos de «solo consulta» y de «módulo no incluido
-- en tu plan» siguen saliendo para todos; lo que cambia es que a quien no puede
-- abrir la suscripción se le dice a quién pedírselo en vez de ofrecerle un
-- enlace que lo devuelve al inicio.
--
-- Los roles personalizados no se tocan: si una empresa se lo concedió a
-- propósito a un rol propio, esa decisión es suya y se respeta. Solo se retira
-- del rol de sistema ADMIN, que lo tenía sin que nadie lo hubiera elegido.
\set ON_ERROR_STOP on

BEGIN;

/*
 * Empresa por empresa con `app.tenant_id` puesto: `roles` tiene RLS forzado y
 * el rol que aplica migraciones no la evade. Sin contexto, el UPDATE afecta a
 * cero filas, termina sin error y deja la migración marcada como aplicada sin
 * haber hecho nada.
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
      SELECT permission
      FROM unnest(permissions) AS permission
      WHERE permission <> 'subscription.view'
      ORDER BY permission
    ), updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = empresa.id
      AND is_system = true
      AND code = 'ADMIN'
      AND 'subscription.view' = ANY(permissions);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (105, 'subscription_owner_only')
ON CONFLICT (version) DO NOTHING;

COMMIT;
