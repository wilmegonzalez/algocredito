-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 79) THEN
    RAISE EXCEPTION 'Falta migración 079';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class WHERE relname = 'mobile_push_devices' AND relrowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class WHERE relname = 'notification_push_deliveries' AND relrowsecurity
  ) THEN
    RAISE EXCEPTION 'RLS push móvil no está habilitada';
  END IF;
  /*
   * Las restricciones relajadas, que es la parte que se puede quedar a medias.
   *
   * Cuando la migración no era reejecutable, un segundo intento moría en el
   * `CREATE TABLE` y arrastraba consigo estas dos `ALTER TABLE`, que iban en
   * la misma transacción. La base quedaba con las tablas creadas, la
   * migración registrada y RLS activa —todo lo que este script comprobaba—,
   * pero con los `CHECK` antiguos: el worker de notificaciones fallaba en
   * bucle al insertar `OPERATIONAL_ALERT` y nada aquí lo delataba.
   */
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'notification_event_settings_event_check'
      AND pg_get_constraintdef(oid) LIKE '%OPERATIONAL_ALERT%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'notification_outbox_event_check'
      AND pg_get_constraintdef(oid) LIKE '%OPERATIONAL_ALERT%'
  ) THEN
    RAISE EXCEPTION
      'Los CHECK de notificaciones no aceptan OPERATIONAL_ALERT: la 079 quedó a medias';
  END IF;
  -- Los índices y las políticas de aislamiento, uno por tabla.
  IF (SELECT count(*) FROM pg_indexes WHERE indexname LIKE '%\_079') <> 3 THEN
    RAISE EXCEPTION 'Faltan índices de la migración 079';
  END IF;
  IF (
    SELECT count(*) FROM pg_policies
    WHERE tablename IN ('mobile_push_devices', 'notification_push_deliveries')
      AND policyname = 'tenant_isolation'
  ) <> 2 THEN
    RAISE EXCEPTION 'Falta la política de aislamiento por empresa en push móvil';
  END IF;
END $$;

SELECT version, name FROM schema_migrations WHERE version = 79;
