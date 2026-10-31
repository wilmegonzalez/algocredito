-- Comprobación de privilegios EFECTIVOS, de solo lectura, después de aplicar
-- lib/runtime-privileges.sql (migrate.sh tras instalar/actualizar y restore.sh tras
-- restaurar con --no-privileges). No concede ni revoca nada: falla si el resultado
-- dejó una vía de ejecución o escritura que las migraciones retiraron.
--   psql URL -v ON_ERROR_STOP=1 -v app_role=<runtime> -f effective-privileges-check.sql
\set ON_ERROR_STOP on
SELECT set_config('app.effective_check_role', :'app_role', false);
DO $check$
DECLARE runtime text:=nullif(current_setting('app.effective_check_role',true),''); exposed text;
BEGIN
 -- Ninguna función SECURITY DEFINER de la aplicación es ejecutable por PUBLIC.
 SELECT string_agg(p.oid::regprocedure::text,', ' ORDER BY p.oid::regprocedure::text) INTO exposed
   FROM pg_proc p
  WHERE p.pronamespace='public'::regnamespace AND p.prosecdef
    AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
    AND has_function_privilege('public',p.oid,'EXECUTE');
 IF exposed IS NOT NULL THEN RAISE EXCEPTION 'EFFECTIVE_PRIVILEGES: SECURITY DEFINER ejecutable por PUBLIC: %',exposed;END IF;
 IF runtime IS NULL OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=runtime) THEN RETURN;END IF;
 -- El runtime no es dueño de objetos de la aplicación.
 IF EXISTS(SELECT 1 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND pg_get_userbyid(c.relowner)=runtime) THEN
  RAISE EXCEPTION 'EFFECTIVE_PRIVILEGES: el runtime % es dueño de objetos',runtime;END IF;
 -- 180: la elegibilidad de ahorro la decide solo el contrato del puente Admin.
 IF to_regclass('public.account_platform_eligibility_decisions') IS NOT NULL AND (
    has_table_privilege(runtime,'public.account_platform_eligibility_decisions','INSERT')
    OR has_table_privilege(runtime,'public.account_platform_eligibility_decisions','UPDATE')
    OR has_table_privilege(runtime,'public.account_platform_eligibility_decisions','DELETE')
    OR has_table_privilege(runtime,'public.account_platform_eligibility_decisions','TRUNCATE')) THEN
  RAISE EXCEPTION 'EFFECTIVE_PRIVILEGES: el runtime % puede escribir decisiones de elegibilidad',runtime;END IF;
 SELECT string_agg(p.oid::regprocedure::text,', ') INTO exposed FROM pg_proc p
  WHERE p.pronamespace='public'::regnamespace
    AND p.proname IN ('platform_admin_savings_eligibility_decision_180','platform_admin_savings_overview_180','platform_admin_savings_queue_180','platform_admin_institution_decision_179')
    AND has_function_privilege(runtime,p.oid,'EXECUTE');
 IF exposed IS NOT NULL THEN RAISE EXCEPTION 'EFFECTIVE_PRIVILEGES: el runtime % ejecuta contratos de plataforma: %',runtime,exposed;END IF;
END $check$;
