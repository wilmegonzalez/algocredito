-- verify-mode: read-only
--
-- Núcleo contable 120: el hecho contable existe, cada asiento POSTING nace
-- de uno, las guardas están activas y ningún dato contradice las reglas.
\set ON_ERROR_STOP on
DO $$
DECLARE
  faltan text;
  rotos bigint;
  empresa record;
  examinadas integer := 0;
  ocultas integer := 0;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=120 OR (version>120 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN RAISE EXCEPTION 'FALLO 120: migración no registrada'; END IF;

  -- Tablas nuevas con RLS forzada.
  SELECT string_agg(esperado.tabla, ', ') INTO faltan
  FROM (VALUES
    ('accounting_events'), ('accounting_event_components'), ('accounting_account_roles')
  ) AS esperado(tabla)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = esperado.tabla
       AND c.relrowsecurity AND c.relforcerowsecurity
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 120: faltan tablas o su RLS: %', faltan;
  END IF;

  -- Guardas activas. La 121 sustituye la guarda del evento y la de líneas
  -- por su versión ampliada (mismo contrato, más transiciones y orígenes):
  -- se acepta cualquiera de las dos.
  SELECT string_agg(esperado.nombre, ', ') INTO faltan
  FROM (VALUES
    ('accounting_event_guard_12', 'accounting_events'),
    ('accounting_component_guard_120', 'accounting_event_components'),
    ('accounting_entry_reversal_guard_120', 'accounting_journal_entries'),
    ('accounting_entry_has_lines_120', 'accounting_journal_entries'),
    ('accounting_entry_balanced_120', 'accounting_journal_lines'),
    ('accounting_line_guard_12', 'accounting_journal_lines'),
    ('accounting_account_guard_120', 'accounting_chart_of_accounts'),
    ('accounting_mapping_account_guard_120', 'accounting_operation_mappings'),
    ('accounting_role_account_guard_120', 'accounting_account_roles')
  ) AS esperado(nombre, tabla)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger disparador
    JOIN pg_class tabla ON tabla.oid = disparador.tgrelid
    WHERE disparador.tgname LIKE esperado.nombre || '%'
      AND tabla.relname = esperado.tabla
      AND NOT disparador.tgisinternal
      AND disparador.tgenabled <> 'D'
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 120: faltan guardas: %', faltan;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'accounting_entry_balanced_063') THEN
    RAISE EXCEPTION 'FALLO 120: la guarda de dos líneas (063) sigue activa';
  END IF;

  -- Restricciones de forma. Las que la 121 amplía (orígenes y forma del
  -- evento) valen en cualquiera de sus versiones (121, 124, 128, 139, 140).
  SELECT string_agg(split_part(esperado.nombre, '|', 1), ', ') INTO faltan
  FROM (VALUES
    ('accounting_entry_event_required_120'),
    ('accounting_entry_source_valid_120|accounting_entry_source_valid_121|accounting_entry_source_valid_124|accounting_entry_source_valid_128|accounting_entry_source_valid_139|accounting_entry_source_valid_140'),
    ('accounting_entry_reversal_shape_120'),
    ('accounting_event_shape_120|accounting_event_shape_121'),
    ('accounting_event_source_valid_120|accounting_event_source_valid_121|accounting_event_source_valid_124|accounting_event_source_valid_128|accounting_event_source_valid_139|accounting_event_source_valid_140'),
    ('accounting_account_controlled_by_valid_120')
  ) AS esperado(nombre)
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = ANY(string_to_array(esperado.nombre, '|')));
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 120: faltan restricciones: %', faltan;
  END IF;

  -- Datos, empresa por empresa. El universo es `organizations` (sin RLS),
  -- tenga o no usuarios cada una; cada empresa se examina bajo su contexto
  -- porque el migrador no tiene BYPASSRLS: sin contexto todas las tablas
  -- contables devuelven cero filas y la verificación pasaría en vacío
  -- (hallazgo de la auditoría 123). Centinela: una empresa con usuarios
  -- (`memberships`, sin RLS) tiene sucursales; si no se ve ninguna bajo su
  -- contexto, el contexto no surte efecto.
  FOR empresa IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    examinadas := examinadas + 1;
    IF EXISTS (SELECT 1 FROM memberships WHERE tenant_id = empresa.id)
       AND NOT EXISTS (SELECT 1 FROM branches WHERE tenant_id = empresa.id) THEN
      ocultas := ocultas + 1;
    END IF;

    -- Todo asiento POSTING tiene evento, y el evento apunta de vuelta.
    SELECT count(*) INTO rotos
      FROM accounting_journal_entries entry
     WHERE entry.tenant_id = empresa.id AND entry.entry_kind = 'POSTING'
       AND NOT EXISTS (
         SELECT 1 FROM accounting_events evento
          WHERE evento.tenant_id = entry.tenant_id
            AND evento.id = entry.event_id
            AND evento.journal_entry_id = entry.id
       );
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 120: % asiento(s) POSTING sin hecho contable (empresa %)', rotos, empresa.id;
    END IF;

    -- Estado del evento y del asiento coinciden.
    SELECT count(*) INTO rotos
      FROM accounting_events evento
      JOIN accounting_journal_entries entry
        ON entry.tenant_id = evento.tenant_id AND entry.id = evento.journal_entry_id
     WHERE evento.tenant_id = empresa.id AND evento.status <> entry.status;
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 120: % evento(s) cuyo estado no coincide con su asiento (empresa %)', rotos, empresa.id;
    END IF;

    -- Ningún asiento POSTING sin líneas ni desbalanceado.
    SELECT count(*) INTO rotos FROM (
      SELECT entry.id
        FROM accounting_journal_entries entry
        LEFT JOIN accounting_journal_lines line
          ON line.tenant_id = entry.tenant_id AND line.entry_id = entry.id
       WHERE entry.tenant_id = empresa.id AND entry.entry_kind = 'POSTING'
       GROUP BY entry.id, entry.amount
      HAVING count(line.id) < 2
          OR coalesce(sum(line.amount) FILTER (WHERE line.direction = 'DEBIT'), 0)
             <> coalesce(sum(line.amount) FILTER (WHERE line.direction = 'CREDIT'), 0)
          OR coalesce(sum(line.amount) FILTER (WHERE line.direction = 'DEBIT'), 0) <> entry.amount
    ) invalidos;
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 120: % asiento(s) sin líneas o desbalanceados (empresa %)', rotos, empresa.id;
    END IF;

    -- Toda pendiente de la cola tiene su evento UNMAPPED.
    SELECT count(*) INTO rotos
      FROM accounting_unmapped_operations pendiente
     WHERE pendiente.tenant_id = empresa.id AND pendiente.status = 'PENDING'
       AND NOT EXISTS (
         SELECT 1 FROM accounting_events evento
          WHERE evento.tenant_id = pendiente.tenant_id
            AND evento.id = pendiente.event_id AND evento.status = 'UNMAPPED'
       );
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 120: % pendiente(s) sin hecho contable UNMAPPED (empresa %)', rotos, empresa.id;
    END IF;

    -- Toda empresa con plan tiene los roles con cuenta por defecto (la
    -- tarjeta se configura a mano).
    IF EXISTS (SELECT 1 FROM accounting_chart_of_accounts WHERE tenant_id = empresa.id) THEN
      SELECT count(*) INTO rotos
        FROM (VALUES
          ('LOAN_PRINCIPAL_RECEIVABLE'), ('INTEREST_INCOME'), ('LATE_FEE_INCOME'),
          ('OTHER_CHARGE_INCOME'), ('PAYMENT_CASH_CONTROL'), ('PAYMENT_BANK_CONTROL')
        ) AS rol(role_code)
       WHERE NOT EXISTS (
         SELECT 1 FROM accounting_account_roles r
          WHERE r.tenant_id = empresa.id AND r.role_code = rol.role_code AND r.status = 'ACTIVE'
       );
      IF rotos <> 0 THEN
        RAISE EXCEPTION 'FALLO 120: % rol(es) de cuenta sin instalar (empresa %)', rotos, empresa.id;
      END IF;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);

  IF examinadas > 0 AND ocultas > 0 THEN
    RAISE EXCEPTION 'FALLO 120: % empresas con usuarios sin sucursal visible bajo su contexto: RLS ocultó los datos', ocultas;
  END IF;
  RAISE NOTICE 'VERIFY 120 OK: % empresas examinadas', examinadas;
END $$;
