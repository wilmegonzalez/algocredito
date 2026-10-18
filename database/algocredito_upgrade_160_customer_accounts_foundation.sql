-- Cuentas de Clientes, fase 1: infraestructura de productos y cuentas.
-- Sin dinero: no hay saldos, movimientos, retenciones con efecto, depósitos,
-- retiros, transferencias ni pagos. No toca préstamos, pagos, caja,
-- contabilidad, recibos ni el plan de cuentas. Las tablas existentes solo
-- reciben la lista ampliada de módulos de numeración y una purga de auditoría
-- que conserva más eventos, nunca menos.
\set ON_ERROR_STOP on
BEGIN;

-- 1. Catálogos de plataforma (globales, sin tenant). El runtime solo los lee;
--    cambiar su contenido exige una migración.
CREATE TABLE IF NOT EXISTS account_regulatory_classes (
  code varchar(24) PRIMARY KEY
    CHECK (code IN ('DEPOSIT_TAKING','CUSTOMER_BALANCE','INTERNAL_ONLY')),
  label varchar(80) NOT NULL,
  requires_authorization boolean NOT NULL
);
INSERT INTO account_regulatory_classes(code,label,requires_authorization) VALUES
  ('DEPOSIT_TAKING','Captación de depósitos',true),
  ('CUSTOMER_BALANCE','Saldos de clientes por operaciones propias',true),
  ('INTERNAL_ONLY','Cuentas internas de la empresa',false)
ON CONFLICT (code) DO NOTHING;
COMMENT ON TABLE account_regulatory_classes IS
  'Clases regulatorias de Cuentas de Clientes. La capacidad técnica no autoriza: las clases con requires_authorization exigen una autorización vigente registrada por la plataforma.';

CREATE TABLE IF NOT EXISTS account_product_types (
  code varchar(24) PRIMARY KEY CHECK (code IN (
    'SAVINGS_DEMAND','CUSTOMER_BALANCE','CURRENT_ACCOUNT','TERM_DEPOSIT','INTERNAL_ACCOUNT')),
  label varchar(80) NOT NULL,
  regulatory_class varchar(24) NOT NULL REFERENCES account_regulatory_classes(code),
  family char(3) NOT NULL UNIQUE CHECK (family IN ('AHO','SAF','CTE','DPF','INT')),
  numbering_module varchar(16) NOT NULL UNIQUE CHECK (numbering_module IN (
    'ACCOUNT_SAVINGS','ACCOUNT_BALANCE','ACCOUNT_CURRENT','ACCOUNT_TERM','ACCOUNT_INTERNAL')),
  allowed_currencies varchar(3)[] NOT NULL CHECK (cardinality(allowed_currencies) >= 1),
  is_available boolean NOT NULL DEFAULT false,
  has_holders boolean NOT NULL,
  max_primary_holders smallint NOT NULL CHECK (max_primary_holders BETWEEN 0 AND 1),
  allows_customer_credit boolean NOT NULL,
  allows_customer_debit boolean NOT NULL,
  allows_overdraft boolean NOT NULL,
  has_maturity boolean NOT NULL,
  accrues_interest boolean NOT NULL,
  CHECK (has_holders = (max_primary_holders = 1))
);
INSERT INTO account_product_types(code,label,regulatory_class,family,numbering_module,
  allowed_currencies,is_available,has_holders,max_primary_holders,allows_customer_credit,
  allows_customer_debit,allows_overdraft,has_maturity,accrues_interest) VALUES
  ('SAVINGS_DEMAND','Ahorro a la vista','DEPOSIT_TAKING','AHO','ACCOUNT_SAVINGS',ARRAY['DOP'],true,true,1,true,true,false,false,true),
  ('CUSTOMER_BALANCE','Saldo a favor','CUSTOMER_BALANCE','SAF','ACCOUNT_BALANCE',ARRAY['DOP'],false,true,1,true,true,false,false,false),
  ('CURRENT_ACCOUNT','Cuenta corriente','DEPOSIT_TAKING','CTE','ACCOUNT_CURRENT',ARRAY['DOP'],false,true,1,true,true,true,false,false),
  ('TERM_DEPOSIT','Depósito a plazo','DEPOSIT_TAKING','DPF','ACCOUNT_TERM',ARRAY['DOP'],false,true,1,true,false,false,true,true),
  ('INTERNAL_ACCOUNT','Cuenta interna','INTERNAL_ONLY','INT','ACCOUNT_INTERNAL',ARRAY['DOP'],false,false,0,true,true,false,false,false)
ON CONFLICT (code) DO NOTHING;
COMMENT ON TABLE account_product_types IS
  'Tipos de producto de Cuentas de Clientes (capacidades técnicas). Solo SAVINGS_DEMAND está disponible en la fase 1; los demás quedan reservados.';

CREATE OR REPLACE FUNCTION account_catalog_immutable_160() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'ACCOUNT_CATALOG_IMMUTABLE' USING ERRCODE = '23514';
END $$;
DROP TRIGGER IF EXISTS account_regulatory_classes_immutable_160 ON account_regulatory_classes;
CREATE TRIGGER account_regulatory_classes_immutable_160 BEFORE UPDATE OR DELETE ON account_regulatory_classes
  FOR EACH ROW EXECUTE FUNCTION account_catalog_immutable_160();
DROP TRIGGER IF EXISTS account_product_types_immutable_160 ON account_product_types;
CREATE TRIGGER account_product_types_immutable_160 BEFORE UPDATE OR DELETE ON account_product_types
  FOR EACH ROW EXECUTE FUNCTION account_catalog_immutable_160();

-- Guarda genérica de solo añadir para las historias de esta migración.
CREATE OR REPLACE FUNCTION account_history_append_only_160() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
END $$;

-- 2. Autorizaciones legales por clase (registradas por la plataforma).
CREATE TABLE IF NOT EXISTS account_regulatory_authorizations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  regulatory_class varchar(24) NOT NULL REFERENCES account_regulatory_classes(code),
  sequence integer NOT NULL CHECK (sequence >= 1),
  action varchar(12) NOT NULL CHECK (action IN ('GRANTED','SUSPENDED','REINSTATED','REVOKED')),
  authority varchar(120) NOT NULL CHECK (length(btrim(authority)) >= 2),
  license_reference varchar(120) NOT NULL CHECK (length(btrim(license_reference)) >= 1),
  scope_note varchar(500),
  valid_from date NOT NULL,
  valid_until date,
  evidence_sha256 char(64) NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  evidence_reference varchar(200),
  platform_client_id varchar(120) NOT NULL,
  platform_actor_id varchar(120) NOT NULL,
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) >= 3),
  correlation_id varchar(120),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, regulatory_class, sequence),
  CHECK (valid_until IS NULL OR valid_until >= valid_from)
);
COMMENT ON TABLE account_regulatory_authorizations IS
  'Historia de autorizaciones legales por clase regulatoria. Solo la función account_authorization_record_160, invocada por la API interna firmada de la plataforma, la escribe. Un tenant nunca se autoriza a sí mismo.';

-- Vigente: última fila de la clase, GRANTED o REINSTATED, y la fecha local de
-- la empresa dentro de la vigencia. Clases sin requisito: siempre vigentes.
CREATE OR REPLACE FUNCTION account_class_authorized_160(p_tenant uuid, p_class varchar)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE
    WHEN NOT (SELECT requires_authorization FROM public.account_regulatory_classes WHERE code = p_class) THEN true
    ELSE COALESCE((
      SELECT last.action IN ('GRANTED','REINSTATED')
         AND last.valid_from <= local_day.today
         AND (last.valid_until IS NULL OR last.valid_until >= local_day.today)
        FROM (SELECT a.action, a.valid_from, a.valid_until
                FROM public.account_regulatory_authorizations a
               WHERE a.tenant_id = p_tenant AND a.regulatory_class = p_class
               ORDER BY a.sequence DESC LIMIT 1) last
       CROSS JOIN (SELECT (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date AS today
                     FROM public.organizations o WHERE o.id = p_tenant) local_day
    ), false)
  END
$$;

CREATE OR REPLACE FUNCTION account_authorization_record_160(
  p_tenant uuid, p_class varchar, p_action varchar, p_authority varchar,
  p_license varchar, p_scope varchar, p_valid_from date, p_valid_until date,
  p_evidence_sha256 char, p_evidence_reference varchar, p_client varchar,
  p_actor varchar, p_reason varchar, p_correlation varchar
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  previous record;
  new_id uuid;
BEGIN
  IF p_tenant IS NULL OR p_tenant IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_TENANT_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.account_regulatory_classes WHERE code = p_class AND requires_authorization) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_CLASS_INVALID' USING ERRCODE = '23514';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account-authorization:' || p_tenant || ':' || p_class, 160));
  SELECT * INTO previous FROM public.account_regulatory_authorizations
   WHERE tenant_id = p_tenant AND regulatory_class = p_class ORDER BY sequence DESC LIMIT 1;
  IF p_action = 'GRANTED' THEN
    NULL; -- Un otorgamiento nuevo (renovación incluida) reemplaza al anterior.
  ELSIF previous IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_NOT_GRANTED' USING ERRCODE = '23514';
  ELSIF p_action = 'SUSPENDED' AND previous.action NOT IN ('GRANTED','REINSTATED') THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_TRANSITION_INVALID' USING ERRCODE = '23514';
  ELSIF p_action = 'REINSTATED' AND previous.action <> 'SUSPENDED' THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_TRANSITION_INVALID' USING ERRCODE = '23514';
  ELSIF p_action = 'REVOKED' AND previous.action = 'REVOKED' THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_TRANSITION_INVALID' USING ERRCODE = '23514';
  ELSIF p_action NOT IN ('SUSPENDED','REINSTATED','REVOKED') THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_TRANSITION_INVALID' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.account_regulatory_authorizations(
    tenant_id, regulatory_class, sequence, action, authority, license_reference, scope_note,
    valid_from, valid_until, evidence_sha256, evidence_reference, platform_client_id,
    platform_actor_id, reason, correlation_id)
  VALUES (
    p_tenant, p_class, COALESCE(previous.sequence, 0) + 1, p_action,
    CASE WHEN p_action = 'GRANTED' THEN p_authority ELSE previous.authority END,
    CASE WHEN p_action = 'GRANTED' THEN p_license ELSE previous.license_reference END,
    CASE WHEN p_action = 'GRANTED' THEN p_scope ELSE previous.scope_note END,
    CASE WHEN p_action = 'GRANTED' THEN p_valid_from ELSE previous.valid_from END,
    CASE WHEN p_action = 'GRANTED' THEN p_valid_until ELSE previous.valid_until END,
    CASE WHEN p_action = 'GRANTED' THEN p_evidence_sha256 ELSE previous.evidence_sha256 END,
    CASE WHEN p_action = 'GRANTED' THEN p_evidence_reference ELSE previous.evidence_reference END,
    p_client, p_actor, p_reason, p_correlation)
  RETURNING id INTO new_id;
  RETURN new_id;
END $$;

-- Ninguna sesión hereda EXECUTE por PUBLIC; el runtime lo recibe explícitamente
-- y solo la ruta interna firmada de la plataforma lo invoca.
REVOKE ALL ON FUNCTION account_authorization_record_160(uuid, varchar, varchar, varchar, varchar, varchar, date, date, char, varchar, varchar, varchar, varchar, varchar) FROM PUBLIC;

-- 3. Nomenclatura configurable (solo presentación).
CREATE TABLE IF NOT EXISTS tenant_terminology (
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  term_key varchar(32) NOT NULL CHECK (term_key IN (
    'client.singular','client.plural','account.singular','account.plural',
    'holder.singular','holder.plural','authorized.singular','authorized.plural')),
  label varchar(40) NOT NULL CHECK (length(btrim(label)) >= 1 AND label !~ '[<>{}]'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, term_key),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships(tenant_id, user_id)
);
COMMENT ON TABLE tenant_terminology IS
  'Etiquetas visibles por empresa. No cambian modelos, códigos, permisos ni auditoría.';

-- 4. Perfil de cumplimiento del cliente (reutiliza clients y sus documentos).
CREATE TABLE IF NOT EXISTS client_compliance_profiles (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  client_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  nationality char(2) NOT NULL CHECK (nationality ~ '^[A-Z]{2}$'),
  residence_country char(2) NOT NULL CHECK (residence_country ~ '^[A-Z]{2}$'),
  pep_status varchar(12) NOT NULL CHECK (pep_status IN ('NOT_PEP','PEP','PEP_RELATED','UNKNOWN')),
  economic_activity varchar(160) NOT NULL CHECK (length(btrim(economic_activity)) >= 2),
  source_of_funds varchar(16) NOT NULL CHECK (source_of_funds IN (
    'SALARY','BUSINESS','REMITTANCES','PENSION','SAVINGS','OTHER')),
  source_of_funds_detail varchar(500),
  expected_monthly_band varchar(16) NOT NULL CHECK (expected_monthly_band IN (
    'UP_TO_25K','UP_TO_100K','UP_TO_500K','OVER_500K')),
  risk_rating varchar(8) NOT NULL CHECK (risk_rating IN ('LOW','MEDIUM','HIGH')),
  due_diligence_level varchar(12) NOT NULL CHECK (due_diligence_level IN ('SIMPLIFIED','STANDARD','ENHANCED')),
  identity_document_id uuid,
  notes varchar(1000),
  next_review_on date NOT NULL,
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, client_id, version),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, identity_document_id) REFERENCES client_identity_documents(tenant_id, id),
  FOREIGN KEY (tenant_id, prepared_by) REFERENCES memberships(tenant_id, user_id),
  CHECK (source_of_funds <> 'OTHER' OR length(btrim(COALESCE(source_of_funds_detail, ''))) >= 3),
  CHECK (pep_status NOT IN ('PEP','PEP_RELATED') OR due_diligence_level = 'ENHANCED'),
  CHECK (risk_rating <> 'HIGH' OR due_diligence_level = 'ENHANCED')
);
CREATE TABLE IF NOT EXISTS client_compliance_reviews (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  profile_id uuid NOT NULL,
  decision varchar(10) NOT NULL CHECK (decision IN ('APPROVED','RETURNED')),
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) >= 3),
  reviewed_by uuid NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, profile_id),
  FOREIGN KEY (tenant_id, profile_id) REFERENCES client_compliance_profiles(tenant_id, id),
  FOREIGN KEY (tenant_id, reviewed_by) REFERENCES memberships(tenant_id, user_id)
);

CREATE OR REPLACE FUNCTION client_compliance_profile_guard_160() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF NEW.identity_document_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.client_identity_documents d
     WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.identity_document_id AND d.client_id = NEW.client_id) THEN
    RAISE EXCEPTION 'CLIENT_COMPLIANCE_DOCUMENT_MISMATCH' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS client_compliance_profile_guard_160 ON client_compliance_profiles;
CREATE TRIGGER client_compliance_profile_guard_160 BEFORE INSERT ON client_compliance_profiles
  FOR EACH ROW EXECUTE FUNCTION client_compliance_profile_guard_160();

CREATE OR REPLACE FUNCTION client_compliance_review_guard_160() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.client_compliance_profiles p
              WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.profile_id AND p.prepared_by = NEW.reviewed_by) THEN
    RAISE EXCEPTION 'CLIENT_COMPLIANCE_SELF_REVIEW' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS client_compliance_review_guard_160 ON client_compliance_reviews;
CREATE TRIGGER client_compliance_review_guard_160 BEFORE INSERT ON client_compliance_reviews
  FOR EACH ROW EXECUTE FUNCTION client_compliance_review_guard_160();

-- 5. Afiliación opcional (socio, miembro o asociado).
CREATE TABLE IF NOT EXISTS party_affiliations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  client_id uuid NOT NULL,
  affiliation_type varchar(12) NOT NULL CHECK (affiliation_type IN ('MEMBER')),
  member_reference varchar(60),
  status varchar(8) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ENDED')),
  started_on date NOT NULL,
  ended_on date,
  ended_reason varchar(1000),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_by uuid,
  ended_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, ended_by) REFERENCES memberships(tenant_id, user_id),
  CHECK ((status = 'ENDED') = (ended_on IS NOT NULL AND ended_by IS NOT NULL AND ended_at IS NOT NULL
         AND length(btrim(COALESCE(ended_reason, ''))) >= 3)),
  CHECK (ended_on IS NULL OR ended_on >= started_on)
);
CREATE UNIQUE INDEX IF NOT EXISTS party_affiliations_one_active_160
  ON party_affiliations (tenant_id, client_id, affiliation_type) WHERE status = 'ACTIVE';

CREATE OR REPLACE FUNCTION party_affiliation_guard_160() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  -- Solo ACTIVE -> ENDED, una vez, sin cambiar la identidad de la afiliación.
  IF OLD.status <> 'ACTIVE' OR NEW.status <> 'ENDED'
     OR (NEW.id, NEW.tenant_id, NEW.client_id, NEW.affiliation_type, NEW.member_reference, NEW.started_on, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM
        (OLD.id, OLD.tenant_id, OLD.client_id, OLD.affiliation_type, OLD.member_reference, OLD.started_on, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS party_affiliation_guard_160 ON party_affiliations;
CREATE TRIGGER party_affiliation_guard_160 BEFORE UPDATE OR DELETE ON party_affiliations
  FOR EACH ROW EXECUTE FUNCTION party_affiliation_guard_160();

-- 6. Productos de la empresa y versiones inmutables.
CREATE TABLE IF NOT EXISTS account_products (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code varchar(24) NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,22}[A-Z0-9]$'),
  product_type varchar(24) NOT NULL REFERENCES account_product_types(code),
  status varchar(8) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  current_version integer NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS account_product_versions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  name varchar(120) NOT NULL CHECK (length(btrim(name)) >= 2),
  description varchar(1000),
  currency char(3) NOT NULL CHECK (currency = 'DOP'),
  requires_affiliation boolean NOT NULL DEFAULT false,
  affiliation_type varchar(12) CHECK (affiliation_type IS NULL OR affiliation_type IN ('MEMBER')),
  min_due_diligence_level varchar(12) CHECK (min_due_diligence_level IS NULL
    OR min_due_diligence_level IN ('SIMPLIFIED','STANDARD','ENHANCED')),
  requires_identity_document boolean NOT NULL DEFAULT true,
  requires_opening_approval boolean NOT NULL DEFAULT true,
  max_accounts_per_client smallint CHECK (max_accounts_per_client IS NULL OR max_accounts_per_client BETWEEN 1 AND 99),
  -- Parámetros del futuro motor de movimientos: se guardan, no operan.
  min_opening_amount numeric(18,2) CHECK (min_opening_amount IS NULL OR min_opening_amount >= 0),
  min_balance numeric(18,2) CHECK (min_balance IS NULL OR min_balance >= 0),
  max_withdrawal_per_operation numeric(18,2) CHECK (max_withdrawal_per_operation IS NULL OR max_withdrawal_per_operation > 0),
  max_withdrawal_per_day numeric(18,2) CHECK (max_withdrawal_per_day IS NULL OR max_withdrawal_per_day > 0),
  dual_control_threshold numeric(18,2) CHECK (dual_control_threshold IS NULL OR dual_control_threshold > 0),
  dormancy_days integer CHECK (dormancy_days IS NULL OR dormancy_days BETWEEN 30 AND 3650),
  -- Bloqueados en la fase 1: sin interés, comisiones ni sobregiro.
  interest_rate numeric(9,6) CHECK (interest_rate IS NULL),
  overdraft_limit numeric(18,2) NOT NULL DEFAULT 0 CHECK (overdraft_limit = 0),
  change_reason varchar(1000) NOT NULL CHECK (length(btrim(change_reason)) >= 3),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, version),
  FOREIGN KEY (tenant_id, product_id) REFERENCES account_products(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  CHECK (requires_affiliation = (affiliation_type IS NOT NULL))
);

CREATE OR REPLACE FUNCTION account_product_version_guard_160() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  kind record;
BEGIN
  SELECT t.* INTO kind FROM public.account_products p
    JOIN public.account_product_types t ON t.code = p.product_type
   WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.product_id;
  IF NOT kind.is_available THEN
    RAISE EXCEPTION 'ACCOUNT_PRODUCT_TYPE_UNAVAILABLE' USING ERRCODE = '23514';
  END IF;
  IF NOT (NEW.currency = ANY (kind.allowed_currencies)) THEN
    RAISE EXCEPTION 'ACCOUNT_PRODUCT_CURRENCY_INVALID' USING ERRCODE = '23514';
  END IF;
  -- Un producto puede restringir su tipo, nunca ampliarlo.
  IF (NOT kind.allows_customer_debit AND (NEW.max_withdrawal_per_operation IS NOT NULL OR NEW.max_withdrawal_per_day IS NOT NULL))
     OR (NOT kind.accrues_interest AND NEW.interest_rate IS NOT NULL)
     OR (NOT kind.allows_overdraft AND NEW.overdraft_limit <> 0) THEN
    RAISE EXCEPTION 'ACCOUNT_PRODUCT_EXCEEDS_TYPE' USING ERRCODE = '23514';
  END IF;
  IF kind.regulatory_class = 'DEPOSIT_TAKING' AND NOT NEW.requires_opening_approval THEN
    RAISE EXCEPTION 'ACCOUNT_PRODUCT_APPROVAL_REQUIRED' USING ERRCODE = '23514';
  END IF;
  IF NOT public.account_class_authorized_160(NEW.tenant_id, kind.regulatory_class) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REQUIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_product_version_guard_160 ON account_product_versions;
CREATE TRIGGER account_product_version_guard_160 BEFORE INSERT ON account_product_versions
  FOR EACH ROW EXECUTE FUNCTION account_product_version_guard_160();
DROP TRIGGER IF EXISTS account_product_versions_immutable_160 ON account_product_versions;
CREATE TRIGGER account_product_versions_immutable_160 BEFORE UPDATE OR DELETE ON account_product_versions
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();

CREATE OR REPLACE FUNCTION account_product_guard_160() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.code, NEW.product_type, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.code, OLD.product_type, OLD.created_by, OLD.created_at)
     OR NEW.current_version < OLD.current_version THEN
    RAISE EXCEPTION 'ACCOUNT_PRODUCT_IDENTITY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW.current_version > 0 AND NOT EXISTS (SELECT 1 FROM account_product_versions v
       WHERE v.tenant_id = NEW.tenant_id AND v.product_id = NEW.id AND v.version = NEW.current_version) THEN
    RAISE EXCEPTION 'ACCOUNT_PRODUCT_VERSION_MISSING' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_product_guard_160 ON account_products;
CREATE TRIGGER account_product_guard_160 BEFORE UPDATE OR DELETE ON account_products
  FOR EACH ROW EXECUTE FUNCTION account_product_guard_160();

-- 7. Cuentas, partes e historia. Sin columna de saldo: no hay motor.
CREATE TABLE IF NOT EXISTS customer_accounts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL,
  product_version_id uuid NOT NULL,
  product_type varchar(24) NOT NULL REFERENCES account_product_types(code),
  currency char(3) NOT NULL CHECK (currency = 'DOP'),
  branch_id uuid NOT NULL,
  account_number varchar(32),
  status varchar(18) NOT NULL DEFAULT 'PENDING_APPROVAL'
    CHECK (status IN ('PENDING_APPROVAL','ACTIVE','SUSPENDED','REJECTED','CLOSED')),
  restriction varchar(10) NOT NULL DEFAULT 'NONE'
    CHECK (restriction IN ('NONE','NO_DEBITS','NO_CREDITS','TOTAL')),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  request_reason varchar(1000),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason varchar(1000),
  activated_at timestamptz,
  closed_by uuid,
  closed_at timestamptz,
  close_reason varchar(1000),
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, account_number),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, product_id) REFERENCES account_products(tenant_id, id),
  FOREIGN KEY (tenant_id, product_version_id) REFERENCES account_product_versions(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, closed_by) REFERENCES memberships(tenant_id, user_id),
  CHECK ((status IN ('PENDING_APPROVAL','REJECTED')) = (account_number IS NULL)),
  CHECK ((status = 'PENDING_APPROVAL') = (decided_at IS NULL)),
  CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL)),
  CHECK (status NOT IN ('PENDING_APPROVAL','REJECTED') OR restriction = 'NONE')
);
COMMENT ON TABLE customer_accounts IS
  'Cuentas de Clientes (fase 1). No guardan saldo ni movimientos: el motor de movimientos se diseñará con la contabilidad existente. El número comercial se asigna al activar y no cambia.';
CREATE INDEX IF NOT EXISTS customer_accounts_status_160 ON customer_accounts (tenant_id, status, requested_at DESC);
CREATE INDEX IF NOT EXISTS customer_accounts_branch_160 ON customer_accounts (tenant_id, branch_id);

CREATE TABLE IF NOT EXISTS customer_account_parties (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  client_id uuid NOT NULL,
  role varchar(18) NOT NULL CHECK (role IN ('PRIMARY_HOLDER','AUTHORIZED_SIGNER')),
  valid_from timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  valid_until timestamptz,
  created_by uuid NOT NULL,
  reason varchar(1000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  -- Fase 1: los autorizados existen en el modelo, pero no se registran hasta
  -- definir su alcance y su verificación.
  CHECK (role = 'PRIMARY_HOLDER'),
  CHECK (valid_until IS NULL OR valid_until > valid_from)
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_one_primary_holder_160
  ON customer_account_parties (tenant_id, account_id) WHERE role = 'PRIMARY_HOLDER' AND valid_until IS NULL;
CREATE INDEX IF NOT EXISTS customer_account_parties_client_160 ON customer_account_parties (tenant_id, client_id);

CREATE TABLE IF NOT EXISTS customer_account_status_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  event_type varchar(12) NOT NULL CHECK (event_type IN (
    'REQUESTED','APPROVED','REJECTED','SUSPENDED','REACTIVATED','RESTRICTED','CLOSED')),
  previous_status varchar(18),
  new_status varchar(18) NOT NULL,
  previous_restriction varchar(10),
  new_restriction varchar(10) NOT NULL,
  actor_id uuid NOT NULL,
  reason varchar(1000),
  correlation_id varchar(120),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS customer_account_status_events_account_160
  ON customer_account_status_events (tenant_id, account_id, created_at);

-- Titular: cliente aprobado, vigente, del mismo tenant; cuenta pendiente al
-- registrarse (la titularidad nace con la solicitud).
CREATE OR REPLACE FUNCTION customer_account_party_guard_160() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.client_id
                  AND c.approval_status = 'APPROVED' AND NOT c.is_archived AND NOT c.is_anonymized) THEN
    RAISE EXCEPTION 'ACCOUNT_HOLDER_NOT_ELIGIBLE' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customer_accounts a WHERE a.tenant_id = NEW.tenant_id
                  AND a.id = NEW.account_id AND a.status = 'PENDING_APPROVAL') THEN
    RAISE EXCEPTION 'ACCOUNT_HOLDER_LOCKED' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_party_guard_160 ON customer_account_parties;
CREATE TRIGGER customer_account_party_guard_160 BEFORE INSERT ON customer_account_parties
  FOR EACH ROW EXECUTE FUNCTION customer_account_party_guard_160();
DROP TRIGGER IF EXISTS customer_account_parties_immutable_160 ON customer_account_parties;
CREATE TRIGGER customer_account_parties_immutable_160 BEFORE UPDATE OR DELETE ON customer_account_parties
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS customer_account_status_events_immutable_160 ON customer_account_status_events;
CREATE TRIGGER customer_account_status_events_immutable_160 BEFORE UPDATE OR DELETE ON customer_account_status_events
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();

-- Solicitud: producto activo, versión vigente, tipo disponible y autorización
-- de la clase. La titularidad se exige al confirmar la transacción.
CREATE OR REPLACE FUNCTION customer_account_insert_guard_160() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  product record;
BEGIN
  SELECT p.status, p.product_type, p.current_version, v.id AS version_id, v.version, v.currency,
         t.is_available, t.regulatory_class
    INTO product
    FROM public.account_products p
    JOIN public.account_product_versions v ON v.tenant_id = p.tenant_id AND v.product_id = p.id
    JOIN public.account_product_types t ON t.code = p.product_type
   WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.product_id AND v.id = NEW.product_version_id;
  IF product IS NULL OR product.status <> 'ACTIVE' OR product.version <> product.current_version
     OR NOT product.is_available OR product.product_type <> NEW.product_type OR product.currency <> NEW.currency THEN
    RAISE EXCEPTION 'ACCOUNT_PRODUCT_NOT_OPENABLE' USING ERRCODE = '23514';
  END IF;
  IF NOT public.account_class_authorized_160(NEW.tenant_id, product.regulatory_class) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REQUIRED' USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> 'PENDING_APPROVAL' OR NEW.account_number IS NOT NULL OR NEW.version <> 1 THEN
    RAISE EXCEPTION 'ACCOUNT_REQUEST_INVALID' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_insert_guard_160 ON customer_accounts;
CREATE TRIGGER customer_account_insert_guard_160 BEFORE INSERT ON customer_accounts
  FOR EACH ROW EXECUTE FUNCTION customer_account_insert_guard_160();

CREATE OR REPLACE FUNCTION customer_account_holder_required_160() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF (SELECT t.has_holders FROM public.account_product_types t WHERE t.code = NEW.product_type)
     AND NOT EXISTS (SELECT 1 FROM public.customer_account_parties p WHERE p.tenant_id = NEW.tenant_id
                      AND p.account_id = NEW.id AND p.role = 'PRIMARY_HOLDER' AND p.valid_until IS NULL) THEN
    RAISE EXCEPTION 'ACCOUNT_PRIMARY_HOLDER_REQUIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_holder_required_160 ON customer_accounts;
CREATE CONSTRAINT TRIGGER customer_account_holder_required_160 AFTER INSERT ON customer_accounts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_holder_required_160();

-- Transiciones, número sellado y segregación en la base.
CREATE OR REPLACE FUNCTION customer_account_update_guard_160() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  needs_approval boolean;
  class varchar;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.product_id, NEW.product_version_id, NEW.product_type, NEW.currency,
      NEW.branch_id, NEW.requested_by, NEW.requested_at, NEW.request_reason, NEW.idempotency_key, NEW.request_fingerprint)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.product_id, OLD.product_version_id, OLD.product_type, OLD.currency,
      OLD.branch_id, OLD.requested_by, OLD.requested_at, OLD.request_reason, OLD.idempotency_key, OLD.request_fingerprint) THEN
    RAISE EXCEPTION 'ACCOUNT_IDENTITY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF OLD.status IN ('REJECTED','CLOSED') THEN
    RAISE EXCEPTION 'ACCOUNT_STATUS_TERMINAL' USING ERRCODE = '23514';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_VERSION_INVALID' USING ERRCODE = '23514';
  END IF;
  IF OLD.account_number IS NOT NULL AND NEW.account_number IS DISTINCT FROM OLD.account_number THEN
    RAISE EXCEPTION 'ACCOUNT_NUMBER_SEALED' USING ERRCODE = '23514';
  END IF;
  IF OLD.decided_at IS NOT NULL AND (NEW.decided_by, NEW.decided_at, NEW.decision_reason, NEW.activated_at)
     IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_reason, OLD.activated_at) THEN
    RAISE EXCEPTION 'ACCOUNT_DECISION_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NOT (
       (OLD.status = 'PENDING_APPROVAL' AND NEW.status IN ('ACTIVE','REJECTED'))
    OR (OLD.status = 'ACTIVE' AND NEW.status IN ('ACTIVE','SUSPENDED','CLOSED'))
    OR (OLD.status = 'SUSPENDED' AND NEW.status IN ('SUSPENDED','ACTIVE','CLOSED'))
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_STATUS_TRANSITION_INVALID' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'PENDING_APPROVAL' THEN
    SELECT v.requires_opening_approval, t.regulatory_class INTO needs_approval, class
      FROM public.account_product_versions v
      JOIN public.account_products p ON p.tenant_id = v.tenant_id AND p.id = v.product_id
      JOIN public.account_product_types t ON t.code = p.product_type
     WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.product_version_id;
    IF NEW.decided_by IS NULL OR NEW.decided_at IS NULL
       OR (needs_approval AND NEW.decided_by = NEW.requested_by) THEN
      RAISE EXCEPTION 'ACCOUNT_SELF_APPROVAL_FORBIDDEN' USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'ACTIVE' AND (NEW.account_number IS NULL OR NEW.activated_at IS NULL
       OR NOT public.account_class_authorized_160(NEW.tenant_id, class)) THEN
      RAISE EXCEPTION 'ACCOUNT_ACTIVATION_INVALID' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.status = 'CLOSED' AND (NEW.closed_by IS NULL OR length(btrim(COALESCE(NEW.close_reason, ''))) < 3) THEN
    RAISE EXCEPTION 'ACCOUNT_CLOSE_INVALID' USING ERRCODE = '23514';
  END IF;
  IF OLD.closed_at IS NULL AND NEW.status <> 'CLOSED' AND NEW.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_CLOSE_INVALID' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_update_guard_160 ON customer_accounts;
CREATE TRIGGER customer_account_update_guard_160 BEFORE UPDATE OR DELETE ON customer_accounts
  FOR EACH ROW EXECUTE FUNCTION customer_account_update_guard_160();

-- Ninguna sentencia de vaciado masivo: historia y cuentas se conservan.
DROP TRIGGER IF EXISTS account_regulatory_classes_no_truncate_160 ON account_regulatory_classes;
CREATE TRIGGER account_regulatory_classes_no_truncate_160 BEFORE TRUNCATE ON account_regulatory_classes
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS account_product_types_no_truncate_160 ON account_product_types;
CREATE TRIGGER account_product_types_no_truncate_160 BEFORE TRUNCATE ON account_product_types
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS account_regulatory_authorizations_no_truncate_160 ON account_regulatory_authorizations;
CREATE TRIGGER account_regulatory_authorizations_no_truncate_160 BEFORE TRUNCATE ON account_regulatory_authorizations
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS client_compliance_profiles_no_truncate_160 ON client_compliance_profiles;
CREATE TRIGGER client_compliance_profiles_no_truncate_160 BEFORE TRUNCATE ON client_compliance_profiles
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS client_compliance_reviews_no_truncate_160 ON client_compliance_reviews;
CREATE TRIGGER client_compliance_reviews_no_truncate_160 BEFORE TRUNCATE ON client_compliance_reviews
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS party_affiliations_no_truncate_160 ON party_affiliations;
CREATE TRIGGER party_affiliations_no_truncate_160 BEFORE TRUNCATE ON party_affiliations
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS account_products_no_truncate_160 ON account_products;
CREATE TRIGGER account_products_no_truncate_160 BEFORE TRUNCATE ON account_products
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS account_product_versions_no_truncate_160 ON account_product_versions;
CREATE TRIGGER account_product_versions_no_truncate_160 BEFORE TRUNCATE ON account_product_versions
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS customer_accounts_no_truncate_160 ON customer_accounts;
CREATE TRIGGER customer_accounts_no_truncate_160 BEFORE TRUNCATE ON customer_accounts
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS customer_account_parties_no_truncate_160 ON customer_account_parties;
CREATE TRIGGER customer_account_parties_no_truncate_160 BEFORE TRUNCATE ON customer_account_parties
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS customer_account_status_events_no_truncate_160 ON customer_account_status_events;
CREATE TRIGGER customer_account_status_events_no_truncate_160 BEFORE TRUNCATE ON customer_account_status_events
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- Historia de solo añadir: autorizaciones, perfiles y revisiones.
DROP TRIGGER IF EXISTS account_regulatory_authorizations_immutable_160 ON account_regulatory_authorizations;
CREATE TRIGGER account_regulatory_authorizations_immutable_160 BEFORE UPDATE OR DELETE ON account_regulatory_authorizations
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS client_compliance_profiles_immutable_160 ON client_compliance_profiles;
CREATE TRIGGER client_compliance_profiles_immutable_160 BEFORE UPDATE OR DELETE ON client_compliance_profiles
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS client_compliance_reviews_immutable_160 ON client_compliance_reviews;
CREATE TRIGGER client_compliance_reviews_immutable_160 BEFORE UPDATE OR DELETE ON client_compliance_reviews
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();

-- 8. RLS por empresa en todas las tablas con tenant_id; sucursal en cuentas.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['account_regulatory_authorizations','tenant_terminology','client_compliance_profiles',
    'client_compliance_reviews','party_affiliations','account_products','account_product_versions',
    'customer_accounts','customer_account_parties','customer_account_status_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))', t);
  END LOOP;
END $$;
DROP POLICY IF EXISTS branch_scope_restriction_160 ON customer_accounts;
CREATE POLICY branch_scope_restriction_160 ON customer_accounts
  AS RESTRICTIVE
  USING (
    (SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
    OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
    OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[])
  )
  WITH CHECK (
    (SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
    OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
    OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[])
  );

-- 9. Cinco familias de numeración en el motor comercial existente.
ALTER TABLE commercial_numbering_formats DROP CONSTRAINT IF EXISTS commercial_numbering_formats_module_check;
ALTER TABLE commercial_numbering_formats ADD CONSTRAINT commercial_numbering_formats_module_check
 CHECK(module IN ('LOANS','CONTRACTS','RECEIPTS','EMPLOYEES','PAYROLL','CASH_INCOME','CASH_EGRESS',
   'ACCOUNT_SAVINGS','ACCOUNT_BALANCE','ACCOUNT_CURRENT','ACCOUNT_TERM','ACCOUNT_INTERNAL'));
ALTER TABLE commercial_numbering_issues DROP CONSTRAINT IF EXISTS commercial_numbering_issues_module_check;
ALTER TABLE commercial_numbering_issues ADD CONSTRAINT commercial_numbering_issues_module_check
 CHECK(module IN ('LOANS','CONTRACTS','RECEIPTS','EMPLOYEES','PAYROLL','CASH_INCOME','CASH_EGRESS',
   'ACCOUNT_SAVINGS','ACCOUNT_BALANCE','ACCOUNT_CURRENT','ACCOUNT_TERM','ACCOUNT_INTERNAL'));

-- 10. Retención: la purga de 24 meses deja de borrar la auditoría de cuentas y
--     de cumplimiento (se conserva como la contable). El resto no cambia.
CREATE OR REPLACE FUNCTION audit_purge_expired_147(target_tenant_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  deleted integer;
BEGIN
  IF target_tenant_id IS NULL
     OR target_tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'AUDIT_RETENTION_TENANT_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM public.audit_logs
   WHERE tenant_id = target_tenant_id
     AND created_at < CURRENT_TIMESTAMP - make_interval(months => public.audit_retention_months_147())
     AND NOT (action LIKE 'ACCOUNTING\_%' OR action LIKE 'FISCAL\_%' OR action LIKE 'LOAN\_CHARGE\_OFF\_%'
              OR entity_type LIKE 'accounting-%' OR entity_type LIKE 'fiscal-%'
              OR action LIKE 'ACCOUNT\_%' OR action LIKE 'CLIENT\_COMPLIANCE\_%'
              OR entity_type LIKE 'customer-account%' OR entity_type LIKE 'account-%'
              OR entity_type LIKE 'client-compliance%');
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END $$;

INSERT INTO schema_migrations(version,name) VALUES(160,'customer_accounts_foundation') ON CONFLICT(version) DO NOTHING;
COMMIT;
