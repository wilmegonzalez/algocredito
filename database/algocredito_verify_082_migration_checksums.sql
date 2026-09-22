-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Comprueba que el historial de migraciones puede detectar ediciones.
\set ON_ERROR_STOP on

DO $$
DECLARE sin_huella int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 82) THEN
    RAISE EXCEPTION 'Falta migración 082';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schema_migrations'
      AND column_name IN ('checksum', 'checksum_recorded_at')
    GROUP BY table_name HAVING count(*) = 2
  ) THEN
    RAISE EXCEPTION 'schema_migrations no tiene las columnas de huella';
  END IF;
  /*
   * La versión 1 nunca lleva huella: la instala `algocredito_install.sql`, que
   * no pasa por el bucle de `migrate.sh`. Cualquier otra sin sellar significa
   * que el script no ha vuelto a recorrer el directorio desde la 082.
   */
  SELECT count(*) INTO sin_huella
    FROM schema_migrations
   WHERE checksum IS NULL AND version <> 1;
  IF sin_huella > 0 THEN
    RAISE NOTICE
      'Quedan % migraciones sin huella; se sellarán en el próximo migrate.sh',
      sin_huella;
  END IF;
END $$;

SELECT count(*) FILTER (WHERE checksum IS NOT NULL) AS con_huella,
       count(*) AS total,
       count(*) FILTER (WHERE checksum_recorded_at > applied_at + interval '1 minute')
         AS selladas_despues
  FROM schema_migrations;
