-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  n integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version = 138 OR (version > 138 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 138: migración no registrada';
  END IF;

  -- Plantilla RD_LENDING_SME 2026.1 completa y coherente.
  SELECT count(*) INTO n FROM accounting_chart_template_accounts
   WHERE profile = 'RD_LENDING_SME' AND edition = '2026.1';
  IF n <> 94 THEN
    RAISE EXCEPTION 'FALLO 138: la plantilla RD_LENDING_SME 2026.1 tiene % cuentas (se esperan 94)', n;
  END IF;
  SELECT count(*) INTO n
    FROM accounting_chart_template_accounts hijo
    JOIN accounting_chart_template_accounts padre
      ON padre.profile = hijo.profile AND padre.edition = hijo.edition AND padre.code = hijo.parent_code
   WHERE hijo.level <> padre.level + 1 OR hijo.account_type <> padre.account_type OR padre.allows_posting;
  IF n > 0 THEN
    RAISE EXCEPTION 'FALLO 138: plantilla incoherente (% cuentas)', n;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM accounting_chart_template_accounts
     WHERE profile = 'RD_LENDING_SME' AND edition = '2026.1' AND code = '1290'
       AND account_type = 'ASSET' AND normal_balance = 'CREDIT'
  ) THEN
    RAISE EXCEPTION 'FALLO 138: falta la contracuenta 1290 de naturaleza acreedora';
  END IF;

  -- Guardas presentes.
  SELECT count(*) INTO n FROM pg_trigger
   WHERE NOT tgisinternal AND tgname IN (
     'accounting_chart_template_immutable_138', 'accounting_chart_template_account_immutable_138',
     'accounting_settings_guard_138', 'accounting_account_tree_guard_138',
     'accounting_account_delete_guard_138', 'accounting_line_currency_guard_138',
     'accounting_role_currency_guard_138', 'accounting_mapping_currency_guard_138'
   );
  IF n <> 8 THEN
    RAISE EXCEPTION 'FALLO 138: faltan guardas del catálogo (% de 8)', n;
  END IF;
  SELECT count(*) INTO n FROM pg_proc
   WHERE proname IN (
     'accounting_account_tree_guard_138', 'accounting_apply_chart_template_138',
     'accounting_initialize_138', 'accounting_settings_guard_138'
   )
     AND array_to_string(proconfig, ',') LIKE '%search_path=pg_catalog, public, pg_temp%'
     AND NOT prosecdef;
  IF n <> 4 THEN
    RAISE EXCEPTION 'FALLO 138: funciones del catálogo sin search_path fijo o con SECURITY DEFINER';
  END IF;

  -- Configuración aislada por empresa.
  IF NOT EXISTS (
    SELECT 1 FROM pg_class WHERE relname = 'accounting_settings'
       AND relrowsecurity AND relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'FALLO 138: accounting_settings sin FORCE ROW LEVEL SECURITY';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class WHERE relname = 'accounting_chart_of_accounts'
       AND relrowsecurity AND relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'FALLO 138: el catálogo perdió FORCE ROW LEVEL SECURITY';
  END IF;

  -- Forma del árbol en las columnas.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'accounting_chart_of_accounts' AND column_name = 'level'
       AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'FALLO 138: level no es obligatorio';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'accounting_account_tree_shape_138'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class WHERE relname = 'accounting_account_one_root_per_class_138'
  ) THEN
    RAISE EXCEPTION 'FALLO 138: falta la forma del árbol (CHECK o raíz única por clase)';
  END IF;
END $$;

-- Datos, empresa por empresa fijando `app.tenant_id`: con FORCE ROW LEVEL
-- SECURITY el migrador no ve filas sin contexto de empresa.
DO $$
DECLARE
  empresa record;
  n integer;
BEGIN
  FOR empresa IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM accounting_chart_of_accounts);

    IF NOT EXISTS (SELECT 1 FROM accounting_settings WHERE initialized_at IS NOT NULL) THEN
      RAISE EXCEPTION 'FALLO 138: empresa % con catálogo y sin configuración contable inicializada', empresa.id;
    END IF;
    SELECT count(*) INTO n FROM accounting_chart_of_accounts WHERE parent_id IS NULL;
    IF n <> 5 THEN
      RAISE EXCEPTION 'FALLO 138: empresa % con % raíces de clase (se esperan 5)', empresa.id, n;
    END IF;
    SELECT count(*) INTO n
      FROM accounting_chart_of_accounts hijo
      JOIN accounting_chart_of_accounts padre ON padre.id = hijo.parent_id
     WHERE padre.allows_posting
        OR hijo.account_type <> padre.account_type
        OR hijo.level <> padre.level + 1;
    IF n > 0 THEN
      RAISE EXCEPTION 'FALLO 138: empresa % con % cuentas mal colgadas (padre posteable, otra clase o nivel)', empresa.id, n;
    END IF;
    SELECT count(*) INTO n
      FROM accounting_chart_of_accounts cuenta
      CROSS JOIN accounting_settings ajuste
     WHERE cuenta.is_system AND NOT EXISTS (
       SELECT 1 FROM accounting_chart_template_accounts plantilla
        WHERE plantilla.profile = ajuste.accounting_profile
          AND plantilla.edition = ajuste.template_edition
          AND plantilla.code = cuenta.code
          AND plantilla.account_type = cuenta.account_type
          AND plantilla.normal_balance = cuenta.normal_balance
          AND plantilla.allows_posting = cuenta.allows_posting
     );
    IF n > 0 THEN
      RAISE EXCEPTION 'FALLO 138: empresa % con % cuentas del sistema distintas de su plantilla', empresa.id, n;
    END IF;
    SELECT count(*) INTO n
      FROM accounting_journal_lines linea
      JOIN accounting_chart_of_accounts cuenta ON cuenta.id = linea.account_id
     WHERE NOT cuenta.allows_posting;
    IF n > 0 THEN
      RAISE EXCEPTION 'FALLO 138: empresa % con % líneas en cuentas agrupadoras', empresa.id, n;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);
END $$;
SELECT 'VERIFY 138 OK' AS resultado;
