-- verify-mode: read-only
\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
    WHERE version = 126 OR (version > 126 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 126: migración no registrada';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    WHERE t.tgname = 'cash_register_assignment_status_guard_126'
      AND c.relname = 'cash_register_assignments'
      AND NOT t.tgisinternal
      AND t.tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION 'FALLO 126: falta la guarda terminal de asignaciones';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'cash_register_assignment_status_guard_126'
      AND position('CASH_REGISTER_ASSIGNMENT_ALREADY_FINISHED' IN p.prosrc) > 0
  ) THEN
    RAISE EXCEPTION 'FALLO 126: la guarda no expone el error contractual';
  END IF;
END
$$;

SELECT 'VERIFY 126 OK' AS resultado;
