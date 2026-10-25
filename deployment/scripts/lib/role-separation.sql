-- Explicit, database-scoped transfer from the runtime to the existing migrator.
-- Never REASSIGN OWNED (which also affects shared/global objects). Run only in
-- maintenance, via database-role-separation.sh. Variables are validated there.
SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=:'owner_role' AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole)
 AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=:'app_role' AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb)
 AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=:'backup_role' AND rolcanlogin AND rolbypassrls AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole)
 AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname<>:'backup_role' AND pg_has_role(:'backup_role',oid,'MEMBER'))
 AND :'backup_role'<>:'app_role' AND :'backup_role'<>:'owner_role'
 AND :'owner_role'<>:'app_role'
 AND NOT pg_has_role(:'app_role',:'owner_role','MEMBER') AS identities_valid
\gset
\if :identities_valid
\else
 DO $$ BEGIN RAISE EXCEPTION 'ROLE_SEPARATION_IDENTITIES_INVALID'; END $$;
\endif
SELECT count(*) AS runtime_owned_relations FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relowner=to_regrole(:'app_role');
\if :apply
SELECT NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS writers_isolated
\gset
\if :writers_isolated
\else
 DO $$ BEGIN RAISE EXCEPTION 'ROLE_SEPARATION_REQUIRES_NO_OTHER_SESSIONS'; END $$;
\endif
BEGIN;
SELECT format('ALTER DATABASE %I OWNER TO %I',datname,:'owner_role') FROM pg_database WHERE datname=current_database() AND datdba=to_regrole(:'app_role')
\gexec
SELECT format('ALTER SCHEMA %I OWNER TO %I',nspname,:'owner_role') FROM pg_namespace WHERE nspname='public' AND nspowner=to_regrole(:'app_role')
\gexec
SELECT format('ALTER %s %I.%I OWNER TO %I',CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'S' THEN 'SEQUENCE' WHEN 'f' THEN 'FOREIGN TABLE' WHEN 'c' THEN 'TYPE' ELSE 'TABLE' END,n.nspname,c.relname,:'owner_role')
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relowner=to_regrole(:'app_role') AND c.relkind IN ('r','p','v','m','S','f','c')
 AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
 ORDER BY CASE WHEN c.relkind='S' THEN 1 ELSE 0 END,c.oid
\gexec
SELECT format('ALTER %s %s OWNER TO %I',CASE p.prokind WHEN 'a' THEN 'AGGREGATE' WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,p.oid::regprocedure,:'owner_role')
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proowner=to_regrole(:'app_role')
 AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
\gexec
SELECT format('ALTER %s %I.%I OWNER TO %I',CASE t.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END,n.nspname,t.typname,:'owner_role')
 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typowner=to_regrole(:'app_role') AND t.typtype IN ('e','d')
 AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_type'::regclass AND d.objid=t.oid AND d.deptype='e')
\gexec
-- Apply exactly the official migration/restore privileges, as the new creator.
SET LOCAL ROLE :"owner_role";
\ir runtime-privileges.sql
SELECT format('GRANT CONNECT ON DATABASE %I TO %I',current_database(),:'backup_role')
\gexec
GRANT USAGE ON SCHEMA public TO :"backup_role";
GRANT SELECT ON ALL TABLES IN SCHEMA public TO :"backup_role";
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO :"backup_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO :"backup_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO :"backup_role";
RESET ROLE;
SELECT NOT EXISTS(SELECT 1 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
 AND (has_table_privilege(:'backup_role',c.oid,'INSERT') OR has_table_privilege(:'backup_role',c.oid,'UPDATE') OR has_table_privilege(:'backup_role',c.oid,'DELETE') OR has_table_privilege(:'backup_role',c.oid,'TRUNCATE')))
 AND NOT EXISTS(SELECT 1 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relowner=to_regrole(:'backup_role'))
 AND NOT EXISTS(SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e') AND has_function_privilege(:'backup_role',p.oid,'EXECUTE')) AS backup_read_only
\gset
\if :backup_read_only
\else
 ROLLBACK;
 DO $$ BEGIN RAISE EXCEPTION 'ROLE_SEPARATION_BACKUP_NOT_READ_ONLY'; END $$;
\endif
SELECT NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relowner=to_regrole(:'app_role'))
 AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proowner=to_regrole(:'app_role'))
 AND NOT EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typowner=to_regrole(:'app_role')) AS transfer_complete
\gset
\if :transfer_complete
 COMMIT;
\else
 ROLLBACK;
 DO $$ BEGIN RAISE EXCEPTION 'ROLE_SEPARATION_UNSUPPORTED_OWNERSHIP_REMAINS'; END $$;
\endif
\endif
