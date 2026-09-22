-- PrestaFlow 082: huella del archivo con el que se aplicó cada migración.
--
-- `migrate.sh` decide qué aplicar por el **número** del archivo y no mira su
-- contenido. Eso deja un agujero real: si alguien edita una migración después
-- de aplicarla, la base ya tiene su versión registrada y el script no vuelve
-- a ejecutarla nunca. La corrección queda en el repositorio y no llega a la
-- base, en silencio.
--
-- Pasó el 22 de agosto: la 079 se aplicó, luego se le añadió un evento nuevo
-- al `CHECK` de notificaciones, y la base se quedó con la versión anterior
-- mientras el código ya esperaba la nueva. El worker de notificaciones falló
-- en bucle sin que nada señalara la causa.
--
-- La columna admite nulos a propósito. Las migraciones aplicadas antes de
-- esta no tienen huella y no se puede inventar: nadie sabe con qué texto
-- exacto corrieron. `migrate.sh` las sella la primera vez que las ve, y a
-- partir de ahí cualquier edición se detecta.
\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE schema_migrations
  ADD COLUMN IF NOT EXISTS checksum char(64);

ALTER TABLE schema_migrations
  ADD COLUMN IF NOT EXISTS checksum_recorded_at timestamptz;

-- Solo minúsculas hexadecimales: es la salida de `sha256sum`. Sin esto, un
-- error de formato pasaría desapercibido y la comparación fallaría siempre.
ALTER TABLE schema_migrations
  DROP CONSTRAINT IF EXISTS schema_migrations_checksum_082;
ALTER TABLE schema_migrations
  ADD CONSTRAINT schema_migrations_checksum_082 CHECK (
    checksum IS NULL OR checksum ~ '^[a-f0-9]{64}$'
  );

-- Las dos columnas van juntas: una huella sin fecha no dice si se selló al
-- aplicar la migración o al observarla después, que no valen lo mismo.
ALTER TABLE schema_migrations
  DROP CONSTRAINT IF EXISTS schema_migrations_checksum_shape_082;
ALTER TABLE schema_migrations
  ADD CONSTRAINT schema_migrations_checksum_shape_082 CHECK (
    (checksum IS NULL AND checksum_recorded_at IS NULL)
    OR (checksum IS NOT NULL AND checksum_recorded_at IS NOT NULL)
  );

COMMENT ON COLUMN schema_migrations.checksum IS
  'sha256 del archivo .sql con el que se aplicó esta migración. NULL en las '
  'aplicadas antes de la 082, cuya huella no se puede reconstruir.';
COMMENT ON COLUMN schema_migrations.checksum_recorded_at IS
  'Cuándo se selló la huella. Si es posterior a applied_at, se observó '
  'después de aplicar y no verifica el texto original.';

INSERT INTO schema_migrations (version, name)
VALUES (82, 'migration_checksums')
ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name;

COMMIT;
