-- PrestaFlow 064: configuración dominicana y preparación para producción.
--
-- PrestaFlow opera exclusivamente en República Dominicana en esta fase:
-- español, DOP, formato es-DO, fecha operativa del backend. Este upgrade
-- completa lo que faltaba para configurar una empresa real y salir a
-- producción de forma segura:
--
--   1. Identificación fiscal (RNC o cédula) validada por la DGII/JCE.
--   2. Ubicación dominicana de la empresa (provincia, municipio, sector).
--   3. Logotipo y pies de página para contratos y recibos.
--   4. Módulo de Caja activable o desactivable por empresa: una empresa
--      pequeña opera solo con Pagos manuales, sin bóveda ni cajeros.
--   5. Correo (SMTP) enteramente opcional, sin colas fallidas cuando está
--      apagado.
--
-- Otras monedas quedan deshabilitadas hasta una activación futura explícita.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Validación dominicana en PostgreSQL.
--
-- Las mismas reglas viven en `src/shared/dominican.ts`. Repetirlas aquí
-- impide que un camino que no pase por la aplicación guarde una cédula, un
-- RNC o un teléfono inválido.
-- ---------------------------------------------------------------------------

/**
 * Cédula dominicana: 11 dígitos con dígito verificador Luhn. Rechaza los
 * once dígitos repetidos, que pasan el checksum pero no existen.
 */
CREATE OR REPLACE FUNCTION is_valid_dominican_cedula_064(p_value text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  digits text;
  total integer := 0;
  digit integer;
  product integer;
  position integer;
BEGIN
  IF p_value IS NULL THEN RETURN false; END IF;
  digits := regexp_replace(p_value, '\D', '', 'g');
  IF length(digits) <> 11 THEN RETURN false; END IF;
  IF digits ~ '^(\d)\1{10}$' THEN RETURN false; END IF;

  FOR position IN 1..10 LOOP
    digit := substr(digits, position, 1)::integer;
    product := digit * (CASE WHEN position % 2 = 1 THEN 1 ELSE 2 END);
    total := total + (CASE WHEN product > 9 THEN product - 9 ELSE product END);
  END LOOP;

  RETURN ((10 - (total % 10)) % 10) = substr(digits, 11, 1)::integer;
END;
$$;

/** RNC dominicano: 9 dígitos con los pesos fijos de la DGII. */
CREATE OR REPLACE FUNCTION is_valid_dominican_rnc_064(p_value text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  digits text;
  weights integer[] := ARRAY[7, 9, 8, 6, 5, 4, 3, 2];
  total integer := 0;
  remainder integer;
  check_digit integer;
  position integer;
BEGIN
  IF p_value IS NULL THEN RETURN false; END IF;
  digits := regexp_replace(p_value, '\D', '', 'g');
  IF length(digits) <> 9 THEN RETURN false; END IF;
  IF digits ~ '^(\d)\1{8}$' THEN RETURN false; END IF;

  FOR position IN 1..8 LOOP
    total := total + substr(digits, position, 1)::integer * weights[position];
  END LOOP;

  remainder := total % 11;
  check_digit := CASE
    WHEN remainder = 0 THEN 2
    WHEN remainder = 1 THEN 1
    ELSE 11 - remainder
  END;
  RETURN check_digit = substr(digits, 9, 1)::integer;
END;
$$;

/**
 * Teléfono dominicano: 10 dígitos con código de área 809, 829 o 849, con o
 * sin el prefijo internacional 1.
 */
CREATE OR REPLACE FUNCTION is_valid_dominican_phone_064(p_value text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  digits text;
BEGIN
  IF p_value IS NULL THEN RETURN false; END IF;
  digits := regexp_replace(p_value, '\D', '', 'g');
  IF length(digits) = 11 AND left(digits, 1) = '1' THEN
    digits := substr(digits, 2);
  END IF;
  IF length(digits) <> 10 THEN RETURN false; END IF;
  IF left(digits, 3) NOT IN ('809', '829', '849') THEN RETURN false; END IF;
  RETURN substr(digits, 4, 1) NOT IN ('0', '1');
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Datos de la empresa que aparecen en contratos, recibos y reportes.
-- ---------------------------------------------------------------------------
ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS tax_id_type varchar(10),
  ADD COLUMN IF NOT EXISTS province varchar(120),
  ADD COLUMN IF NOT EXISTS municipality varchar(120),
  ADD COLUMN IF NOT EXISTS sector varchar(160),
  ADD COLUMN IF NOT EXISTS logo_url varchar(500),
  ADD COLUMN IF NOT EXISTS receipt_footer varchar(500),
  ADD COLUMN IF NOT EXISTS contract_footer varchar(1000),
  -- Modalidad operativa: una empresa pequeña opera solo con Pagos manuales.
  ADD COLUMN IF NOT EXISTS cash_module_enabled boolean NOT NULL DEFAULT false,
  -- SMTP enteramente opcional: apagado no intenta conectar ni encola nada.
  ADD COLUMN IF NOT EXISTS email_enabled boolean NOT NULL DEFAULT false,
  -- Marca explícita de que la empresa terminó su configuración inicial.
  ADD COLUMN IF NOT EXISTS setup_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS setup_completed_by uuid;

ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_tax_id_type_valid_064;
ALTER TABLE organizations ADD CONSTRAINT organizations_tax_id_type_valid_064 CHECK (
  tax_id_type IS NULL OR tax_id_type IN ('RNC', 'CEDULA')
);

-- La identificación fiscal se valida contra su tipo declarado. Se admite
-- NULL mientras la empresa no termine su configuración inicial; el checklist
-- de producción es el que exige tenerla.
ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_tax_id_valid_064;
ALTER TABLE organizations ADD CONSTRAINT organizations_tax_id_valid_064 CHECK (
  tax_id IS NULL
  OR btrim(tax_id) = ''
  OR (tax_id_type = 'RNC' AND is_valid_dominican_rnc_064(tax_id))
  OR (tax_id_type = 'CEDULA' AND is_valid_dominican_cedula_064(tax_id))
);

ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_contact_phone_valid_064;
ALTER TABLE organizations ADD CONSTRAINT organizations_contact_phone_valid_064 CHECK (
  contact_phone IS NULL
  OR btrim(contact_phone) = ''
  OR is_valid_dominican_phone_064(contact_phone)
);

-- ---------------------------------------------------------------------------
-- 3. Moneda.
--
-- PrestaFlow opera solo en DOP en esta fase. La restricción NO se aplica como
-- CHECK en el esquema a propósito: el modelo multimoneda ya existe, funciona
-- y está probado, y congelarlo en la base obligaría a una migración para
-- reactivarlo. La moneda única se impone en la capa de validación
-- (`companies.schemas.ts`, `branches.schemas.ts`), que es donde una empresa
-- real puede elegirla, y `DOP` es el valor por defecto del esquema.
--
-- Activar otra moneda en el futuro es ampliar esa lista de validación.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 4. Configuración SMTP por empresa.
--
-- Una fila por tenant, creada solo cuando la empresa habilita el correo. Las
-- credenciales viven aquí cifradas por la aplicación; esta tabla nunca las
-- expone en un SELECT de listado (el repositorio omite `password_secret`).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_email_settings (
  tenant_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE RESTRICT,
  host varchar(255) NOT NULL,
  port integer NOT NULL,
  secure boolean NOT NULL DEFAULT true,
  username varchar(255),
  password_secret text,
  from_name varchar(140) NOT NULL,
  from_email varchar(254) NOT NULL,
  last_test_at timestamptz,
  last_test_ok boolean,
  last_test_error varchar(500),
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT tenant_email_port_valid_064 CHECK (port > 0 AND port <= 65535),
  CONSTRAINT tenant_email_from_valid_064 CHECK (from_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);

-- ---------------------------------------------------------------------------
-- 5. Caja apagada no debe exigir jornada.
--
-- `require_session_for_non_privileged` obliga a abrir una jornada antes de
-- cobrar. Con el módulo de Caja deshabilitado eso bloquearía los pagos
-- manuales, así que este trigger lo apaga automáticamente y lo vuelve a
-- dejar bajo control de la empresa cuando Caja se habilita.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_settings_follow_module_064() RETURNS trigger AS $$
DECLARE
  module_enabled boolean;
BEGIN
  SELECT cash_module_enabled INTO module_enabled
  FROM organizations WHERE id = NEW.tenant_id;

  IF module_enabled IS DISTINCT FROM true THEN
    NEW.require_session_for_non_privileged := false;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_settings_follow_module_064 ON cash_settings;
CREATE TRIGGER cash_settings_follow_module_064
BEFORE INSERT OR UPDATE ON cash_settings
FOR EACH ROW EXECUTE FUNCTION cash_settings_follow_module_064();

-- Al apagar el módulo de Caja, la política de jornada obligatoria cae con él.
CREATE OR REPLACE FUNCTION organizations_cash_module_sync_064() RETURNS trigger AS $$
BEGIN
  IF NEW.cash_module_enabled = false AND OLD.cash_module_enabled = true THEN
    UPDATE cash_settings
    SET require_session_for_non_privileged = false,
        updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS organizations_cash_module_sync_064 ON organizations;
CREATE TRIGGER organizations_cash_module_sync_064
AFTER UPDATE OF cash_module_enabled ON organizations
FOR EACH ROW EXECUTE FUNCTION organizations_cash_module_sync_064();

-- ---------------------------------------------------------------------------
-- 6. Respaldo de los tenants existentes.
--
-- Una empresa que ya opera con jornadas de caja abiertas evidentemente usa
-- el módulo: se le deja habilitado. El resto arranca en modalidad sencilla,
-- que es la que corresponde a una empresa de uno o dos empleados.
-- ---------------------------------------------------------------------------
DO $backfill$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);

    UPDATE organizations
    SET cash_module_enabled = true
    WHERE id = organization_record.id
      AND EXISTS (
        SELECT 1 FROM cash_sessions
        WHERE tenant_id = organization_record.id
      );
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$backfill$;

-- Las empresas que no usan Caja no deben quedar con jornada obligatoria.
DO $sync$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT id FROM organizations WHERE cash_module_enabled = false
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    UPDATE cash_settings
    SET require_session_for_non_privileged = false
    WHERE tenant_id = organization_record.id
      AND require_session_for_non_privileged = true;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$sync$;

-- ---------------------------------------------------------------------------
-- 7. RLS de la tabla nueva.
-- ---------------------------------------------------------------------------
ALTER TABLE tenant_email_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_email_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenant_email_settings;
CREATE POLICY tenant_isolation ON tenant_email_settings
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO schema_migrations (version, name)
VALUES (64, 'dominican_production_readiness')
ON CONFLICT (version) DO NOTHING;

COMMIT;
