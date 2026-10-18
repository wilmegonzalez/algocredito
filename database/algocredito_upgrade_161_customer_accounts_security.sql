-- Cuentas de Clientes, fase 1.5: identidad, conflictos de interés y
-- autorizaciones regulatorias firmadas. Sin dinero: no hay saldos,
-- movimientos ni cambios en préstamos, pagos, caja, contabilidad o recibos.
-- La 160 no se edita: aquí solo se añaden objetos y se redefinen funciones
-- propias de Cuentas de Clientes.
\set ON_ERROR_STOP on
BEGIN;

-- 1. Normalización de documentos: la misma expresión que la columna generada
--    clients.normalized_document_number (022). Una coincidencia no es prueba
--    de identidad; sirve para detectar y bloquear hasta que alguien la resuelva.
CREATE OR REPLACE FUNCTION identity_document_normalize_161(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT NULLIF(upper(regexp_replace(btrim(p_value), '[^A-Za-z0-9]', '', 'g')), '')
$$;
CREATE INDEX IF NOT EXISTS employees_normalized_document_161
  ON employees (tenant_id, document_type, identity_document_normalize_161(document_number))
  WHERE document_number IS NOT NULL;

-- 2. Identidad de la instalación (global, sin tenant). Se crea en el primer uso
--    y nunca cambia; el baseline no la transporta, así cada instalación tiene
--    la suya.
CREATE TABLE IF NOT EXISTS platform_installation_identity (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  installation_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE platform_installation_identity IS
  'Identificador inmutable de esta instalación. Una autorización regulatoria firmada solo vale para la instalación que nombra.';
DROP TRIGGER IF EXISTS platform_installation_identity_immutable_161 ON platform_installation_identity;
CREATE TRIGGER platform_installation_identity_immutable_161 BEFORE UPDATE OR DELETE ON platform_installation_identity
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS platform_installation_identity_no_truncate_161 ON platform_installation_identity;
CREATE TRIGGER platform_installation_identity_no_truncate_161 BEFORE TRUNCATE ON platform_installation_identity
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

CREATE OR REPLACE FUNCTION platform_installation_id_161() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE current_id uuid;
BEGIN
  SELECT installation_id INTO current_id FROM public.platform_installation_identity WHERE singleton;
  IF current_id IS NULL THEN
    INSERT INTO public.platform_installation_identity(singleton, installation_id)
    VALUES (true, gen_random_uuid()) ON CONFLICT (singleton) DO NOTHING;
    SELECT installation_id INTO current_id FROM public.platform_installation_identity WHERE singleton;
  END IF;
  RETURN current_id;
END $$;
REVOKE ALL ON FUNCTION platform_installation_id_161() FROM PUBLIC;

-- 3. Autorizaciones regulatorias firmadas (Ed25519) por la plataforma.
--    La base guarda el texto canónico exacto que se firmó, la firma y la clave;
--    el backend verifica la firma antes de importar y en cada decisión. La
--    base no puede verificar Ed25519: valida forma, tenant, instalación,
--    identidad legal, clase, orden y vigencia.
CREATE TABLE IF NOT EXISTS account_signed_authorizations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  authorization_id uuid NOT NULL UNIQUE,
  regulatory_class varchar(24) NOT NULL REFERENCES account_regulatory_classes(code),
  action varchar(12) NOT NULL CHECK (action IN ('GRANTED','SUSPENDED','REINSTATED','REVOKED')),
  sequence integer NOT NULL CHECK (sequence >= 1),
  previous_authorization_id uuid,
  installation_id uuid NOT NULL,
  legal_id_type varchar(10) NOT NULL CHECK (legal_id_type IN ('RNC','CEDULA')),
  legal_id_number varchar(20) NOT NULL CHECK (legal_id_number ~ '^[0-9]{9,11}$'),
  authority varchar(120) NOT NULL CHECK (length(btrim(authority)) >= 2),
  license_reference varchar(120) NOT NULL CHECK (length(btrim(license_reference)) >= 1),
  scope_note varchar(500),
  valid_from date NOT NULL,
  valid_until date NOT NULL,
  legal_valid_until date,
  issued_at timestamptz NOT NULL,
  evidence_sha256 char(64) NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  key_id varchar(64) NOT NULL CHECK (key_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$'),
  issuer_actor_id uuid NOT NULL,
  canonical_document text NOT NULL,
  document_sha256 char(64) NOT NULL CHECK (document_sha256 ~ '^[0-9a-f]{64}$'),
  signature varchar(128) NOT NULL CHECK (signature ~ '^[A-Za-z0-9_-]{86}$'),
  imported_via varchar(20) NOT NULL CHECK (imported_via IN ('PLATFORM_API','ON_PREMISES_IMPORT')),
  imported_by varchar(120) NOT NULL CHECK (length(btrim(imported_by)) >= 2),
  imported_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, regulatory_class, sequence),
  CHECK (valid_until >= valid_from),
  CHECK (legal_valid_until IS NULL OR legal_valid_until >= valid_from),
  -- Revalidación máxima de 13 meses desde la emisión.
  CHECK (valid_until <= ((issued_at AT TIME ZONE 'UTC')::date + interval '13 months')::date)
);
COMMENT ON TABLE account_signed_authorizations IS
  'Autorizaciones regulatorias firmadas por la plataforma. Solo account_authorization_import_161 escribe, con el rol de importación dedicado. Las filas de account_regulatory_authorizations (160) se conservan como evidencia y dejan de habilitar.';

-- Vigencia en la base: último documento de la clase, GRANTED o REINSTATED, de
-- esta instalación y dentro de su vigencia (prevalece la fecha legal si es
-- anterior). El backend exige además firma válida con una clave de confianza.
CREATE OR REPLACE FUNCTION account_class_authorized_161(p_tenant uuid, p_class varchar)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE
    WHEN NOT (SELECT requires_authorization FROM public.account_regulatory_classes WHERE code = p_class) THEN true
    ELSE COALESCE((
      SELECT last.action IN ('GRANTED','REINSTATED')
         AND last.installation_id = (SELECT installation_id FROM public.platform_installation_identity WHERE singleton)
         AND last.valid_from <= local_day.today
         AND LEAST(last.valid_until, COALESCE(last.legal_valid_until, last.valid_until)) >= local_day.today
        FROM (SELECT a.action, a.installation_id, a.valid_from, a.valid_until, a.legal_valid_until
                FROM public.account_signed_authorizations a
               WHERE a.tenant_id = p_tenant AND a.regulatory_class = p_class
               ORDER BY a.sequence DESC LIMIT 1) last
       CROSS JOIN (SELECT (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date AS today
                     FROM public.organizations o WHERE o.id = p_tenant) local_day
    ), false)
  END
$$;

-- Las guardas de la 160 llaman a esta función: desde la 161 delega en las
-- autorizaciones firmadas. Las filas sin firma ya no habilitan nada.
CREATE OR REPLACE FUNCTION account_class_authorized_160(p_tenant uuid, p_class varchar)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.account_class_authorized_161(p_tenant, p_class)
$$;

-- El registro sin firma de la 160 queda retirado, también para su dueño.
CREATE OR REPLACE FUNCTION account_authorization_record_160(
  p_tenant uuid, p_class varchar, p_action varchar, p_authority varchar,
  p_license varchar, p_scope varchar, p_valid_from date, p_valid_until date,
  p_evidence_sha256 char, p_evidence_reference varchar, p_client varchar,
  p_actor varchar, p_reason varchar, p_correlation varchar
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_UNSIGNED_RETIRED' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION account_authorization_record_160(uuid, varchar, varchar, varchar, varchar, varchar, date, date, char, varchar, varchar, varchar, varchar, varchar) FROM PUBLIC;

CREATE OR REPLACE FUNCTION account_authorization_import_161(
  p_tenant uuid, p_canonical text, p_signature varchar, p_document_sha256 char,
  p_via varchar, p_imported_by varchar
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  doc jsonb;
  previous record;
  existing record;
  org record;
  installation uuid;
  local_today date;
  new_id uuid;
  v_action varchar; v_class varchar; v_sequence integer; v_previous uuid;
  v_valid_from date; v_valid_until date; v_legal_until date; v_issued timestamptz;
BEGIN
  IF p_tenant IS NULL OR p_tenant IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_TENANT_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  IF p_via NOT IN ('PLATFORM_API','ON_PREMISES_IMPORT') THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_DOCUMENT_INVALID' USING ERRCODE = '23514';
  END IF;
  IF encode(sha256(convert_to(p_canonical, 'UTF8')), 'hex') IS DISTINCT FROM p_document_sha256 THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_DOCUMENT_INVALID' USING ERRCODE = '23514';
  END IF;
  BEGIN
    doc := p_canonical::jsonb;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_DOCUMENT_INVALID' USING ERRCODE = '23514';
  END;
  IF jsonb_typeof(doc) <> 'object' OR doc->>'format' IS DISTINCT FROM 'algocredito.regulatory-authorization/1' THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_DOCUMENT_INVALID' USING ERRCODE = '23514';
  END IF;
  IF (doc->>'tenantId')::uuid IS DISTINCT FROM p_tenant THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_TENANT_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  installation := public.platform_installation_id_161();
  IF (doc->>'installationId')::uuid IS DISTINCT FROM installation THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_INSTALLATION_MISMATCH' USING ERRCODE = '23514';
  END IF;
  SELECT tax_id_type, regexp_replace(COALESCE(tax_id, ''), '[^0-9]', '', 'g') AS tax_id, timezone
    INTO org FROM public.organizations WHERE id = p_tenant;
  IF org IS NULL OR org.tax_id_type IS NULL OR org.tax_id = ''
     OR doc->'tenantLegalId'->>'type' IS DISTINCT FROM org.tax_id_type
     OR doc->'tenantLegalId'->>'number' IS DISTINCT FROM org.tax_id THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_LEGAL_ID_MISMATCH' USING ERRCODE = '23514';
  END IF;
  v_class := doc->>'regulatoryClass';
  IF NOT EXISTS (SELECT 1 FROM public.account_regulatory_classes WHERE code = v_class AND requires_authorization) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_CLASS_INVALID' USING ERRCODE = '23514';
  END IF;
  v_action := doc->>'action';
  v_sequence := (doc->>'sequence')::integer;
  v_previous := NULLIF(doc->>'previousAuthorizationId', '')::uuid;
  v_valid_from := (doc->>'validFrom')::date;
  v_valid_until := (doc->>'validUntil')::date;
  v_legal_until := NULLIF(doc->>'legalValidUntil', '')::date;
  v_issued := (doc->>'issuedAt')::timestamptz;
  local_today := (CURRENT_TIMESTAMP AT TIME ZONE org.timezone)::date;
  IF v_issued > CURRENT_TIMESTAMP + interval '5 minutes' THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_DOCUMENT_INVALID' USING ERRCODE = '23514';
  END IF;
  IF LEAST(v_valid_until, COALESCE(v_legal_until, v_valid_until)) < local_today THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_EXPIRED' USING ERRCODE = '23514';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('account-authorization:' || p_tenant || ':' || v_class, 161));
  SELECT * INTO existing FROM public.account_signed_authorizations WHERE authorization_id = (doc->>'authorizationId')::uuid;
  IF existing.id IS NOT NULL THEN
    -- El mismo documento ya importado es un reintento; cualquier otro uso del
    -- identificador es una reutilización no autorizada.
    IF existing.document_sha256 = p_document_sha256 AND existing.tenant_id = p_tenant THEN
      RETURN existing.id;
    END IF;
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REPLAYED' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO previous FROM public.account_signed_authorizations
   WHERE tenant_id = p_tenant AND regulatory_class = v_class ORDER BY sequence DESC LIMIT 1;
  IF v_sequence IS DISTINCT FROM COALESCE(previous.sequence, 0) + 1
     OR v_previous IS DISTINCT FROM previous.authorization_id THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_SEQUENCE_INVALID' USING ERRCODE = '23514';
  END IF;
  IF v_action = 'GRANTED' THEN
    NULL;
  ELSIF previous.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_NOT_GRANTED' USING ERRCODE = '23514';
  ELSIF v_action = 'SUSPENDED' AND previous.action NOT IN ('GRANTED','REINSTATED') THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_TRANSITION_INVALID' USING ERRCODE = '23514';
  ELSIF v_action = 'REINSTATED' AND previous.action <> 'SUSPENDED' THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_TRANSITION_INVALID' USING ERRCODE = '23514';
  ELSIF v_action = 'REVOKED' AND previous.action = 'REVOKED' THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_TRANSITION_INVALID' USING ERRCODE = '23514';
  ELSIF v_action NOT IN ('SUSPENDED','REINSTATED','REVOKED') THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_TRANSITION_INVALID' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.account_signed_authorizations(
    tenant_id, authorization_id, regulatory_class, action, sequence, previous_authorization_id,
    installation_id, legal_id_type, legal_id_number, authority, license_reference, scope_note,
    valid_from, valid_until, legal_valid_until, issued_at, evidence_sha256, key_id, issuer_actor_id,
    canonical_document, document_sha256, signature, imported_via, imported_by)
  VALUES (
    p_tenant, (doc->>'authorizationId')::uuid, v_class, v_action, v_sequence, v_previous,
    installation, org.tax_id_type, org.tax_id, doc->>'authority', doc->>'licenseReference', NULLIF(doc->>'scope', ''),
    v_valid_from, v_valid_until, v_legal_until, v_issued, doc->>'evidenceSha256', doc->'issuer'->>'keyId',
    (doc->'issuer'->>'actorId')::uuid, p_canonical, p_document_sha256, p_signature, p_via, p_imported_by)
  RETURNING id INTO new_id;
  -- Sin usuario de la empresa: la importa la plataforma o su operador.
  INSERT INTO public.audit_logs(tenant_id, user_id, action, entity_type, entity_id, metadata)
  VALUES (p_tenant, NULL, 'PLATFORM_ACCOUNT_AUTHORIZATION_IMPORTED', 'account-authorization', new_id,
          jsonb_build_object('regulatoryClass', v_class, 'action', v_action, 'sequence', v_sequence,
            'keyId', doc->'issuer'->>'keyId', 'documentSha256', p_document_sha256, 'via', p_via,
            'importedBy', p_imported_by));
  RETURN new_id;
EXCEPTION
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_DOCUMENT_INVALID' USING ERRCODE = '23514';
END $$;
REVOKE ALL ON FUNCTION account_authorization_import_161(uuid, text, varchar, char, varchar, varchar) FROM PUBLIC;

-- 4. Vínculos verificables usuario ↔ cliente. Una coincidencia PENDING ya
--    restringe; solo otra persona la confirma o la descarta con motivo.
CREATE TABLE IF NOT EXISTS user_client_links (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  client_id uuid NOT NULL,
  employee_id uuid,
  basis varchar(16) NOT NULL CHECK (basis IN ('DOCUMENT_MATCH','DECLARED','ADMIN')),
  status varchar(10) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','CONFIRMED','DISMISSED','ENDED')),
  created_by uuid,
  detected_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_by uuid,
  resolved_at timestamptz,
  resolution_reason varchar(1000),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, resolved_by) REFERENCES memberships(tenant_id, user_id),
  CHECK ((status = 'PENDING') = (resolved_by IS NULL)),
  CHECK (resolved_by IS NULL OR (resolved_by <> user_id AND resolved_at IS NOT NULL
                                 AND length(btrim(COALESCE(resolution_reason, ''))) >= 3))
);
CREATE UNIQUE INDEX IF NOT EXISTS user_client_links_open_161
  ON user_client_links (tenant_id, user_id, client_id) WHERE status IN ('PENDING','CONFIRMED');
CREATE INDEX IF NOT EXISTS user_client_links_client_161 ON user_client_links (tenant_id, client_id, status);
COMMENT ON TABLE user_client_links IS
  'Relación usuario-cliente. PENDING y CONFIRMED generan conflicto de interés; DISMISSED solo anula una coincidencia documental revisada por otra persona.';

CREATE TABLE IF NOT EXISTS user_client_link_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  link_id uuid NOT NULL,
  event_type varchar(10) NOT NULL CHECK (event_type IN ('PROPOSED','CONFIRMED','DISMISSED','ENDED')),
  actor_id uuid,
  reason varchar(1000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id, link_id) REFERENCES user_client_links(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS user_client_link_events_link_161 ON user_client_link_events (tenant_id, link_id, created_at);

-- 5. Declaraciones de conflictos de interés (versionadas, inmutables).
CREATE TABLE IF NOT EXISTS conflict_declarations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  statement varchar(28) NOT NULL CHECK (statement IN ('NO_RELEVANT_RELATIONSHIPS','HAS_RELATIONSHIPS')),
  valid_until date NOT NULL,
  evidence_sha256 char(64) CHECK (evidence_sha256 IS NULL OR evidence_sha256 ~ '^[0-9a-f]{64}$'),
  notes varchar(1000),
  declared_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id, version),
  FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id),
  CHECK (valid_until <= ((declared_at AT TIME ZONE 'UTC')::date + interval '13 months')::date)
);
CREATE TABLE IF NOT EXISTS conflict_declaration_relations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  declaration_id uuid NOT NULL,
  client_id uuid,
  relationship varchar(20) NOT NULL CHECK (relationship IN (
    'SELF','SPOUSE_PARTNER','PARENT','CHILD','SIBLING','OTHER_FAMILY','BUSINESS_PARTNER','OTHER')),
  description varchar(200),
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id, declaration_id) REFERENCES conflict_declarations(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  CHECK (client_id IS NOT NULL OR length(btrim(COALESCE(description, ''))) >= 3)
);
CREATE INDEX IF NOT EXISTS conflict_declaration_relations_client_161
  ON conflict_declaration_relations (tenant_id, client_id) WHERE client_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS conflict_declaration_reviews (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  declaration_id uuid NOT NULL,
  decision varchar(10) NOT NULL CHECK (decision IN ('ACCEPTED','RETURNED')),
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) >= 3),
  reviewed_by uuid NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, declaration_id),
  FOREIGN KEY (tenant_id, declaration_id) REFERENCES conflict_declarations(tenant_id, id),
  FOREIGN KEY (tenant_id, reviewed_by) REFERENCES memberships(tenant_id, user_id)
);

-- Lectura de empresa para la detección: un conflicto no puede ocultarse por el
-- alcance de sucursal de quien decide. El tenant de la sesión se conserva.
CREATE OR REPLACE FUNCTION user_client_conflicted_161(p_tenant uuid, p_user uuid, p_client uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  previous_scope text := current_setting('app.branch_all', true);
  result boolean;
BEGIN
  IF p_tenant IS NULL OR p_user IS NULL OR p_client IS NULL THEN RETURN false; END IF;
  PERFORM set_config('app.branch_all', 'true', true);
  SELECT EXISTS (
      SELECT 1 FROM public.user_client_links l
       WHERE l.tenant_id = p_tenant AND l.user_id = p_user AND l.client_id = p_client
         AND l.status IN ('PENDING','CONFIRMED'))
    OR EXISTS (
      SELECT 1 FROM public.conflict_declaration_relations r
        JOIN public.conflict_declarations d ON d.tenant_id = r.tenant_id AND d.id = r.declaration_id
       WHERE r.tenant_id = p_tenant AND r.client_id = p_client AND d.user_id = p_user
         AND d.version = (SELECT max(x.version) FROM public.conflict_declarations x
                           WHERE x.tenant_id = p_tenant AND x.user_id = p_user))
    OR EXISTS (
      SELECT 1 FROM public.employees e
        JOIN public.clients c ON c.tenant_id = e.tenant_id
       WHERE e.tenant_id = p_tenant AND e.user_id = p_user AND c.id = p_client
         AND e.document_number IS NOT NULL
         AND c.normalized_document_number = public.identity_document_normalize_161(e.document_number)
         AND c.document_type::text = e.document_type
         AND (c.document_type::text <> 'PASSPORT' OR c.issuing_country IS NOT DISTINCT FROM e.issuing_country)
         AND NOT EXISTS (SELECT 1 FROM public.user_client_links d
                          WHERE d.tenant_id = p_tenant AND d.user_id = p_user AND d.client_id = p_client
                            AND d.status = 'DISMISSED' AND d.basis = 'DOCUMENT_MATCH'))
    INTO result;
  PERFORM set_config('app.branch_all', COALESCE(previous_scope, ''), true);
  RETURN result;
END $$;

-- Base de las restricciones actuales y futuras (depósitos, retiros, reversos,
-- transferencias y pagos desde cuentas): el actor no decide sobre una cuenta
-- de la que es parte o con cuyas partes tiene relación.
CREATE OR REPLACE FUNCTION account_actor_conflicted_161(p_tenant uuid, p_account uuid, p_actor uuid)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.customer_account_parties p
     WHERE p.tenant_id = p_tenant AND p.account_id = p_account AND p.valid_until IS NULL
       AND public.user_client_conflicted_161(p_tenant, p_actor, p.client_id))
$$;

-- Declaración vigente: la última versión, no vencida y no devuelta.
CREATE OR REPLACE FUNCTION user_conflict_declaration_current_161(p_tenant uuid, p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT COALESCE((
    SELECT d.valid_until >= (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date
       AND NOT EXISTS (SELECT 1 FROM public.conflict_declaration_reviews r
                        WHERE r.tenant_id = d.tenant_id AND r.declaration_id = d.id AND r.decision = 'RETURNED')
      FROM public.conflict_declarations d JOIN public.organizations o ON o.id = d.tenant_id
     WHERE d.tenant_id = p_tenant AND d.user_id = p_user
     ORDER BY d.version DESC LIMIT 1), false)
$$;

-- 6. Guardas.
CREATE OR REPLACE FUNCTION customer_account_decision_guard_161() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.event_type = 'REQUESTED' THEN RETURN NEW; END IF;
  IF NOT public.user_conflict_declaration_current_161(NEW.tenant_id, NEW.actor_id) THEN
    RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED' USING ERRCODE = '23514';
  END IF;
  IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.actor_id) THEN
    RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_decision_guard_161 ON customer_account_status_events;
CREATE TRIGGER customer_account_decision_guard_161 BEFORE INSERT ON customer_account_status_events
  FOR EACH ROW EXECUTE FUNCTION customer_account_decision_guard_161();

-- Defensa adicional sobre la fila: quien queda como decisor o como quien
-- cierra tampoco puede tener conflicto, aunque el evento no se escribiera.
CREATE OR REPLACE FUNCTION customer_account_actor_guard_161() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.decided_by IS NOT NULL AND NEW.decided_by IS DISTINCT FROM OLD.decided_by
     AND public.account_actor_conflicted_161(NEW.tenant_id, NEW.id, NEW.decided_by) THEN
    RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST' USING ERRCODE = '23514';
  END IF;
  IF NEW.closed_by IS NOT NULL AND NEW.closed_by IS DISTINCT FROM OLD.closed_by
     AND public.account_actor_conflicted_161(NEW.tenant_id, NEW.id, NEW.closed_by) THEN
    RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_actor_guard_161 ON customer_accounts;
CREATE TRIGGER customer_account_actor_guard_161 BEFORE UPDATE ON customer_accounts
  FOR EACH ROW EXECUTE FUNCTION customer_account_actor_guard_161();

-- Cumplimiento: nadie prepara ni revisa el perfil de un cliente con quien
-- tiene conflicto.
CREATE OR REPLACE FUNCTION client_compliance_conflict_guard_161() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE target_client uuid; actor uuid;
BEGIN
  IF TG_TABLE_NAME = 'client_compliance_profiles' THEN
    target_client := NEW.client_id; actor := NEW.prepared_by;
  ELSE
    SELECT client_id INTO target_client FROM public.client_compliance_profiles
     WHERE tenant_id = NEW.tenant_id AND id = NEW.profile_id;
    actor := NEW.reviewed_by;
  END IF;
  IF public.user_client_conflicted_161(NEW.tenant_id, actor, target_client) THEN
    RAISE EXCEPTION 'CLIENT_COMPLIANCE_CONFLICT_OF_INTEREST' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS client_compliance_profile_conflict_161 ON client_compliance_profiles;
CREATE TRIGGER client_compliance_profile_conflict_161 BEFORE INSERT ON client_compliance_profiles
  FOR EACH ROW EXECUTE FUNCTION client_compliance_conflict_guard_161();
DROP TRIGGER IF EXISTS client_compliance_review_conflict_161 ON client_compliance_reviews;
CREATE TRIGGER client_compliance_review_conflict_161 BEFORE INSERT ON client_compliance_reviews
  FOR EACH ROW EXECUTE FUNCTION client_compliance_conflict_guard_161();

-- Vínculos: identidad inmutable; solo PENDING→CONFIRMED|DISMISSED y
-- CONFIRMED→ENDED, por otra persona sin conflicto con el cliente.
CREATE OR REPLACE FUNCTION user_client_link_guard_161() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('PENDING','CONFIRMED') OR NEW.version <> 1
       OR (NEW.status = 'CONFIRMED' AND (NEW.basis <> 'ADMIN' OR NEW.created_by IS NULL
           OR NEW.resolved_by IS DISTINCT FROM NEW.created_by)) THEN
      RAISE EXCEPTION 'IDENTITY_LINK_TRANSITION_INVALID' USING ERRCODE = '23514';
    END IF;
    IF NEW.resolved_by IS NOT NULL AND public.user_client_conflicted_161(NEW.tenant_id, NEW.resolved_by, NEW.client_id) THEN
      RAISE EXCEPTION 'IDENTITY_LINK_SELF_RESOLUTION' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.basis IS DISTINCT FROM OLD.basis
     OR NEW.employee_id IS DISTINCT FROM OLD.employee_id OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.detected_at IS DISTINCT FROM OLD.detected_at OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NOT ((OLD.status = 'PENDING' AND NEW.status IN ('CONFIRMED','DISMISSED'))
          OR (OLD.status = 'CONFIRMED' AND NEW.status = 'ENDED')) THEN
    RAISE EXCEPTION 'IDENTITY_LINK_TRANSITION_INVALID' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'DISMISSED' AND OLD.basis <> 'DOCUMENT_MATCH' THEN
    -- Una relación declarada o administrativa se termina, no se descarta.
    RAISE EXCEPTION 'IDENTITY_LINK_TRANSITION_INVALID' USING ERRCODE = '23514';
  END IF;
  IF NEW.resolved_by IS NULL OR NEW.resolved_by = NEW.user_id THEN
    RAISE EXCEPTION 'IDENTITY_LINK_SELF_RESOLUTION' USING ERRCODE = '23514';
  END IF;
  -- Comprueba los demás vínculos del resolutor con el mismo cliente.
  IF EXISTS (SELECT 1 FROM public.user_client_links l WHERE l.tenant_id = NEW.tenant_id
              AND l.user_id = NEW.resolved_by AND l.client_id = NEW.client_id AND l.status IN ('PENDING','CONFIRMED'))
     OR public.user_client_conflicted_161(NEW.tenant_id, NEW.resolved_by, NEW.client_id) THEN
    RAISE EXCEPTION 'IDENTITY_LINK_SELF_RESOLUTION' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS user_client_link_guard_161 ON user_client_links;
CREATE TRIGGER user_client_link_guard_161 BEFORE INSERT OR UPDATE OR DELETE ON user_client_links
  FOR EACH ROW EXECUTE FUNCTION user_client_link_guard_161();

-- Historial automático de cada vínculo.
CREATE OR REPLACE FUNCTION user_client_link_history_161() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.user_client_link_events(tenant_id, link_id, event_type, actor_id, reason)
  VALUES (NEW.tenant_id, NEW.id,
          CASE WHEN TG_OP = 'INSERT' AND NEW.status = 'PENDING' THEN 'PROPOSED' ELSE NEW.status END,
          CASE WHEN TG_OP = 'INSERT' AND NEW.status = 'PENDING' THEN NEW.created_by ELSE NEW.resolved_by END,
          NEW.resolution_reason);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS user_client_link_history_161 ON user_client_links;
CREATE TRIGGER user_client_link_history_161 AFTER INSERT OR UPDATE ON user_client_links
  FOR EACH ROW EXECUTE FUNCTION user_client_link_history_161();

-- Declaraciones: una versión nueva por cambio; las relaciones se adjuntan solo
-- en la transacción que crea la declaración; revisa otra persona.
CREATE OR REPLACE FUNCTION conflict_declaration_guard_161() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE declaration record;
BEGIN
  IF TG_TABLE_NAME = 'conflict_declarations' THEN
    IF NEW.version <> COALESCE((SELECT max(version) FROM public.conflict_declarations
                                 WHERE tenant_id = NEW.tenant_id AND user_id = NEW.user_id), 0) + 1 THEN
      RAISE EXCEPTION 'CONFLICT_DECLARATION_VERSION_INVALID' USING ERRCODE = '23514';
    END IF;
    IF NEW.valid_until < (SELECT (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date FROM public.organizations o WHERE o.id = NEW.tenant_id) THEN
      RAISE EXCEPTION 'CONFLICT_DECLARATION_EXPIRED' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO declaration FROM public.conflict_declarations WHERE tenant_id = NEW.tenant_id AND id = NEW.declaration_id;
  IF TG_TABLE_NAME = 'conflict_declaration_relations' THEN
    IF declaration.created_xid IS DISTINCT FROM pg_current_xact_id() OR declaration.statement <> 'HAS_RELATIONSHIPS' THEN
      RAISE EXCEPTION 'CONFLICT_DECLARATION_RELATION_INVALID' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF declaration.user_id = NEW.reviewed_by THEN
    RAISE EXCEPTION 'CONFLICT_DECLARATION_SELF_REVIEW' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS conflict_declaration_guard_161 ON conflict_declarations;
CREATE TRIGGER conflict_declaration_guard_161 BEFORE INSERT ON conflict_declarations
  FOR EACH ROW EXECUTE FUNCTION conflict_declaration_guard_161();
DROP TRIGGER IF EXISTS conflict_declaration_relation_guard_161 ON conflict_declaration_relations;
CREATE TRIGGER conflict_declaration_relation_guard_161 BEFORE INSERT ON conflict_declaration_relations
  FOR EACH ROW EXECUTE FUNCTION conflict_declaration_guard_161();
DROP TRIGGER IF EXISTS conflict_declaration_review_guard_161 ON conflict_declaration_reviews;
CREATE TRIGGER conflict_declaration_review_guard_161 BEFORE INSERT ON conflict_declaration_reviews
  FOR EACH ROW EXECUTE FUNCTION conflict_declaration_guard_161();

-- Historia de solo añadir (también para el dueño).
DROP TRIGGER IF EXISTS account_signed_authorizations_immutable_161 ON account_signed_authorizations;
CREATE TRIGGER account_signed_authorizations_immutable_161 BEFORE UPDATE OR DELETE ON account_signed_authorizations
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS user_client_link_events_immutable_161 ON user_client_link_events;
CREATE TRIGGER user_client_link_events_immutable_161 BEFORE UPDATE OR DELETE ON user_client_link_events
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS conflict_declarations_immutable_161 ON conflict_declarations;
CREATE TRIGGER conflict_declarations_immutable_161 BEFORE UPDATE OR DELETE ON conflict_declarations
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS conflict_declaration_relations_immutable_161 ON conflict_declaration_relations;
CREATE TRIGGER conflict_declaration_relations_immutable_161 BEFORE UPDATE OR DELETE ON conflict_declaration_relations
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS conflict_declaration_reviews_immutable_161 ON conflict_declaration_reviews;
CREATE TRIGGER conflict_declaration_reviews_immutable_161 BEFORE UPDATE OR DELETE ON conflict_declaration_reviews
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS account_signed_authorizations_no_truncate_161 ON account_signed_authorizations;
CREATE TRIGGER account_signed_authorizations_no_truncate_161 BEFORE TRUNCATE ON account_signed_authorizations
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS user_client_links_no_truncate_161 ON user_client_links;
CREATE TRIGGER user_client_links_no_truncate_161 BEFORE TRUNCATE ON user_client_links
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS user_client_link_events_no_truncate_161 ON user_client_link_events;
CREATE TRIGGER user_client_link_events_no_truncate_161 BEFORE TRUNCATE ON user_client_link_events
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS conflict_declarations_no_truncate_161 ON conflict_declarations;
CREATE TRIGGER conflict_declarations_no_truncate_161 BEFORE TRUNCATE ON conflict_declarations
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS conflict_declaration_relations_no_truncate_161 ON conflict_declaration_relations;
CREATE TRIGGER conflict_declaration_relations_no_truncate_161 BEFORE TRUNCATE ON conflict_declaration_relations
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS conflict_declaration_reviews_no_truncate_161 ON conflict_declaration_reviews;
CREATE TRIGGER conflict_declaration_reviews_no_truncate_161 BEFORE TRUNCATE ON conflict_declaration_reviews
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- 7. RLS por tenant.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['account_signed_authorizations','user_client_links','user_client_link_events',
    'conflict_declarations','conflict_declaration_relations','conflict_declaration_reviews'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))', t);
  END LOOP;
END $$;

-- 8. Retención: la purga de 24 meses tampoco borra identidad, conflictos ni
--    autorizaciones regulatorias. Conserva la regla de la 160.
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
              OR entity_type LIKE 'client-compliance%'
              OR action LIKE 'IDENTITY\_%' OR action LIKE 'CONFLICT\_%'
              OR action LIKE 'PLATFORM\_ACCOUNT\_AUTHORIZATION\_%'
              OR entity_type LIKE 'identity-%' OR entity_type LIKE 'conflict-%');
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END $$;

INSERT INTO schema_migrations(version,name) VALUES(161,'customer_accounts_security') ON CONFLICT(version) DO NOTHING;
COMMIT;
