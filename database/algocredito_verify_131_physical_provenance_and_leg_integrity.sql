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
    WHERE version = 131 OR (version > 131 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 131: migración no registrada';
  END IF;

  -- Clase 1: la procedencia de un movimiento físico es parte de su identidad.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'cash_vault_movement_guard_113'
      AND prosrc LIKE '%NEW.source_type IS DISTINCT FROM OLD.source_type%'
      AND prosrc LIKE '%NEW.source_id IS DISTINCT FROM OLD.source_id%'
      AND prosrc LIKE '%CASH_VAULT_MOVEMENT_BACKS_POSTED_DISPATCH%'
  ) THEN
    RAISE EXCEPTION 'FALLO 131: la guarda del movimiento de bóveda no fija su procedencia';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'cash_movement_guard_113'
      AND prosrc LIKE '%NEW.source_type IS DISTINCT FROM OLD.source_type%'
      AND prosrc LIKE '%NEW.source_id IS DISTINCT FROM OLD.source_id%'
  ) THEN
    RAISE EXCEPTION 'FALLO 131: la guarda del movimiento de caja no fija su procedencia';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'cash_vault_movement_transfer_source_131'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relname = 'cash_vault_movements' AND t.tgname = 'cash_vault_movement_transfer_link_131'
       AND NOT t.tgisinternal AND t.tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION 'FALLO 131: falta la exigencia de traspaso completo y coherente en el movimiento físico';
  END IF;

  -- Clase 5: el vínculo hecho ↔ asiento se comprueba al COMMIT, por los dos lados.
  IF (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
       WHERE t.tgname IN ('zz_accounting_event_entry_pairing_131', 'zz_accounting_entry_event_pairing_131')
         AND NOT t.tgisinternal AND t.tgenabled <> 'D' AND t.tgdeferrable AND t.tginitdeferred) <> 2 THEN
    RAISE EXCEPTION 'FALLO 131: falta la comprobación diferida del vínculo entre hecho contable y asiento';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'accounting_entry_one_event_131'
  ) THEN
    RAISE EXCEPTION 'FALLO 131: un asiento podría pertenecer a dos hechos contables';
  END IF;

  -- Clases 3 y 4: cobertura por tramo y tránsito por traspaso, en el preflight.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'accounting_period_blockers_124'
      AND prosrc LIKE '%MISSING_TRANSFER_LEGS%'
      AND prosrc LIKE '%UNEXPECTED_TRANSFER_LEGS%'
      AND prosrc LIKE '%TRANSFER_TRANSIT_MISMATCH%'
      AND prosrc LIKE '%TRANSFER_EVIDENCE_INVALID%'
      AND prosrc LIKE '%EVENT_ENTRY_INCONSISTENT%'
      -- y nada de lo anterior se retiró
      AND prosrc LIKE '%CASH_IN_TRANSIT_MISMATCH%'
      AND prosrc LIKE '%PENDING_LEGACY_CASH%'
      AND prosrc LIKE '%CASH_RECONCILIATION_MISMATCH%'
      AND prosrc LIKE '%MISSING_ACCOUNTING_EVENTS%'
  ) THEN
    RAISE EXCEPTION 'FALLO 131: el preflight no evalúa los tramos y el tránsito traspaso por traspaso';
  END IF;

  -- Clase 6: ninguna función del dominio de caja física sin `pg_temp` al final.
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_language l ON l.oid = p.prolang
     WHERE n.nspname = 'public' AND l.lanname IN ('plpgsql', 'sql')
       AND (p.proname LIKE 'accounting\_%' OR p.proname LIKE 'cash\_legacy%'
            OR p.proname LIKE 'cash\_transfer%' OR p.proname LIKE 'cash\_vault\_movement%'
            OR p.proname LIKE 'cash\_denomination%' OR p.proname LIKE 'cash\_officer\_denomination%')
       AND NOT EXISTS (
         SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS ajuste
          WHERE ajuste ~ '^search_path=' AND ajuste ~ 'pg_temp\s*$')
  ) THEN
    RAISE EXCEPTION 'FALLO 131: alguna función de contabilidad o de caja física no fija pg_temp al final';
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

    -- Procedencia completa y coherente.
    SELECT count(*) INTO rotos FROM cash_vault_movements movimiento
     WHERE movimiento.tenant_id = empresa.id AND movimiento.source_type = 'CASH_TRANSFER'
       AND (movimiento.source_id IS NULL
            OR NOT EXISTS (SELECT 1 FROM cash_transfers traspaso
                            WHERE traspaso.tenant_id = movimiento.tenant_id AND traspaso.id = movimiento.source_id));
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 131: % movimiento(s) de bóveda sin el traspaso que dicen (empresa %)', rotos, empresa.id;
    END IF;

    -- Evidencia que dejó de sostener su despacho.
    SELECT count(*) INTO rotos
      FROM accounting_events evento
     WHERE evento.tenant_id = empresa.id AND evento.source_type = 'cash_transfer'
       AND evento.operation_type = 'CASH_TRANSFER_DISPATCH' AND evento.reversal_of_event_id IS NULL
       AND evento.status IN ('POSTED', 'READY', 'UNMAPPED')
       AND NOT cash_transfer_dispatch_evidence_130(evento.tenant_id, evento.source_id);
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 131: % despacho(s) contabilizados sin salida física válida (empresa %)', rotos, empresa.id;
    END IF;

    -- Tramos obligatorios y tramos sobrantes.
    SELECT count(*) INTO rotos
      FROM cash_transfers traspaso
      CROSS JOIN LATERAL cash_transfer_required_legs_131(traspaso.tenant_id, traspaso.id) AS exigido
      LEFT JOIN LATERAL cash_transfer_leg_state_131(traspaso.tenant_id, traspaso.id, exigido.leg) AS estado ON true
     WHERE traspaso.tenant_id = empresa.id
       AND (estado.event_id IS NULL OR (exigido.must_be_reversed AND NOT estado.reversed));
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 131: % tramo(s) obligatorios de traspaso sin su hecho contable (empresa %)', rotos, empresa.id;
    END IF;
    SELECT count(*) INTO rotos
      FROM accounting_events evento
      JOIN cash_transfers traspaso ON traspaso.tenant_id = evento.tenant_id AND traspaso.id = evento.source_id
     WHERE evento.tenant_id = empresa.id AND evento.source_type = 'cash_transfer'
       AND evento.reversal_of_event_id IS NULL AND evento.status <> 'CANCELED'
       AND NOT EXISTS (SELECT 1 FROM cash_transfer_required_legs_131(traspaso.tenant_id, traspaso.id) exigido
                        WHERE exigido.leg = accounting_event_leg_128(evento.operation_type));
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 131: % tramo(s) contabilizados que el traspaso no pide (empresa %)', rotos, empresa.id;
    END IF;

    -- Tránsito traspaso por traspaso.
    SELECT count(*) INTO rotos FROM cash_transfers traspaso
     WHERE traspaso.tenant_id = empresa.id
       AND cash_transfer_transit_balance_131(traspaso.tenant_id, traspaso.id)
           <> cash_transfer_expected_transit_131(traspaso.tenant_id, traspaso.id);
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 131: % traspaso(s) cuyo tránsito contable no es el que exigen sus tramos (empresa %)', rotos, empresa.id;
    END IF;

    -- Hecho contable y asiento, por los dos lados.
    SELECT count(*) INTO rotos FROM accounting_events evento
     WHERE evento.tenant_id = empresa.id
       AND ((evento.status = 'POSTED' AND evento.journal_entry_id IS NULL)
            OR (evento.journal_entry_id IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM accounting_journal_entries asiento
                   WHERE asiento.tenant_id = evento.tenant_id AND asiento.id = evento.journal_entry_id
                     AND asiento.event_id = evento.id))
            OR EXISTS (SELECT 1 FROM accounting_journal_entries asiento
                        WHERE asiento.tenant_id = evento.tenant_id AND asiento.event_id = evento.id
                          AND evento.journal_entry_id IS DISTINCT FROM asiento.id
                          AND asiento.status <> 'REVERSED'));
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 131: % hecho(s) contables y asientos que no se reconocen (empresa %)', rotos, empresa.id;
    END IF;

    -- Cobros con una jornada que no existe, o sin jornada apuntando a una.
    SELECT count(*) INTO rotos FROM payments
     WHERE tenant_id = empresa.id
       AND ((cash_link_status IN ('SESSION_LINKED', 'LATE_ADJUSTMENT') AND cash_session_id IS NULL)
            OR (cash_link_status IN ('DIRECT_OWNER', 'DIRECT_BYPASS', 'LEGACY_UNLINKED') AND cash_session_id IS NOT NULL));
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 131: % cobro(s) con un enlace de jornada imposible (empresa %)', rotos, empresa.id;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);

  IF examinadas > 0 AND ocultas > 0 THEN
    RAISE EXCEPTION 'FALLO 131: % empresas con usuarios sin sucursal visible bajo su contexto: RLS ocultó los datos', ocultas;
  END IF;
  RAISE NOTICE 'VERIFY 131 OK: % empresas examinadas', examinadas;
END
$$;

SELECT 'VERIFY 131 OK' AS resultado;
