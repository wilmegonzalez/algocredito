-- Solo lectura; proyección informativa, no modifica la admisión financiera180.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations) NOT IN (180,181) THEN RAISE EXCEPTION 'SAVINGS_REVIEW_REQUIRES180';END IF;
 IF to_regclass('public.account_type_declarations') IS NULL OR to_regclass('public.admin_integration_receipts') IS NULL THEN RAISE EXCEPTION 'SAVINGS_REVIEW_DEPENDENCY_MISSING';END IF;
END $$;
