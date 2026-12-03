-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE offenders text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 205)
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'rls\_%\_205'
          AND NOT prosecdef AND proconfig IS NULL) <> 9 THEN
    RAISE EXCEPTION 'RLS_POLICY_FUNCTIONS205_VERIFY_FAILED';
  END IF;
  -- La misma regla que 135: ninguna política lee la sesión fila a fila.
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO offenders
    FROM pg_policies
   WHERE schemaname = 'public'
     AND ((length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), '( SELECT ', ''))) / 9
       OR (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), '( SELECT ', ''))) / 9);
  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION 'RLS_POLICY_FUNCTIONS205_OFFENDERS: %', offenders;
  END IF;
END $$;
