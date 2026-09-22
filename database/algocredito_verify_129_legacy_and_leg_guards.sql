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
    WHERE version = 129 OR (version > 129 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 129: migración no registrada';
  END IF;

  -- C1: la base demuestra el saldo histórico antes de admitir su reconocimiento.
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relname = 'cash_legacy_regularizations'
       AND t.tgname = 'cash_legacy_regularization_insert_guard_129'
       AND NOT t.tgisinternal AND t.tgenabled <> 'D'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'cash_legacy_pending_129'
       AND p.prosrc LIKE '%LEGACY_UNLINKED%' AND p.prosrc LIKE '%DIRECT_OWNER%'
       AND p.prosrc LIKE '%DIRECT_BYPASS%' AND p.prosrc LIKE '%cash_session_id IS NULL%'
  ) THEN
    RAISE EXCEPTION 'FALLO 129: falta la guarda del saldo histórico o su cálculo';
  END IF;

  -- C1: el bloqueador mira las dos direcciones.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'accounting_period_blockers_124'
      AND prosrc LIKE '%FULL JOIN reconocido%'
  ) THEN
    RAISE EXCEPTION 'FALLO 129: el bloqueador del saldo histórico sigue uniendo solo desde el histórico';
  END IF;

  -- H1: los tramos de un traspaso y el cupo que libera un hecho cancelado.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'accounting_event_insert_guard_124'
      AND prosrc LIKE '%ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED%'
      AND prosrc LIKE '%CASH_TRANSFER_DISPATCH%' AND prosrc LIKE '%CASH_TRANSFER_RECEIPT%'
  ) THEN
    RAISE EXCEPTION 'FALLO 129: la guarda de hechos no comprueba los tramos del traspaso';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = 'accounting_event_one_live_per_source_129'
       AND indexdef ~ 'UNIQUE' AND indexdef ~ 'accounting_event_leg_128'
       AND indexdef ~ 'reversal_of_event_id IS NULL' AND indexdef ~ 'CANCELED'
  ) THEN
    RAISE EXCEPTION 'FALLO 129: falta el índice por tramo que libera el cupo de un hecho cancelado';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'accounting_event_one_live_per_source_128') THEN
    RAISE EXCEPTION 'FALLO 129: sigue activo el índice sustituido de la 128';
  END IF;

  -- `pg_temp` nunca por delante (127) tampoco en lo nuevo.
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('cash_legacy_pending_129', 'cash_legacy_regularization_insert_guard_129',
                         'accounting_event_insert_guard_124', 'accounting_period_blockers_124')
       AND NOT EXISTS (
         SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS ajuste
          WHERE ajuste ~ '^search_path=' AND ajuste ~ 'pg_temp\s*$')
  ) THEN
    RAISE EXCEPTION 'FALLO 129: alguna función nueva o rehecha no fija pg_temp al final';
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

    -- Ningún reconocimiento sin histórico que lo explique, ni de más.
    SELECT count(*) INTO rotos
      FROM cash_legacy_regularizations regularizacion
     WHERE regularizacion.tenant_id = empresa.id AND regularizacion.status = 'POSTED'
       AND cash_legacy_pending_129(regularizacion.tenant_id, regularizacion.branch_id,
                                   regularizacion.currency, regularizacion.custody) < 0;
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 129: % reconocimiento(s) de saldo histórico sin respaldo suficiente (empresa %)', rotos, empresa.id;
    END IF;

    -- Los tramos de cada traspaso, contra su propio estado.
    SELECT count(*) INTO rotos
      FROM accounting_events evento
      JOIN cash_transfers traspaso
        ON traspaso.tenant_id = evento.tenant_id AND traspaso.id = evento.source_id
     WHERE evento.tenant_id = empresa.id AND evento.source_type = 'cash_transfer'
       AND evento.reversal_of_event_id IS NULL AND evento.status <> 'CANCELED'
       AND (
         (evento.operation_type = 'CASH_TRANSFER_DISPATCH' AND traspaso.dispatched_at IS NULL)
         OR (evento.operation_type = 'CASH_TRANSFER_RECEIPT' AND (
              traspaso.received_at IS NULL
              OR NOT EXISTS (
                SELECT 1 FROM accounting_events despacho
                 WHERE despacho.tenant_id = evento.tenant_id AND despacho.source_type = 'cash_transfer'
                   AND despacho.source_id = evento.source_id AND despacho.reversal_of_event_id IS NULL
                   AND despacho.operation_type = 'CASH_TRANSFER_DISPATCH' AND despacho.status <> 'CANCELED')))
       );
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 129: % tramo(s) de traspaso sin su hecho de negocio detrás (empresa %)', rotos, empresa.id;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);

  IF examinadas > 0 AND ocultas > 0 THEN
    RAISE EXCEPTION 'FALLO 129: % empresas con usuarios sin sucursal visible bajo su contexto: RLS ocultó los datos', ocultas;
  END IF;
  RAISE NOTICE 'VERIFY 129 OK: % empresas examinadas', examinadas;
END
$$;

SELECT 'VERIFY 129 OK' AS resultado;
