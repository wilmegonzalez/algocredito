-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN ('economic_group_versions','economic_group_evidence')
        AND c.relrowsecurity AND c.relforcerowsecurity)<>2
     OR (SELECT count(*) FROM pg_policies WHERE schemaname='public'
      AND tablename IN ('economic_group_versions','economic_group_evidence')
      AND policyname IN ('tenant_isolation','economic_group_scope_218'))<>4
     OR (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled='O' AND tgname IN
       ('economic_group_guard_218','economic_group_truncate_218','economic_group_evidence_guard_218','economic_group_evidence_truncate_218'))<>4
     OR NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=218 AND name IN ('economic_groups','baseline_v218')) THEN
    RAISE EXCEPTION 'ECONOMIC_GROUP_VERIFY_218';
  END IF;
END $$;
