-- verify-mode: read-only
-- Verificación de la migración 124: guardas de período por pila de llamadas,
-- origen real de cada hecho, traslados de préstamo, reclasificación de cobros
-- históricos, inmutabilidad del asiento y de la configuración.
--
-- Estructura sin contexto; datos empresa por empresa fijando `app.tenant_id`
-- (el migrador no tiene BYPASSRLS y no lo necesita). El universo de empresas
-- es `organizations` —sin RLS—, tenga o no usuarios cada una: todas se
-- examinan. Centinela contra el PASS vacío: una empresa con usuarios
-- (`memberships`, sin RLS) tiene sucursales; si bajo su contexto no se ve
-- ninguna, el contexto no surte efecto y la verificación falla. Una empresa
-- sin usuarios puede no tener sucursales (restos de pruebas), así que no
-- sirve de centinela, pero sus datos se comprueban igual.
\set ON_ERROR_STOP on

DO $$
DECLARE
  faltan text;
  empresa record;
  examinadas integer := 0;
  ocultas integer := 0;
  hechos bigint := 0;
  cantidad bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version = 124 OR (version > 124 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 124: la migración no está registrada';
  END IF;

  -- 1. Restricciones, funciones y guardas.
  SELECT string_agg(split_part(nombre, '|', 1), ', ') INTO faltan FROM (VALUES
    ('accounting_event_source_valid_124|accounting_event_source_valid_128|accounting_event_source_valid_139|accounting_event_source_valid_140'),
    ('accounting_entry_source_valid_124|accounting_entry_source_valid_128|accounting_entry_source_valid_139|accounting_entry_source_valid_140'),
    ('accounting_event_operation_valid_124|accounting_event_operation_valid_128|accounting_event_operation_valid_139|accounting_event_operation_valid_140'),
    ('accounting_entry_operation_valid_124|accounting_entry_operation_valid_128|accounting_entry_operation_valid_139|accounting_entry_operation_valid_140'),
    ('cash_officer_denomination_source_124'), ('cash_difference_custody_fk_124')
  ) AS esperado(nombre)
  -- El vocabulario de orígenes y tipos lo amplían la 128 (`_128`), la 139 y la
  -- 140: vale cualquiera de sus versiones, igual que en las verificaciones 121 y 122.
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = ANY(string_to_array(esperado.nombre, '|')));
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 124: faltan restricciones: %', faltan;
  END IF;
  SELECT string_agg(nombre, ', ') INTO faltan FROM (VALUES
    ('accounting_source_exists_124'), ('accounting_stack_includes_124'), ('accounting_period_for_date_124'),
    ('accounting_period_transition_124'), ('accounting_period_close_124'), ('accounting_period_reopen_124'),
    ('accounting_period_blockers_124'), ('accounting_entry_mark_reversed_124')
  ) AS esperado(nombre)
  WHERE NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = esperado.nombre);
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 124: faltan funciones: %', faltan;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname IN ('accounting_period_transition_122', 'accounting_period_guard_122', 'accounting_entry_period_open_122', 'accounting_line_guard_121')) THEN
    RAISE EXCEPTION 'FALLO 124: sigue instalada una función sustituida';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc WHERE proname IN (
      'accounting_period_for_date_124', 'accounting_period_transition_124', 'accounting_period_close_124',
      'accounting_period_reopen_124', 'accounting_period_blockers_124', 'accounting_entry_mark_reversed_124'
    ) AND NOT prosecdef
  ) THEN
    RAISE EXCEPTION 'FALLO 124: las funciones del flujo formal tienen que ser SECURITY DEFINER';
  END IF;
  SELECT string_agg(nombre, ', ') INTO faltan FROM (VALUES
    ('accounting_period_guard_124', 'accounting_periods'),
    ('accounting_period_transition_guard_124', 'accounting_period_transitions'),
    ('accounting_event_insert_guard_124', 'accounting_events'),
    ('accounting_component_insert_guard_124', 'accounting_event_components'),
    ('accounting_entry_insert_guard_124', 'accounting_journal_entries'),
    ('accounting_entry_update_guard_124', 'accounting_journal_entries'),
    ('accounting_line_guard_124', 'accounting_journal_lines'),
    ('accounting_role_configuration_guard_124', 'accounting_account_roles'),
    ('accounting_mapping_configuration_guard_124', 'accounting_operation_mappings')
  ) AS esperado(nombre, tabla)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger disparador
    JOIN pg_class tabla ON tabla.oid = disparador.tgrelid
    WHERE disparador.tgname = esperado.nombre AND tabla.relname = esperado.tabla
      AND disparador.tgenabled <> 'D'
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 124: faltan guardas: %', faltan;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname IN ('accounting_period_guard_122', 'accounting_period_transition_guard_122', 'accounting_entry_period_open_122', 'accounting_line_guard_121')) THEN
    RAISE EXCEPTION 'FALLO 124: sigue activa una guarda sustituida';
  END IF;

  -- 2. RLS forzada.
  SELECT string_agg(relname, ', ') INTO faltan
    FROM pg_class
   WHERE relname IN (
     'accounting_periods', 'accounting_period_transitions', 'accounting_events', 'accounting_event_components',
     'accounting_journal_entries', 'accounting_journal_lines', 'accounting_chart_of_accounts',
     'accounting_account_roles', 'accounting_operation_mappings', 'accounting_unmapped_operations',
     'loan_branch_transfers', 'cash_reconciliation_differences', 'cash_officer_denomination_movements', 'branches'
   ) AND NOT (relrowsecurity AND relforcerowsecurity);
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 124: RLS no forzada en: %', faltan;
  END IF;

  -- 3. Datos, empresa por empresa (todas las de `organizations`).
  FOR empresa IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    examinadas := examinadas + 1;
    -- Centinela: una empresa con usuarios tiene sucursales; si bajo su
    -- contexto no se ve ninguna, el contexto no surte efecto.
    IF EXISTS (SELECT 1 FROM memberships WHERE tenant_id = empresa.id)
       AND NOT EXISTS (SELECT 1 FROM branches WHERE tenant_id = empresa.id) THEN
      ocultas := ocultas + 1;
    END IF;
    SELECT count(*) INTO cantidad FROM accounting_events WHERE tenant_id = empresa.id;
    hechos := hechos + cantidad;
    -- Todo hecho contable tiene su hecho de negocio (H5).
    IF EXISTS (
      SELECT 1 FROM accounting_events evento
       WHERE evento.tenant_id = empresa.id
         AND NOT accounting_source_exists_124(evento.tenant_id, evento.source_type, evento.source_id)
    ) THEN
      RAISE EXCEPTION 'FALLO 124: hecho contable sin hecho de negocio (empresa %)', empresa.id;
    END IF;
    IF EXISTS (
      SELECT 1 FROM accounting_journal_entries asiento
       WHERE asiento.tenant_id = empresa.id
         AND NOT accounting_source_exists_124(asiento.tenant_id, asiento.source_type, asiento.source_id)
    ) THEN
      RAISE EXCEPTION 'FALLO 124: asiento sin hecho de negocio (empresa %)', empresa.id;
    END IF;
    -- Todo traslado de préstamo tiene su hecho (H2).
    IF EXISTS (
      SELECT 1 FROM loan_branch_transfers traslado
       WHERE traslado.tenant_id = empresa.id
         AND NOT EXISTS (
           SELECT 1 FROM accounting_events evento
            WHERE evento.tenant_id = traslado.tenant_id AND evento.source_type = 'loan_branch_transfer'
              AND evento.source_id = traslado.id AND evento.reversal_of_event_id IS NULL
              AND evento.status IN ('POSTED', 'UNMAPPED', 'NO_GL_EFFECT')
         )
    ) THEN
      RAISE EXCEPTION 'FALLO 124: traslado de préstamo sin hecho contable (empresa %)', empresa.id;
    END IF;
    -- Ningún cobro vigente acredita a la cartera más que su capital sin
    -- reclasificación (H6).
    IF EXISTS (
      SELECT 1 FROM accounting_journal_entries asiento
        JOIN payments pago ON pago.tenant_id = asiento.tenant_id AND pago.id = asiento.source_id
       WHERE asiento.tenant_id = empresa.id AND asiento.entry_kind = 'POSTING' AND asiento.status = 'POSTED'
         AND asiento.source_type = 'payment' AND asiento.reversal_of_entry_id IS NULL
         AND asiento.operation_type <> 'LOAN_PAYMENT_RECLASSIFICATION' AND pago.status = 'CONFIRMED'
         AND (SELECT coalesce(sum(linea.amount), 0) FROM accounting_journal_lines linea
                JOIN accounting_chart_of_accounts cuenta ON cuenta.tenant_id = linea.tenant_id AND cuenta.id = linea.account_id
               WHERE linea.tenant_id = asiento.tenant_id AND linea.entry_id = asiento.id
                 AND linea.direction = 'CREDIT' AND cuenta.controlled_by = 'LOANS')
             > (SELECT coalesce(sum(reparto.principal_amount), 0) FROM payment_allocations reparto
                 WHERE reparto.tenant_id = pago.tenant_id AND reparto.payment_id = pago.id)
         AND NOT EXISTS (
           SELECT 1 FROM accounting_events existente
            WHERE existente.tenant_id = asiento.tenant_id
              AND existente.idempotency_key = 'LOAN_PAYMENT_RECLASSIFICATION:payment:' || asiento.source_id::text
         )
    ) THEN
      RAISE EXCEPTION 'FALLO 124: cobro con interés o mora acreditados a la cartera sin reclasificación (empresa %)', empresa.id;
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
      RAISE EXCEPTION 'FALLO 124: período cerrado o reabierto sin rastro de transición (empresa %)', empresa.id;
    END IF;
    -- La fecha operativa de cada asiento pertenece a su período (M6).
    IF EXISTS (
      SELECT 1 FROM accounting_journal_entries asiento
        JOIN accounting_periods periodo ON periodo.tenant_id = asiento.tenant_id AND periodo.id = asiento.period_id
       WHERE asiento.tenant_id = empresa.id
         AND (asiento.operational_date < periodo.period_start OR asiento.operational_date > periodo.period_end)
    ) THEN
      RAISE EXCEPTION 'FALLO 124: asiento con fecha fuera de su período (empresa %)', empresa.id;
    END IF;
    -- Un reverso apunta a un original REVERSED del mismo importe y su hecho es
    -- el reverso del hecho original (M5).
    IF EXISTS (
      SELECT 1 FROM accounting_journal_entries reverso
        JOIN accounting_journal_entries original ON original.tenant_id = reverso.tenant_id AND original.id = reverso.reversal_of_entry_id
        LEFT JOIN accounting_events evento ON evento.tenant_id = reverso.tenant_id AND evento.id = reverso.event_id
       WHERE reverso.tenant_id = empresa.id
         AND (original.status <> 'REVERSED' OR original.reversed_by_entry_id IS DISTINCT FROM reverso.id
              OR original.amount <> reverso.amount OR evento.reversal_of_event_id IS DISTINCT FROM original.event_id)
    ) THEN
      RAISE EXCEPTION 'FALLO 124: reverso inconsistente con su original (empresa %)', empresa.id;
    END IF;
    -- Roles y mapeos retirados llevan actor y momento (M7).
    IF EXISTS (
      SELECT 1 FROM accounting_account_roles WHERE tenant_id = empresa.id AND status = 'INACTIVE' AND (disabled_by IS NULL OR disabled_at IS NULL)
      UNION ALL
      SELECT 1 FROM accounting_operation_mappings WHERE tenant_id = empresa.id AND status = 'INACTIVE' AND (disabled_by IS NULL OR disabled_at IS NULL)
    ) THEN
      RAISE EXCEPTION 'FALLO 124: configuración retirada sin actor o momento (empresa %)', empresa.id;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);

  IF examinadas = 0 THEN
    RAISE NOTICE 'VERIFY 124: sin empresas; solo estructura verificada';
  ELSIF ocultas > 0 THEN
    RAISE EXCEPTION 'FALLO 124: % empresas con usuarios sin sucursal visible bajo su contexto: RLS ocultó los datos', ocultas;
  END IF;
  RAISE NOTICE 'VERIFY 124: % empresas examinadas, % hechos contables revisados', examinadas, hechos;
END $$;

SELECT 'VERIFY 124 OK' AS resultado;
