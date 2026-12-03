-- migration-window: maintenance
\set ON_ERROR_STOP on
-- 197: Compliance C1. Perfil regulatorio versionado, gobierno del oficial de
-- cumplimiento, políticas, evidencias, conservación de 10 años y la barrera
-- confidencial que protegerá casos y ROS (Ley 155-17 arts. 43, 44, 63, 69.h).
-- No toca préstamos, pagos, Caja, contabilidad ni el KYC existente (160).
BEGIN;

-- Catálogos globales, publicados por migración. El runtime solo los lee.
CREATE TABLE IF NOT EXISTS public.compliance_supervisors (
  jurisdiction char(2) NOT NULL CHECK (jurisdiction ~ '^[A-Z]{2}$'),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_]{2,40}$'),
  name text NOT NULL,
  scope text NOT NULL,
  legal_reference text NOT NULL,
  PRIMARY KEY (jurisdiction, code)
);
CREATE TABLE IF NOT EXISTS public.compliance_institution_types (
  jurisdiction char(2) NOT NULL CHECK (jurisdiction ~ '^[A-Z]{2}$'),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_]{2,40}$'),
  label text NOT NULL,
  -- LISTED: aparece expresamente como sujeto obligado. NOT_LISTED: la ley no lo
  -- nombra; ni obligado ni exento por defecto: la institución lo determina.
  statutory_status text NOT NULL CHECK (statutory_status IN ('LISTED','NOT_LISTED')),
  supervisor_code text,
  legal_reference text NOT NULL,
  verification_status text NOT NULL CHECK (verification_status IN ('VERIFIED','PENDING_CONFIRMATION')),
  note text NOT NULL,
  PRIMARY KEY (jurisdiction, code),
  FOREIGN KEY (jurisdiction, supervisor_code) REFERENCES public.compliance_supervisors (jurisdiction, code),
  CHECK (statutory_status = 'LISTED' OR supervisor_code IS NULL)
);
CREATE TABLE IF NOT EXISTS public.compliance_obligation_catalog (
  jurisdiction char(2) NOT NULL CHECK (jurisdiction ~ '^[A-Z]{2}$'),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,40}$'),
  title text NOT NULL,
  legal_reference text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('LEGAL','SECTORIAL','PRACTICE')),
  verification_status text NOT NULL CHECK (verification_status IN ('VERIFIED','PENDING_CONFIRMATION')),
  -- Tipos de institución a los que aplica; NULL = todo sujeto obligado.
  institution_types text[],
  planned_phase text NOT NULL CHECK (planned_phase ~ '^C[1-8]$'),
  sort_order integer NOT NULL,
  PRIMARY KEY (jurisdiction, code)
);
CREATE TABLE IF NOT EXISTS public.compliance_retention_rules (
  record_class text PRIMARY KEY CHECK (record_class ~ '^[A-Z_]{3,40}$'),
  label text NOT NULL,
  minimum_years integer NOT NULL CHECK (minimum_years BETWEEN 1 AND 100),
  starts_at text NOT NULL CHECK (starts_at IN ('RECORD_CREATION','RELATIONSHIP_END','TRANSACTION')),
  legal_reference text NOT NULL,
  verification_status text NOT NULL CHECK (verification_status IN ('VERIFIED','PENDING_CONFIRMATION'))
);

INSERT INTO public.compliance_supervisors (jurisdiction, code, name, scope, legal_reference) VALUES
 ('DO','SB','Superintendencia de Bancos','Entidades de intermediación financiera y cambiaria','Ley 155-17, art. 2.17'),
 ('DO','IDECOOP','Instituto de Desarrollo y Crédito Cooperativo','Cooperativas','Ley 155-17, art. 2.17'),
 ('DO','DGII','Dirección General de Impuestos Internos','Sujetos obligados no financieros sin regulador específico','Ley 155-17, art. 2.17'),
 ('DO','SIMV','Superintendencia del Mercado de Valores','Mercado de valores','Ley 155-17, art. 2.17'),
 ('DO','SIS','Superintendencia de Seguros','Seguros','Ley 155-17, art. 2.17')
ON CONFLICT DO NOTHING;

INSERT INTO public.compliance_institution_types
 (jurisdiction, code, label, statutory_status, supervisor_code, legal_reference, verification_status, note) VALUES
 ('DO','SAVINGS_CREDIT_COOPERATIVE','Cooperativa de ahorro y crédito','LISTED','IDECOOP','Ley 155-17, art. 32.6','VERIFIED',
  'Sujeto obligado financiero. La norma sectorial IDECOOP 001-17 está pendiente de confirmar en fuente oficial.'),
 ('DO','FINANCIAL_INTERMEDIARY','Entidad de intermediación financiera','LISTED','SB','Ley 155-17, art. 32.1','VERIFIED',
  'Sujeto obligado financiero. La normativa sectorial de la Superintendencia de Bancos no está mapeada todavía.'),
 ('DO','PAWNSHOP','Casa de empeño','LISTED','DGII','Ley 155-17, art. 33.g','VERIFIED',
  'Sujeto obligado no financiero.'),
 ('DO','FACTORING','Empresa de factoraje','LISTED','DGII','Ley 155-17, art. 33.b','VERIFIED',
  'Sujeto obligado no financiero.'),
 ('DO','PRIVATE_LENDER','Prestamista con fondos propios','NOT_LISTED',NULL,'Ley 155-17, arts. 32-33 (no figura expresamente)','PENDING_CONFIRMATION',
  'No figura en los arts. 32 ni 33; el Comité Nacional puede incluirla por reglamento. No se presume obligada ni exenta: la institución lo determina con su fundamento.'),
 ('DO','OTHER','Otro tipo de institución','NOT_LISTED',NULL,'Ley 155-17, arts. 32-33','PENDING_CONFIRMATION',
  'La institución determina su condición con su fundamento.')
ON CONFLICT DO NOTHING;

INSERT INTO public.compliance_obligation_catalog
 (jurisdiction, code, title, legal_reference, kind, verification_status, institution_types, planned_phase, sort_order) VALUES
 ('DO','DO-PROGRAM','Programa de cumplimiento basado en riesgo','Ley 155-17, art. 34','LEGAL','VERIFIED',NULL,'C7',10),
 ('DO','DO-OFFICER','Oficial de cumplimiento de alto nivel, enlace con la UAF','Ley 155-17, art. 44; Reglamento 408-17, art. 28','LEGAL','VERIFIED',NULL,'C1',20),
 ('DO','DO-RETENTION','Conservar registros al menos 10 años','Ley 155-17, art. 43','LEGAL','VERIFIED',NULL,'C1',30),
 ('DO','DO-RISK-METHOD','Metodología de riesgo: clientes, productos, geografías y canales','Ley 155-17, art. 37','LEGAL','VERIFIED',NULL,'C2',40),
 ('DO','DO-DD-LEVELS','Debida diligencia simplificada, ampliada o reforzada según riesgo','Ley 155-17, arts. 36 y 42','LEGAL','VERIFIED',NULL,'C2',50),
 ('DO','DO-CDD','Identificar y verificar al cliente, su representante y beneficiario final','Ley 155-17, art. 38; Reglamento 408-17, arts. 15-16','LEGAL','VERIFIED',NULL,'C2',60),
 ('DO','DO-PEP','PEP: factor de alto riesgo y aprobación de la alta gerencia','Ley 155-17, art. 46; Reglamento 408-17, arts. 18-19','LEGAL','VERIFIED',NULL,'C2',70),
 ('DO','DO-LEGAL-ENTITY','Debida diligencia de personas jurídicas y beneficiario final (20 % o control)','Ley 155-17, arts. 2.5 y 40; Reglamento 408-17, art. 4','LEGAL','VERIFIED',NULL,'C8',80),
 ('DO','DO-UN-LISTS','Verificar listas del Consejo de Seguridad de la ONU','Ley 155-17, art. 82','LEGAL','VERIFIED',NULL,'C3',90),
 ('DO','DO-FREEZE','Congelamiento preventivo sin demora y aviso','Ley 155-17, arts. 83-84','LEGAL','VERIFIED',NULL,'C3',100),
 ('DO','DO-MONITORING','Monitoreo continuo de la relación y las transacciones','Ley 155-17, art. 39','LEGAL','VERIFIED',NULL,'C4',110),
 ('DO','DO-RTE','Reporte de transacciones en efectivo desde US$15,000, con agregación de 24 horas','Ley 155-17, arts. 52 y 54','LEGAL','VERIFIED',NULL,'C4',120),
 ('DO','DO-RTE-DEADLINE','Remitir el RTE del mes anterior en los primeros 10 días calendario','Ley 155-17, art. 53','LEGAL','VERIFIED',NULL,'C4',130),
 ('DO','DO-ROS','Reporte de operación sospechosa dentro de 5 días hábiles','Ley 155-17, arts. 55 y 62','LEGAL','VERIFIED',NULL,'C6',140),
 ('DO','DO-NO-TIPPING','No revelar el envío de información a la UAF','Ley 155-17, art. 63','LEGAL','VERIFIED',NULL,'C1',150),
 ('DO','DO-REPORTER-CONF','Confidencialidad de la identidad de quien reporta','Ley 155-17, art. 69.h','LEGAL','VERIFIED',NULL,'C1',160),
 ('DO','DO-UAF-REQUESTS','Responder requerimientos de la UAF en 10 días laborables','Reglamento 408-17, art. 25','LEGAL','VERIFIED',NULL,'C6',170),
 ('DO','DO-EXT-AUDIT','Auditoría externa independiente del programa','Reglamento 408-17, art. 23','SECTORIAL','PENDING_CONFIRMATION',NULL,'C7',180),
 ('DO','DO-UAF-FORMAT','Formato y vía de ROS/RTE según instructivo de la UAF','Reglamento 408-17, art. 26','SECTORIAL','PENDING_CONFIRMATION',NULL,'C6',190),
 ('DO','DO-NEW-PRODUCTS','Evaluar el riesgo de productos y canales nuevos','Ley 155-17, art. 45','LEGAL','VERIFIED',NULL,'C2',200),
 ('DO','DO-IDECOOP-001','Régimen sectorial de prevención para cooperativas','IDECOOP, Norma 001-17 (texto oficial pendiente de confirmar)','SECTORIAL','PENDING_CONFIRMATION',
  ARRAY['SAVINGS_CREDIT_COOPERATIVE'],'C7',210)
ON CONFLICT DO NOTHING;

INSERT INTO public.compliance_retention_rules (record_class, label, minimum_years, starts_at, legal_reference, verification_status) VALUES
 ('COMPLIANCE_GOVERNANCE','Perfil regulatorio, designaciones y políticas',10,'RECORD_CREATION','Ley 155-17, art. 43','VERIFIED'),
 ('COMPLIANCE_EVIDENCE','Evidencias documentales de cumplimiento',10,'RECORD_CREATION','Ley 155-17, art. 43','VERIFIED'),
 ('COMPLIANCE_AUDIT','Bitácora de cumplimiento',10,'RECORD_CREATION','Ley 155-17, art. 43','VERIFIED')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.compliance_catalog_immutable_197() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'COMPLIANCE_CATALOG_IMMUTABLE';
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['compliance_supervisors','compliance_institution_types','compliance_obligation_catalog','compliance_retention_rules'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS compliance_catalog_immutable_197 ON public.%I', t);
    EXECUTE format('CREATE TRIGGER compliance_catalog_immutable_197 BEFORE UPDATE OR DELETE OR TRUNCATE ON public.%I '
      'FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_catalog_immutable_197()', t);
  END LOOP;
END $$;

-- Perfil regulatorio versionado. Lo propone una persona y lo aprueba otra.
CREATE TABLE IF NOT EXISTS public.compliance_regulatory_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  version integer NOT NULL CHECK (version > 0),
  jurisdiction char(2) NOT NULL CHECK (jurisdiction ~ '^[A-Z]{2}$'),
  institution_type text NOT NULL CHECK (institution_type ~ '^[A-Z0-9_]{2,40}$'),
  supervisor_code text CHECK (supervisor_code IS NULL OR supervisor_code ~ '^[A-Z0-9_]{2,40}$'),
  supervisor_name text CHECK (supervisor_name IS NULL OR length(trim(supervisor_name)) BETWEEN 2 AND 160),
  obligated_status text NOT NULL CHECK (obligated_status IN ('OBLIGATED','NOT_OBLIGATED','UNDETERMINED')),
  legal_basis text NOT NULL CHECK (length(trim(legal_basis)) BETWEEN 10 AND 4000),
  effective_from date NOT NULL,
  effective_until date,
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED','WITHDRAWN','SUPERSEDED')),
  proposed_by uuid NOT NULL,
  proposed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text,
  superseded_at timestamptz,
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, version),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, proposed_by) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES public.memberships(tenant_id, user_id),
  CHECK (effective_until IS NULL OR effective_until >= effective_from),
  CHECK (decided_by IS NULL OR decided_by <> proposed_by),
  CHECK ((status IN ('PROPOSED')) = (decided_at IS NULL)),
  CHECK (status NOT IN ('APPROVED','REJECTED','SUPERSEDED') OR (decided_by IS NOT NULL AND length(trim(decision_reason)) BETWEEN 3 AND 2000)),
  CHECK ((status = 'SUPERSEDED') = (superseded_at IS NOT NULL)),
  CHECK (supervisor_code IS NULL OR supervisor_name IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS compliance_profile_one_proposed_197
  ON public.compliance_regulatory_profiles (tenant_id) WHERE status = 'PROPOSED';
CREATE UNIQUE INDEX IF NOT EXISTS compliance_profile_one_approved_197
  ON public.compliance_regulatory_profiles (tenant_id) WHERE status = 'APPROVED';

-- Designación del oficial de cumplimiento. Quien la propone no la confirma, y
-- la persona designada tampoco: nadie se concede acceso confidencial a sí mismo.
CREATE TABLE IF NOT EXISTS public.compliance_officer_designations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  user_id uuid NOT NULL,
  designation_role text NOT NULL CHECK (designation_role IN ('PRINCIPAL','ALTERNATE')),
  basis text NOT NULL CHECK (length(trim(basis)) BETWEEN 10 AND 2000),
  valid_from date NOT NULL,
  valid_until date,
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','ACTIVE','REJECTED','WITHDRAWN','REVOKED','REPLACED')),
  proposed_by uuid NOT NULL,
  proposed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  confirmed_by uuid,
  confirmed_at timestamptz,
  ended_by uuid,
  ended_at timestamptz,
  end_reason text,
  replaces_id uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, proposed_by) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, ended_by) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, replaces_id) REFERENCES public.compliance_officer_designations(tenant_id, id),
  CHECK (valid_until IS NULL OR valid_until >= valid_from),
  CHECK (confirmed_by IS NULL OR (confirmed_by <> proposed_by AND confirmed_by <> user_id)),
  CHECK ((status IN ('ACTIVE','REVOKED','REPLACED')) = (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL)),
  CHECK ((status IN ('REJECTED','WITHDRAWN','REVOKED','REPLACED')) = (ended_by IS NOT NULL AND ended_at IS NOT NULL)),
  CHECK (status NOT IN ('REJECTED','WITHDRAWN','REVOKED','REPLACED') OR length(trim(end_reason)) BETWEEN 3 AND 2000)
);
CREATE UNIQUE INDEX IF NOT EXISTS compliance_officer_one_active_role_197
  ON public.compliance_officer_designations (tenant_id, designation_role) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS compliance_officer_one_proposed_role_197
  ON public.compliance_officer_designations (tenant_id, designation_role) WHERE status = 'PROPOSED';
CREATE UNIQUE INDEX IF NOT EXISTS compliance_officer_one_active_user_197
  ON public.compliance_officer_designations (tenant_id, user_id) WHERE status = 'ACTIVE';

-- Políticas de cumplimiento con versiones; prepara una persona y aprueba otra.
CREATE TABLE IF NOT EXISTS public.compliance_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,39}$'),
  category text NOT NULL CHECK (category IN ('PROGRAM','DUE_DILIGENCE','RISK','SANCTIONS','REPORTING','TRAINING','RETENTION','GOVERNANCE','OTHER')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, created_by) REFERENCES public.memberships(tenant_id, user_id)
);
CREATE TABLE IF NOT EXISTS public.compliance_policy_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 180),
  summary text NOT NULL CHECK (length(trim(summary)) BETWEEN 3 AND 1000),
  content text NOT NULL CHECK (length(trim(content)) BETWEEN 10 AND 100000),
  content_sha256 text GENERATED ALWAYS AS (encode(public.digest(content, 'sha256'), 'hex')) STORED,
  effective_from date NOT NULL,
  review_due_on date,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','REJECTED','WITHDRAWN','SUPERSEDED','REVOKED')),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text,
  ended_by uuid,
  ended_at timestamptz,
  end_reason text,
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, policy_id, version),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, policy_id) REFERENCES public.compliance_policies(tenant_id, id),
  FOREIGN KEY (tenant_id, prepared_by) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, ended_by) REFERENCES public.memberships(tenant_id, user_id),
  CHECK (review_due_on IS NULL OR review_due_on >= effective_from),
  CHECK (decided_by IS NULL OR decided_by <> prepared_by),
  CHECK ((status IN ('APPROVED','REJECTED','SUPERSEDED','REVOKED')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (decided_by IS NULL OR length(trim(decision_reason)) BETWEEN 3 AND 2000),
  CHECK ((status IN ('WITHDRAWN','SUPERSEDED','REVOKED')) = (ended_at IS NOT NULL)),
  CHECK (status NOT IN ('WITHDRAWN','REVOKED') OR (ended_by IS NOT NULL AND length(trim(end_reason)) BETWEEN 3 AND 2000))
);
CREATE UNIQUE INDEX IF NOT EXISTS compliance_policy_one_draft_197
  ON public.compliance_policy_versions (tenant_id, policy_id) WHERE status = 'DRAFT';
CREATE UNIQUE INDEX IF NOT EXISTS compliance_policy_one_approved_197
  ON public.compliance_policy_versions (tenant_id, policy_id) WHERE status = 'APPROVED';

-- Evidencias: archivos privados existentes (stored_files), ligados a su registro.
CREATE TABLE IF NOT EXISTS public.compliance_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  target_type text NOT NULL CHECK (target_type IN ('PROFILE','DESIGNATION','POLICY_VERSION')),
  target_id uuid NOT NULL,
  target_status_at_upload text NOT NULL DEFAULT '',
  file_id uuid NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 180),
  uploaded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  idempotency_key uuid NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, target_type, target_id, sha256),
  FOREIGN KEY (tenant_id, file_id) REFERENCES public.stored_files(tenant_id, id),
  FOREIGN KEY (tenant_id, uploaded_by) REFERENCES public.memberships(tenant_id, user_id)
);

-- Bitácora de cumplimiento: de solo añadir, encadenada por empresa y fuera de
-- la depuración de 24 meses de audit_logs. Conservación mínima 10 años (art. 43).
CREATE TABLE IF NOT EXISTS public.compliance_audit_events (
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  seq bigint NOT NULL CHECK (seq > 0),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  actor_id uuid,
  action text NOT NULL CHECK (action ~ '^[A-Z][A-Z0-9_]{2,80}$'),
  entity_type text NOT NULL CHECK (entity_type ~ '^[a-z][a-z0-9_-]{1,40}$'),
  entity_id uuid,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  record_class text NOT NULL DEFAULT 'COMPLIANCE_AUDIT' REFERENCES public.compliance_retention_rules(record_class),
  -- Eventos de casos y ROS (C5/C6): solo los ve el oficial designado.
  confidential boolean NOT NULL DEFAULT false,
  prev_hash text NOT NULL CHECK (prev_hash ~ '^[0-9a-f]{64}$'),
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  -- Dos cadenas por empresa: la general y la confidencial. Quien no es oficial
  -- solo ve la general, completa y sin huecos que delaten actividad confidencial.
  PRIMARY KEY (tenant_id, confidential, seq),
  UNIQUE (tenant_id, id)
);

CREATE OR REPLACE FUNCTION public.compliance_event_hash_197(
  p_prev text, p_tenant uuid, p_seq bigint, p_id uuid, p_at timestamptz, p_actor uuid, p_action text,
  p_entity_type text, p_entity uuid, p_detail jsonb, p_class text, p_confidential boolean)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT encode(public.digest(concat_ws('|', p_prev, p_tenant::text, p_seq::text, p_id::text,
    to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), coalesce(p_actor::text, ''), p_action, p_entity_type,
    coalesce(p_entity::text, ''), p_detail::text, p_class, p_confidential::text), 'sha256'), 'hex');
$$;

CREATE OR REPLACE FUNCTION public.compliance_audit_chain_197() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE previous record;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'COMPLIANCE_RECORD_RETAINED';
  END IF;
  -- Cada cadena se numera en orden de inserción. Solo el oficial inserta en la
  -- confidencial y la ve entera; la general la ve todo el que lee la bitácora.
  PERFORM pg_advisory_xact_lock(hashtextextended('compliance-audit:' || NEW.tenant_id::text || ':' || NEW.confidential::text, 197));
  SELECT seq, hash INTO previous FROM public.compliance_audit_events
   WHERE tenant_id = NEW.tenant_id AND confidential = NEW.confidential ORDER BY seq DESC LIMIT 1;
  NEW.seq := coalesce(previous.seq, 0) + 1;
  NEW.prev_hash := coalesce(previous.hash, repeat('0', 64));
  NEW.occurred_at := statement_timestamp();
  NEW.hash := public.compliance_event_hash_197(NEW.prev_hash, NEW.tenant_id, NEW.seq, NEW.id, NEW.occurred_at,
    NEW.actor_id, NEW.action, NEW.entity_type, NEW.entity_id, NEW.detail, NEW.record_class, NEW.confidential);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS compliance_audit_chain_197 ON public.compliance_audit_events;
CREATE TRIGGER compliance_audit_chain_197 BEFORE INSERT OR UPDATE OR DELETE ON public.compliance_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.compliance_audit_chain_197();
DROP TRIGGER IF EXISTS compliance_audit_truncate_197 ON public.compliance_audit_events;
CREATE TRIGGER compliance_audit_truncate_197 BEFORE TRUNCATE ON public.compliance_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_audit_chain_197();

-- Devuelve la primera posición rota de las cadenas visibles, o NULL si son
-- íntegras: el hash de cada fila y su enlace con la anterior de su cadena.
-- Las filas que faltan dentro de una cadena las cuenta
-- compliance_audit_chain_gaps_197.
CREATE OR REPLACE FUNCTION public.compliance_audit_chain_break_197(p_tenant uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  WITH ordered AS (
    SELECT e.*, lag(e.hash) OVER chain AS previous_hash, lag(e.seq) OVER chain AS previous_seq
      FROM public.compliance_audit_events e WHERE e.tenant_id = p_tenant
    WINDOW chain AS (PARTITION BY e.confidential ORDER BY e.seq)
  )
  SELECT min(seq) FROM ordered
   WHERE (previous_seq IS NULL AND seq = 1 AND prev_hash <> repeat('0', 64))
      OR (previous_seq = seq - 1 AND prev_hash <> previous_hash)
      OR hash <> public.compliance_event_hash_197(prev_hash, tenant_id, seq, id, occurred_at, actor_id, action,
           entity_type, entity_id, detail, record_class, confidential);
$$;

CREATE OR REPLACE FUNCTION public.compliance_audit_chain_gaps_197(p_tenant uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(sum(last_seq - events), 0)::bigint FROM (
    SELECT max(seq) AS last_seq, count(*) AS events FROM public.compliance_audit_events
     WHERE tenant_id = p_tenant GROUP BY confidential) chains;
$$;

-- Acceso confidencial: designación ACTIVA y vigente hoy (zona de la empresa) y
-- membresía activa. Ningún rol, comodín ni privilegio general lo concede.
CREATE OR REPLACE FUNCTION public.compliance_confidential_actor_197(p_tenant uuid, p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT p_actor IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.compliance_officer_designations d
      JOIN public.memberships m ON m.tenant_id = d.tenant_id AND m.user_id = d.user_id AND m.is_active
      JOIN public.organizations o ON o.id = d.tenant_id
     WHERE d.tenant_id = p_tenant AND d.user_id = p_actor AND d.status = 'ACTIVE'
       AND d.valid_from <= (statement_timestamp() AT TIME ZONE o.timezone)::date
       AND (d.valid_until IS NULL OR d.valid_until >= (statement_timestamp() AT TIME ZONE o.timezone)::date)
  );
$$;

-- Plantilla para C5/C6: toda tabla confidencial nueva llama a esta función en
-- su migración. Añade una política RESTRICTIVA que solo deja pasar al oficial
-- designado, sumada al aislamiento por empresa. Solo la ejecuta el migrador.
CREATE OR REPLACE FUNCTION public.compliance_protect_confidential_table_197(p_table regclass) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = p_table AND attname = 'tenant_id' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'COMPLIANCE_CONFIDENTIAL_TABLE_INVALID';
  END IF;
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
  EXECUTE format('DROP POLICY IF EXISTS compliance_confidential_197 ON %s', p_table);
  EXECUTE format('CREATE POLICY compliance_confidential_197 ON %s AS RESTRICTIVE USING ('
    'public.compliance_confidential_actor_197(tenant_id, (SELECT nullif(current_setting(''app.compliance_actor'', true), '''')::uuid))'
    ') WITH CHECK ('
    'public.compliance_confidential_actor_197(tenant_id, (SELECT nullif(current_setting(''app.compliance_actor'', true), '''')::uuid)))', p_table);
END $$;
REVOKE ALL ON FUNCTION public.compliance_protect_confidential_table_197(regclass) FROM PUBLIC;

-- Guardas: nada se borra (conservación), el contenido no cambia y solo se
-- permiten las transiciones del flujo. La identidad que actúa debe coincidir
-- con la de la sesión (app.compliance_actor), que el backend fija desde la
-- autenticación. Es defensa adicional ante SQL directo, no sustituye al backend.
CREATE OR REPLACE FUNCTION public.compliance_acting_user_197() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT nullif(current_setting('app.compliance_actor', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION public.compliance_retained_197() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'COMPLIANCE_RECORD_RETAINED';
END $$;

CREATE OR REPLACE FUNCTION public.compliance_assert_actor_197(p_user uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF p_user IS NULL OR public.compliance_acting_user_197() IS DISTINCT FROM p_user THEN
    RAISE EXCEPTION 'COMPLIANCE_ACTOR_MISMATCH';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.compliance_policy_guard_197() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'COMPLIANCE_RECORD_RETAINED'; END IF;
  PERFORM public.compliance_assert_actor_197(NEW.created_by);
  NEW.created_at := statement_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.compliance_evidence_guard_197() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE target_status text;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'COMPLIANCE_RECORD_RETAINED'; END IF;
  PERFORM public.compliance_assert_actor_197(NEW.uploaded_by);
  IF NOT EXISTS (SELECT 1 FROM public.stored_files f WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.file_id AND f.sha256 = NEW.sha256) THEN
    RAISE EXCEPTION 'COMPLIANCE_EVIDENCE_INVALID';
  END IF;
  IF NEW.target_type = 'PROFILE' THEN
    SELECT status INTO target_status FROM public.compliance_regulatory_profiles WHERE tenant_id = NEW.tenant_id AND id = NEW.target_id;
  ELSIF NEW.target_type = 'DESIGNATION' THEN
    SELECT status INTO target_status FROM public.compliance_officer_designations WHERE tenant_id = NEW.tenant_id AND id = NEW.target_id;
  ELSE
    SELECT status INTO target_status FROM public.compliance_policy_versions WHERE tenant_id = NEW.tenant_id AND id = NEW.target_id;
  END IF;
  IF target_status IS NULL THEN RAISE EXCEPTION 'COMPLIANCE_EVIDENCE_INVALID'; END IF;
  NEW.target_status_at_upload := target_status;
  NEW.created_at := statement_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.compliance_profile_guard_197() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE keys constant text[] := ARRAY['status','decided_by','decided_at','decision_reason','superseded_at'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PROPOSED' OR NEW.decided_by IS NOT NULL THEN RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID'; END IF;
    PERFORM public.compliance_assert_actor_197(NEW.proposed_by);
    NEW.proposed_at := statement_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - keys) IS DISTINCT FROM (to_jsonb(OLD) - keys) THEN
    RAISE EXCEPTION 'COMPLIANCE_RECORD_IMMUTABLE';
  END IF;
  IF (OLD.status, NEW.status) NOT IN (('PROPOSED','APPROVED'),('PROPOSED','REJECTED'),('PROPOSED','WITHDRAWN'),('APPROVED','SUPERSEDED')) THEN
    RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID';
  END IF;
  IF OLD.status = 'APPROVED' THEN
    IF (NEW.decided_by, NEW.decided_at, NEW.decision_reason) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_reason) THEN
      RAISE EXCEPTION 'COMPLIANCE_RECORD_IMMUTABLE';
    END IF;
    NEW.superseded_at := statement_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.status = 'WITHDRAWN' THEN
    IF NEW.decided_by IS NOT NULL THEN RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID'; END IF;
    PERFORM public.compliance_assert_actor_197(OLD.proposed_by);
  ELSE
    PERFORM public.compliance_assert_actor_197(NEW.decided_by);
  END IF;
  NEW.decided_at := statement_timestamp();
  -- Una condición determinada (obligada o no) no se aprueba sin evidencia.
  IF NEW.status = 'APPROVED' AND NEW.obligated_status <> 'UNDETERMINED'
     AND NOT EXISTS (SELECT 1 FROM public.compliance_evidence e
                      WHERE e.tenant_id = NEW.tenant_id AND e.target_type = 'PROFILE' AND e.target_id = NEW.id) THEN
    RAISE EXCEPTION 'COMPLIANCE_PROFILE_EVIDENCE_REQUIRED';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.compliance_designation_guard_197() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  keys constant text[] := ARRAY['status','confirmed_by','confirmed_at','ended_by','ended_at','end_reason','version'];
  active_member boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PROPOSED' OR NEW.confirmed_by IS NOT NULL OR NEW.ended_by IS NOT NULL OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID';
    END IF;
    PERFORM public.compliance_assert_actor_197(NEW.proposed_by);
    SELECT m.is_active INTO active_member FROM public.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id;
    IF NOT coalesce(active_member, false) THEN RAISE EXCEPTION 'COMPLIANCE_DESIGNEE_INACTIVE'; END IF;
    NEW.proposed_at := statement_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - keys) IS DISTINCT FROM (to_jsonb(OLD) - keys) THEN
    RAISE EXCEPTION 'COMPLIANCE_RECORD_IMMUTABLE';
  END IF;
  IF (OLD.status, NEW.status) NOT IN (('PROPOSED','ACTIVE'),('PROPOSED','REJECTED'),('PROPOSED','WITHDRAWN'),('ACTIVE','REVOKED'),('ACTIVE','REPLACED')) THEN
    RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID';
  END IF;
  IF OLD.status = 'ACTIVE' AND (NEW.confirmed_by, NEW.confirmed_at) IS DISTINCT FROM (OLD.confirmed_by, OLD.confirmed_at) THEN
    RAISE EXCEPTION 'COMPLIANCE_RECORD_IMMUTABLE';
  END IF;
  IF NEW.status = 'ACTIVE' THEN
    PERFORM public.compliance_assert_actor_197(NEW.confirmed_by);
    SELECT m.is_active INTO active_member FROM public.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id;
    IF NOT coalesce(active_member, false) THEN RAISE EXCEPTION 'COMPLIANCE_DESIGNEE_INACTIVE'; END IF;
    NEW.confirmed_at := statement_timestamp();
  ELSE
    IF NEW.status = 'WITHDRAWN' AND NEW.ended_by IS DISTINCT FROM OLD.proposed_by THEN
      RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID';
    END IF;
    PERFORM public.compliance_assert_actor_197(NEW.ended_by);
    NEW.ended_at := statement_timestamp();
  END IF;
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.compliance_policy_version_guard_197() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
-- content_sha256 es generada: en un BEFORE UPDATE llega nula; el contenido se compara igual.
DECLARE keys constant text[] := ARRAY['status','decided_by','decided_at','decision_reason','ended_by','ended_at','end_reason','content_sha256'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' OR NEW.decided_by IS NOT NULL OR NEW.ended_by IS NOT NULL THEN RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID'; END IF;
    PERFORM public.compliance_assert_actor_197(NEW.prepared_by);
    NEW.prepared_at := statement_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - keys) IS DISTINCT FROM (to_jsonb(OLD) - keys) THEN
    RAISE EXCEPTION 'COMPLIANCE_RECORD_IMMUTABLE';
  END IF;
  IF (OLD.status, NEW.status) NOT IN (('DRAFT','APPROVED'),('DRAFT','REJECTED'),('DRAFT','WITHDRAWN'),('APPROVED','SUPERSEDED'),('APPROVED','REVOKED')) THEN
    RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID';
  END IF;
  IF OLD.status = 'APPROVED' THEN
    IF (NEW.decided_by, NEW.decided_at, NEW.decision_reason) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_reason) THEN
      RAISE EXCEPTION 'COMPLIANCE_RECORD_IMMUTABLE';
    END IF;
    IF NEW.status = 'REVOKED' THEN PERFORM public.compliance_assert_actor_197(NEW.ended_by); END IF;
    NEW.ended_at := statement_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.status = 'WITHDRAWN' THEN
    IF NEW.ended_by IS DISTINCT FROM OLD.prepared_by OR NEW.decided_by IS NOT NULL THEN RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID'; END IF;
    PERFORM public.compliance_assert_actor_197(NEW.ended_by);
    NEW.ended_at := statement_timestamp();
  ELSE
    PERFORM public.compliance_assert_actor_197(NEW.decided_by);
    NEW.decided_at := statement_timestamp();
  END IF;
  RETURN NEW;
END $$;

DO $$ DECLARE t record; BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('compliance_regulatory_profiles','compliance_profile_guard_197'),
      ('compliance_officer_designations','compliance_designation_guard_197'),
      ('compliance_policies','compliance_policy_guard_197'),
      ('compliance_policy_versions','compliance_policy_version_guard_197'),
      ('compliance_evidence','compliance_evidence_guard_197')) AS v(tbl, fn) LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t.tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t.tbl);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid)) '
      'WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid))', t.tbl);
    EXECUTE format('DROP TRIGGER IF EXISTS compliance_guard_197 ON public.%I', t.tbl);
    EXECUTE format('CREATE TRIGGER compliance_guard_197 BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.%I()', t.tbl, t.fn);
    EXECUTE format('DROP TRIGGER IF EXISTS compliance_retained_197 ON public.%I', t.tbl);
    EXECUTE format('CREATE TRIGGER compliance_retained_197 BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.compliance_retained_197()', t.tbl);
    EXECUTE format('DROP TRIGGER IF EXISTS compliance_retained_truncate_197 ON public.%I', t.tbl);
    EXECUTE format('CREATE TRIGGER compliance_retained_truncate_197 BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_retained_197()', t.tbl);
  END LOOP;
END $$;

ALTER TABLE public.compliance_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_audit_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.compliance_audit_events;
CREATE POLICY tenant_isolation ON public.compliance_audit_events
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
DROP POLICY IF EXISTS compliance_audit_confidential_197 ON public.compliance_audit_events;
CREATE POLICY compliance_audit_confidential_197 ON public.compliance_audit_events AS RESTRICTIVE
  USING (NOT confidential OR public.compliance_confidential_actor_197(tenant_id,
    (SELECT nullif(current_setting('app.compliance_actor', true), '')::uuid)))
  WITH CHECK (NOT confidential OR public.compliance_confidential_actor_197(tenant_id,
    (SELECT nullif(current_setting('app.compliance_actor', true), '')::uuid)));

CREATE INDEX IF NOT EXISTS compliance_audit_entity_197 ON public.compliance_audit_events (tenant_id, entity_type, entity_id);
CREATE INDEX IF NOT EXISTS compliance_audit_recent_197 ON public.compliance_audit_events (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS compliance_evidence_target_197 ON public.compliance_evidence (tenant_id, target_type, target_id);
CREATE INDEX IF NOT EXISTS compliance_designation_user_197 ON public.compliance_officer_designations (tenant_id, user_id, status);

INSERT INTO public.schema_migrations(version, name) VALUES(197, 'Compliance foundation') ON CONFLICT (version) DO NOTHING;
COMMIT;
