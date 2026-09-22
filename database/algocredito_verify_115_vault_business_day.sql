-- verify-mode: read-only
--
-- El ciclo diario de la bóveda: que exista, que esté aislado, que no se
-- reescriba y que la cadena de arrastre sea real.
\set ON_ERROR_STOP on
DO $$
DECLARE
  faltan text;
  rotos bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=115 OR (version>115 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN RAISE EXCEPTION 'FALLO 115: migración no registrada'; END IF;

  SELECT string_agg(esperado.tabla, ', ') INTO faltan
  FROM (VALUES ('cash_vault_days'), ('cash_vault_day_count_lines')) AS esperado(tabla)
  WHERE to_regclass('public.' || esperado.tabla) IS NULL;
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 115: faltan tablas: %', faltan;
  END IF;

  SELECT string_agg(c.relname, ', ') INTO faltan
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public'
     AND c.relname IN ('cash_vault_days','cash_vault_day_count_lines')
     AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 115: sin FORCE RLS: %', faltan;
  END IF;

  SELECT string_agg(esperado.nombre, ', ') INTO faltan
  FROM (VALUES
    ('cash_vault_day_guard_115'), ('cash_vault_day_count_guard_115')
  ) AS esperado(nombre)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname=esperado.nombre AND NOT tgisinternal
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 115: faltan guardas: %', faltan;
  END IF;

  -- Una bóveda con dos días sin cerrar significaría que se pudo abrir uno
  -- nuevo sin cerrar el anterior, y entonces el arrastre no encadena nada.
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE tablename='cash_vault_days' AND indexname='cash_vault_days_one_open_115'
  ) THEN
    RAISE EXCEPTION 'FALLO 115: falta el índice de un único día abierto';
  END IF;

  SELECT count(*) INTO rotos FROM (
    SELECT tenant_id, vault_id FROM cash_vault_days
     WHERE status <> 'CLOSED'
     GROUP BY tenant_id, vault_id HAVING count(*) > 1
  ) duplicados;
  IF rotos <> 0 THEN
    RAISE EXCEPTION 'FALLO 115: % bóveda(s) con más de un día abierto', rotos;
  END IF;

  -- El día que arrastra tiene que apuntar a uno cerrado y anterior.
  SELECT count(*) INTO rotos
    FROM cash_vault_days dia
    JOIN cash_vault_days previo
      ON previo.tenant_id = dia.tenant_id AND previo.id = dia.previous_day_id
   WHERE previo.status <> 'CLOSED'
      OR previo.vault_id <> dia.vault_id
      OR previo.business_date >= dia.business_date;
  IF rotos <> 0 THEN
    RAISE EXCEPTION 'FALLO 115: % día(s) arrastran de un cierre inválido', rotos;
  END IF;

  RAISE NOTICE 'VERIFY 115 OK';
END $$;
