-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 143) THEN
    RAISE EXCEPTION 'FALLO 143: versión no registrada';
  END IF;
  SELECT string_agg(name, ', ') INTO missing FROM (VALUES
    ('accounting_report_lines'), ('accounting_report_account_mappings'), ('accounting_cash_equivalents'),
    ('accounting_cash_flow_rules')
  ) AS expected(name)
  WHERE NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = expected.name AND relrowsecurity AND relforcerowsecurity);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 143: tablas sin RLS forzada: %', missing;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'accounting_report_mapping_guard_143')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'accounting_report_line_guard_143')
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounting_seed_report_mappings_143') THEN
    RAISE EXCEPTION 'FALLO 143: guardas o siembra de mapeos ausentes';
  END IF;
  -- Los estados no guardan saldos: ninguna columna de importe en la configuración.
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_name IN ('accounting_report_lines', 'accounting_report_account_mappings',
                                   'accounting_cash_flow_rules', 'accounting_cash_equivalents')
                AND data_type = 'numeric') THEN
    RAISE EXCEPTION 'FALLO 143: la configuración de reportes guarda importes';
  END IF;
END $$;

DO $$
DECLARE organization_record record; broken integer;
BEGIN
  FOR organization_record IN SELECT id FROM organizations ORDER BY created_at, id LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    IF EXISTS (SELECT 1 FROM accounting_settings WHERE tenant_id = organization_record.id AND initialized_at IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM accounting_report_lines WHERE tenant_id = organization_record.id) THEN
      RAISE EXCEPTION 'FALLO 143: empresa % inicializada sin estructura de estados financieros', organization_record.id;
    END IF;
    SELECT count(*) INTO broken FROM accounting_report_account_mappings m
      JOIN accounting_chart_of_accounts a ON a.tenant_id = m.tenant_id AND a.id = m.account_id
      JOIN accounting_report_lines l ON l.tenant_id = m.tenant_id AND l.id = m.report_line_id
     WHERE m.tenant_id = organization_record.id AND a.account_type <> l.section;
    IF broken > 0 THEN
      RAISE EXCEPTION 'FALLO 143: empresa % con % mapeos de clase incompatible', organization_record.id, broken;
    END IF;
  END LOOP;
END $$;
SELECT 'VERIFY 143 OK' AS resultado;
