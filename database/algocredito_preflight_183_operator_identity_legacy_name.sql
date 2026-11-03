-- Read-only prerequisite.
\set ON_ERROR_STOP on
DO $$ BEGIN IF (SELECT max(version) FROM schema_migrations) NOT IN (182,183) THEN RAISE EXCEPTION 'OPERATOR_COMPLETION_SCHEMA_REQUIRED';END IF;END $$;
