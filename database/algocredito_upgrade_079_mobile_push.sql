-- PrestaFlow 079: dispositivos de push móvil y su cola de entrega.
--
-- Reejecutable. Importa porque todo va en una sola transacción: si una
-- sentencia aborta, **también se deshacen las de arriba**. Cuando `CREATE
-- TABLE` no admitía la tabla ya existente, el segundo intento moría ahí y se
-- llevaba por delante la relajación de los `CHECK` de notificaciones, que sí
-- había funcionado. La base quedaba con las tablas creadas y las restricciones
-- viejas, y el worker de notificaciones fallaba en bucle contra
-- `notification_event_settings_event_check`.
--
-- `CREATE TABLE IF NOT EXISTS` no comprueba la forma de la tabla: si existe
-- con otras columnas, no la corrige ni avisa. Es la misma convención del
-- resto de las migraciones del proyecto, y el script de verificación es lo
-- que confirma el resultado.
\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE notification_event_settings
  DROP CONSTRAINT IF EXISTS notification_event_settings_event_check;
ALTER TABLE notification_event_settings
  ADD CONSTRAINT notification_event_settings_event_check CHECK (
    event_type IN (
      'INSTALLMENT_DUE_SOON', 'INSTALLMENT_OVERDUE', 'PAYMENT_RECEIVED',
      'LOAN_APPROVED', 'LOAN_REJECTED', 'LOAN_RETURNED',
      'DOCUMENTS_PENDING', 'CONTRACT_AVAILABLE', 'LOAN_DISBURSED',
      'PASSWORD_CHANGED', 'MFA_CHANGED', 'NEW_SESSION',
      'ROLE_PERMISSIONS_CHANGED', 'PAYMENT_REVERSED',
      'COLLECTION_TASK_DUE', 'PAYMENT_PROMISE_DUE', 'OPERATIONAL_ALERT'
    )
  );

ALTER TABLE notification_outbox
  DROP CONSTRAINT IF EXISTS notification_outbox_event_check;
ALTER TABLE notification_outbox
  ADD CONSTRAINT notification_outbox_event_check CHECK (
    event_type IN (
      'INSTALLMENT_DUE_SOON', 'INSTALLMENT_OVERDUE', 'PAYMENT_RECEIVED',
      'LOAN_APPROVED', 'LOAN_REJECTED', 'LOAN_RETURNED',
      'DOCUMENTS_PENDING', 'CONTRACT_AVAILABLE', 'LOAN_DISBURSED',
      'PASSWORD_CHANGED', 'MFA_CHANGED', 'NEW_SESSION',
      'ROLE_PERMISSIONS_CHANGED', 'PAYMENT_REVERSED',
      'COLLECTION_TASK_DUE', 'PAYMENT_PROMISE_DUE', 'OPERATIONAL_ALERT'
    )
  );

-- El token FCM se cifra en la API antes de llegar aquí. Su hash permite
-- rotarlo/idempotencia sin convertirlo en un identificador visible.
CREATE TABLE IF NOT EXISTS mobile_push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  auth_session_id uuid NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  platform varchar(12) NOT NULL,
  token_hash char(64) NOT NULL,
  token_ciphertext text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT mobile_push_devices_platform_079
    CHECK (platform IN ('ANDROID', 'IOS')),
  CONSTRAINT mobile_push_devices_token_hash_079
    CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  UNIQUE (tenant_id, token_hash)
);

CREATE INDEX IF NOT EXISTS mobile_push_devices_session_079
  ON mobile_push_devices (tenant_id, auth_session_id)
  WHERE is_active = true;
CREATE INDEX IF NOT EXISTS mobile_push_devices_user_079
  ON mobile_push_devices (tenant_id, user_id)
  WHERE is_active = true;

CREATE TABLE IF NOT EXISTS notification_push_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES mobile_push_devices(id) ON DELETE CASCADE,
  status varchar(20) NOT NULL DEFAULT 'PENDING',
  attempts smallint NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processing_started_at timestamptz,
  sent_at timestamptz,
  provider_message_id varchar(300),
  last_error varchar(300),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT notification_push_delivery_status_079 CHECK (
    status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'SKIPPED')
  ),
  CONSTRAINT notification_push_delivery_attempts_079 CHECK (
    attempts BETWEEN 0 AND 8
  ),
  UNIQUE (notification_id, device_id)
);

CREATE INDEX IF NOT EXISTS notification_push_pending_079
  ON notification_push_deliveries (tenant_id, available_at, created_at)
  WHERE status IN ('PENDING', 'FAILED', 'PROCESSING');

DROP TRIGGER IF EXISTS mobile_push_devices_updated_at ON mobile_push_devices;
CREATE TRIGGER mobile_push_devices_updated_at
BEFORE UPDATE ON mobile_push_devices
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS notification_push_deliveries_updated_at
  ON notification_push_deliveries;
CREATE TRIGGER notification_push_deliveries_updated_at
BEFORE UPDATE ON notification_push_deliveries
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DO $$
DECLARE protected_table text;
BEGIN
  FOREACH protected_table IN ARRAY ARRAY[
    'mobile_push_devices', 'notification_push_deliveries'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', protected_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', protected_table);
    -- PostgreSQL no admite `CREATE POLICY IF NOT EXISTS`, así que se retira
    -- primero. La política se vuelve a crear idéntica unas líneas más abajo:
    -- entre el DROP y el CREATE no hay ventana sin protección porque los dos
    -- viven dentro de la misma transacción.
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', protected_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      protected_table);
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (79, 'mobile_push_devices_and_delivery_queue')
ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name;

COMMIT;
