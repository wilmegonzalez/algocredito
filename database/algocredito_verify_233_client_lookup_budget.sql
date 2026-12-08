-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 233)
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
       WHERE oid = 'public.client_lookup_budgets'::regclass AND relrowsecurity AND relforcerowsecurity)
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'client_lookup_budgets'
         AND policyname = 'tenant_isolation' AND qual LIKE '%app.client_actor%'
         AND with_check LIKE '%app.client_actor%')
  THEN
    RAISE EXCEPTION 'La cuota de búsqueda operativa no tiene el contrato RLS esperado.';
  END IF;
END $$;
