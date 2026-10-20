\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version=165) THEN RAISE EXCEPTION 'Preflight166 requires165'; END IF;
 IF to_regprocedure('public.account_operation_complete_165()') IS NULL THEN RAISE EXCEPTION 'Missing operation completion guard'; END IF;
END $$;
