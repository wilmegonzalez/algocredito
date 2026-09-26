-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  n integer;
  faltan text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version = 139 OR (version > 139 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 139: migración no registrada';
  END IF;

  -- Períodos: ejercicio y cierre blando.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'accounting_periods' AND column_name = 'fiscal_year' AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'FALLO 139: el período no tiene ejercicio obligatorio';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname LIKE 'accounting_period_status_valid_1%'
       AND conname <> 'accounting_period_status_valid_122'
       AND pg_get_constraintdef(oid) LIKE '%SOFT_CLOSED%'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'accounting_periods' AND column_name = 'status' AND character_maximum_length >= 11
  ) THEN
    RAISE EXCEPTION 'FALLO 139: el período no admite SOFT_CLOSED';
  END IF;

  -- Diario: número, tipo, módulo, correlación y posteo obligatorios.
  SELECT string_agg(columna, ', ') INTO faltan FROM (VALUES
    ('entry_number'), ('entry_type'), ('source_module'), ('correlation_id'), ('posted_by'), ('posted_at')
  ) AS esperado(columna)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'accounting_journal_entries' AND column_name = esperado.columna AND is_nullable = 'NO'
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 139: el asiento no tiene obligatorias: %', faltan;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'accounting_entry_number_139' AND indexdef ~ 'UNIQUE') THEN
    RAISE EXCEPTION 'FALLO 139: el número de asiento no es único por empresa';
  END IF;

  -- Líneas: débito y crédito generados, uno solo positivo; moneda y dimensiones.
  SELECT string_agg(columna, ', ') INTO faltan FROM (VALUES
    ('debit'), ('credit'), ('currency'), ('transaction_amount'), ('exchange_rate'),
    ('description'), ('client_id'), ('loan_id'), ('loan_product_id')
  ) AS esperado(columna)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'accounting_journal_lines' AND column_name = esperado.columna
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 139: faltan columnas de línea: %', faltan;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'accounting_journal_lines' AND column_name = 'debit' AND is_generated = 'ALWAYS'
  ) THEN
    RAISE EXCEPTION 'FALLO 139: el débito de una línea no se deriva de su dirección e importe';
  END IF;
  SELECT string_agg(nombre, ', ') INTO faltan FROM (VALUES
    ('accounting_line_debit_xor_credit_139'), ('accounting_line_fx_139'),
    ('accounting_line_client_fk_139'), ('accounting_line_loan_fk_139'), ('accounting_line_product_fk_139'),
    ('accounting_entry_type_valid_139'), ('accounting_entry_module_valid_139'),
    ('accounting_manual_entry_shape_139'), ('accounting_manual_line_amounts_139'),
    ('accounting_manual_line_entry_fk_139'), ('accounting_manual_entry_journal_fk_139')
  ) AS esperado(nombre)
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = esperado.nombre);
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 139: faltan restricciones: %', faltan;
  END IF;
  -- El maker-checker vive en la forma del documento.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'accounting_manual_entry_shape_139'
       AND pg_get_constraintdef(oid) LIKE '%posted_by <> created_by%'
  ) THEN
    RAISE EXCEPTION 'FALLO 139: el documento manual no exige quien asienta distinto de quien crea';
  END IF;

  -- Guardas y funciones.
  SELECT count(*) INTO n FROM pg_trigger
   WHERE NOT tgisinternal AND tgname IN (
     'accounting_period_fiscal_year_139', 'accounting_settings_fiscal_year_139',
     'accounting_manual_entry_guard_139', 'accounting_manual_line_guard_139',
     'accounting_entry_ledger_fields_139', 'accounting_entry_ledger_immutable_139',
     'accounting_line_a_ledger_fields_139'
   );
  IF n <> 7 THEN
    RAISE EXCEPTION 'FALLO 139: faltan guardas del diario (% de 7)', n;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'accounting_post_manual_entry_139' AND prosecdef
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'accounting_post_manual_entry_139'
       AND array_to_string(proconfig, ',') LIKE '%search_path=pg_catalog, public, pg_temp%'
  ) THEN
    RAISE EXCEPTION 'FALLO 139: el posteo manual debe ser SECURITY INVOKER con search_path fijo';
  END IF;
  SELECT count(*) INTO n FROM pg_proc
   WHERE proname IN ('accounting_period_soft_close_139', 'accounting_period_soft_reopen_139', 'accounting_settings_fiscal_year_139')
     AND prosecdef AND array_to_string(proconfig, ',') LIKE '%search_path=pg_catalog, public, pg_temp%';
  IF n <> 3 THEN
    RAISE EXCEPTION 'FALLO 139: el cierre blando y el recálculo del ejercicio no son funciones formales';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class WHERE relname = 'accounting_manual_entries' AND relrowsecurity AND relforcerowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class WHERE relname = 'accounting_manual_entry_lines' AND relrowsecurity AND relforcerowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
     WHERE c.relname = 'accounting_manual_entries' AND p.polname = 'branch_scope_restriction_139' AND NOT p.polpermissive
  ) THEN
    RAISE EXCEPTION 'FALLO 139: los asientos manuales no están aislados por empresa y sucursal';
  END IF;
  IF EXISTS (SELECT 1 FROM roles WHERE 'accounting.periods.manage' = ANY(permissions)) THEN
    RAISE EXCEPTION 'FALLO 139: quedan roles con el permiso accounting.periods.manage';
  END IF;
END $$;

-- Datos, empresa por empresa.
DO $$
DECLARE
  empresa record;
  n integer;
BEGIN
  FOR empresa IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    SELECT count(*) INTO n FROM accounting_journal_lines WHERE (debit > 0) = (credit > 0);
    IF n > 0 THEN
      RAISE EXCEPTION 'FALLO 139: empresa % con % líneas sin un único lado positivo', empresa.id, n;
    END IF;
    SELECT count(*) INTO n
      FROM accounting_journal_entries asiento
     WHERE asiento.entry_kind = 'POSTING' AND (
       SELECT coalesce(sum(debit), 0) - coalesce(sum(credit), 0) FROM accounting_journal_lines linea
        WHERE linea.tenant_id = asiento.tenant_id AND linea.entry_id = asiento.id
     ) <> 0;
    IF n > 0 THEN
      RAISE EXCEPTION 'FALLO 139: empresa % con % asientos descuadrados', empresa.id, n;
    END IF;
    SELECT count(*) INTO n
      FROM accounting_manual_entries documento
      JOIN accounting_journal_entries asiento
        ON asiento.tenant_id = documento.tenant_id AND asiento.id = documento.journal_entry_id
     WHERE documento.status = 'POSTED'
       AND (asiento.source_type <> 'accounting_manual_entry' OR asiento.source_id <> documento.id
            OR asiento.posted_by = documento.created_by);
    IF n > 0 THEN
      RAISE EXCEPTION 'FALLO 139: empresa % con % asientos manuales sin su asiento propio o asentados por quien los creó', empresa.id, n;
    END IF;
    SELECT count(*) INTO n
      FROM accounting_journal_entries reverso
      JOIN accounting_journal_entries original
        ON original.tenant_id = reverso.tenant_id AND original.id = reverso.reversal_of_entry_id
     WHERE reverso.correlation_id <> original.correlation_id OR reverso.entry_type <> 'REVERSAL';
    IF n > 0 THEN
      RAISE EXCEPTION 'FALLO 139: empresa % con % reversos sin la correlación o el tipo de su original', empresa.id, n;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);
END $$;
SELECT 'VERIFY 139 OK' AS resultado;
