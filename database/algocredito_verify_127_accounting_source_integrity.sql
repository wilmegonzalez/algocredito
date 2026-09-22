-- verify-mode: read-only
\set ON_ERROR_STOP on

DO $$
DECLARE
  empresa record;
  examinadas integer := 0;
  ocultas integer := 0;
  rotos integer;
  faltan text[];
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
    WHERE version = 127 OR (version > 127 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 127: migración no registrada';
  END IF;

  -- Estructura: un hecho contable vivo por hecho de negocio. La 127 lo
  -- garantiza con dos índices (el hecho y su reclasificación histórica) y la
  -- 128 con uno solo por tramo, que además cubre los dos momentos de un
  -- traspaso: vale cualquiera de las dos formas.
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public'
       AND indexname LIKE 'accounting_event_one_live_per_source_12%'
       AND indexdef ~ 'UNIQUE'
       AND indexdef ~ 'tenant_id, source_type, source_id'
       AND indexdef ~ 'accounting_event_leg_128'
       AND indexdef ~ 'reversal_of_event_id IS NULL'
  ) AND NOT (
    EXISTS (
      SELECT 1 FROM pg_indexes
       WHERE schemaname = 'public'
         AND indexname = 'accounting_event_one_live_per_source_127'
         AND indexdef ~ 'UNIQUE'
         AND indexdef ~ 'tenant_id, source_type, source_id'
         AND indexdef ~ 'reversal_of_event_id IS NULL'
         AND indexdef ~ 'LOAN_PAYMENT_RECLASSIFICATION'
    ) AND EXISTS (
      SELECT 1 FROM pg_indexes
       WHERE schemaname = 'public'
         AND indexname = 'accounting_event_one_reclassification_per_source_127'
         AND indexdef ~ 'UNIQUE'
         AND indexdef ~ 'tenant_id, source_type, source_id'
         AND indexdef ~ 'reversal_of_event_id IS NULL'
    )
  ) THEN
    RAISE EXCEPTION 'FALLO 127: falta el índice de un hecho contable vivo por hecho de negocio';
  END IF;

  -- `pg_temp` nunca por delante: toda función contable fija su search_path y
  -- lo deja en último lugar.
  SELECT array_agg(p.proname ORDER BY p.proname) INTO faltan
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname LIKE 'accounting\_%'
     AND NOT EXISTS (
       SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS ajuste
        WHERE ajuste ~ '^search_path=' AND ajuste ~ 'pg_temp\s*$'
     );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 127: % función(es) contable(s) sin search_path con pg_temp al final: %',
      array_length(faltan, 1), array_to_string(faltan, ', ');
  END IF;

  -- La comprobación del origen nombra sus tablas de negocio.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'accounting_source_exists_124'
      AND p.prosrc LIKE '%public.payments%'
      AND p.prosrc LIKE '%public.loan_disbursements%'
      AND p.prosrc LIKE '%public.cash_vault_movements%'
      AND NOT p.prosecdef
  ) THEN
    RAISE EXCEPTION 'FALLO 127: la comprobación del origen no nombra sus tablas o cambió de seguridad';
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

    /*
     * Los tramos legítimos de un hecho de negocio los enumera la migración
     * vigente: hasta la 127, el hecho y su reclasificación histórica; desde
     * la 128, también el despacho y la recepción de un traspaso.
     */
    IF to_regprocedure('accounting_event_leg_128(text)') IS NOT NULL THEN
      EXECUTE $consulta$
        SELECT count(*) FROM (
          SELECT 1 FROM accounting_events
           WHERE tenant_id = $1 AND reversal_of_event_id IS NULL AND status <> 'CANCELED'
           GROUP BY source_type, source_id, accounting_event_leg_128(operation_type)
          HAVING count(*) > 1
        ) repetidos $consulta$ INTO rotos USING empresa.id;
    ELSE
      SELECT count(*) INTO rotos FROM (
        SELECT 1
          FROM accounting_events
         WHERE tenant_id = empresa.id
           AND reversal_of_event_id IS NULL
         GROUP BY source_type, source_id,
                  (operation_type = 'LOAN_PAYMENT_RECLASSIFICATION')
        HAVING count(*) > 1
      ) repetidos;
    END IF;
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 127: % hecho(s) de negocio con más de un hecho contable vivo (empresa %)', rotos, empresa.id;
    END IF;

    -- Cada hecho contable sigue teniendo su hecho de negocio.
    SELECT count(*) INTO rotos
      FROM accounting_events evento
     WHERE evento.tenant_id = empresa.id
       AND NOT accounting_source_exists_124(evento.tenant_id, evento.source_type, evento.source_id);
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 127: % hecho(s) contable(s) sin hecho de negocio (empresa %)', rotos, empresa.id;
    END IF;

    -- Y un asiento por hecho contable (la 120 ya lo indexa; aquí se comprueba).
    SELECT count(*) INTO rotos FROM (
      SELECT 1 FROM accounting_journal_entries
       WHERE tenant_id = empresa.id AND event_id IS NOT NULL
       GROUP BY event_id HAVING count(*) > 1
    ) repetidos;
    IF rotos <> 0 THEN
      RAISE EXCEPTION 'FALLO 127: % hecho(s) contable(s) con más de un asiento (empresa %)', rotos, empresa.id;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);

  IF examinadas > 0 AND ocultas > 0 THEN
    RAISE EXCEPTION 'FALLO 127: % empresas con usuarios sin sucursal visible bajo su contexto: RLS ocultó los datos', ocultas;
  END IF;
  RAISE NOTICE 'VERIFY 127 OK: % empresas examinadas', examinadas;
END
$$;

SELECT 'VERIFY 127 OK' AS resultado;
