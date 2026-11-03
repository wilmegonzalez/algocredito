-- migration-window: maintenance
-- Completion of missing historical identity, never substitution or financial rewrite.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$ BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version=182) THEN RETURN;END IF;
 IF (SELECT max(version) FROM schema_migrations)<>181 THEN RAISE EXCEPTION 'OPERATOR_COMPLETION_SCHEMA_REQUIRED';END IF;
 CREATE TABLE tenant_operator_identity_completions(
  tenant_id uuid PRIMARY KEY REFERENCES organizations(id),completed_version integer NOT NULL,
  tax_id_type text NOT NULL CHECK(tax_id_type='RNC'),tax_id text NOT NULL CHECK(is_valid_dominican_rnc_064(tax_id)),
  legal_name text NOT NULL,actor_id uuid NOT NULL,reason text NOT NULL CHECK(length(reason)>=10),
  evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='object'),created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(tenant_id,completed_version) REFERENCES tenant_operator_versions(tenant_id,version) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(tenant_id,actor_id) REFERENCES memberships(tenant_id,user_id)
 );
 ALTER TABLE tenant_operator_identity_completions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE tenant_operator_identity_completions FORCE ROW LEVEL SECURITY;
 CREATE POLICY tenant_isolation ON tenant_operator_identity_completions USING(tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
 CREATE TRIGGER identity_completion_immutable BEFORE UPDATE OR DELETE ON tenant_operator_identity_completions FOR EACH ROW EXECUTE FUNCTION savings_review_immutable_181();
 CREATE TRIGGER identity_completion_no_truncate BEFORE TRUNCATE ON tenant_operator_identity_completions FOR EACH STATEMENT EXECUTE FUNCTION savings_review_immutable_181();
 CREATE FUNCTION financial_operator_completion_guard_182() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $f$
 DECLARE v tenant_operator_versions;o organizations;BEGIN
 IF TG_OP<>'INSERT' OR current_user<>(SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid='tenant_operator_versions'::regclass) THEN RAISE EXCEPTION 'OPERATOR_COMPLETION_AUTHORITY_REQUIRED';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('financial-operator:'||NEW.tenant_id,177));
 SELECT * INTO v FROM tenant_operator_versions WHERE tenant_id=NEW.tenant_id ORDER BY version DESC LIMIT 1;
 SELECT * INTO o FROM organizations WHERE id=NEW.tenant_id;
 IF v.tenant_id IS NULL OR v.source<>'DIRECT' OR v.entity_type<>'COMPANY' OR v.origin<>'HISTORICAL'
  OR EXISTS(SELECT 1 FROM tenant_operator_versions WHERE tenant_id=NEW.tenant_id AND (nullif(btrim(tax_id),'') IS NOT NULL OR nullif(btrim(tax_id_type),'') IS NOT NULL))
  OR NEW.completed_version<>v.version+1 OR o.entity_type<>'COMPANY' OR o.tax_id_type<>'RNC' OR o.tax_id<>NEW.tax_id
  OR o.identity_declared_at IS NULL OR NEW.legal_name<>v.legal_name OR NEW.legal_name<>o.legal_name
  OR NOT account_declaration_owner_174(NEW.tenant_id,NEW.actor_id)
 THEN RAISE EXCEPTION 'OPERATOR_COMPLETION_INCOMPATIBLE';END IF;
 RETURN NEW;END $f$;
 CREATE TRIGGER completion_insert_guard BEFORE INSERT ON tenant_operator_identity_completions FOR EACH ROW EXECUTE FUNCTION financial_operator_completion_guard_182();
 ALTER TABLE tenant_operator_versions DROP CONSTRAINT tenant_operator_versions_origin_check;
 ALTER TABLE tenant_operator_versions ADD CONSTRAINT tenant_operator_versions_origin_check CHECK(origin IN ('HISTORICAL','FIRST_OPERATION','APPROVED_LINK','NAME_UPDATE','IDENTITY_COMPLETION'));
 DECLARE definition text;needle text:='SELECT * INTO first_version FROM tenant_operator_versions WHERE tenant_id=NEW.tenant_id ORDER BY version LIMIT 1;';BEGIN
  definition:=pg_get_functiondef('financial_operator_version_guard_177()'::regprocedure);
  IF position(needle IN definition)=0 THEN RAISE EXCEPTION 'OPERATOR_COMPLETION_GUARD_INCOMPATIBLE';END IF;
  definition:=replace(definition,needle,needle||'
  IF EXISTS(SELECT 1 FROM tenant_operator_identity_completions WHERE tenant_id=NEW.tenant_id) THEN
   SELECT c.tax_id,c.tax_id_type INTO first_version.tax_id,first_version.tax_id_type FROM tenant_operator_identity_completions c WHERE c.tenant_id=NEW.tenant_id;
  END IF;
  IF NEW.origin=''IDENTITY_COMPLETION'' AND (current_user<>(SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid=''tenant_operator_versions''::regclass)
    OR NOT EXISTS(SELECT 1 FROM tenant_operator_identity_completions c WHERE c.tenant_id=NEW.tenant_id AND c.completed_version=NEW.version)) THEN
   RAISE EXCEPTION ''OPERATOR_COMPLETION_AUTHORITY_REQUIRED'';END IF;');
  definition:=replace(definition,'NEW.origin<>''NAME_UPDATE''','NEW.origin NOT IN (''NAME_UPDATE'',''IDENTITY_COMPLETION'')');
  EXECUTE definition;
 END;
 REVOKE ALL ON tenant_operator_identity_completions FROM PUBLIC;
 INSERT INTO schema_migrations(version,name) VALUES(182,'operator_identity_completion');
END $upgrade$;
COMMIT;
