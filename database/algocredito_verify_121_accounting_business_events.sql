-- verify-mode: read-only
-- Verificación de la migración 121: hechos de negocio con contrapartida
-- contable.
--
-- Comprueba estructura (vocabulario nuevo, guardas activas, origen de los
-- desembolsos) y datos. Las comprobaciones de datos se hacen EMPRESA POR
-- EMPRESA fijando `app.tenant_id` en la transacción: el migrador no tiene
-- BYPASSRLS y las tablas tienen RLS forzada, así que sin contexto de empresa
-- una consulta ve cero filas y "pasa" sin mirar nada. Fijar la variable es
-- una lectura más, no una escritura; no hace falta ningún privilegio y la RLS
-- sigue forzada para todo el mundo.
--
-- Si hay empresas con contabilidad y la verificación no llega a examinar
-- ninguna fila, falla: un PASS vacío no es un PASS.
\set ON_ERROR_STOP on

DO $$
DECLARE
  faltan text;
  empresa record;
  examinadas integer := 0;
  con_contabilidad integer := 0;
  hechos_examinados bigint := 0;
  sin_sucursal integer := 0;
  cantidad bigint;
BEGIN
  -- 1. Migración registrada.
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version = 121 OR (version > 121 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 121: la migración no está registrada';
  END IF;

  -- 2. Vocabulario nuevo.
  SELECT string_agg(split_part(nombre, '|', 1), ', ') INTO faltan FROM (VALUES
    ('accounting_event_status_valid_121'), ('accounting_event_amount_valid_121'),
    ('accounting_event_shape_121'),
    ('accounting_event_operation_valid_121|accounting_event_operation_valid_124|accounting_event_operation_valid_128|accounting_event_operation_valid_139|accounting_event_operation_valid_140'),
    ('accounting_event_source_valid_121|accounting_event_source_valid_124|accounting_event_source_valid_128|accounting_event_source_valid_139|accounting_event_source_valid_140'),
    ('accounting_entry_source_valid_121|accounting_entry_source_valid_124|accounting_entry_source_valid_128|accounting_entry_source_valid_139|accounting_entry_source_valid_140'),
    ('accounting_entry_operation_valid_121|accounting_entry_operation_valid_124|accounting_entry_operation_valid_128|accounting_entry_operation_valid_139|accounting_entry_operation_valid_140'),
    ('accounting_role_code_valid_121|accounting_role_code_valid_122|accounting_role_code_valid_128|accounting_role_code_valid_140'),
    ('accounting_component_valid_121|accounting_component_valid_128|accounting_component_valid_140'),
    ('accounting_unmapped_status_valid_121'),
    ('accounting_unmapped_resolved_fields_121'), ('loan_disbursements_origin_valid_121'),
    ('loan_disbursements_method_valid_121'), ('loan_disbursements_origin_shape_121')
  ) AS esperado(nombre)
  -- El vocabulario de roles lo amplía la 122 (`_122`), el de orígenes y tipos
  -- la 124 (`_124`) y el de componentes la 128 (`_128`); la 139 y la 140
  -- vuelven a ampliarlos (`_139`, `_140`): vale cualquiera de sus versiones.
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = ANY(string_to_array(esperado.nombre, '|')));
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 121: faltan restricciones: %', faltan;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname IN (
    'accounting_event_status_valid_120', 'accounting_event_shape_120',
    'accounting_event_operation_valid_120', 'accounting_component_valid_120',
    'loan_disbursements_method_valid_116'
  )) THEN
    RAISE EXCEPTION 'FALLO 121: sigue activa una restricción sustituida';
  END IF;

  -- 3. Guardas: las de la 121 activas, las sustituidas retiradas.
  -- La guarda de líneas la amplía la 124 (`_124`): vale cualquiera.
  SELECT string_agg(nombre, ', ') INTO faltan FROM (VALUES
    ('accounting_event_guard_121', 'accounting_events'),
    ('accounting_line_guard_12', 'accounting_journal_lines'),
    ('accounting_component_guard_120', 'accounting_event_components'),
    ('accounting_entry_reversal_guard_120', 'accounting_journal_entries'),
    ('accounting_entry_balanced_120', 'accounting_journal_lines'),
    ('accounting_entry_has_lines_120', 'accounting_journal_entries'),
    ('accounting_account_guard_120', 'accounting_chart_of_accounts')
  ) AS esperado(nombre, tabla)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger disparador
    JOIN pg_class tabla ON tabla.oid = disparador.tgrelid
    WHERE disparador.tgname LIKE esperado.nombre || '%'
      AND tabla.relname = esperado.tabla
      AND disparador.tgenabled <> 'D'
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 121: faltan guardas: %', faltan;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname IN ('accounting_event_guard_120', 'accounting_line_guard_120')) THEN
    RAISE EXCEPTION 'FALLO 121: una guarda sustituida sigue activa';
  END IF;

  -- 4. RLS sigue forzada en todo lo que la migración tocó.
  SELECT string_agg(relname, ', ') INTO faltan
    FROM pg_class
   WHERE relname IN (
     'accounting_events', 'accounting_event_components', 'accounting_unmapped_operations',
     'accounting_chart_of_accounts', 'loan_disbursements', 'loan_workouts', 'loans',
     'payments', 'payment_allocations', 'payroll_periods', 'payroll_items',
     'payroll_item_lines', 'branches'
   ) AND NOT (relrowsecurity AND relforcerowsecurity);
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 121: RLS no forzada en: %', faltan;
  END IF;

  -- 5. Datos, empresa por empresa.
  FOR empresa IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    examinadas := examinadas + 1;
    IF EXISTS (SELECT 1 FROM accounting_chart_of_accounts WHERE tenant_id = empresa.id) THEN
      con_contabilidad := con_contabilidad + 1;
    END IF;
    SELECT count(*) INTO cantidad FROM accounting_events WHERE tenant_id = empresa.id;
    hechos_examinados := hechos_examinados + cantidad;
    -- Centinela contra el PASS vacío: una empresa con usuarios (`memberships`
    -- no lleva RLS; `branches` sí, forzada) tiene sucursales: si con contexto
    -- no se ve ninguna, el contexto no está surtiendo efecto. Las empresas
    -- sin usuarios se examinan igual, pero no sirven de centinela (pueden no
    -- tener sucursal: restos de pruebas).
    IF EXISTS (SELECT 1 FROM memberships WHERE tenant_id = empresa.id)
       AND NOT EXISTS (SELECT 1 FROM branches WHERE tenant_id = empresa.id) THEN
      sin_sucursal := sin_sucursal + 1;
    END IF;

    -- Todo workout aplicado tiene su hecho, y en un estado terminal o visible.
    IF EXISTS (
      SELECT 1 FROM loan_workouts workout
       WHERE workout.tenant_id = empresa.id AND workout.status = 'APPLIED'
         AND NOT EXISTS (
           SELECT 1 FROM accounting_events evento
            WHERE evento.tenant_id = workout.tenant_id
              AND evento.source_type = 'loan_workout' AND evento.source_id = workout.id
              AND evento.reversal_of_event_id IS NULL
              AND evento.status IN ('POSTED', 'UNMAPPED', 'NO_GL_EFFECT')
         )
    ) THEN
      RAISE EXCEPTION 'FALLO 121: workout aplicado sin hecho contable (empresa %)', empresa.id;
    END IF;
    -- Todo desembolso interno de workout está marcado como tal y sin caja.
    IF EXISTS (
      SELECT 1 FROM loan_disbursements desembolso
        JOIN loans prestamo ON prestamo.tenant_id = desembolso.tenant_id AND prestamo.id = desembolso.loan_id
       WHERE desembolso.tenant_id = empresa.id
         AND (prestamo.workout_id IS NOT NULL OR desembolso.metadata ? 'workoutId')
         AND desembolso.origin <> 'WORKOUT_RESTRUCTURE_INTERNAL'
    ) THEN
      RAISE EXCEPTION 'FALLO 121: desembolso de workout sin origen interno (empresa %)', empresa.id;
    END IF;
    -- Toda nómina aprobada o cerrada tiene su devengo.
    IF EXISTS (
      SELECT 1 FROM payroll_periods periodo
       WHERE periodo.tenant_id = empresa.id AND periodo.status IN ('APPROVED', 'CLOSED')
         AND NOT EXISTS (
           SELECT 1 FROM accounting_events evento
            WHERE evento.tenant_id = periodo.tenant_id
              AND evento.source_type = 'payroll_period' AND evento.source_id = periodo.id
              AND evento.reversal_of_event_id IS NULL
              AND evento.status IN ('POSTED', 'UNMAPPED', 'NO_GL_EFFECT')
         )
    ) THEN
      RAISE EXCEPTION 'FALLO 121: nómina aprobada sin devengo (empresa %)', empresa.id;
    END IF;
    -- Ningún hecho UNMAPPED sin su pendiente en la cola, ni al revés.
    IF EXISTS (
      SELECT 1 FROM accounting_events evento
       WHERE evento.tenant_id = empresa.id AND evento.status = 'UNMAPPED'
         AND NOT EXISTS (
           SELECT 1 FROM accounting_unmapped_operations pendiente
            WHERE pendiente.tenant_id = evento.tenant_id AND pendiente.event_id = evento.id
              AND pendiente.status = 'PENDING'
         )
    ) THEN
      RAISE EXCEPTION 'FALLO 121: hecho UNMAPPED sin pendiente en la cola (empresa %)', empresa.id;
    END IF;
    -- Un hecho sin efecto en el mayor no tiene asiento ni importe.
    IF EXISTS (
      SELECT 1 FROM accounting_events
       WHERE tenant_id = empresa.id AND status = 'NO_GL_EFFECT'
         AND (journal_entry_id IS NOT NULL OR amount <> 0)
    ) THEN
      RAISE EXCEPTION 'FALLO 121: hecho NO_GL_EFFECT con asiento o importe (empresa %)', empresa.id;
    END IF;
    -- Un cobro anulado no puede seguir esperando en la cola.
    IF EXISTS (
      SELECT 1 FROM accounting_events evento
        JOIN payments pago ON pago.tenant_id = evento.tenant_id AND pago.id = evento.source_id
       WHERE evento.tenant_id = empresa.id AND evento.source_type = 'payment'
         AND evento.reversal_of_event_id IS NULL
         AND pago.status = 'VOIDED' AND evento.status = 'UNMAPPED'
    ) THEN
      RAISE EXCEPTION 'FALLO 121: cobro anulado con hecho UNMAPPED (empresa %)', empresa.id;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);

  -- 6. La verificación miró datos de verdad: con contexto de empresa cada
  -- una muestra sus sucursales; si alguna no muestra ninguna, la RLS ocultó
  -- lo que había que comprobar y el resto de comprobaciones fue vacío.
  IF examinadas = 0 THEN
    RAISE NOTICE 'VERIFY 121: sin empresas; solo estructura verificada';
  ELSIF sin_sucursal > 0 THEN
    RAISE EXCEPTION 'FALLO 121: % empresas sin filas visibles bajo su contexto: RLS ocultó los datos', sin_sucursal;
  END IF;
  RAISE NOTICE 'VERIFY 121: % empresas examinadas, % con contabilidad, % hechos revisados',
    examinadas, con_contabilidad, hechos_examinados;
END $$;

SELECT 'VERIFY 121 OK' AS resultado;
