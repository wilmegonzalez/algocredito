-- migration-window: maintenance
--182 is immutable. Accept the historical display-name fallback, preserving both versions.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$ DECLARE definition text;needle text:='NEW.legal_name<>v.legal_name OR NEW.legal_name<>o.legal_name';BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version=183) THEN RETURN;END IF;
 IF (SELECT max(version) FROM schema_migrations)<>182 THEN RAISE EXCEPTION 'OPERATOR_COMPLETION_SCHEMA_REQUIRED';END IF;
 definition:=pg_get_functiondef('financial_operator_completion_guard_182()'::regprocedure);
 IF position(needle IN definition)=0 THEN RAISE EXCEPTION 'OPERATOR_COMPLETION_GUARD_INCOMPATIBLE';END IF;
 definition:=replace(definition,needle,'NEW.legal_name<>o.legal_name OR (v.legal_name<>o.legal_name AND v.legal_name<>o.name)');
 EXECUTE definition;
 INSERT INTO schema_migrations(version,name) VALUES(183,'operator_identity_legacy_name');
END $upgrade$;
COMMIT;
