-- Proyección informativa append-only: nunca concede elegibilidad ni altera180.
\set ON_ERROR_STOP on
BEGIN;
DO $migration$ BEGIN
IF EXISTS(SELECT 1 FROM schema_migrations WHERE version=181) THEN RETURN;END IF;
IF (SELECT max(version) FROM schema_migrations)<>180 THEN RAISE EXCEPTION 'SAVINGS_REVIEW_REQUIRES180';END IF;
CREATE TABLE IF NOT EXISTS account_savings_review_events(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES organizations(id),
 declaration_id uuid NOT NULL,admin_request_id uuid NOT NULL,request_version integer NOT NULL CHECK(request_version>=2),
 state text NOT NULL CHECK(state IN ('IN_REVIEW','NEEDS_INFO','PENDING','APPROVED','REJECTED','CANCELED')),
 public_note text NOT NULL CHECK(length(public_note)<=1000),actor_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(admin_request_id,request_version),FOREIGN KEY(tenant_id,declaration_id) REFERENCES account_type_declarations(tenant_id,id)
);
ALTER TABLE account_savings_review_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_savings_review_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON account_savings_review_events;
CREATE POLICY tenant_isolation ON account_savings_review_events USING(tenant_id=(SELECT current_setting('app.tenant_id',true))::uuid)
 WITH CHECK(tenant_id=(SELECT current_setting('app.tenant_id',true))::uuid);
CREATE OR REPLACE FUNCTION savings_review_immutable_181() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $f$
 BEGIN RAISE EXCEPTION 'SAVINGS_REVIEW_IMMUTABLE' USING ERRCODE='42501';END $f$;
DROP TRIGGER IF EXISTS immutable_181 ON account_savings_review_events;
CREATE TRIGGER immutable_181 BEFORE UPDATE OR DELETE ON account_savings_review_events FOR EACH ROW EXECUTE FUNCTION savings_review_immutable_181();
DROP TRIGGER IF EXISTS no_truncate_181 ON account_savings_review_events;
CREATE TRIGGER no_truncate_181 BEFORE TRUNCATE ON account_savings_review_events FOR EACH STATEMENT EXECUTE FUNCTION savings_review_immutable_181();
CREATE OR REPLACE FUNCTION platform_admin_savings_review_181(p_tenant uuid,p_declaration uuid,p_request uuid,p_version integer,p_state text,p_note text)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $f$
 DECLARE d record; old record; result uuid; actor uuid:=nullif(current_setting('app.admin_actor_id',true),'')::uuid;
 BEGIN
 IF actor IS NULL OR NOT coalesce(nullif(current_setting('app.admin_actor_roles',true),'')::jsonb ?| ARRAY['SUPERADMIN','SECURITY_ADMIN','COMMERCIAL_ADMIN'],false)
  OR p_tenant IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'')::uuid THEN RAISE EXCEPTION 'SAVINGS_REVIEW_ACTOR_INVALID' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request::text,181));
 SELECT * INTO old FROM account_savings_review_events WHERE admin_request_id=p_request AND request_version=p_version;
 IF FOUND THEN
  IF old.tenant_id<>p_tenant OR old.declaration_id<>p_declaration OR old.state<>p_state OR old.public_note<>coalesce(p_note,'') OR old.actor_id<>actor THEN RAISE EXCEPTION 'SAVINGS_REVIEW_CONFLICT';END IF;
  RETURN old.id;
 END IF;
 SELECT * INTO d FROM account_current_declaration_174(p_tenant,'DEPOSIT_TAKING');
 IF d.id IS DISTINCT FROM p_declaration OR d.action<>'ENABLED' THEN RAISE EXCEPTION 'SAVINGS_REVIEW_DECLARATION_STALE';END IF;
 IF p_version<=coalesce((SELECT max(request_version) FROM account_savings_review_events WHERE admin_request_id=p_request),0) THEN RAISE EXCEPTION 'SAVINGS_REVIEW_STALE';END IF;
 INSERT INTO account_savings_review_events(tenant_id,declaration_id,admin_request_id,request_version,state,public_note,actor_id)
 VALUES(p_tenant,p_declaration,p_request,p_version,p_state,coalesce(p_note,''),actor) RETURNING id INTO result;
 RETURN result;
 END $f$;
REVOKE ALL ON account_savings_review_events FROM PUBLIC;
REVOKE ALL ON FUNCTION platform_admin_savings_review_181(uuid,uuid,uuid,integer,text,text) FROM PUBLIC;
INSERT INTO schema_migrations(version,name) VALUES(181,'savings_review_projection') ON CONFLICT(version) DO NOTHING;
END $migration$;
COMMIT;
