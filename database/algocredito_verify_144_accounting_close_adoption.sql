-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 144) THEN
    RAISE EXCEPTION 'FALLO 144: versión no registrada';
  END IF;
  SELECT string_agg(name, ', ') INTO missing FROM (VALUES
    ('accounting_year_end_settings'), ('accounting_fiscal_year_closes'), ('accounting_adoptions'),
    ('accounting_adoption_lines'), ('accounting_entry_supports'), ('accounting_retention_policies'),
    ('accounting_reconciliation_runs')
  ) AS expected(name)
  WHERE NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = expected.name AND relrowsecurity AND relforcerowsecurity);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 144: tablas sin RLS forzada: %', missing;
  END IF;
  SELECT string_agg(name, ', ') INTO missing FROM (VALUES
    ('accounting_event_close_adoption_guard_144'), ('accounting_entry_fiscal_year_guard_144'),
    ('accounting_period_year_guard_144'), ('accounting_year_close_guard_144'), ('accounting_adoption_guard_144'),
    ('accounting_adoption_line_guard_144'), ('accounting_entry_support_append_only_144'),
    ('accounting_audit_retention_guard_144')
  ) AS expected(name)
  WHERE NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = expected.name);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 144: guardas ausentes: %', missing;
  END IF;
  -- Los soportes contables sujetos a retención no se borran por operaciones normales.
  SELECT string_agg(name, ', ') INTO missing FROM (VALUES
    ('payments'), ('payment_allocations'), ('loan_disbursements'), ('accounting_operational_expenses'), ('loans')
  ) AS expected(name)
  WHERE NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                     WHERE c.relname = expected.name AND t.tgname = 'accounting_retention_delete_guard_144');
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 144: tablas sin guarda de retención: %', missing;
  END IF;
  IF EXISTS (SELECT 1 FROM accounting_retention_classes WHERE minimum_years < 10)
     OR (SELECT count(*) FROM accounting_retention_classes) < 10 THEN
    RAISE EXCEPTION 'FALLO 144: catálogo de retención incompleto o por debajo de 10 años';
  END IF;
  IF (SELECT count(*) FROM (VALUES ('ADOPTION_PRINCIPAL'), ('ADOPTION_INTEREST'), ('ADOPTION_LATE_FEE'), ('ADOPTION_FEE')) v(c)
       WHERE EXISTS (SELECT 1 FROM accounting_component_role_140(v.c))) <> 4 THEN
    RAISE EXCEPTION 'FALLO 144: componentes de adopción ausentes del catálogo';
  END IF;
  IF accounting_period_accepts_139('CLOSED', 'FISCAL_YEAR_CLOSE') OR accounting_period_accepts_139('CLOSED', 'ADOPTION_OPENING')
     OR NOT accounting_period_accepts_139('SOFT_CLOSED', 'FISCAL_YEAR_CLOSE')
     OR accounting_period_accepts_139('SOFT_CLOSED', 'LOAN_PAYMENT') THEN
    RAISE EXCEPTION 'FALLO 144: política de períodos inesperada';
  END IF;
  -- El cierre de período acepta los hechos sustituidos por la apertura, y solo esos.
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounting_period_blockers_124'
                  AND prosrc LIKE '%accounting_adoption_covers_144%' AND prosrc LIKE '%MISSING_ACCOUNTING_EVENTS%') THEN
    RAISE EXCEPTION 'FALLO 144: los bloqueadores de período no conocen la apertura';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounting_adoption_approval_144'
                  AND pg_get_constraintdef(oid) LIKE '%approved_by <> prepared_by%') THEN
    RAISE EXCEPTION 'FALLO 144: la adopción no exige dos personas';
  END IF;
END $$;

DO $$
DECLARE organization_record record; violations integer;
BEGIN
  FOR organization_record IN SELECT id FROM organizations ORDER BY created_at, id LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    violations := accounting_closed_period_violations_144(organization_record.id);
    IF violations > 0 THEN
      RAISE EXCEPTION 'FALLO 144: empresa % con % asientos en períodos cerrados', organization_record.id, violations;
    END IF;
  END LOOP;
END $$;
SELECT 'VERIFY 144 OK' AS resultado;
