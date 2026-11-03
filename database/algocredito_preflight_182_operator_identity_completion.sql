-- Read-only prerequisite; never repairs data automatically.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations) NOT IN (181,182) THEN RAISE EXCEPTION 'OPERATOR_COMPLETION_SCHEMA_REQUIRED';END IF;
 IF to_regclass('tenant_operator_versions') IS NULL THEN RAISE EXCEPTION 'OPERATOR_COMPLETION_DEPENDENCY';END IF;
END $$;
