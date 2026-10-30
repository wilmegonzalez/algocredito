-- Ejecutar como administrador del clúster, con bases y roles ya provisionados.
-- No se ejecuta automáticamente por la aplicación ni cambia ownership/credenciales.
\set ON_ERROR_STOP on
BEGIN;
SELECT :'main_database'=:'admin_database' OR :'app_role'=:'admin_role' OR :'app_role'=:'integration_role' OR :'admin_role'=:'integration_role'
 OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN (:'app_role',:'admin_role',:'integration_role') AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole))
 OR (SELECT count(*) FROM pg_roles WHERE rolname IN (:'app_role',:'admin_role',:'integration_role'))<>3
 OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member IN(SELECT oid FROM pg_roles WHERE rolname IN (:'app_role',:'admin_role',:'integration_role')))
 OR EXISTS(SELECT 1 FROM pg_database WHERE datname IN (:'main_database',:'admin_database') AND datdba IN(SELECT oid FROM pg_roles WHERE rolname IN (:'app_role',:'admin_role',:'integration_role'))) AS invalid_isolation
\gset
\if :invalid_isolation
 DO $$ BEGIN RAISE EXCEPTION 'DATABASE_RUNTIME_ISOLATION_INVALID';END $$;
\endif
REVOKE CONNECT,TEMPORARY ON DATABASE :"main_database" FROM PUBLIC;
REVOKE CONNECT,TEMPORARY ON DATABASE :"admin_database" FROM PUBLIC;
REVOKE ALL ON DATABASE :"main_database" FROM :"admin_role";
REVOKE ALL ON DATABASE :"admin_database" FROM :"app_role",:"integration_role";
GRANT CONNECT ON DATABASE :"main_database" TO :"app_role",:"integration_role";
GRANT CONNECT ON DATABASE :"admin_database" TO :"admin_role";

COMMIT;
