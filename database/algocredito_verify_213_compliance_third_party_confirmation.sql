-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 213
     OR NOT EXISTS (
       SELECT 1 FROM pg_constraint
       WHERE conrelid = 'public.compliance_officer_designations'::regclass
         AND conname = 'compliance_designation_confirmed_by_other_213'
         AND convalidated
         AND pg_get_expr(conbin, conrelid) = '((confirmed_by IS NULL) OR (confirmed_by <> user_id))'
     )
     OR pg_get_functiondef('public.compliance_designation_guard_197()'::regprocedure)
          NOT LIKE '%COMPLIANCE_DESIGNATION_CONFIRM_PERMISSION_REQUIRED%' THEN
    RAISE EXCEPTION 'COMPLIANCE_CONFIRM213_VERIFY_FAILED';
  END IF;
END $$;
