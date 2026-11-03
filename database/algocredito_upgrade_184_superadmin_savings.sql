-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$ BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version=184) THEN RETURN;END IF;
ALTER TABLE account_platform_eligibility_decisions ADD COLUMN superadmin_single_actor boolean NOT NULL DEFAULT false;
DO $m$ DECLARE r record; definition text;BEGIN
 FOR r IN SELECT conname FROM pg_constraint WHERE conrelid='account_platform_eligibility_decisions'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%requested_by <> approved_by%' LOOP
  EXECUTE format('ALTER TABLE account_platform_eligibility_decisions DROP CONSTRAINT %I',r.conname);
 END LOOP;
 ALTER TABLE account_platform_eligibility_decisions ADD CONSTRAINT savings_authority_184 CHECK(action='LEGACY_TRANSITION' OR (requested_by IS NOT NULL AND approved_by IS NOT NULL AND executed_by IS NOT NULL AND admin_request_id IS NOT NULL AND ((requested_by<>approved_by AND requested_by<>executed_by) OR (superadmin_single_actor AND requested_by=approved_by AND requested_by=executed_by))));
 definition:=pg_get_functiondef('platform_admin_savings_eligibility_decision_180(uuid,character varying,text,uuid,uuid,integer,date,text,uuid,uuid,uuid,jsonb)'::regprocedure);
 IF position('p_requested_by=p_approved_by OR p_requested_by=actor' IN definition)=0 THEN RAISE EXCEPTION 'SAVINGS184_GUARD_INCOMPATIBLE';END IF;
 definition:=replace(definition,'p_requested_by=p_approved_by OR p_requested_by=actor',$s$((p_requested_by=p_approved_by OR p_requested_by=actor) AND NOT (p_requested_by=p_approved_by AND p_requested_by=actor AND coalesce(nullif(current_setting('app.admin_actor_roles',true),'')::jsonb ? 'SUPERADMIN',false)))$s$);
 definition:=replace(definition,'admin_request_id,evidence)','admin_request_id,evidence,superadmin_single_actor)');
 definition:=replace(definition,$s$p_admin_request,coalesce(p_evidence,'{}'::jsonb)$s$,$s$p_admin_request,coalesce(p_evidence,'{}'::jsonb),p_requested_by=p_approved_by AND p_requested_by=actor$s$);
 EXECUTE definition;
END $m$;
INSERT INTO schema_migrations(version,name) VALUES(184,'Explicit superadmin savings authority');
END $upgrade$;
COMMIT;
