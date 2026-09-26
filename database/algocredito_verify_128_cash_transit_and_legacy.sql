-- verify-mode: read-only
\set ON_ERROR_STOP on

DO $$
DECLARE
  empresa record;
  examinadas integer := 0;
  ocultas integer := 0;
  rotos integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
    WHERE version = 128 OR (version > 128 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 128: migración no registrada';
  END IF;

  -- Estructura: el expediente del saldo histórico, inmutable y aislado.
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = 'cash_legacy_regularizations'
                   AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION 'FALLO 128: cash_legacy_regularizations sin RLS forzada';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
     WHERE c.relname = 'cash_legacy_regularizations' AND p.polname = 'tenant_isolation'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
     WHERE c.relname = 'cash_legacy_regularizations'
       AND p.polname = 'branch_scope_restriction_128' AND NOT p.polpermissive
  ) THEN
    RAISE EXCEPTION 'FALLO 128: el expediente del saldo histórico no está aislado por empresa y sucursal';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relname = 'cash_legacy_regularizations'
       AND t.tgname = 'cash_legacy_regularization_guard_128'
       AND NOT t.tgisinternal AND t.tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION 'FALLO 128: falta la guarda de inmutabilidad del expediente';
  END IF;

  -- Vocabulario nuevo. La 139 y la 140 lo amplían (`_139`, `_140`): vale
  -- cualquier versión que conserve lo que esta añadió.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname IN ('accounting_role_code_valid_128', 'accounting_role_code_valid_140')
                   AND pg_get_constraintdef(oid) LIKE '%CASH_IN_TRANSIT_CONTROL%'
                   AND pg_get_constraintdef(oid) LIKE '%LEGACY_CASH_OPENING%')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname IN ('accounting_event_operation_valid_128', 'accounting_event_operation_valid_139', 'accounting_event_operation_valid_140')
                      AND pg_get_constraintdef(oid) LIKE '%CASH_TRANSFER_DISPATCH%'
                      AND pg_get_constraintdef(oid) LIKE '%CASH_TRANSFER_RECEIPT%')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname IN ('accounting_component_valid_128', 'accounting_component_valid_140')
                      AND pg_get_constraintdef(oid) LIKE '%TRANSIT_CASH_IN%')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname IN ('accounting_event_source_valid_128', 'accounting_event_source_valid_139', 'accounting_event_source_valid_140')
                      AND pg_get_constraintdef(oid) LIKE '%cash_legacy_regularization%') THEN
    RAISE EXCEPTION 'FALLO 128: falta vocabulario del tránsito o del saldo histórico';
  END IF;

  -- Unicidad por tramo: sustituye a los dos índices de la 127.
  -- El índice por tramo lo sustituye la 129 (mismo alcance, además sin los
  -- hechos cancelados): vale cualquiera de sus versiones.
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND indexname LIKE 'accounting_event_one_live_per_source_12%'
       AND indexdef ~ 'UNIQUE' AND indexdef ~ 'accounting_event_leg_128' AND indexdef ~ 'reversal_of_event_id IS NULL'
  ) THEN
    RAISE EXCEPTION 'FALLO 128: falta el índice de un hecho contable vivo por tramo';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE indexname IN (
    'accounting_event_one_live_per_source_127', 'accounting_event_one_reclassification_per_source_127'
  )) THEN
    RAISE EXCEPTION 'FALLO 128: siguen activos los índices sustituidos de la 127';
  END IF;

  -- `pg_temp` nunca por delante (127) también en lo nuevo.
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('accounting_event_leg_128', 'cash_legacy_regularization_guard_128',
                         'accounting_source_exists_124', 'accounting_line_guard_124',
                         'accounting_period_blockers_124')
       AND NOT EXISTS (
         SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS ajuste
          WHERE ajuste ~ '^search_path=' AND ajuste ~ 'pg_temp\s*$')
  ) THEN
    RAISE EXCEPTION 'FALLO 128: alguna función nueva o rehecha no fija pg_temp al final';
  END IF;

  -- Datos, empresa por empresa (la RLS forzada esconde las filas al migrador).
  FOR empresa IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    examinadas := examinadas + 1;
    IF EXISTS (SELECT 1 FROM memberships WHERE tenant_id = empresa.id)
       AND NOT EXISTS (SELECT 1 FROM branches WHERE tenant_id = empresa.id) THEN
      ocultas := ocultas + 1;
      CONTINUE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting_chart_of_accounts WHERE tenant_id = empresa.id) THEN
      CONTINUE;
    END IF;

    -- Toda empresa con plan tiene la cuenta del tránsito y la del histórico.
    SELECT count(*) INTO rotos
      FROM (VALUES ('CASH_IN_TRANSIT_CONTROL'), ('LEGACY_CASH_OPENING')) AS rol(role_code)
     WHERE NOT EXISTS (
       SELECT 1 FROM accounting_account_roles r
        WHERE r.tenant_id = empresa.id AND r.role_code = rol.role_code AND r.status = 'ACTIVE');
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 128: % rol(es) técnicos de la 128 sin instalar (empresa %)', rotos, empresa.id;
    END IF;

    -- El tránsito del mayor dice lo que dicen los traspasos en curso.
    SELECT count(*) INTO rotos FROM (
      WITH cuenta AS (
        SELECT rol.currency, rol.account_id FROM accounting_account_roles rol
         WHERE rol.tenant_id = empresa.id AND rol.role_code = 'CASH_IN_TRANSIT_CONTROL' AND rol.status = 'ACTIVE'
      ),
      mayor AS (
        SELECT asiento.currency,
               sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END) AS importe
          FROM accounting_journal_lines linea
          JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
          JOIN cuenta ON cuenta.account_id = linea.account_id AND cuenta.currency = asiento.currency
         WHERE linea.tenant_id = empresa.id AND asiento.entry_kind = 'POSTING'
         GROUP BY asiento.currency
      ),
      en_curso AS (
        SELECT currency, sum(amount) AS importe FROM cash_transfers
         WHERE tenant_id = empresa.id AND dispatched_at IS NOT NULL AND received_at IS NULL
           AND reversed_at IS NULL AND status IN ('DISPATCHED', 'REJECTED')
         GROUP BY currency
      )
      SELECT 1 FROM mayor FULL JOIN en_curso ON en_curso.currency = mayor.currency
       WHERE coalesce(mayor.importe, 0) <> coalesce(en_curso.importe, 0)
    ) descuadres;
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 128: el efectivo en tránsito del mayor no coincide con los traspasos en curso (empresa %)', empresa.id;
    END IF;

    -- Cada reconocimiento de saldo histórico tiene su hecho contable asentado.
    SELECT count(*) INTO rotos
      FROM cash_legacy_regularizations regularizacion
     WHERE regularizacion.tenant_id = empresa.id AND regularizacion.status = 'POSTED'
       AND NOT EXISTS (
         SELECT 1 FROM accounting_events evento
          WHERE evento.tenant_id = regularizacion.tenant_id
            AND evento.source_type = 'cash_legacy_regularization'
            AND evento.source_id = regularizacion.id
            AND evento.status IN ('POSTED', 'UNMAPPED'));
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 128: % reconocimiento(s) de saldo histórico sin hecho contable (empresa %)', rotos, empresa.id;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);

  IF examinadas > 0 AND ocultas > 0 THEN
    RAISE EXCEPTION 'FALLO 128: % empresas con usuarios sin sucursal visible bajo su contexto: RLS ocultó los datos', ocultas;
  END IF;
  RAISE NOTICE 'VERIFY 128 OK: % empresas examinadas', examinadas;
END
$$;

SELECT 'VERIFY 128 OK' AS resultado;
