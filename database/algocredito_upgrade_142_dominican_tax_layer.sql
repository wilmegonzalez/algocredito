-- AlgoCrédito 142: capa fiscal dominicana sobre el mayor.
--
-- Contabilidad financiera y fiscalidad son capas separadas. Ninguna cuenta del
-- plan es un formato de la DGII ni una línea del IR-2: el vínculo es siempre un
-- mapeo configurable. Los formatos 606/607/608/609 nacen de documentos
-- fiscales (NCF/e-CF) ligados a su hecho de negocio y a su asiento; el IR-2 nace
-- del mayor más ajustes fiscales que viven fuera del mayor. Nada se presenta a
-- la DGII desde aquí: se exporta, se valida y queda la huella.
--
-- Solo agrega objetos; la historia 001-141 es inmutable.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Tipos de comprobante (catálogo global, publicado por migraciones).
-- ---------------------------------------------------------------------------
-- issuer: quién emite el comprobante. SELLER: lo emite quien vende (factura,
-- notas, regímenes especiales, gubernamental, exportación). BUYER: lo emite
-- quien compra o paga (compras a informales, gastos menores, pagos al
-- exterior). Un comprobante SELLER emitido por la empresa va al 607 y uno
-- recibido al 606; uno BUYER emitido por la empresa va al 606 o al 609.
CREATE TABLE IF NOT EXISTS fiscal_document_types (
  code varchar(3) PRIMARY KEY,
  series char(1) NOT NULL,
  name varchar(120) NOT NULL,
  issuer varchar(6) NOT NULL,
  document_kind varchar(16) NOT NULL,
  requires_counterparty_id boolean NOT NULL,
  equivalent_code varchar(3),
  CONSTRAINT fiscal_document_type_shape_142 CHECK (
    code ~ '^[BE][0-9]{2}$' AND left(code, 1) = series AND series IN ('B', 'E')
    AND issuer IN ('SELLER', 'BUYER')
    AND document_kind IN ('INVOICE', 'CONSUMER', 'DEBIT_NOTE', 'CREDIT_NOTE', 'PURCHASE',
                          'MINOR_EXPENSE', 'SPECIAL', 'GOVERNMENT', 'EXPORT', 'FOREIGN_PAYMENT')
    AND ((issuer = 'BUYER') = (document_kind IN ('PURCHASE', 'MINOR_EXPENSE', 'FOREIGN_PAYMENT'))))
);

INSERT INTO fiscal_document_types (code, series, name, issuer, document_kind, requires_counterparty_id, equivalent_code) VALUES
  ('B01', 'B', 'Factura de Crédito Fiscal', 'SELLER', 'INVOICE', true, 'E31'),
  ('B02', 'B', 'Factura de Consumo', 'SELLER', 'CONSUMER', false, 'E32'),
  ('B03', 'B', 'Nota de Débito', 'SELLER', 'DEBIT_NOTE', false, 'E33'),
  ('B04', 'B', 'Nota de Crédito', 'SELLER', 'CREDIT_NOTE', false, 'E34'),
  ('B11', 'B', 'Comprobante de Compras', 'BUYER', 'PURCHASE', true, 'E41'),
  ('B13', 'B', 'Comprobante para Gastos Menores', 'BUYER', 'MINOR_EXPENSE', false, 'E43'),
  ('B14', 'B', 'Comprobante para Regímenes Especiales', 'SELLER', 'SPECIAL', true, 'E44'),
  ('B15', 'B', 'Comprobante Gubernamental', 'SELLER', 'GOVERNMENT', true, 'E45'),
  ('B16', 'B', 'Comprobante para Exportaciones', 'SELLER', 'EXPORT', false, 'E46'),
  ('B17', 'B', 'Comprobante para Pagos al Exterior', 'BUYER', 'FOREIGN_PAYMENT', false, 'E47'),
  ('E31', 'E', 'Factura de Crédito Fiscal Electrónica', 'SELLER', 'INVOICE', true, 'B01'),
  ('E32', 'E', 'Factura de Consumo Electrónica', 'SELLER', 'CONSUMER', false, 'B02'),
  ('E33', 'E', 'Nota de Débito Electrónica', 'SELLER', 'DEBIT_NOTE', false, 'B03'),
  ('E34', 'E', 'Nota de Crédito Electrónica', 'SELLER', 'CREDIT_NOTE', false, 'B04'),
  ('E41', 'E', 'Comprobante Electrónico de Compras', 'BUYER', 'PURCHASE', true, 'B11'),
  ('E43', 'E', 'Comprobante Electrónico para Gastos Menores', 'BUYER', 'MINOR_EXPENSE', false, 'B13'),
  ('E44', 'E', 'Comprobante Electrónico para Regímenes Especiales', 'SELLER', 'SPECIAL', true, 'B14'),
  ('E45', 'E', 'Comprobante Electrónico Gubernamental', 'SELLER', 'GOVERNMENT', true, 'B15'),
  ('E46', 'E', 'Comprobante Electrónico para Exportaciones', 'SELLER', 'EXPORT', false, 'B16'),
  ('E47', 'E', 'Comprobante Electrónico para Pagos al Exterior', 'BUYER', 'FOREIGN_PAYMENT', false, 'B17')
ON CONFLICT (code) DO NOTHING;

CREATE OR REPLACE FUNCTION fiscal_document_type_immutable_142() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'FISCAL_DOCUMENT_TYPE_IMMUTABLE' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_document_type_immutable_142 BEFORE UPDATE OR DELETE ON fiscal_document_types
  FOR EACH ROW EXECUTE FUNCTION fiscal_document_type_immutable_142();

-- Formato al que pertenece un comprobante. NULL: ninguno (no debería ocurrir).
CREATE OR REPLACE FUNCTION fiscal_document_report_142(p_direction text, p_issuer text, p_kind text)
RETURNS text AS $$
  SELECT CASE
    WHEN p_direction = 'RECEIVED' THEN '606'
    WHEN p_issuer = 'SELLER' THEN '607'
    WHEN p_kind = 'FOREIGN_PAYMENT' THEN '609'
    ELSE '606'
  END;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 2. Configuración versionada: perfil tributario, códigos y reglas.
-- ---------------------------------------------------------------------------
-- Una versión publicada no cambia: solo pasa de ACTIVE a SUPERSEDED cuando la
-- sustituye la siguiente. Nunca se borra.
CREATE OR REPLACE FUNCTION fiscal_versioned_guard_142() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FISCAL_CONFIGURATION_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status <> 'ACTIVE' OR NEW.status <> 'SUPERSEDED'
     OR NEW.superseded_at IS NULL OR NEW.superseded_by IS NULL
     OR (to_jsonb(NEW) - ARRAY['status', 'superseded_at', 'superseded_by'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'superseded_at', 'superseded_by']) THEN
    RAISE EXCEPTION 'FISCAL_CONFIGURATION_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

CREATE TABLE IF NOT EXISTS fiscal_tax_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  version integer NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'ACTIVE',
  effective_from date NOT NULL,
  taxpayer_kind varchar(10) NOT NULL,
  taxpayer_id_type varchar(10) NOT NULL,
  taxpayer_id varchar(11) NOT NULL,
  legal_name varchar(180) NOT NULL,
  economic_activity_code varchar(10),
  economic_activity varchar(200) NOT NULL,
  sector varchar(24) NOT NULL,
  tax_regime varchar(12) NOT NULL,
  income_tax_form varchar(4) NOT NULL,
  ir2_statement_profile varchar(6),
  fiscal_issuer_mode varchar(6) NOT NULL,
  itbis_registered boolean NOT NULL,
  consumer_id_threshold numeric(18,2) NOT NULL,
  fiscal_year_end_month smallint NOT NULL,
  change_reason varchar(500) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  superseded_at timestamptz,
  superseded_by uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, version),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, superseded_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_tax_profile_values_142 CHECK (
    version > 0 AND status IN ('ACTIVE', 'SUPERSEDED')
    AND taxpayer_kind IN ('PERSON', 'COMPANY')
    AND sector IN ('FINANCIAL_NON_BANK', 'FINANCIAL_SUPERVISED', 'COMMERCE', 'SERVICES', 'OTHER')
    AND tax_regime IN ('ORDINARY', 'RST', 'SPECIAL')
    AND fiscal_issuer_mode IN ('NONE', 'NCF', 'ECF', 'MIXED')
    AND consumer_id_threshold >= 0
    AND fiscal_year_end_month IN (3, 6, 9, 12)
    AND length(btrim(economic_activity)) > 0 AND length(btrim(change_reason)) >= 3
    AND (economic_activity_code IS NULL OR economic_activity_code ~ '^[0-9]{4,10}$')),
  -- Persona física declara IR-1; jurídica IR-2. El perfil de estados del IR-2
  -- (A1/B1 o A2/B2) no se decide solo: queda NULL hasta que la empresa lo elige.
  CONSTRAINT fiscal_tax_profile_form_142 CHECK (
    (taxpayer_kind = 'PERSON' AND taxpayer_id_type = 'CEDULA' AND income_tax_form = 'IR1'
       AND ir2_statement_profile IS NULL)
    OR (taxpayer_kind = 'COMPANY' AND taxpayer_id_type = 'RNC' AND income_tax_form = 'IR2'
       AND (ir2_statement_profile IS NULL OR ir2_statement_profile IN ('A1_B1', 'A2_B2')))),
  CONSTRAINT fiscal_tax_profile_status_142 CHECK (
    (status = 'ACTIVE' AND superseded_at IS NULL AND superseded_by IS NULL)
    OR (status = 'SUPERSEDED' AND superseded_at IS NOT NULL AND superseded_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_tax_profile_one_active_142 ON fiscal_tax_profiles(tenant_id) WHERE status = 'ACTIVE';

-- La identidad fiscal es la declarada de la empresa (133): no se escribe dos veces.
CREATE OR REPLACE FUNCTION fiscal_tax_profile_insert_guard_142() RETURNS trigger AS $$
DECLARE empresa record; siguiente integer;
BEGIN
  SELECT entity_type, tax_id_type, tax_id, legal_name, identity_declared_at INTO empresa
    FROM organizations WHERE id = NEW.tenant_id;
  IF empresa.identity_declared_at IS NULL THEN
    RAISE EXCEPTION 'FISCAL_IDENTITY_NOT_DECLARED' USING ERRCODE = 'P0001';
  END IF;
  IF empresa.entity_type IS DISTINCT FROM NEW.taxpayer_kind
     OR empresa.tax_id_type IS DISTINCT FROM NEW.taxpayer_id_type
     OR empresa.tax_id IS DISTINCT FROM NEW.taxpayer_id
     OR empresa.legal_name IS DISTINCT FROM NEW.legal_name THEN
    RAISE EXCEPTION 'FISCAL_IDENTITY_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fiscal_tax_profile:' || NEW.tenant_id::text, 142));
  SELECT coalesce(max(version), 0) + 1 INTO siguiente FROM fiscal_tax_profiles WHERE tenant_id = NEW.tenant_id;
  IF NEW.version IS DISTINCT FROM siguiente OR NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'FISCAL_CONFIGURATION_VERSION_INVALID' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_tax_profile_insert_guard_142 BEFORE INSERT ON fiscal_tax_profiles
  FOR EACH ROW EXECUTE FUNCTION fiscal_tax_profile_insert_guard_142();
CREATE OR REPLACE TRIGGER fiscal_tax_profile_versioned_142 BEFORE UPDATE OR DELETE ON fiscal_tax_profiles
  FOR EACH ROW EXECUTE FUNCTION fiscal_versioned_guard_142();

CREATE TABLE IF NOT EXISTS fiscal_tax_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code varchar(40) NOT NULL,
  version integer NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'ACTIVE',
  effective_from date NOT NULL,
  tax_kind varchar(6) NOT NULL,
  treatment varchar(12) NOT NULL,
  rate numeric(7,4) NOT NULL,
  applies_to varchar(8) NOT NULL,
  description varchar(300) NOT NULL,
  legal_basis varchar(300),
  is_default boolean NOT NULL DEFAULT false,
  change_reason varchar(500) NOT NULL,
  -- NULL: sembrado por la migración o por la siembra inicial, no por una persona.
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  superseded_at timestamptz,
  superseded_by uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code, version),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, superseded_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_tax_code_values_142 CHECK (
    code ~ '^[A-Z][A-Z0-9_]{1,39}$' AND version > 0 AND status IN ('ACTIVE', 'SUPERSEDED')
    AND tax_kind IN ('ITBIS', 'ISR', 'ISC', 'OTHER')
    AND treatment IN ('TAXABLE', 'EXEMPT', 'NOT_SUBJECT', 'WITHHOLDING')
    AND applies_to IN ('SALE', 'PURCHASE', 'BOTH')
    AND rate >= 0 AND rate <= 100
    AND length(btrim(description)) > 0 AND length(btrim(change_reason)) >= 3),
  CONSTRAINT fiscal_tax_code_treatment_142 CHECK (
    (treatment IN ('EXEMPT', 'NOT_SUBJECT') AND rate = 0)
    OR (treatment = 'TAXABLE' AND rate > 0)
    OR (treatment = 'WITHHOLDING' AND rate > 0 AND tax_kind IN ('ITBIS', 'ISR') AND applies_to = 'PURCHASE')),
  CONSTRAINT fiscal_tax_code_status_142 CHECK (
    (status = 'ACTIVE' AND superseded_at IS NULL AND superseded_by IS NULL)
    OR (status = 'SUPERSEDED' AND superseded_at IS NOT NULL AND superseded_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_tax_code_one_active_142 ON fiscal_tax_codes(tenant_id, code) WHERE status = 'ACTIVE';

CREATE OR REPLACE FUNCTION fiscal_tax_code_insert_guard_142() RETURNS trigger AS $$
DECLARE siguiente integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('fiscal_tax_code:' || NEW.tenant_id::text || ':' || NEW.code, 142));
  SELECT coalesce(max(version), 0) + 1 INTO siguiente FROM fiscal_tax_codes
   WHERE tenant_id = NEW.tenant_id AND code = NEW.code;
  IF NEW.version IS DISTINCT FROM siguiente OR NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'FISCAL_CONFIGURATION_VERSION_INVALID' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_tax_code_insert_guard_142 BEFORE INSERT ON fiscal_tax_codes
  FOR EACH ROW EXECUTE FUNCTION fiscal_tax_code_insert_guard_142();
CREATE OR REPLACE TRIGGER fiscal_tax_code_versioned_142 BEFORE UPDATE OR DELETE ON fiscal_tax_codes
  FOR EACH ROW EXECUTE FUNCTION fiscal_versioned_guard_142();

-- Tratamiento fiscal de cada concepto cobrado de un préstamo. Solo el interés
-- trae uno por defecto (servicio financiero exento); mora, comisiones, seguro
-- y otros cargos se configuran según su naturaleza y, sin regla, no se emite
-- su comprobante. La categoría TAX no tiene regla: es el ITBIS mismo.
CREATE TABLE IF NOT EXISTS fiscal_charge_tax_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  charge_category varchar(20) NOT NULL,
  version integer NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'ACTIVE',
  tax_code varchar(40) NOT NULL,
  item_kind varchar(8) NOT NULL DEFAULT 'SERVICES',
  income_type char(2) NOT NULL,
  change_reason varchar(500) NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  superseded_at timestamptz,
  superseded_by uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, charge_category, version),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, superseded_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_charge_rule_values_142 CHECK (
    charge_category IN ('INTEREST', 'LATE_FEE', 'ORIGINATION_FEE', 'SERVICE_FEE', 'LEGAL_FEE', 'INSURANCE', 'OTHER')
    AND version > 0 AND status IN ('ACTIVE', 'SUPERSEDED')
    AND item_kind IN ('GOODS', 'SERVICES') AND income_type ~ '^0[1-6]$'
    AND length(btrim(change_reason)) >= 3),
  CONSTRAINT fiscal_charge_rule_status_142 CHECK (
    (status = 'ACTIVE' AND superseded_at IS NULL AND superseded_by IS NULL)
    OR (status = 'SUPERSEDED' AND superseded_at IS NOT NULL AND superseded_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_charge_rule_one_active_142 ON fiscal_charge_tax_rules(tenant_id, charge_category)
  WHERE status = 'ACTIVE';

CREATE OR REPLACE FUNCTION fiscal_charge_rule_insert_guard_142() RETURNS trigger AS $$
DECLARE siguiente integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM fiscal_tax_codes
                  WHERE tenant_id = NEW.tenant_id AND code = NEW.tax_code AND status = 'ACTIVE'
                    AND tax_kind = 'ITBIS' AND treatment <> 'WITHHOLDING' AND applies_to IN ('SALE', 'BOTH')) THEN
    RAISE EXCEPTION 'FISCAL_TAX_CODE_INVALID' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fiscal_charge_rule:' || NEW.tenant_id::text || ':' || NEW.charge_category, 142));
  SELECT coalesce(max(version), 0) + 1 INTO siguiente FROM fiscal_charge_tax_rules
   WHERE tenant_id = NEW.tenant_id AND charge_category = NEW.charge_category;
  IF NEW.version IS DISTINCT FROM siguiente OR NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'FISCAL_CONFIGURATION_VERSION_INVALID' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_charge_rule_insert_guard_142 BEFORE INSERT ON fiscal_charge_tax_rules
  FOR EACH ROW EXECUTE FUNCTION fiscal_charge_rule_insert_guard_142();
CREATE OR REPLACE TRIGGER fiscal_charge_rule_versioned_142 BEFORE UPDATE OR DELETE ON fiscal_charge_tax_rules
  FOR EACH ROW EXECUTE FUNCTION fiscal_versioned_guard_142();

-- Cuentas del mayor que representan cada impuesto, para conciliar. Mapeo, no
-- identidad: una cuenta no "es" el ITBIS.
CREATE TABLE IF NOT EXISTS fiscal_tax_account_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  purpose varchar(24) NOT NULL,
  account_id uuid NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'ACTIVE',
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, purpose, account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_tax_account_values_142 CHECK (
    purpose IN ('ITBIS_OUTPUT', 'ITBIS_INPUT', 'ITBIS_WITHHELD_BY_US', 'ISR_WITHHELD_BY_US',
                'ITBIS_WITHHELD_BY_THIRD', 'ISR_WITHHELD_BY_THIRD')
    AND status IN ('ACTIVE', 'INACTIVE'))
);

CREATE OR REPLACE FUNCTION fiscal_tax_account_guard_142() RETURNS trigger AS $$
DECLARE cuenta record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FISCAL_CONFIGURATION_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
      RAISE EXCEPTION 'FISCAL_CONFIGURATION_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  SELECT account_type, is_active, allows_posting INTO cuenta FROM accounting_chart_of_accounts
   WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id;
  IF cuenta.is_active IS DISTINCT FROM true OR cuenta.allows_posting IS DISTINCT FROM true
     OR cuenta.account_type IS DISTINCT FROM
        (CASE WHEN NEW.purpose IN ('ITBIS_INPUT', 'ITBIS_WITHHELD_BY_THIRD', 'ISR_WITHHELD_BY_THIRD')
              THEN 'ASSET' ELSE 'LIABILITY' END) THEN
    RAISE EXCEPTION 'FISCAL_TAX_ACCOUNT_INVALID' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_tax_account_guard_142 BEFORE INSERT OR UPDATE OR DELETE ON fiscal_tax_account_mappings
  FOR EACH ROW EXECUTE FUNCTION fiscal_tax_account_guard_142();

-- Valores por defecto: el interés puro de préstamos como servicio financiero
-- exento de ITBIS. Las tasas son de partida y la empresa las sustituye
-- publicando versiones; ningún otro concepto recibe tratamiento automático.
CREATE OR REPLACE FUNCTION fiscal_seed_defaults_142(p_tenant_id uuid) RETURNS void AS $$
BEGIN
  INSERT INTO fiscal_tax_codes (tenant_id, code, version, effective_from, tax_kind, treatment, rate,
                                applies_to, description, legal_basis, is_default, change_reason)
  SELECT p_tenant_id, v.code, 1, DATE '2000-01-01', v.kind, v.treatment, v.rate, v.applies_to,
         v.description, v.legal_basis, true, 'Valor de partida de AlgoCrédito.'
    FROM (VALUES
      ('FINANCIAL_INTEREST_EXEMPT_ITBIS', 'ITBIS', 'EXEMPT', 0::numeric, 'SALE',
       'Interés de préstamo: servicio financiero exento de ITBIS.', 'Ley 11-92, art. 344 (servicios financieros)'),
      ('ITBIS_18', 'ITBIS', 'TAXABLE', 18, 'BOTH', 'ITBIS tasa general.', 'Ley 11-92, art. 341'),
      ('ITBIS_16', 'ITBIS', 'TAXABLE', 16, 'BOTH', 'ITBIS tasa reducida.', 'Ley 11-92, art. 341'),
      ('ITBIS_EXEMPT', 'ITBIS', 'EXEMPT', 0, 'BOTH', 'Bien o servicio exento de ITBIS.', 'Ley 11-92, arts. 343 y 344'),
      ('ITBIS_NOT_SUBJECT', 'ITBIS', 'NOT_SUBJECT', 0, 'BOTH', 'Operación no sujeta a ITBIS.', NULL),
      ('ITBIS_WITHHOLDING_30', 'ITBIS', 'WITHHOLDING', 30, 'PURCHASE', 'Retención del 30 % del ITBIS facturado.', NULL),
      ('ITBIS_WITHHOLDING_100', 'ITBIS', 'WITHHOLDING', 100, 'PURCHASE', 'Retención del 100 % del ITBIS facturado.', NULL),
      ('ISR_WITHHOLDING_10', 'ISR', 'WITHHOLDING', 10, 'PURCHASE', 'Retención de ISR a personas físicas.', 'Ley 11-92, art. 309'),
      ('ISR_WITHHOLDING_27', 'ISR', 'WITHHOLDING', 27, 'PURCHASE', 'Retención de ISR por pagos al exterior.', 'Ley 11-92, art. 305')
    ) AS v(code, kind, treatment, rate, applies_to, description, legal_basis)
   WHERE NOT EXISTS (SELECT 1 FROM fiscal_tax_codes c WHERE c.tenant_id = p_tenant_id AND c.code = v.code);
  INSERT INTO fiscal_charge_tax_rules (tenant_id, charge_category, version, tax_code, item_kind, income_type, change_reason)
  SELECT p_tenant_id, 'INTEREST', 1, 'FINANCIAL_INTEREST_EXEMPT_ITBIS', 'SERVICES', '02',
         'Interés de préstamo: ingreso financiero exento (valor de partida).'
   WHERE NOT EXISTS (SELECT 1 FROM fiscal_charge_tax_rules r
                      WHERE r.tenant_id = p_tenant_id AND r.charge_category = 'INTEREST');
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 3. Secuencias autorizadas de NCF / e-NCF.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fiscal_ncf_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  document_type varchar(3) NOT NULL REFERENCES fiscal_document_types(code) ON DELETE RESTRICT,
  range_from bigint NOT NULL,
  range_to bigint NOT NULL,
  next_number bigint NOT NULL,
  valid_until date,
  authorization_reference varchar(80) NOT NULL,
  status varchar(8) NOT NULL DEFAULT 'ACTIVE',
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closed_by uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, closed_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_ncf_sequence_range_142 CHECK (
    range_from >= 1 AND range_to >= range_from AND next_number BETWEEN range_from AND range_to + 1
    AND range_to < CASE WHEN left(document_type, 1) = 'B' THEN 100000000 ELSE 10000000000 END
    AND length(btrim(authorization_reference)) >= 3),
  CONSTRAINT fiscal_ncf_sequence_status_142 CHECK (
    (status = 'ACTIVE' AND closed_at IS NULL AND closed_by IS NULL)
    OR (status = 'CLOSED' AND closed_at IS NOT NULL AND closed_by IS NOT NULL))
);

CREATE OR REPLACE FUNCTION fiscal_ncf_sequence_guard_142() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FISCAL_SEQUENCE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('fiscal_sequence:' || NEW.tenant_id::text || ':' || NEW.document_type, 142));
    IF NEW.next_number <> NEW.range_from OR NEW.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'FISCAL_SEQUENCE_INVALID' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM fiscal_ncf_sequences s
                WHERE s.tenant_id = NEW.tenant_id AND s.document_type = NEW.document_type
                  AND s.range_from <= NEW.range_to AND NEW.range_from <= s.range_to) THEN
      RAISE EXCEPTION 'FISCAL_SEQUENCE_OVERLAP' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  -- Solo avanza el siguiente número o se cierra; nunca retrocede ni cambia su rango.
  IF (to_jsonb(NEW) - ARRAY['next_number', 'status', 'closed_at', 'closed_by'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['next_number', 'status', 'closed_at', 'closed_by'])
     OR NEW.next_number < OLD.next_number
     OR (OLD.status = 'CLOSED' AND (NEW.status <> 'CLOSED' OR NEW.next_number <> OLD.next_number)) THEN
    RAISE EXCEPTION 'FISCAL_SEQUENCE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_ncf_sequence_guard_142 BEFORE INSERT OR UPDATE OR DELETE ON fiscal_ncf_sequences
  FOR EACH ROW EXECUTE FUNCTION fiscal_ncf_sequence_guard_142();

-- Toma el siguiente número bajo el bloqueo de la fila de su secuencia: dos
-- emisiones simultáneas nunca comparten número.
CREATE OR REPLACE FUNCTION fiscal_take_ncf_142(p_tenant_id uuid, p_document_type text, p_date date)
RETURNS TABLE (sequence_id uuid, ncf text) AS $$
DECLARE secuencia record;
BEGIN
  SELECT s.id, s.next_number INTO secuencia FROM fiscal_ncf_sequences s
   WHERE s.tenant_id = p_tenant_id AND s.document_type = p_document_type AND s.status = 'ACTIVE'
     AND s.next_number <= s.range_to AND (s.valid_until IS NULL OR s.valid_until >= p_date)
   ORDER BY s.range_from
   LIMIT 1
   FOR UPDATE;
  IF secuencia.id IS NULL THEN
    RAISE EXCEPTION 'FISCAL_SEQUENCE_UNAVAILABLE' USING ERRCODE = 'P0001',
      DETAIL = 'No hay secuencia autorizada vigente para ' || p_document_type || '.';
  END IF;
  UPDATE fiscal_ncf_sequences SET next_number = next_number + 1
   WHERE tenant_id = p_tenant_id AND id = secuencia.id;
  sequence_id := secuencia.id;
  ncf := p_document_type || lpad(secuencia.next_number::text,
                                 CASE WHEN left(p_document_type, 1) = 'B' THEN 8 ELSE 10 END, '0');
  RETURN NEXT;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- Número de una secuencia a partir del NCF.
CREATE OR REPLACE FUNCTION fiscal_ncf_number_142(p_ncf text) RETURNS bigint AS $$
  SELECT substr(p_ncf, 4)::bigint;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 4. Formatos presentados: huella de cada exportación.
-- ---------------------------------------------------------------------------
-- Se genera, se valida y se guarda con su SHA-256. La empresa la presenta en la
-- Oficina Virtual y registra aquí el acuse: desde entonces ese período de ese
-- formato no admite comprobantes nuevos (una corrección es una rectificativa).
CREATE TABLE IF NOT EXISTS fiscal_report_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  report_code varchar(4) NOT NULL,
  period varchar(6) NOT NULL,
  version integer NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'GENERATED',
  row_count integer NOT NULL,
  totals jsonb NOT NULL,
  validation jsonb NOT NULL,
  content text NOT NULL,
  content_sha256 char(64) NOT NULL,
  generated_by uuid NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  filed_at timestamptz,
  filed_by uuid,
  filing_reference varchar(120),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, report_code, period, version),
  FOREIGN KEY (tenant_id, generated_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, filed_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_report_export_values_142 CHECK (
    report_code IN ('606', '607', '608', '609', 'IR2') AND version > 0 AND row_count >= 0
    AND status IN ('GENERATED', 'FILED', 'SUPERSEDED')
    AND ((report_code = 'IR2' AND period ~ '^[0-9]{4}$')
      OR (report_code <> 'IR2' AND period ~ '^[0-9]{4}(0[1-9]|1[0-2])$'))
    AND jsonb_typeof(totals) = 'object' AND jsonb_typeof(validation) = 'object'
    AND content_sha256 = encode(sha256(convert_to(content, 'UTF8')), 'hex')),
  CONSTRAINT fiscal_report_export_filed_142 CHECK (
    (status = 'FILED') = (filed_at IS NOT NULL AND filed_by IS NOT NULL AND filing_reference IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_report_export_one_filed_142 ON fiscal_report_exports(tenant_id, report_code, period)
  WHERE status = 'FILED';

CREATE OR REPLACE FUNCTION fiscal_report_export_guard_142() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FISCAL_REPORT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'GENERATED' THEN
      RAISE EXCEPTION 'FISCAL_REPORT_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'filed_at', 'filed_by', 'filing_reference'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'filed_at', 'filed_by', 'filing_reference'])
     OR OLD.status <> 'GENERATED' OR NEW.status NOT IN ('FILED', 'SUPERSEDED')
     OR (NEW.status = 'FILED' AND coalesce((OLD.validation ->> 'errorCount')::integer, 1) <> 0) THEN
    RAISE EXCEPTION 'FISCAL_REPORT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_report_export_guard_142 BEFORE INSERT OR UPDATE OR DELETE ON fiscal_report_exports
  FOR EACH ROW EXECUTE FUNCTION fiscal_report_export_guard_142();

CREATE OR REPLACE FUNCTION fiscal_period_filed_142(p_tenant_id uuid, p_report text, p_date date) RETURNS boolean AS $$
  SELECT EXISTS (SELECT 1 FROM fiscal_report_exports
                  WHERE tenant_id = p_tenant_id AND report_code = p_report AND status = 'FILED'
                    AND period = to_char(p_date, 'YYYYMM'));
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 5. Documentos fiscales.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fiscal_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  direction varchar(8) NOT NULL,
  document_type varchar(3) NOT NULL REFERENCES fiscal_document_types(code) ON DELETE RESTRICT,
  document_kind varchar(16) NOT NULL,
  ncf varchar(13) NOT NULL,
  sequence_id uuid,
  issue_date date NOT NULL,
  currency char(3) NOT NULL,
  exchange_rate numeric(18,6) NOT NULL DEFAULT 1,
  counterparty_id_type varchar(8) NOT NULL,
  counterparty_tax_id varchar(20),
  counterparty_name varchar(200),
  counterparty_country char(2),
  client_id uuid,
  income_type char(2),
  expense_type char(2),
  payment_method varchar(16) NOT NULL,
  goods_amount numeric(18,2) NOT NULL DEFAULT 0,
  services_amount numeric(18,2) NOT NULL DEFAULT 0,
  taxable_amount numeric(18,2) NOT NULL DEFAULT 0,
  exempt_amount numeric(18,2) NOT NULL DEFAULT 0,
  subtotal numeric(18,2) GENERATED ALWAYS AS (taxable_amount + exempt_amount) STORED,
  itbis_amount numeric(18,2) NOT NULL DEFAULT 0,
  itbis_withheld numeric(18,2) NOT NULL DEFAULT 0,
  itbis_to_cost numeric(18,2) NOT NULL DEFAULT 0,
  isr_withheld numeric(18,2) NOT NULL DEFAULT 0,
  isr_withholding_type char(2),
  selective_tax numeric(18,2) NOT NULL DEFAULT 0,
  other_taxes numeric(18,2) NOT NULL DEFAULT 0,
  legal_tip numeric(18,2) NOT NULL DEFAULT 0,
  total_amount numeric(18,2) GENERATED ALWAYS AS
    (taxable_amount + exempt_amount + itbis_amount + selective_tax + other_taxes + legal_tip) STORED,
  payment_date date,
  withholding_date date,
  status varchar(8) NOT NULL DEFAULT 'VALID',
  void_reason_code char(2),
  void_reason varchar(500),
  void_date date,
  voided_at timestamptz,
  voided_by uuid,
  modified_document_id uuid,
  modified_ncf varchar(13),
  replaces_document_id uuid,
  ecf_status varchar(14) NOT NULL,
  source_type varchar(40) NOT NULL,
  source_id uuid,
  journal_entry_id uuid,
  idempotency_key uuid NOT NULL,
  notes varchar(500),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, sequence_id) REFERENCES fiscal_ncf_sequences(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, modified_document_id) REFERENCES fiscal_documents(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, replaces_document_id) REFERENCES fiscal_documents(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES accounting_journal_entries(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, voided_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_document_values_142 CHECK (
    direction IN ('ISSUED', 'RECEIVED') AND status IN ('VALID', 'VOIDED')
    AND ncf ~ '^(B[0-9]{10}|E[0-9]{12})$' AND left(ncf, 3) = document_type
    AND currency ~ '^[A-Z]{3}$' AND exchange_rate > 0 AND (currency <> 'DOP' OR exchange_rate = 1)
    AND payment_method IN ('CASH', 'BANK', 'CARD', 'CREDIT', 'GIFT_CERTIFICATE', 'SWAP', 'OTHER')
    AND (income_type IS NULL OR income_type ~ '^0[1-6]$')
    AND (expense_type IS NULL OR expense_type ~ '^(0[1-9]|1[01])$')
    AND (isr_withholding_type IS NULL OR isr_withholding_type ~ '^(0[1-9])$')
    AND source_type IN ('payment', 'operational_expense', 'manual')),
  CONSTRAINT fiscal_document_amounts_142 CHECK (
    goods_amount >= 0 AND services_amount >= 0 AND taxable_amount >= 0 AND exempt_amount >= 0
    AND itbis_amount >= 0 AND itbis_withheld >= 0 AND itbis_to_cost >= 0 AND isr_withheld >= 0
    AND selective_tax >= 0 AND other_taxes >= 0 AND legal_tip >= 0
    AND goods_amount + services_amount = taxable_amount + exempt_amount
    AND taxable_amount + exempt_amount > 0
    AND itbis_withheld <= itbis_amount AND itbis_to_cost <= itbis_amount
    AND (isr_withheld = 0) = (isr_withholding_type IS NULL)),
  CONSTRAINT fiscal_document_counterparty_142 CHECK (
    counterparty_id_type IN ('RNC', 'CEDULA', 'FOREIGN', 'NONE')
    AND ((counterparty_id_type = 'NONE' AND counterparty_tax_id IS NULL)
      OR (counterparty_id_type = 'RNC' AND is_valid_dominican_rnc_064(counterparty_tax_id))
      OR (counterparty_id_type = 'CEDULA' AND is_valid_dominican_cedula_064(counterparty_tax_id))
      OR (counterparty_id_type = 'FOREIGN' AND counterparty_tax_id IS NOT NULL
          AND counterparty_country ~ '^[A-Z]{2}$' AND counterparty_country <> 'DO'))),
  CONSTRAINT fiscal_document_direction_142 CHECK (
    (direction = 'ISSUED') = (sequence_id IS NOT NULL)
    AND ((direction = 'ISSUED' AND left(ncf, 1) = 'E') = (ecf_status = 'NOT_SENT'))
    AND ecf_status IN ('NOT_SENT', 'NOT_APPLICABLE')),
  CONSTRAINT fiscal_document_void_142 CHECK (
    (status = 'VALID' AND void_reason_code IS NULL AND void_reason IS NULL AND void_date IS NULL
       AND voided_at IS NULL AND voided_by IS NULL)
    OR (status = 'VOIDED' AND void_reason_code ~ '^(0[1-9]|10)$' AND length(btrim(void_reason)) >= 3
       AND void_date IS NOT NULL AND voided_at IS NOT NULL AND voided_by IS NOT NULL)),
  CONSTRAINT fiscal_document_source_142 CHECK (
    (source_type = 'manual') = (source_id IS NULL)),
  CONSTRAINT fiscal_document_notes_142 CHECK (
    (document_kind IN ('DEBIT_NOTE', 'CREDIT_NOTE')) = (modified_ncf IS NOT NULL)
    AND (modified_ncf IS NULL OR modified_ncf ~ '^(B[0-9]{10}|E[0-9]{12})$'))
);
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_document_issued_ncf_142 ON fiscal_documents(tenant_id, ncf) WHERE direction = 'ISSUED';
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_document_received_ncf_142 ON fiscal_documents(tenant_id, counterparty_tax_id, ncf)
  WHERE direction = 'RECEIVED' AND status = 'VALID';
-- Un hecho de negocio tiene a lo sumo un comprobante vivo que lo documente;
-- las notas que lo modifican son aparte.
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_document_live_source_142 ON fiscal_documents(tenant_id, source_type, source_id)
  WHERE status = 'VALID' AND source_type <> 'manual' AND document_kind NOT IN ('DEBIT_NOTE', 'CREDIT_NOTE');
CREATE INDEX IF NOT EXISTS fiscal_document_period_142 ON fiscal_documents(tenant_id, issue_date, direction, document_type);
CREATE INDEX IF NOT EXISTS fiscal_document_void_period_142 ON fiscal_documents(tenant_id, void_date) WHERE status = 'VOIDED';

CREATE TABLE IF NOT EXISTS fiscal_document_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  document_id uuid NOT NULL,
  line_number smallint NOT NULL,
  description varchar(300) NOT NULL,
  item_kind varchar(8) NOT NULL,
  charge_category varchar(20),
  tax_code_id uuid NOT NULL,
  treatment varchar(12) NOT NULL,
  rate numeric(7,4) NOT NULL,
  base_amount numeric(18,2) NOT NULL,
  itbis_amount numeric(18,2) NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, document_id, line_number),
  FOREIGN KEY (tenant_id, document_id) REFERENCES fiscal_documents(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES fiscal_tax_codes(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_document_line_values_142 CHECK (
    line_number > 0 AND length(btrim(description)) > 0 AND item_kind IN ('GOODS', 'SERVICES')
    AND (charge_category IS NULL OR charge_category IN
      ('INTEREST', 'LATE_FEE', 'ORIGINATION_FEE', 'SERVICE_FEE', 'LEGAL_FEE', 'INSURANCE', 'OTHER'))
    AND treatment IN ('TAXABLE', 'EXEMPT', 'NOT_SUBJECT')
    AND base_amount > 0 AND itbis_amount >= 0
    AND (treatment = 'TAXABLE' OR itbis_amount = 0))
);
CREATE INDEX IF NOT EXISTS fiscal_document_line_document_142 ON fiscal_document_lines(tenant_id, document_id);

CREATE OR REPLACE FUNCTION fiscal_document_guard_142() RETURNS trigger AS $$
DECLARE tipo record; perfil record; reporte text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- Un comprobante no se corrige: se anula (608) o se modifica con una nota.
    -- Las columnas generadas llegan vacías a un BEFORE UPDATE: se comparan sus fuentes.
    IF (to_jsonb(NEW) - ARRAY['status', 'void_reason_code', 'void_reason', 'void_date', 'voided_at', 'voided_by',
                              'subtotal', 'total_amount'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'void_reason_code', 'void_reason', 'void_date', 'voided_at',
                                                 'voided_by', 'subtotal', 'total_amount'])
       OR OLD.status <> 'VALID' OR NEW.status <> 'VOIDED' THEN
      RAISE EXCEPTION 'FISCAL_DOCUMENT_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.void_date < OLD.issue_date THEN
      RAISE EXCEPTION 'FISCAL_DOCUMENT_VOID_DATE_INVALID' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.direction = 'ISSUED' AND fiscal_period_filed_142(NEW.tenant_id, '608', NEW.void_date) THEN
      RAISE EXCEPTION 'FISCAL_PERIOD_FILED' USING ERRCODE = 'P0001',
        DETAIL = 'El 608 de ' || to_char(NEW.void_date, 'YYYY-MM') || ' ya fue presentado.';
    END IF;
    RETURN NEW;
  END IF;

  SELECT issuer, document_kind, requires_counterparty_id INTO tipo
    FROM fiscal_document_types WHERE code = NEW.document_type;
  NEW.document_kind := tipo.document_kind;
  NEW.status := 'VALID';
  NEW.ecf_status := CASE WHEN NEW.direction = 'ISSUED' AND left(NEW.ncf, 1) = 'E'
                         THEN 'NOT_SENT' ELSE 'NOT_APPLICABLE' END;
  IF NEW.direction = 'RECEIVED' AND (tipo.issuer <> 'SELLER' OR tipo.document_kind = 'EXPORT') THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_TYPE_NOT_ALLOWED' USING ERRCODE = 'P0001';
  END IF;
  IF tipo.requires_counterparty_id AND NEW.counterparty_id_type NOT IN ('RNC', 'CEDULA') THEN
    RAISE EXCEPTION 'FISCAL_COUNTERPARTY_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF tipo.document_kind = 'FOREIGN_PAYMENT' AND NEW.counterparty_id_type <> 'FOREIGN' THEN
    RAISE EXCEPTION 'FISCAL_COUNTERPARTY_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.direction = 'ISSUED' THEN
    SELECT fiscal_issuer_mode, itbis_registered INTO perfil FROM fiscal_tax_profiles
     WHERE tenant_id = NEW.tenant_id AND status = 'ACTIVE';
    IF perfil.fiscal_issuer_mode IS NULL OR perfil.fiscal_issuer_mode = 'NONE'
       OR (perfil.fiscal_issuer_mode = 'NCF' AND left(NEW.ncf, 1) <> 'B')
       OR (perfil.fiscal_issuer_mode = 'ECF' AND left(NEW.ncf, 1) <> 'E') THEN
      RAISE EXCEPTION 'FISCAL_ISSUER_MODE_MISMATCH' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM fiscal_ncf_sequences s
                    WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.sequence_id
                      AND s.document_type = NEW.document_type
                      AND fiscal_ncf_number_142(NEW.ncf) >= s.range_from
                      AND fiscal_ncf_number_142(NEW.ncf) < s.next_number) THEN
      RAISE EXCEPTION 'FISCAL_NCF_NOT_TAKEN' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM fiscal_ncf_voids v WHERE v.tenant_id = NEW.tenant_id AND v.ncf = NEW.ncf) THEN
      RAISE EXCEPTION 'FISCAL_NCF_VOIDED' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  reporte := fiscal_document_report_142(NEW.direction, tipo.issuer, tipo.document_kind);
  IF fiscal_period_filed_142(NEW.tenant_id, reporte, NEW.issue_date) THEN
    RAISE EXCEPTION 'FISCAL_PERIOD_FILED' USING ERRCODE = 'P0001',
      DETAIL = 'El ' || reporte || ' de ' || to_char(NEW.issue_date, 'YYYY-MM') || ' ya fue presentado.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- Números anulados sin haberse usado (dañados, saltados): también van al 608.
CREATE TABLE IF NOT EXISTS fiscal_ncf_voids (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_id uuid NOT NULL,
  ncf varchar(13) NOT NULL,
  void_date date NOT NULL,
  void_reason_code char(2) NOT NULL,
  void_reason varchar(500) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, ncf),
  FOREIGN KEY (tenant_id, sequence_id) REFERENCES fiscal_ncf_sequences(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_ncf_void_values_142 CHECK (
    ncf ~ '^(B[0-9]{10}|E[0-9]{12})$' AND void_reason_code ~ '^(0[1-9]|10)$'
    AND length(btrim(void_reason)) >= 3)
);

CREATE OR REPLACE FUNCTION fiscal_ncf_void_guard_142() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM fiscal_ncf_sequences s
                  WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.sequence_id
                    AND s.document_type = left(NEW.ncf, 3)
                    AND fiscal_ncf_number_142(NEW.ncf) >= s.range_from
                    AND fiscal_ncf_number_142(NEW.ncf) < s.next_number)
     OR EXISTS (SELECT 1 FROM fiscal_documents d
                 WHERE d.tenant_id = NEW.tenant_id AND d.direction = 'ISSUED' AND d.ncf = NEW.ncf) THEN
    RAISE EXCEPTION 'FISCAL_NCF_NOT_TAKEN' USING ERRCODE = 'P0001';
  END IF;
  IF fiscal_period_filed_142(NEW.tenant_id, '608', NEW.void_date) THEN
    RAISE EXCEPTION 'FISCAL_PERIOD_FILED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_ncf_void_guard_142 BEFORE INSERT OR UPDATE OR DELETE ON fiscal_ncf_voids
  FOR EACH ROW EXECUTE FUNCTION fiscal_ncf_void_guard_142();

CREATE OR REPLACE TRIGGER fiscal_document_guard_142 BEFORE INSERT OR UPDATE OR DELETE ON fiscal_documents
  FOR EACH ROW EXECUTE FUNCTION fiscal_document_guard_142();

-- Líneas: el tratamiento y la tasa se copian del código vigente (instantánea);
-- nunca se editan.
CREATE OR REPLACE FUNCTION fiscal_document_line_guard_142() RETURNS trigger AS $$
DECLARE codigo record;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  SELECT tax_kind, treatment, rate INTO codigo FROM fiscal_tax_codes
   WHERE tenant_id = NEW.tenant_id AND id = NEW.tax_code_id;
  IF codigo.tax_kind IS DISTINCT FROM 'ITBIS' OR codigo.treatment = 'WITHHOLDING' THEN
    RAISE EXCEPTION 'FISCAL_TAX_CODE_INVALID' USING ERRCODE = 'P0001';
  END IF;
  NEW.treatment := codigo.treatment;
  NEW.rate := codigo.rate;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_document_line_guard_142 BEFORE INSERT OR UPDATE OR DELETE ON fiscal_document_lines
  FOR EACH ROW EXECUTE FUNCTION fiscal_document_line_guard_142();

-- Al COMMIT: el documento cuadra con sus líneas y con su hecho de origen.
-- Es la regla que impide inferir un formato del saldo de una cuenta: el
-- comprobante de un cobro dice exactamente lo que el cobro repartió fuera del
-- capital, y el de un gasto lo que el gasto registró.
CREATE OR REPLACE FUNCTION fiscal_document_integrity_142() RETURNS trigger AS $$
DECLARE
  documento record; totales record; tipo record; origen record; asiento record; modificado record;
  documento_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'fiscal_documents' THEN
    documento_id := NEW.id;
  ELSE
    documento_id := NEW.document_id;
  END IF;
  SELECT * INTO documento FROM fiscal_documents WHERE tenant_id = NEW.tenant_id AND id = documento_id;
  SELECT issuer, document_kind INTO tipo FROM fiscal_document_types WHERE code = documento.document_type;
  SELECT count(*) AS lineas,
         coalesce(sum(base_amount) FILTER (WHERE treatment = 'TAXABLE'), 0) AS gravado,
         coalesce(sum(base_amount) FILTER (WHERE treatment <> 'TAXABLE'), 0) AS exento,
         coalesce(sum(base_amount) FILTER (WHERE item_kind = 'GOODS'), 0) AS bienes,
         coalesce(sum(itbis_amount), 0) AS itbis
    INTO totales FROM fiscal_document_lines WHERE tenant_id = NEW.tenant_id AND document_id = documento_id;
  IF totales.lineas = 0 OR totales.gravado <> documento.taxable_amount OR totales.exento <> documento.exempt_amount
     OR totales.bienes <> documento.goods_amount OR totales.itbis <> documento.itbis_amount THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_TOTALS_MISMATCH' USING ERRCODE = 'P0001';
  END IF;

  IF documento.source_type = 'payment' THEN
    SELECT p.status::text AS status, p.currency, p.loan_id,
           coalesce(sum(a.interest_amount + a.late_fee_amount + a.charges_amount + a.other_amount), 0) AS no_capital
      INTO origen
      FROM payments p LEFT JOIN payment_allocations a ON a.tenant_id = p.tenant_id AND a.payment_id = p.id
     WHERE p.tenant_id = documento.tenant_id AND p.id = documento.source_id
     GROUP BY p.status, p.currency, p.loan_id;
    IF origen.status IS NULL OR documento.direction <> 'ISSUED' OR tipo.issuer <> 'SELLER'
       OR origen.currency <> documento.currency THEN
      RAISE EXCEPTION 'FISCAL_SOURCE_INVALID' USING ERRCODE = 'P0001';
    END IF;
    IF tipo.document_kind NOT IN ('DEBIT_NOTE', 'CREDIT_NOTE') THEN
      IF origen.status <> 'CONFIRMED' AND documento.status = 'VALID' THEN
        RAISE EXCEPTION 'FISCAL_SOURCE_INVALID' USING ERRCODE = 'P0001';
      END IF;
      IF documento.subtotal + documento.itbis_amount <> origen.no_capital THEN
        RAISE EXCEPTION 'FISCAL_SOURCE_AMOUNT_MISMATCH' USING ERRCODE = 'P0001',
          DETAIL = 'Comprobante ' || (documento.subtotal + documento.itbis_amount)::text
                   || ' / cobro sin capital ' || origen.no_capital::text;
      END IF;
    END IF;
  ELSIF documento.source_type = 'operational_expense' THEN
    SELECT currency, base_amount, tax_amount, withholding_amount INTO origen
      FROM accounting_operational_expenses WHERE tenant_id = documento.tenant_id AND id = documento.source_id;
    IF origen.currency IS NULL OR origen.currency <> documento.currency
       OR tipo.document_kind IN ('DEBIT_NOTE', 'CREDIT_NOTE')
       OR NOT (documento.direction = 'RECEIVED' OR tipo.document_kind IN ('PURCHASE', 'MINOR_EXPENSE', 'FOREIGN_PAYMENT')) THEN
      RAISE EXCEPTION 'FISCAL_SOURCE_INVALID' USING ERRCODE = 'P0001';
    END IF;
    IF documento.subtotal <> origen.base_amount OR documento.itbis_amount <> origen.tax_amount
       OR documento.itbis_withheld + documento.isr_withheld <> origen.withholding_amount THEN
      RAISE EXCEPTION 'FISCAL_SOURCE_AMOUNT_MISMATCH' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF documento.journal_entry_id IS NOT NULL THEN
    SELECT source_type, source_id, reversal_of_entry_id, entry_kind INTO asiento FROM accounting_journal_entries
     WHERE tenant_id = documento.tenant_id AND id = documento.journal_entry_id;
    IF asiento.entry_kind IS DISTINCT FROM 'POSTING' OR asiento.reversal_of_entry_id IS NOT NULL
       OR (documento.source_type <> 'manual'
           AND (asiento.source_type IS DISTINCT FROM documento.source_type
                OR asiento.source_id IS DISTINCT FROM documento.source_id)) THEN
      RAISE EXCEPTION 'FISCAL_JOURNAL_LINK_INVALID' USING ERRCODE = 'P0001';
    END IF;
  ELSIF documento.source_type <> 'manual' THEN
    RAISE EXCEPTION 'FISCAL_JOURNAL_LINK_INVALID' USING ERRCODE = 'P0001';
  END IF;

  IF documento.modified_document_id IS NOT NULL THEN
    SELECT ncf, direction, document_kind INTO modificado FROM fiscal_documents
     WHERE tenant_id = documento.tenant_id AND id = documento.modified_document_id;
    IF modificado.ncf IS DISTINCT FROM documento.modified_ncf OR modificado.direction <> documento.direction
       OR modificado.document_kind IN ('DEBIT_NOTE', 'CREDIT_NOTE') THEN
      RAISE EXCEPTION 'FISCAL_MODIFIED_DOCUMENT_INVALID' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF documento.replaces_document_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM fiscal_documents r WHERE r.tenant_id = documento.tenant_id AND r.id = documento.replaces_document_id
          AND r.status = 'VOIDED' AND r.direction = documento.direction AND r.id <> documento.id) THEN
    RAISE EXCEPTION 'FISCAL_REPLACED_DOCUMENT_INVALID' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS fiscal_document_integrity_142 ON fiscal_documents;
CREATE CONSTRAINT TRIGGER fiscal_document_integrity_142 AFTER INSERT ON fiscal_documents
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fiscal_document_integrity_142();
DROP TRIGGER IF EXISTS fiscal_document_line_integrity_142 ON fiscal_document_lines;
CREATE CONSTRAINT TRIGGER fiscal_document_line_integrity_142 AFTER INSERT ON fiscal_document_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fiscal_document_integrity_142();

-- ---------------------------------------------------------------------------
-- 6. IR-2: mapeo mayor → anexo/línea y ajustes fuera del mayor.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fiscal_year_filed_142(p_tenant_id uuid, p_year integer) RETURNS boolean AS $$
  SELECT EXISTS (SELECT 1 FROM fiscal_report_exports
                  WHERE tenant_id = p_tenant_id AND report_code = 'IR2' AND status = 'FILED'
                    AND period = p_year::text);
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

CREATE TABLE IF NOT EXISTS fiscal_ir2_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  fiscal_year smallint NOT NULL,
  statement_profile varchar(6) NOT NULL,
  annex varchar(2) NOT NULL,
  line_code varchar(20) NOT NULL,
  description varchar(300) NOT NULL,
  section varchar(10) NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, fiscal_year, statement_profile, annex, line_code),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_ir2_line_values_142 CHECK (
    fiscal_year BETWEEN 2000 AND 2100 AND line_code ~ '^[A-Za-z0-9.\-]{1,20}$'
    AND length(btrim(description)) > 0
    AND ((statement_profile = 'A1_B1' AND annex IN ('A1', 'B1'))
      OR (statement_profile = 'A2_B2' AND annex IN ('A2', 'B2')))
    AND ((left(annex, 1) = 'A' AND section IN ('ASSET', 'LIABILITY', 'EQUITY'))
      OR (left(annex, 1) = 'B' AND section IN ('INCOME', 'COST', 'EXPENSE'))))
);

CREATE TABLE IF NOT EXISTS fiscal_ir2_account_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  fiscal_year smallint NOT NULL,
  statement_profile varchar(6) NOT NULL,
  account_id uuid NOT NULL,
  ir2_line_id uuid NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, fiscal_year, statement_profile, account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, ir2_line_id) REFERENCES fiscal_ir2_lines(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT
);

-- Líneas y mapeos se ajustan mientras el IR-2 del ejercicio no se presentó.
CREATE OR REPLACE FUNCTION fiscal_ir2_guard_142() RETURNS trigger AS $$
DECLARE linea record; cuenta record; empresa uuid; ejercicio integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    empresa := OLD.tenant_id; ejercicio := OLD.fiscal_year;
  ELSE
    empresa := NEW.tenant_id; ejercicio := NEW.fiscal_year;
  END IF;
  IF fiscal_year_filed_142(empresa, ejercicio) THEN
    RAISE EXCEPTION 'FISCAL_PERIOD_FILED' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'fiscal_ir2_lines' THEN
    IF (to_jsonb(NEW) - ARRAY['description', 'sort_order', 'line_code'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['description', 'sort_order', 'line_code']) THEN
      RAISE EXCEPTION 'FISCAL_CONFIGURATION_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'fiscal_ir2_account_mappings' AND TG_OP <> 'DELETE' THEN
    SELECT fiscal_year, statement_profile, section INTO linea FROM fiscal_ir2_lines
     WHERE tenant_id = NEW.tenant_id AND id = NEW.ir2_line_id;
    SELECT account_type, allows_posting INTO cuenta FROM accounting_chart_of_accounts
     WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id;
    IF linea.fiscal_year IS DISTINCT FROM NEW.fiscal_year
       OR linea.statement_profile IS DISTINCT FROM NEW.statement_profile
       OR cuenta.allows_posting IS DISTINCT FROM true
       OR NOT (cuenta.account_type = linea.section
               OR (cuenta.account_type = 'EXPENSE' AND linea.section IN ('COST', 'EXPENSE'))) THEN
      RAISE EXCEPTION 'FISCAL_IR2_MAPPING_INVALID' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_ir2_line_guard_142 BEFORE INSERT OR UPDATE OR DELETE ON fiscal_ir2_lines
  FOR EACH ROW EXECUTE FUNCTION fiscal_ir2_guard_142();
CREATE OR REPLACE TRIGGER fiscal_ir2_mapping_guard_142 BEFORE INSERT OR UPDATE OR DELETE ON fiscal_ir2_account_mappings
  FOR EACH ROW EXECUTE FUNCTION fiscal_ir2_guard_142();

-- Ajustes fiscales: diferencias entre el monto en libros y el monto fiscal.
-- POSITIVE aumenta la renta neta imponible; NEGATIVE la reduce. Nunca generan
-- un asiento: el mayor sigue siendo el libro.
CREATE TABLE IF NOT EXISTS fiscal_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  fiscal_year smallint NOT NULL,
  kind varchar(24) NOT NULL,
  direction varchar(8) NOT NULL,
  amount numeric(18,2) NOT NULL,
  account_id uuid,
  ir2_line_id uuid,
  description varchar(500) NOT NULL,
  status varchar(8) NOT NULL DEFAULT 'VALID',
  void_reason varchar(500),
  voided_at timestamptz,
  voided_by uuid,
  idempotency_key uuid NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, ir2_line_id) REFERENCES fiscal_ir2_lines(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, voided_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_adjustment_values_142 CHECK (
    fiscal_year BETWEEN 2000 AND 2100 AND amount > 0
    AND kind IN ('NON_DEDUCTIBLE_EXPENSE', 'DEPRECIATION_DIFFERENCE', 'EXEMPT_INCOME',
                 'NON_TAXABLE_INCOME', 'PRIOR_YEAR_LOSS', 'OTHER')
    AND direction IN ('POSITIVE', 'NEGATIVE') AND length(btrim(description)) >= 3
    AND status IN ('VALID', 'VOIDED')),
  CONSTRAINT fiscal_adjustment_void_142 CHECK (
    (status = 'VALID' AND void_reason IS NULL AND voided_at IS NULL AND voided_by IS NULL)
    OR (status = 'VOIDED' AND length(btrim(void_reason)) >= 3 AND voided_at IS NOT NULL AND voided_by IS NOT NULL))
);

-- Depreciación en libros frente a la fiscal (categorías 1, 2 y 3 de la DGII),
-- por activo y ejercicio. La diferencia es un ajuste derivado, no un asiento.
CREATE TABLE IF NOT EXISTS fiscal_depreciation_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  fiscal_year smallint NOT NULL,
  asset_reference varchar(80) NOT NULL,
  asset_description varchar(300) NOT NULL,
  dgii_category smallint NOT NULL,
  account_id uuid,
  book_depreciation numeric(18,2) NOT NULL,
  fiscal_depreciation numeric(18,2) NOT NULL,
  difference numeric(18,2) GENERATED ALWAYS AS (book_depreciation - fiscal_depreciation) STORED,
  status varchar(8) NOT NULL DEFAULT 'VALID',
  void_reason varchar(500),
  voided_at timestamptz,
  voided_by uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, voided_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_depreciation_values_142 CHECK (
    fiscal_year BETWEEN 2000 AND 2100 AND dgii_category IN (1, 2, 3)
    AND book_depreciation >= 0 AND fiscal_depreciation >= 0
    AND length(btrim(asset_reference)) > 0 AND length(btrim(asset_description)) > 0
    AND status IN ('VALID', 'VOIDED')),
  CONSTRAINT fiscal_depreciation_void_142 CHECK (
    (status = 'VALID' AND void_reason IS NULL AND voided_at IS NULL AND voided_by IS NULL)
    OR (status = 'VOIDED' AND length(btrim(void_reason)) >= 3 AND voided_at IS NOT NULL AND voided_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_depreciation_one_valid_142 ON fiscal_depreciation_entries(tenant_id, fiscal_year, asset_reference)
  WHERE status = 'VALID';

-- Gastos no deducibles por regla: porcentaje de una cuenta de gasto.
CREATE TABLE IF NOT EXISTS fiscal_nondeductible_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  version integer NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'ACTIVE',
  percent numeric(7,4) NOT NULL,
  reason varchar(500) NOT NULL,
  from_fiscal_year smallint NOT NULL,
  change_reason varchar(500) NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  superseded_at timestamptz,
  superseded_by uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, account_id, version),
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, superseded_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fiscal_nondeductible_values_142 CHECK (
    version > 0 AND status IN ('ACTIVE', 'SUPERSEDED') AND percent > 0 AND percent <= 100
    AND from_fiscal_year BETWEEN 2000 AND 2100
    AND length(btrim(reason)) >= 3 AND length(btrim(change_reason)) >= 3),
  CONSTRAINT fiscal_nondeductible_status_142 CHECK (
    (status = 'ACTIVE' AND superseded_at IS NULL AND superseded_by IS NULL)
    OR (status = 'SUPERSEDED' AND superseded_at IS NOT NULL AND superseded_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_nondeductible_one_active_142 ON fiscal_nondeductible_rules(tenant_id, account_id)
  WHERE status = 'ACTIVE';

CREATE OR REPLACE FUNCTION fiscal_nondeductible_insert_guard_142() RETURNS trigger AS $$
DECLARE siguiente integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM accounting_chart_of_accounts
                  WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id
                    AND account_type = 'EXPENSE' AND allows_posting) THEN
    RAISE EXCEPTION 'FISCAL_NONDEDUCTIBLE_ACCOUNT_INVALID' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fiscal_nondeductible:' || NEW.tenant_id::text || ':' || NEW.account_id::text, 142));
  SELECT coalesce(max(version), 0) + 1 INTO siguiente FROM fiscal_nondeductible_rules
   WHERE tenant_id = NEW.tenant_id AND account_id = NEW.account_id;
  IF NEW.version IS DISTINCT FROM siguiente OR NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'FISCAL_CONFIGURATION_VERSION_INVALID' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_nondeductible_insert_guard_142 BEFORE INSERT ON fiscal_nondeductible_rules
  FOR EACH ROW EXECUTE FUNCTION fiscal_nondeductible_insert_guard_142();
CREATE OR REPLACE TRIGGER fiscal_nondeductible_versioned_142 BEFORE UPDATE OR DELETE ON fiscal_nondeductible_rules
  FOR EACH ROW EXECUTE FUNCTION fiscal_versioned_guard_142();

-- Ajustes y depreciación: solo se anulan, y nada entra a un ejercicio presentado.
CREATE OR REPLACE FUNCTION fiscal_year_fact_guard_142() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF fiscal_year_filed_142(NEW.tenant_id, NEW.fiscal_year) THEN
    RAISE EXCEPTION 'FISCAL_PERIOD_FILED' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND (
       (to_jsonb(NEW) - ARRAY['status', 'void_reason', 'voided_at', 'voided_by', 'difference'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'void_reason', 'voided_at', 'voided_by', 'difference'])
       OR OLD.status <> 'VALID' OR NEW.status <> 'VOIDED') THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.status <> 'VALID' THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER fiscal_adjustment_guard_142 BEFORE INSERT OR UPDATE OR DELETE ON fiscal_adjustments
  FOR EACH ROW EXECUTE FUNCTION fiscal_year_fact_guard_142();
CREATE OR REPLACE TRIGGER fiscal_depreciation_guard_142 BEFORE INSERT OR UPDATE OR DELETE ON fiscal_depreciation_entries
  FOR EACH ROW EXECUTE FUNCTION fiscal_year_fact_guard_142();

-- ---------------------------------------------------------------------------
-- 7. Aislamiento por empresa y siembra de las empresas existentes.
-- ---------------------------------------------------------------------------
DO $$ DECLARE relation_name text; BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'fiscal_tax_profiles', 'fiscal_tax_codes', 'fiscal_charge_tax_rules', 'fiscal_tax_account_mappings',
    'fiscal_ncf_sequences', 'fiscal_report_exports', 'fiscal_documents', 'fiscal_document_lines',
    'fiscal_ncf_voids', 'fiscal_ir2_lines', 'fiscal_ir2_account_mappings', 'fiscal_adjustments',
    'fiscal_depreciation_entries', 'fiscal_nondeductible_rules'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', relation_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))', relation_name);
  END LOOP;
END $$;

DO $$ DECLARE empresa uuid; BEGIN
  FOR empresa IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa::text, true);
    PERFORM fiscal_seed_defaults_142(empresa);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

INSERT INTO schema_migrations(version, name) VALUES (142, 'dominican_tax_layer') ON CONFLICT (version) DO NOTHING;
COMMIT;
