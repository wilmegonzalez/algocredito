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
    WHERE version = 130 OR (version > 130 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 130: migración no registrada';
  END IF;

  -- H-2: la evidencia física del despacho existe y la guarda la exige.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'cash_transfer_dispatch_evidence_130'
       AND p.prosrc LIKE '%cash_vault_movements%'
       AND p.prosrc LIKE '%cash_officer_denomination_movements%'
       AND p.prosrc LIKE '%cash_denomination_movements%'
       AND p.prosrc LIKE '%OUTFLOW%'
  ) THEN
    RAISE EXCEPTION 'FALLO 130: falta el cálculo de la evidencia física del despacho';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'accounting_event_insert_guard_124'
      AND prosrc LIKE '%ACCOUNTING_TRANSFER_EVIDENCE_MISSING%'
      AND prosrc LIKE '%cash_transfer_dispatch_evidence_130%'
      -- lo conseguido en 127/129 sigue en pie
      AND prosrc LIKE '%ACCOUNTING_SOURCE_NOT_FOUND%'
      AND prosrc LIKE '%ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED%'
      AND prosrc LIKE '%ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED%'
  ) THEN
    RAISE EXCEPTION 'FALLO 130: la guarda de hechos no exige la salida física del despacho';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = 'cash_vault_movement_one_per_transfer_leg_130'
       AND indexdef ~ 'UNIQUE' AND indexdef ~ 'direction' AND indexdef ~ 'CASH_TRANSFER'
  ) THEN
    RAISE EXCEPTION 'FALLO 130: falta la unicidad del movimiento físico por traspaso y sentido';
  END IF;

  -- H-1 y M-1: la cobertura habla el mismo idioma que la unicidad por tramo.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'accounting_period_blockers_124'
      AND prosrc LIKE '%evento.status = ''CANCELED'' AND evento.journal_entry_id IS NULL%'
      AND prosrc LIKE '%cash_legacy_regularization%'
      -- y no se relajó nada de lo anterior
      AND prosrc LIKE '%FULL JOIN reconocido%'
      AND prosrc LIKE '%CASH_IN_TRANSIT_MISMATCH%'
  ) THEN
    RAISE EXCEPTION 'FALLO 130: la cobertura del cierre no quedó alineada con la unicidad por tramo';
  END IF;

  -- `pg_temp` nunca por delante (127) tampoco en lo nuevo.
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('cash_transfer_dispatch_evidence_130',
                         'accounting_event_insert_guard_124', 'accounting_period_blockers_124')
       AND NOT EXISTS (
         SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS ajuste
          WHERE ajuste ~ '^search_path=' AND ajuste ~ 'pg_temp\s*$')
  ) THEN
    RAISE EXCEPTION 'FALLO 130: alguna función nueva o rehecha no fija pg_temp al final';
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

    -- H-1: un hecho anulado con asiento es imposible según la máquina de
    -- estados. La cobertura deja de reclamarlo, así que aquí se busca aparte:
    -- si apareciera, no se esconde.
    SELECT count(*) INTO rotos
      FROM accounting_events evento
     WHERE evento.tenant_id = empresa.id AND evento.status = 'CANCELED'
       AND evento.journal_entry_id IS NOT NULL;
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 130: % hecho(s) anulados con asiento (empresa %)', rotos, empresa.id;
    END IF;

    -- H-2: ningún tramo de despacho vivo sin la salida física que lo respalda.
    SELECT count(*) INTO rotos
      FROM accounting_events evento
     WHERE evento.tenant_id = empresa.id AND evento.source_type = 'cash_transfer'
       AND evento.operation_type = 'CASH_TRANSFER_DISPATCH'
       AND evento.reversal_of_event_id IS NULL AND evento.status <> 'CANCELED'
       AND NOT cash_transfer_dispatch_evidence_130(evento.tenant_id, evento.source_id);
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 130: % despacho(s) contabilizados sin salida física de efectivo (empresa %)', rotos, empresa.id;
    END IF;

    -- M-1: ningún reconocimiento de saldo histórico sin su hecho contable.
    SELECT count(*) INTO rotos
      FROM cash_legacy_regularizations regularizacion
     WHERE regularizacion.tenant_id = empresa.id AND regularizacion.status = 'POSTED'
       AND NOT EXISTS (
         SELECT 1 FROM accounting_events evento
          WHERE evento.tenant_id = regularizacion.tenant_id
            AND evento.source_type = 'cash_legacy_regularization'
            AND evento.source_id = regularizacion.id
            AND evento.reversal_of_event_id IS NULL);
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 130: % reconocimiento(s) de saldo histórico sin hecho contable (empresa %)', rotos, empresa.id;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);

  IF examinadas > 0 AND ocultas > 0 THEN
    RAISE EXCEPTION 'FALLO 130: % empresas con usuarios sin sucursal visible bajo su contexto: RLS ocultó los datos', ocultas;
  END IF;
  RAISE NOTICE 'VERIFY 130 OK: % empresas examinadas', examinadas;
END
$$;

SELECT 'VERIFY 130 OK' AS resultado;
