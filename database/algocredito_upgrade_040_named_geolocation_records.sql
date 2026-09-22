\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE geolocation_records
  ADD COLUMN IF NOT EXISTS location_label varchar(120);

DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_record.id::text,
      true
    );
    UPDATE geolocation_records
    SET location_label = CASE location_type
      WHEN 'PRIMARY_ADDRESS' THEN 'Casa'
      WHEN 'WORK_ADDRESS' THEN 'Trabajo'
      WHEN 'GUARANTEE' THEN 'Garantía'
      WHEN 'VEHICLE' THEN 'Vehículo'
      WHEN 'COLLECTION_VISIT' THEN 'Visita de cobranza'
      WHEN 'DOCUMENT_DELIVERY' THEN 'Entrega de documentos'
      WHEN 'IN_PERSON_VERIFICATION' THEN 'Verificación presencial'
      ELSE 'Ubicación'
    END
    WHERE tenant_id = organization_record.id
      AND location_label IS NULL;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

-- Se retira primero para que la migración pueda reejecutarse: `ADD
-- CONSTRAINT` falla si la restricción ya existe, y al ir todo en una sola
-- transacción ese fallo desharía también el relleno de arriba.
ALTER TABLE geolocation_records
  DROP CONSTRAINT IF EXISTS geolocation_location_label_040;
ALTER TABLE geolocation_records
  ALTER COLUMN location_label SET NOT NULL,
  ALTER COLUMN location_label SET DEFAULT 'Ubicación',
  ADD CONSTRAINT geolocation_location_label_040
    CHECK (
      location_label = btrim(location_label)
      AND length(location_label) BETWEEN 2 AND 120
    );

DROP INDEX IF EXISTS geolocation_current_client_type_key;

CREATE UNIQUE INDEX IF NOT EXISTS geolocation_current_client_label_key
  ON geolocation_records (
    tenant_id,
    client_id,
    location_type,
    lower(location_label)
  )
  WHERE subject_type = 'CLIENT' AND is_current = true;

CREATE INDEX IF NOT EXISTS idx_geolocation_records_client_label
  ON geolocation_records (
    tenant_id,
    client_id,
    lower(location_label),
    captured_at DESC
  );

INSERT INTO schema_migrations (version, name)
VALUES (40, 'named_geolocation_records')
ON CONFLICT (version) DO NOTHING;

COMMIT;
