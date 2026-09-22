\set ON_ERROR_STOP on

BEGIN;

CREATE TABLE IF NOT EXISTS tenant_geolocation_settings (
  tenant_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  is_enabled boolean NOT NULL DEFAULT false,
  purpose varchar(1000) NOT NULL DEFAULT
    'Apoyar verificaciones presenciales, cobranza y localización de garantías.',
  retention_days integer NOT NULL DEFAULT 365
    CHECK (retention_days BETWEEN 1 AND 3650),
  warn_accuracy_meters numeric(10,2) NOT NULL DEFAULT 100
    CHECK (warn_accuracy_meters > 0),
  reject_accuracy_meters numeric(10,2) NOT NULL DEFAULT 1000
    CHECK (reject_accuracy_meters >= warn_accuracy_meters),
  require_consent boolean NOT NULL DEFAULT true,
  map_provider varchar(30) NOT NULL DEFAULT 'NONE'
    CHECK (map_provider IN ('NONE', 'OPENSTREETMAP', 'CUSTOM')),
  geocoding_provider varchar(30) NOT NULL DEFAULT 'NONE'
    CHECK (geocoding_provider IN ('NONE', 'NOMINATIM', 'CUSTOM')),
  configured_by uuid,
  configured_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id, configured_by)
    REFERENCES memberships(tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS geolocation_records (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  loan_id uuid,
  collateral_id uuid,
  collection_action_id uuid,
  subject_type varchar(30) NOT NULL CHECK (
    subject_type IN ('CLIENT', 'COLLATERAL', 'COLLECTION_ACTION')
  ),
  location_type varchar(40) NOT NULL CHECK (
    location_type IN (
      'PRIMARY_ADDRESS',
      'WORK_ADDRESS',
      'GUARANTEE',
      'VEHICLE',
      'COLLECTION_VISIT',
      'DOCUMENT_DELIVERY',
      'IN_PERSON_VERIFICATION'
    )
  ),
  latitude numeric(9,6) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(10,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_meters numeric(10,2) NOT NULL CHECK (accuracy_meters > 0),
  captured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  captured_by uuid NOT NULL,
  auth_session_id uuid NOT NULL,
  device_description varchar(500),
  source varchar(40) NOT NULL CHECK (
    source IN (
      'BROWSER_GEOLOCATION',
      'MOBILE_GPS',
      'MANUAL_COORDINATES',
      'IMPORTED'
    )
  ),
  written_address varchar(500),
  province varchar(160),
  municipality varchar(160),
  sector varchar(160),
  consent_obtained boolean NOT NULL DEFAULT false,
  consent_basis varchar(500),
  consent_at timestamptz,
  observations varchar(2000),
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(evidence) = 'array'),
  verification_status varchar(40) NOT NULL DEFAULT 'RECORDED_BY_USER' CHECK (
    verification_status IN (
      'RECORDED_BY_USER',
      'CAPTURED_DURING_VISIT',
      'PENDING_VERIFICATION',
      'VERIFIED_IN_PERSON',
      'INCONSISTENT',
      'REQUIRES_REVIEW'
    )
  ),
  risk_flags text[] NOT NULL DEFAULT '{}'::text[],
  verified_by uuid,
  verified_at timestamptz,
  verification_notes varchar(2000),
  supersedes_id uuid,
  is_current boolean NOT NULL DEFAULT true,
  correction_reason varchar(1000),
  offline_id uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, captured_by, offline_id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, collateral_id)
    REFERENCES collateral_assets(tenant_id, id),
  FOREIGN KEY (tenant_id, collection_action_id)
    REFERENCES collection_actions(tenant_id, id),
  FOREIGN KEY (tenant_id, captured_by)
    REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, auth_session_id)
    REFERENCES auth_sessions(tenant_id, id),
  FOREIGN KEY (tenant_id, verified_by)
    REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, supersedes_id)
    REFERENCES geolocation_records(tenant_id, id),
  CHECK (
    (subject_type = 'CLIENT'
      AND collateral_id IS NULL AND collection_action_id IS NULL)
    OR
    (subject_type = 'COLLATERAL'
      AND collateral_id IS NOT NULL AND collection_action_id IS NULL)
    OR
    (subject_type = 'COLLECTION_ACTION'
      AND collateral_id IS NULL AND collection_action_id IS NOT NULL)
  ),
  CHECK (
    (consent_obtained AND consent_at IS NOT NULL)
    OR
    (NOT consent_obtained AND consent_at IS NULL)
  ),
  CHECK (
    (verified_at IS NULL AND verified_by IS NULL)
    OR
    (verified_at IS NOT NULL AND verified_by IS NOT NULL)
  ),
  CHECK (
    (supersedes_id IS NULL AND correction_reason IS NULL)
    OR
    (supersedes_id IS NOT NULL
      AND length(btrim(correction_reason)) >= 5)
  )
);

CREATE INDEX IF NOT EXISTS idx_geolocation_records_client
  ON geolocation_records (
    tenant_id, client_id, location_type, captured_at DESC
  );

CREATE INDEX IF NOT EXISTS idx_geolocation_records_map
  ON geolocation_records (
    tenant_id, province, municipality, sector, location_type
  )
  WHERE is_current = true;

CREATE INDEX IF NOT EXISTS idx_geolocation_records_current_captured
  ON geolocation_records (tenant_id, captured_at DESC)
  WHERE is_current = true;

CREATE UNIQUE INDEX IF NOT EXISTS geolocation_current_client_type_key
  ON geolocation_records (tenant_id, client_id, location_type)
  WHERE subject_type = 'CLIENT' AND is_current = true;

CREATE UNIQUE INDEX IF NOT EXISTS geolocation_current_collateral_type_key
  ON geolocation_records (tenant_id, collateral_id, location_type)
  WHERE subject_type = 'COLLATERAL' AND is_current = true;

CREATE UNIQUE INDEX IF NOT EXISTS geolocation_current_action_type_key
  ON geolocation_records (tenant_id, collection_action_id, location_type)
  WHERE subject_type = 'COLLECTION_ACTION' AND is_current = true;

DROP TRIGGER IF EXISTS tenant_geolocation_settings_updated_at
  ON tenant_geolocation_settings;
CREATE TRIGGER tenant_geolocation_settings_updated_at
BEFORE UPDATE ON tenant_geolocation_settings
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO tenant_geolocation_settings (tenant_id)
SELECT organization.id
FROM organizations organization
ON CONFLICT (tenant_id) DO NOTHING;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'tenant_geolocation_settings',
    'geolocation_records'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
       WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      table_name
    );
  END LOOP;
END
$$;

-- Conserva permisos personalizados. Solo amplía roles predeterminados existentes.
-- roles tiene RLS forzado, por eso cada empresa se actualiza bajo su contexto.
DO $$
DECLARE
  organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);
    UPDATE roles
    SET permissions = (
      SELECT ARRAY(
        SELECT DISTINCT permission
        FROM unnest(
          permissions || ARRAY['geolocation.view', 'geolocation.capture']
        ) AS permission
        ORDER BY permission
      )
    )
    WHERE tenant_id = organization_id
      AND code IN ('ADMIN', 'COLLECTOR')
      AND is_system = true
      AND NOT permissions @> ARRAY['geolocation.view', 'geolocation.capture'];
  END LOOP;
END
$$;

INSERT INTO schema_migrations (version, name)
VALUES (39, 'secure_optional_geolocation_foundation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
