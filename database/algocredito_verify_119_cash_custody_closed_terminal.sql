-- verify-mode: read-only
--
-- Una custodia cerrada es terminal: la guarda existe, la 118 sigue en pie y
-- ninguna custodia viva tiene su remanente ya devuelto a la bóveda.
\set ON_ERROR_STOP on
DO $$
DECLARE
  faltan text;
  rotos bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=119 OR (version>119 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN RAISE EXCEPTION 'FALLO 119: migración no registrada'; END IF;

  -- La guarda nueva y la que conserva (identidad e importes inmutables).
  SELECT string_agg(esperado.nombre, ', ') INTO faltan
  FROM (VALUES
    ('cash_officer_custody_status_guard_119', 'cash_officer_custodies'),
    ('cash_officer_custody_guard_118', 'cash_officer_custodies')
  ) AS esperado(nombre, tabla)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger disparador
    JOIN pg_class tabla ON tabla.oid = disparador.tgrelid
    WHERE disparador.tgname = esperado.nombre
      AND tabla.relname = esperado.tabla
      AND NOT disparador.tgisinternal
      AND disparador.tgenabled <> 'D'
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 119: faltan guardas: %', faltan;
  END IF;

  -- La función que ejecuta la guarda levanta el código documentado.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'cash_officer_custody_status_guard_119'
       AND position('CASH_CUSTODY_ALREADY_CLOSED' IN p.prosrc) > 0
  ) THEN
    RAISE EXCEPTION 'FALLO 119: la guarda no levanta CASH_CUSTODY_ALREADY_CLOSED';
  END IF;

  -- Ninguna custodia que no esté CLOSED tiene una devolución de cierre
  -- (RETURN_FROM_OFFICER con origen OFFICER_RETURN) vigente en la bóveda: esa
  -- combinación es una custodia reabierta después de cerrar, con su
  -- remanente contado dos veces.
  SELECT count(*) INTO rotos
    FROM cash_officer_custodies custodia
   WHERE custodia.status <> 'CLOSED'
     AND EXISTS (
       SELECT 1 FROM cash_vault_movements devolucion
        WHERE devolucion.tenant_id = custodia.tenant_id
          AND devolucion.source_type = 'OFFICER_RETURN'
          AND devolucion.source_id = custodia.id
          AND devolucion.movement_type = 'RETURN_FROM_OFFICER'
          AND devolucion.status = 'POSTED'
     );
  IF rotos <> 0 THEN
    RAISE EXCEPTION 'FALLO 119: % custodia(s) reabiertas con el remanente ya devuelto a la bóveda', rotos;
  END IF;

  RAISE NOTICE 'VERIFY 119 OK';
END $$;
