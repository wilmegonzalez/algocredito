-- Huella de los datos iniciales de un baseline, reproducible entre
-- generaciones (DEPLOY-02). Se ejecuta sobre un baseline ya restaurado y
-- escribe una sola línea: el SHA-256 en hexadecimal.
--
-- Cada generación desde la historia ejecuta las migraciones en otro momento,
-- así que las marcas de tiempo y los UUID aleatorios de las filas sembradas
-- cambian aunque el contenido sea el mismo. Por eso, en cada tabla con datos:
-- - se omiten las columnas de fecha y hora (timestamp con o sin zona);
-- - se omiten las columnas uuid que no son clave foránea (identificadores
--   generados);
-- - una clave foránea uuid de una sola columna se sustituye por la fila a la
--   que apunta, normalizada igual (así se conserva la relación, no el azar).
-- Lo demás (códigos, importes, textos, fechas sin hora, enteros) entra tal
-- cual. El esquema, la RLS y las funciones los cubre schemaSha256.
\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.baseline_row_columns(relation regclass, skip_fk boolean)
RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(attribute.attname::text ORDER BY attribute.attname), ARRAY[]::text[])
    FROM pg_attribute attribute
   WHERE attribute.attrelid = relation AND attribute.attnum > 0 AND NOT attribute.attisdropped
     AND (attribute.atttypid IN ('timestamp'::regtype, 'timestamptz'::regtype)
       OR (attribute.atttypid = 'uuid'::regtype
           AND (skip_fk OR NOT EXISTS (
             SELECT 1 FROM pg_constraint fk
              WHERE fk.conrelid = relation AND fk.contype = 'f'
                AND fk.conkey = ARRAY[attribute.attnum]))))
$$;
CREATE FUNCTION pg_temp.baseline_data_fingerprint() RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  table_record record;
  fk_record record;
  expression text;
  rows_text text;
  has_rows boolean;
  accumulated text := '';
BEGIN
  FOR table_record IN
    SELECT class.oid::regclass AS relation, class.relname
      FROM pg_class class
     WHERE class.relnamespace = 'public'::regnamespace AND class.relkind IN ('r', 'p')
     ORDER BY class.relname
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s)', table_record.relation) INTO has_rows;
    CONTINUE WHEN NOT has_rows;
    expression := format('(to_jsonb(row_data) - %L::text[])',
      pg_temp.baseline_row_columns(table_record.relation, false));
    FOR fk_record IN
      SELECT attribute.attname, fk.confrelid::regclass AS referenced, referenced_attribute.attname AS referenced_column
        FROM pg_constraint fk
        JOIN pg_attribute attribute ON attribute.attrelid = fk.conrelid AND attribute.attnum = fk.conkey[1]
        JOIN pg_attribute referenced_attribute
          ON referenced_attribute.attrelid = fk.confrelid AND referenced_attribute.attnum = fk.confkey[1]
       WHERE fk.conrelid = table_record.relation AND fk.contype = 'f'
         AND array_length(fk.conkey, 1) = 1 AND attribute.atttypid = 'uuid'::regtype
       ORDER BY attribute.attname
    LOOP
      expression := expression || format(
        ' || jsonb_build_object(%L, (SELECT to_jsonb(referenced_row) - %L::text[] FROM %s referenced_row WHERE referenced_row.%I = row_data.%I))',
        fk_record.attname, pg_temp.baseline_row_columns(fk_record.referenced, true),
        fk_record.referenced, fk_record.referenced_column, fk_record.attname);
    END LOOP;
    EXECUTE format('SELECT string_agg(normalized::text, E''\n'' ORDER BY normalized::text) FROM (SELECT %s AS normalized FROM %s row_data) rows',
      expression, table_record.relation) INTO rows_text;
    accumulated := accumulated || table_record.relname || E':\n' || rows_text || E'\n';
  END LOOP;
  RETURN encode(sha256(convert_to(accumulated, 'UTF8')), 'hex');
END $$;
SELECT pg_temp.baseline_data_fingerprint();
