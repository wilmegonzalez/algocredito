-- Read-only; accepts a real166 history OR a consolidated166 baseline.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<166 THEN RAISE EXCEPTION 'Preflight167 requires166'; END IF;
 IF to_regprocedure('public.account_operation_complete_165()') IS NULL THEN RAISE EXCEPTION 'Operation schema missing'; END IF;
END $$;
