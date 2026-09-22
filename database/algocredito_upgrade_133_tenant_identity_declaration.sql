-- AlgoCrédito 133: identidad declarada del titular del tenant.
--
-- El modelo ya tenía `entity_type` (PERSON/COMPANY), `tax_id_type`
-- (RNC/CEDULA) y `tax_id`; lo que faltaba era distinguir un tenant que
-- declaró su identidad legal al registrarse de uno anterior que nunca la
-- completó. `identity_declared_at` marca lo primero, y solo sobre esas filas
-- se imponen la coherencia tipo↔documento, el número normalizado (solo
-- dígitos) y la unicidad. Los tenants sin marca conservan sus datos tal cual:
-- no se inventa ninguna cédula ni RNC.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS identity_declared_at timestamptz;

COMMENT ON COLUMN organizations.identity_declared_at IS
  'Cuándo el titular declaró su identidad legal (PERSON→CEDULA, COMPANY→RNC). NULL en tenants anteriores a 133.';

-- Invariante de dominio, solo para identidades declaradas:
--   PERSON  → CEDULA, número válido, solo dígitos
--   COMPANY → RNC,    número válido, solo dígitos
-- y una razón social/nombre legal no vacía.
ALTER TABLE organizations
  DROP CONSTRAINT IF EXISTS organizations_identity_declared_coherent_133;
ALTER TABLE organizations
  ADD CONSTRAINT organizations_identity_declared_coherent_133 CHECK (
    identity_declared_at IS NULL OR (
      tax_id IS NOT NULL
      AND tax_id ~ '^[0-9]+$'
      AND legal_name IS NOT NULL AND btrim(legal_name) <> ''
      AND (
        (entity_type = 'PERSON' AND tax_id_type = 'CEDULA' AND is_valid_dominican_cedula_064(tax_id))
        OR (entity_type = 'COMPANY' AND tax_id_type = 'RNC' AND is_valid_dominican_rnc_064(tax_id))
      )
    )
  );

-- Una identidad legal declarada pertenece a un solo tenant. Los tenants sin
-- declaración (legacy) quedan fuera: pueden coincidir entre sí y con los
-- nuevos hasta que declaren la suya.
CREATE UNIQUE INDEX IF NOT EXISTS organizations_declared_identity_unique_133
  ON organizations (tax_id_type, tax_id)
  WHERE identity_declared_at IS NOT NULL;

-- Una identidad ya provisionada en AlgoBack no se edita como un campo más
-- del perfil: cambiarla es un cambio de identidad legal y va por un flujo
-- controlado (pendiente), no por UPDATE directo.
CREATE OR REPLACE FUNCTION organizations_identity_lock_133()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.identity_declared_at IS NOT NULL
     AND (NEW.entity_type IS DISTINCT FROM OLD.entity_type
          OR NEW.tax_id_type IS DISTINCT FROM OLD.tax_id_type
          OR NEW.tax_id IS DISTINCT FROM OLD.tax_id
          OR NEW.identity_declared_at IS DISTINCT FROM OLD.identity_declared_at)
     AND EXISTS (
       SELECT 1 FROM algoback_tenant_links link
        WHERE link.tenant_id = OLD.id AND link.algoback_tenant_id IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'TENANT_IDENTITY_LOCKED_133'
      USING ERRCODE = 'P0001',
            DETAIL = 'La identidad legal de un tenant provisionado en AlgoBack no se cambia por edición directa.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS organizations_identity_lock_133 ON organizations;
CREATE TRIGGER organizations_identity_lock_133
  BEFORE UPDATE OF entity_type, tax_id_type, tax_id, identity_declared_at ON organizations
  FOR EACH ROW EXECUTE FUNCTION organizations_identity_lock_133();

INSERT INTO schema_migrations(version, name)
VALUES (133, 'tenant_identity_declaration')
ON CONFLICT (version) DO NOTHING;

COMMIT;
