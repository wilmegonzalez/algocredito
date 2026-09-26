-- verify-mode: read-only
-- Verificación de la migración 122: cierre de período, sucursal por línea y
-- roles técnicos de caja.
--
-- Estructura sin contexto; datos empresa por empresa fijando `app.tenant_id`
-- (patrón de la 121: el migrador no tiene BYPASSRLS y no lo necesita).
\set ON_ERROR_STOP on

DO $$
DECLARE
  faltan text;
  empresa record;
  examinadas integer := 0;
  sin_sucursal integer := 0;
  lineas_examinadas bigint := 0;
  cantidad bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version = 122 OR (version > 122 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 122: la migración no está registrada';
  END IF;

  -- 1. Restricciones y objetos.
  SELECT string_agg(split_part(nombre, '|', 1), ', ') INTO faltan FROM (VALUES
    ('accounting_period_status_valid_122|accounting_period_status_valid_139'),
    ('accounting_period_shape_122|accounting_period_shape_139'),
    ('accounting_period_transition_period_fk_122'), ('accounting_period_transition_reason_122'),
    ('accounting_line_branch_fk_122'), ('accounting_component_branch_fk_122'),
    ('accounting_role_code_valid_122|accounting_role_code_valid_128|accounting_role_code_valid_140')
  ) AS esperado(nombre)
  -- El vocabulario de roles lo amplía la 128 (`_128`) y la 140 (`_140`); el
  -- estado y la forma del período, la 139 (`_139`, cierre blando): vale
  -- cualquiera de sus versiones, igual que en la verificación 121.
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = ANY(string_to_array(esperado.nombre, '|')));
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 122: faltan restricciones: %', faltan;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname IN (
    'accounting_period_status_valid_063', 'accounting_period_closed_fields_063', 'accounting_role_code_valid_121'
  )) THEN
    RAISE EXCEPTION 'FALLO 122: sigue activa una restricción sustituida';
  END IF;
  -- La 124 sustituye la función de transición (`_124`, interna): vale cualquiera.
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname IN ('accounting_period_transition_122', 'accounting_period_transition_124')) THEN
    RAISE EXCEPTION 'FALLO 122: falta la función de transición del período';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'accounting_journal_lines' AND column_name = 'branch_id' AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'FALLO 122: branch_id de las líneas admite nulos';
  END IF;

  -- 2. Guardas activas (la 124 las sustituye por su versión `_124`; la de
  --    período abierto del asiento pasa a `accounting_entry_insert_guard_124`);
  --    la de período 063 retirada.
  SELECT string_agg(nombre, ', ') INTO faltan FROM (VALUES
    ('accounting_period_guard_12', 'accounting_periods'),
    ('accounting_period_transition_guard_12', 'accounting_period_transitions'),
    ('accounting_entry_period_open_122|accounting_entry_insert_guard_124', 'accounting_journal_entries')
  ) AS esperado(nombre, tabla)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger disparador
    JOIN pg_class tabla ON tabla.oid = disparador.tgrelid
    WHERE disparador.tgname ~ ('^(' || esperado.nombre || ')') AND tabla.relname = esperado.tabla
      AND disparador.tgenabled <> 'D'
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 122: faltan guardas: %', faltan;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'accounting_entry_period_open_063') THEN
    RAISE EXCEPTION 'FALLO 122: la guarda de período 063 sigue activa';
  END IF;

  -- 3. RLS forzada.
  SELECT string_agg(relname, ', ') INTO faltan
    FROM pg_class
   WHERE relname IN (
     'accounting_periods', 'accounting_period_transitions', 'accounting_journal_entries',
     'accounting_journal_lines', 'accounting_chart_of_accounts', 'accounting_account_roles', 'branches'
   ) AND NOT (relrowsecurity AND relforcerowsecurity);
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 122: RLS no forzada en: %', faltan;
  END IF;

  -- 4. Datos, empresa por empresa.
  FOR empresa IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    examinadas := examinadas + 1;
    -- Centinela: una empresa con usuarios tiene sucursales; si no se ve
    -- ninguna bajo su contexto, el contexto no surte efecto. Las empresas
    -- sin usuarios se examinan igual.
    IF EXISTS (SELECT 1 FROM memberships WHERE tenant_id = empresa.id)
       AND NOT EXISTS (SELECT 1 FROM branches WHERE tenant_id = empresa.id) THEN
      sin_sucursal := sin_sucursal + 1;
    END IF;
    SELECT count(*) INTO cantidad FROM accounting_journal_lines WHERE tenant_id = empresa.id;
    lineas_examinadas := lineas_examinadas + cantidad;
    -- Toda línea apunta a una sucursal de su empresa.
    IF EXISTS (
      SELECT 1 FROM accounting_journal_lines linea
       WHERE linea.tenant_id = empresa.id
         AND NOT EXISTS (SELECT 1 FROM branches b WHERE b.tenant_id = linea.tenant_id AND b.id = linea.branch_id)
    ) THEN
      RAISE EXCEPTION 'FALLO 122: línea sin sucursal válida (empresa %)', empresa.id;
    END IF;
    -- Un período CLOSED o REOPENED tiene su rastro de transición.
    IF EXISTS (
      SELECT 1 FROM accounting_periods periodo
       WHERE periodo.tenant_id = empresa.id AND periodo.status IN ('CLOSED', 'REOPENED', 'CLOSING')
         AND NOT EXISTS (
           SELECT 1 FROM accounting_period_transitions t
            WHERE t.tenant_id = periodo.tenant_id AND t.period_id = periodo.id AND t.next_status = periodo.status
         )
    ) THEN
      RAISE EXCEPTION 'FALLO 122: período cerrado o reabierto sin rastro de transición (empresa %)', empresa.id;
    END IF;
    -- Ningún asiento en un período CLOSED nació después del cierre.
    IF EXISTS (
      SELECT 1 FROM accounting_journal_entries asiento
        JOIN accounting_periods periodo ON periodo.tenant_id = asiento.tenant_id AND periodo.id = asiento.period_id
       WHERE asiento.tenant_id = empresa.id AND periodo.status = 'CLOSED' AND asiento.created_at > periodo.closed_at
    ) THEN
      RAISE EXCEPTION 'FALLO 122: asiento creado después del cierre de su período (empresa %)', empresa.id;
    END IF;
    -- Empresas con la cuenta de bóveda controlada por Caja tienen su rol
    -- técnico, tengan o no usuarios.
    IF EXISTS (SELECT 1 FROM accounting_chart_of_accounts WHERE tenant_id = empresa.id AND code = '1100' AND controlled_by = 'CASH' AND is_active)
       AND NOT EXISTS (SELECT 1 FROM accounting_account_roles WHERE tenant_id = empresa.id AND role_code = 'VAULT_CASH_CONTROL' AND status = 'ACTIVE') THEN
      RAISE EXCEPTION 'FALLO 122: empresa sin rol técnico de bóveda (empresa %)', empresa.id;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);

  IF examinadas = 0 THEN
    RAISE NOTICE 'VERIFY 122: sin empresas; solo estructura verificada';
  ELSIF sin_sucursal > 0 THEN
    RAISE EXCEPTION 'FALLO 122: % empresas sin filas visibles bajo su contexto: RLS ocultó los datos', sin_sucursal;
  END IF;
  RAISE NOTICE 'VERIFY 122: % empresas examinadas, % líneas revisadas', examinadas, lineas_examinadas;
END $$;

SELECT 'VERIFY 122 OK' AS resultado;
