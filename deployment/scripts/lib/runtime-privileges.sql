-- Privilegios del rol runtime sobre la base de la aplicación.
--
-- Fuente única para migrate.sh (después de migrar) y restore.sh (después de
-- restaurar). Antes cada script llevaba su copia y se separaron: restore.sh no
-- retiraba las restricciones contables de la 124, y tras una restauración el
-- runtime podía modificar períodos contables y su rastro hasta el siguiente
-- despliegue. Cualquier regla nueva se añade aquí y alcanza a los dos.
--
-- Uso: psql ... -v ON_ERROR_STOP=1 -v app_role=<rol runtime> -f runtime-privileges.sql
-- Lo ejecuta el rol de migraciones, dueño de los objetos. Idempotente.

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SELECT format(
  'GRANT CONNECT ON DATABASE %I TO %I',
  current_database(),
  :'app_role'
)
\gexec
GRANT USAGE ON SCHEMA public TO :"app_role";
-- REVOKE ... FROM PUBLIC que declaran las migraciones sobre funciones.
--
-- El baseline y los respaldos se restauran con --no-privileges, así que una
-- instalación nueva o restaurada pierde esos REVOKE y la función vuelve al
-- EXECUTE para PUBLIC que PostgreSQL da por defecto: el REVOKE al rol runtime
-- de más abajo no sirve de nada si lo hereda de PUBLIC. Se reaplican aquí,
-- solo si la función existe (una base restaurada puede ser anterior).
-- deployment-contract.test.sh exige que toda función revocada a PUBLIC en una
-- migración aparezca en esta lista.
SELECT 'REVOKE ALL ON FUNCTION internal_platform_tenant_ids_v074(text,text,text,text,text,integer,integer) FROM PUBLIC'
 WHERE to_regprocedure('internal_platform_tenant_ids_v074(text,text,text,text,text,integer,integer)') IS NOT NULL
\gexec
SELECT 'REVOKE ALL ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM PUBLIC'
 WHERE to_regprocedure('accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb)') IS NOT NULL
\gexec
-- Tablas y funciones de la aplicación, no las de extensiones. `ON ALL ... IN
-- SCHEMA public` también recorre los objetos de pg_stat_statements, que crea
-- el superusuario después de migrar: sobre sus vistas el migrador solo
-- obtenía avisos, pero pg_stat_statements_reset no concede EXECUTE a PUBLIC y
-- el GRANT fallaba con «permission denied». Los objetos de extensiones
-- conservan sus propios privilegios.
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %s TO %I', c.oid::regclass, :'app_role')
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public'
   AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
   AND NOT EXISTS (
     SELECT 1 FROM pg_depend d
      WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
   )
 ORDER BY c.oid
\gexec
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO :"app_role";
SELECT format('GRANT EXECUTE ON ROUTINE %s TO %I', p.oid::regprocedure, :'app_role')
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.prokind IN ('f', 'a', 'w')
   AND NOT EXISTS (
     SELECT 1 FROM pg_depend d
      WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
   )
 ORDER BY p.oid
\gexec
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO :"app_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO :"app_role";
-- 124: el estado de los períodos contables y su rastro solo cambian por el
-- flujo formal (funciones SECURITY DEFINER del dueño del esquema). El rol
-- runtime consulta e inserta períodos, pero no los actualiza ni escribe el
-- rastro, y no invoca la transición técnica interna. Va DESPUÉS de los GRANT
-- generales, que lo concederían de nuevo. Un esquema anterior a la 124 no
-- tiene esos objetos: se comprueba antes de retirar.
SELECT format('REVOKE UPDATE, DELETE ON accounting_periods FROM %I', :'app_role')
 WHERE EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounting_period_close_124')
\gexec
SELECT format('REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions FROM %I', :'app_role')
 WHERE EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounting_period_close_124')
\gexec
SELECT format('REVOKE EXECUTE ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM %I', :'app_role')
 WHERE EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounting_period_transition_124')
\gexec
-- 138: las plantillas de catálogo son datos de referencia globales, versionados
-- por las migraciones. El rol runtime las lee para sembrar el catálogo de cada
-- empresa, pero no las escribe (una guarda ya rechaza UPDATE y DELETE; esto
-- cierra también el INSERT de una edición inventada).
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON accounting_chart_templates, accounting_chart_template_accounts FROM %I', :'app_role')
 WHERE to_regclass('public.accounting_chart_template_accounts') IS NOT NULL
\gexec
-- 140: la asignación de roles de cada edición de plantilla, igual.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON accounting_chart_template_roles FROM %I', :'app_role')
 WHERE to_regclass('public.accounting_chart_template_roles') IS NOT NULL
\gexec
-- 142: el catálogo de tipos de comprobante fiscal, igual.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON fiscal_document_types FROM %I', :'app_role')
 WHERE to_regclass('public.fiscal_document_types') IS NOT NULL
\gexec
-- 144: el catálogo de conservación contable es global e inmutable.
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON accounting_retention_classes FROM %I', :'app_role')
 WHERE to_regclass('public.accounting_retention_classes') IS NOT NULL
\gexec
