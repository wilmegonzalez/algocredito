-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  user_a uuid := '10000000-0000-4000-8000-000000000000';
  user_b uuid := '20000000-0000-4000-8000-000000000000';
  branch_a uuid := '30000000-0000-4000-8000-000000000000';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 232)
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'clients' AND policyname = 'client_scope_232'
         AND permissive = 'RESTRICTIVE' AND cmd = 'ALL')
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
       WHERE oid = 'public.client_scope_allows_232(text,uuid,uuid[],uuid,uuid,uuid,uuid)'::regprocedure
         AND NOT prosecdef)
  THEN RAISE EXCEPTION 'CLIENT_SCOPE_232_VERIFY_FAILED';
  END IF;

  IF public.client_scope_allows_232('own', user_a, ARRAY[branch_a], user_b, user_b, branch_a, user_a) IS NOT TRUE
     OR public.client_scope_allows_232('own', user_a, ARRAY[branch_a], user_b, user_b, branch_a, user_b) IS NOT FALSE
     OR public.client_scope_allows_232('branches', user_a, ARRAY[branch_a], user_b, user_b, user_b, user_a) IS NOT FALSE
     OR public.client_scope_allows_232('portfolio', user_a, ARRAY[branch_a], user_b, user_b, branch_a, user_a) IS NOT TRUE
     OR public.client_scope_allows_232('none', user_a, ARRAY[branch_a], user_b, user_b, branch_a, user_a) IS NOT FALSE
  THEN RAISE EXCEPTION 'CLIENT_SCOPE_232_VERIFY_FAILED';
  END IF;
END $$;
