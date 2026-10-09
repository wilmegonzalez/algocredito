-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE relation_name text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=148 OR (version>148 AND name ~ '^baseline_v[0-9]{3,}$')) THEN
  RAISE EXCEPTION 'FALLO 148: migration no registrada';
 END IF;
 FOREACH relation_name IN ARRAY ARRAY['loan_term_edits', 'accounting_manual_reversal_requests'] LOOP
  IF to_regclass('public.' || relation_name) IS NULL THEN
   RAISE EXCEPTION 'FALLO 148: falta %', relation_name;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid = ('public.' || relation_name)::regclass
                  AND relrowsecurity AND relforcerowsecurity) THEN
   RAISE EXCEPTION 'FALLO 148: % debe tener RLS forzada', relation_name;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE tablename = relation_name AND policyname = 'tenant_isolation') THEN
   RAISE EXCEPTION 'FALLO 148: % sin tenant_isolation', relation_name;
  END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE tablename = 'accounting_manual_reversal_requests'
                 AND policyname = 'branch_scope_restriction_148') THEN
  RAISE EXCEPTION 'FALLO 148: la solicitud de reverso debe respetar la sucursal';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname = 'accounting_manual_reversal_two_people_148') THEN
  RAISE EXCEPTION 'FALLO 148: falta la regla de dos personas';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_indexes WHERE indexname = 'accounting_manual_reversal_one_pending_148')
 OR NOT EXISTS(SELECT 1 FROM pg_indexes WHERE indexname = 'accounting_manual_reversal_one_approved_148') THEN
  RAISE EXCEPTION 'FALLO 148: faltan los índices de una solicitud pendiente y un reverso aprobado';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname = 'loan_term_edits_guard_148')
 OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname = 'accounting_manual_reversal_guard_148') THEN
  RAISE EXCEPTION 'FALLO 148: faltan las guardas';
 END IF;
END $$;
