-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE invalid_count integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 132 OR (version > 132 AND name ~ '^baseline_v[0-9]{3,}$')) THEN
    RAISE EXCEPTION 'FALLO 132: migración no registrada';
  END IF;
  IF to_regclass('public.operational_function_assignments') IS NULL
     OR to_regclass('public.cashier_identities_132') IS NULL
     OR to_regclass('public.cashier_identity_counters_132') IS NULL THEN
    RAISE EXCEPTION 'FALLO 132: faltan tablas canónicas';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'operational_function_assignment_guard_132' AND tgenabled <> 'D') THEN
    RAISE EXCEPTION 'FALLO 132: falta guarda de solapamiento';
  END IF;
  SELECT count(*) INTO invalid_count
    FROM operational_function_assignments a
   WHERE a.status = 'ACTIVE'
     AND EXISTS (
       SELECT 1 FROM operational_function_assignments b
        WHERE b.status = 'ACTIVE' AND b.tenant_id = a.tenant_id AND b.user_id = a.user_id
          AND b.id <> a.id
          AND daterange(b.effective_from, COALESCE(b.effective_until + 1, 'infinity'::date), '[)')
              && daterange(a.effective_from, COALESCE(a.effective_until + 1, 'infinity'::date), '[)')
     );
  IF invalid_count <> 0 THEN RAISE EXCEPTION 'FALLO 132: funciones activas solapadas (%)', invalid_count; END IF;
END
$$;
SELECT 'VERIFY 132 OK' AS resultado;
