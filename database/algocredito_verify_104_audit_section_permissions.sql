-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  empresa record;
  administradores int;
  con_permiso int;
  otros int;
BEGIN
  /*
   * Se comprueba empresa por empresa y con el contexto puesto, por la misma
   * razón por la que la migración lo pone: sin `app.tenant_id`, RLS devuelve
   * cero filas y esta verificación pasaría sin haber mirado nada.
   */
  FOR empresa IN SELECT organization.id FROM organizations AS organization
  LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);

    SELECT COUNT(*) INTO administradores
    FROM roles
    WHERE tenant_id = empresa.id AND is_system = true AND code = 'ADMIN'
      AND 'audit.view' = ANY(permissions);

    SELECT COUNT(*) INTO con_permiso
    FROM roles
    WHERE tenant_id = empresa.id AND is_system = true AND code = 'ADMIN'
      AND 'audit.view' = ANY(permissions)
      AND 'audit.security.view' = ANY(permissions)
      AND 'audit.system.view' = ANY(permissions);

    IF administradores <> con_permiso THEN
      RAISE EXCEPTION
        'FALLO 104: el administrador de una empresa se quedó sin las secciones de auditoría';
    END IF;

    /*
     * Y lo contrario, que importa más: nadie que no auditara antes puede
     * haber salido de aquí leyendo accesos y sesiones.
     */
    SELECT COUNT(*) INTO otros
    FROM roles
    WHERE tenant_id = empresa.id
      AND NOT ('audit.view' = ANY(permissions) OR '*' = ANY(permissions))
      AND (
        'audit.security.view' = ANY(permissions)
        OR 'audit.system.view' = ANY(permissions)
      );

    IF otros > 0 THEN
      RAISE EXCEPTION
        'FALLO 104: un rol sin auditoría recibió permisos de seguridad';
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);

  RAISE NOTICE 'OK 104: secciones de auditoría repartidas sin ampliar a nadie más';
END $$;
