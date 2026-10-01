-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 142) THEN
    RAISE EXCEPTION 'FALLO 142: versión no registrada';
  END IF;
  SELECT string_agg(name, ', ') INTO missing FROM (VALUES
    ('fiscal_tax_profiles'), ('fiscal_tax_codes'), ('fiscal_charge_tax_rules'), ('fiscal_tax_account_mappings'),
    ('fiscal_ncf_sequences'), ('fiscal_report_exports'), ('fiscal_documents'), ('fiscal_document_lines'),
    ('fiscal_ncf_voids'), ('fiscal_ir2_lines'), ('fiscal_ir2_account_mappings'), ('fiscal_adjustments'),
    ('fiscal_depreciation_entries'), ('fiscal_nondeductible_rules')
  ) AS expected(name)
  WHERE NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = expected.name
                     AND relrowsecurity AND relforcerowsecurity);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 142: tablas sin RLS forzada: %', missing;
  END IF;
  SELECT string_agg(code, ', ') INTO missing FROM (VALUES
    ('E31'), ('E32'), ('E33'), ('E34'), ('E41'), ('E43'), ('E44'), ('E45'), ('E46'), ('E47'),
    ('B01'), ('B02'), ('B03'), ('B04'), ('B11'), ('B13'), ('B14'), ('B15'), ('B16'), ('B17')
  ) AS expected(code)
  WHERE NOT EXISTS (SELECT 1 FROM fiscal_document_types t WHERE t.code = expected.code);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 142: tipos de comprobante ausentes: %', missing;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'fiscal_document_integrity_142'
                  AND tgdeferrable AND tginitdeferred)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'fiscal_document_line_integrity_142'
                  AND tgdeferrable AND tginitdeferred)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'fiscal_document_guard_142')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'fiscal_ncf_sequence_guard_142')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'fiscal_report_export_guard_142')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'fiscal_tax_code_versioned_142')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'fiscal_ir2_mapping_guard_142') THEN
    RAISE EXCEPTION 'FALLO 142: guardas fiscales ausentes';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'fiscal_document_issued_ncf_142' AND indexdef LIKE '%UNIQUE%')
     OR NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'fiscal_document_live_source_142' AND indexdef LIKE '%UNIQUE%')
     OR NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'fiscal_report_export_one_filed_142' AND indexdef LIKE '%UNIQUE%') THEN
    RAISE EXCEPTION 'FALLO 142: unicidad de NCF, origen o presentación ausente';
  END IF;
  -- La capa fiscal no toca el mayor: ningún origen fiscal en el diario.
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounting_entry_source_valid_140'
              AND pg_get_constraintdef(oid) LIKE '%fiscal%') THEN
    RAISE EXCEPTION 'FALLO 142: la capa fiscal escribe en el mayor';
  END IF;
END $$;

DO $$
DECLARE organization_record record; broken integer;
BEGIN
  FOR organization_record IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    IF NOT EXISTS (SELECT 1 FROM fiscal_tax_codes WHERE tenant_id = organization_record.id
                    AND code = 'FINANCIAL_INTEREST_EXEMPT_ITBIS' AND status = 'ACTIVE'
                    AND treatment = 'EXEMPT' AND tax_kind = 'ITBIS') THEN
      RAISE EXCEPTION 'FALLO 142: empresa % sin código de interés exento', organization_record.id;
    END IF;
    SELECT count(*) INTO broken FROM fiscal_documents d
     WHERE d.tenant_id = organization_record.id
       AND (d.taxable_amount + d.exempt_amount) <> coalesce((SELECT sum(l.base_amount) FROM fiscal_document_lines l
                                                             WHERE l.tenant_id = d.tenant_id AND l.document_id = d.id), -1);
    IF broken > 0 THEN
      RAISE EXCEPTION 'FALLO 142: empresa % con % comprobantes descuadrados', organization_record.id, broken;
    END IF;
  END LOOP;
END $$;

SELECT 'VERIFY 142 OK' AS resultado;
