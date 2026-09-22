-- PrestaFlow 076: el motivo mínimo baja de cinco a tres caracteres.
--
-- Cada operación que retira, traslada, archiva o revierte algo exige un
-- motivo, y está bien que lo exija: es lo que permite reconstruir después
-- por qué se hizo. Lo que no aporta nada es el umbral de cinco caracteres.
-- «Baja» y «Cese» son motivos legítimos y quedaban rechazados; quien quería
-- saltarse el control escribía «xxxxx» igual de rápido. El umbral no mejora
-- la calidad de la explicación, solo estorba a quien escribe de verdad.
--
-- Tres caracteres siguen impidiendo el motivo vacío o de una letra, que es
-- lo único que el control puede garantizar.
--
-- Relajar una restricción CHECK nunca puede fallar sobre los datos que ya
-- existen: todo lo guardado cumple `>= 5`, y por tanto cumple `>= 3`. No se
-- reescribe ninguna fila.
--
-- Las operaciones de alto riesgo —anonimizar un cliente, revertir una
-- operación financiera, restablecer el segundo factor— mantienen su propio
-- mínimo de diez caracteres, definido en la API. Ahí la explicación larga sí
-- tiene sentido y no depende de esta restricción.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- Se recorren las restricciones por su definición, no por una lista escrita a
-- mano: así entran también las que añadan futuras migraciones con la misma
-- forma, y no se toca ninguna otra restricción.
--
-- El patrón lleva el molde exacto que PostgreSQL guarda —con su conversión a
-- texto— y solo sustituye el número de esa comparación. Una búsqueda por el
-- texto suelto `>= 5` podría cambiar otra condición de la misma restricción.
-- Entra cualquier columna cuyo nombre termine en `reason`, que incluye
-- `change_reason` y `disabled_reason`.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  target record;
  relaxed_definition text;
  relaxed_total int := 0;
BEGIN
  FOR target IN
    SELECT constraint_class.conname AS name,
           target_class.relname AS table_name,
           pg_get_constraintdef(constraint_class.oid) AS definition
      FROM pg_constraint AS constraint_class
      JOIN pg_class AS target_class
        ON target_class.oid = constraint_class.conrelid
      JOIN pg_namespace AS target_schema
        ON target_schema.oid = target_class.relnamespace
     WHERE constraint_class.contype = 'c'
       AND target_schema.nspname = 'public'
       AND pg_get_constraintdef(constraint_class.oid)
             ~ 'length\(btrim\(\([a-z_]*reason\)::text\)\) >= 5'
     ORDER BY target_class.relname, constraint_class.conname
  LOOP
    relaxed_definition := regexp_replace(
      target.definition,
      '(length\(btrim\(\([a-z_]*reason\)::text\)\) >= )5',
      '\13',
      'g'
    );
    EXECUTE format(
      'ALTER TABLE %I DROP CONSTRAINT %I',
      target.table_name, target.name
    );
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I %s',
      target.table_name, target.name, relaxed_definition
    );
    relaxed_total := relaxed_total + 1;
  END LOOP;
  RAISE NOTICE 'Restricciones de motivo relajadas a tres caracteres: %',
    relaxed_total;
END;
$$;

-- ---------------------------------------------------------------------------
-- Verificación: no debe quedar ninguna restricción de motivo exigiendo cinco.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  remaining int;
BEGIN
  SELECT count(*) INTO remaining
    FROM pg_constraint AS constraint_class
    JOIN pg_class AS target_class
      ON target_class.oid = constraint_class.conrelid
    JOIN pg_namespace AS target_schema
      ON target_schema.oid = target_class.relnamespace
   WHERE constraint_class.contype = 'c'
     AND target_schema.nspname = 'public'
     AND pg_get_constraintdef(constraint_class.oid)
           ~ 'length\(btrim\(\([a-z_]*reason\)::text\)\) >= 5';
  IF remaining > 0 THEN
    RAISE EXCEPTION
      'Quedan % restricciones de motivo exigiendo cinco caracteres.', remaining;
  END IF;
END;
$$;

INSERT INTO schema_migrations (version, name)
VALUES (76, 'reason_minimum_length')
ON CONFLICT (version) DO NOTHING;

COMMIT;
