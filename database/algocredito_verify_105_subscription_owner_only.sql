-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  empresa record;
  administradores int;
  propietarios int;
BEGIN
  FOR empresa IN SELECT organization.id FROM organizations AS organization
  LOOP
    -- Con el contexto puesto: sin él, RLS devuelve cero filas y esta
    -- verificación pasaría sin haber mirado nada.
    PERFORM set_config('app.tenant_id', empresa.id::text, true);

    SELECT COUNT(*) INTO administradores
    FROM roles
    WHERE tenant_id = empresa.id AND is_system = true AND code = 'ADMIN'
      AND 'subscription.view' = ANY(permissions);

    IF administradores > 0 THEN
      RAISE EXCEPTION
        'FALLO 105: el rol de administrador todavía puede ver la suscripción';
    END IF;

    /*
     * Y lo que no puede haberse roto: el propietario la sigue teniendo. Sin
     * esto, una migración que borrara el permiso de todas partes pasaría la
     * comprobación anterior y dejaría la empresa sin nadie que pueda pagar.
     */
    SELECT COUNT(*) INTO propietarios
    FROM roles
    WHERE tenant_id = empresa.id AND is_owner = true
      AND ('*' = ANY(permissions) OR 'subscription.view' = ANY(permissions));

    IF propietarios = 0 THEN
      RAISE EXCEPTION
        'FALLO 105: ninguna cuenta propietaria puede ver la suscripción';
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);

  RAISE NOTICE 'OK 105: la suscripción queda en manos del propietario';
END $$;
