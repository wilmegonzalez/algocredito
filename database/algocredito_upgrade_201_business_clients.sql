\set ON_ERROR_STOP on
BEGIN;

-- K1: personas jurídicas en el modelo único de clientes. Todo es aditivo: los clientes existentes
-- quedan PERSON y se comportan igual. Las operaciones financieras de una empresa siguen cerradas.

-- Una razón social cabe entera en first_name: es la red de compatibilidad para consultas y clientes
-- móviles que aún leen nombre y apellido. Ampliar un varchar no reescribe la tabla.
ALTER TABLE public.clients ALTER COLUMN first_name TYPE varchar(200);

ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS party_type varchar(10) NOT NULL DEFAULT 'PERSON',
  ADD COLUMN IF NOT EXISTS legal_name varchar(200),
  ADD COLUMN IF NOT EXISTS trade_name varchar(200);

ALTER TABLE public.clients DROP CONSTRAINT IF EXISTS clients_party_type_201;
ALTER TABLE public.clients ADD CONSTRAINT clients_party_type_201 CHECK (party_type IN ('PERSON','COMPANY'));
-- Persona: sin razón social y con cédula o pasaporte. Empresa: RNC válido y razón social; una
-- empresa anonimizada pierde ambos nombres, como la persona pierde su documento.
ALTER TABLE public.clients DROP CONSTRAINT IF EXISTS clients_party_identity_201;
ALTER TABLE public.clients ADD CONSTRAINT clients_party_identity_201 CHECK (
      (party_type = 'PERSON' AND legal_name IS NULL AND trade_name IS NULL AND document_type <> 'RNC')
      OR (party_type = 'COMPANY' AND document_type = 'RNC' AND issuing_country IS NULL AND (
        (is_anonymized AND legal_name IS NULL AND trade_name IS NULL)
        OR (NOT is_anonymized AND legal_name IS NOT NULL AND btrim(legal_name) <> ''
            AND (trade_name IS NULL OR btrim(trade_name) <> '')
            AND document_number IS NOT NULL AND public.is_valid_dominican_rnc_064(document_number)))));

-- La naturaleza no cambia después del alta, y la razón social se copia a first_name (last_name
-- vacío) para que cualquier lectura antigua de nombre y apellido muestre la razón social.
CREATE OR REPLACE FUNCTION public.clients_party_sync_201()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.party_type IS DISTINCT FROM OLD.party_type THEN
    RAISE EXCEPTION 'CLIENT_PARTY_TYPE_IMMUTABLE';
  END IF;
  IF NEW.party_type = 'COMPANY' THEN
    IF NEW.is_anonymized THEN
      NEW.legal_name := NULL;
      NEW.trade_name := NULL;
    ELSE
      NEW.legal_name := btrim(NEW.legal_name);
      NEW.trade_name := NULLIF(btrim(NEW.trade_name), '');
      NEW.first_name := NEW.legal_name;
      NEW.last_name := '';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS clients_party_sync_201 ON public.clients;
CREATE TRIGGER clients_party_sync_201 BEFORE INSERT OR UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_party_sync_201();

-- Orden por nombre: persona por apellido y nombre (como hasta ahora), empresa por razón social.
CREATE INDEX IF NOT EXISTS clients_tenant_sort_name_201
  ON public.clients (tenant_id, (COALESCE(legal_name, last_name)), first_name);
CREATE INDEX IF NOT EXISTS clients_tenant_party_type_201
  ON public.clients (tenant_id, party_type, created_at DESC) WHERE party_type = 'COMPANY';

-- Las operaciones financieras de una empresa no se habilitan en K1: préstamos, titularidad de
-- cuentas y afiliaciones se rechazan en la base, también ante SQL directo.
CREATE OR REPLACE FUNCTION public.clients_company_financial_guard_201()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.clients c
              WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.client_id AND c.party_type = 'COMPANY') THEN
    RAISE EXCEPTION 'CLIENT_COMPANY_FINANCIAL_NOT_ENABLED';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS loans_company_guard_201 ON public.loans;
CREATE TRIGGER loans_company_guard_201 BEFORE INSERT OR UPDATE OF client_id ON public.loans
  FOR EACH ROW EXECUTE FUNCTION public.clients_company_financial_guard_201();
DROP TRIGGER IF EXISTS account_parties_company_guard_201 ON public.customer_account_parties;
CREATE TRIGGER account_parties_company_guard_201 BEFORE INSERT OR UPDATE OF client_id ON public.customer_account_parties
  FOR EACH ROW EXECUTE FUNCTION public.clients_company_financial_guard_201();
DROP TRIGGER IF EXISTS party_affiliations_company_guard_201 ON public.party_affiliations;
CREATE TRIGGER party_affiliations_company_guard_201 BEFORE INSERT OR UPDATE OF client_id ON public.party_affiliations
  FOR EACH ROW EXECUTE FUNCTION public.clients_company_financial_guard_201();

-- Perfil societario versionado: cada versión la prepara una persona y la decide otra. Los datos
-- son lo que la empresa declara; la forma jurídica es texto porque la institución aún no fijó
-- un catálogo (decisión pendiente) y no se inventa uno.
CREATE TABLE IF NOT EXISTS public.client_company_profiles (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  version integer NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING_REVIEW',
  legal_form varchar(120) NOT NULL,
  incorporation_date date,
  incorporation_country char(2) NOT NULL DEFAULT 'DO',
  commercial_registry_number varchar(60),
  commercial_registry_valid_until date,
  economic_activity varchar(300) NOT NULL,
  fiscal_address varchar(500) NOT NULL,
  main_office_address varchar(500),
  relationship_purpose varchar(1000) NOT NULL,
  beneficial_owners_reported_on date,
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key uuid NOT NULL,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_notes varchar(1000),
  CONSTRAINT client_company_profiles_pkey PRIMARY KEY (id),
  CONSTRAINT client_company_profiles_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT client_company_profiles_version_key UNIQUE (tenant_id, client_id, version),
  CONSTRAINT client_company_profiles_idempotency_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT client_company_profiles_client_fk FOREIGN KEY (tenant_id, client_id) REFERENCES public.clients(tenant_id, id),
  CONSTRAINT client_company_profiles_preparer_fk FOREIGN KEY (tenant_id, prepared_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_company_profiles_reviewer_fk FOREIGN KEY (tenant_id, reviewed_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_company_profiles_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT client_company_profiles_version_check CHECK (version >= 1),
  CONSTRAINT client_company_profiles_status_check CHECK (status IN ('PENDING_REVIEW','APPROVED','REJECTED','SUPERSEDED')),
  CONSTRAINT client_company_profiles_country_check CHECK (incorporation_country ~ '^[A-Z]{2}$'),
  CONSTRAINT client_company_profiles_text_check CHECK (btrim(legal_form) <> '' AND btrim(economic_activity) <> ''
    AND btrim(fiscal_address) <> '' AND btrim(relationship_purpose) <> ''),
  -- Quien prepara una versión nunca la decide, tampoco el propietario.
  CONSTRAINT client_company_profiles_review_check CHECK (
    (status = 'PENDING_REVIEW' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (status = 'SUPERSEDED')
    OR (status IN ('APPROVED','REJECTED') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL
        AND reviewed_by <> prepared_by)),
  CONSTRAINT client_company_profiles_rejection_check CHECK (
    status <> 'REJECTED' OR (review_notes IS NOT NULL AND length(btrim(review_notes)) >= 3))
);
-- Una sola versión pendiente por empresa.
CREATE UNIQUE INDEX IF NOT EXISTS client_company_profiles_one_pending_201
  ON public.client_company_profiles (tenant_id, client_id) WHERE status = 'PENDING_REVIEW';

-- Una versión solo cambia de estado: pendiente → aprobada o rechazada, y una aprobada pasa a
-- sustituida cuando se aprueba otra. Los datos declarados no se editan ni se borran.
CREATE OR REPLACE FUNCTION public.client_company_profiles_guard_201()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = NEW.tenant_id
                     AND c.id = NEW.client_id AND c.party_type = 'COMPANY') THEN
      RAISE EXCEPTION 'CLIENT_COMPANY_PROFILE_REQUIRES_COMPANY';
    END IF;
    IF NEW.status <> 'PENDING_REVIEW' THEN
      RAISE EXCEPTION 'CLIENT_COMPANY_PROFILE_IMMUTABLE';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'UPDATE'
     OR (to_jsonb(NEW) - ARRAY['status','reviewed_by','reviewed_at','review_notes'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','reviewed_by','reviewed_at','review_notes'])
     OR NOT ((OLD.status = 'PENDING_REVIEW' AND NEW.status IN ('APPROVED','REJECTED'))
          OR (OLD.status = 'APPROVED' AND NEW.status = 'SUPERSEDED'
              AND NEW.reviewed_by IS NOT DISTINCT FROM OLD.reviewed_by
              AND NEW.reviewed_at IS NOT DISTINCT FROM OLD.reviewed_at
              AND NEW.review_notes IS NOT DISTINCT FROM OLD.review_notes)) THEN
    RAISE EXCEPTION 'CLIENT_COMPANY_PROFILE_IMMUTABLE';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS client_company_profiles_guard_201 ON public.client_company_profiles;
CREATE TRIGGER client_company_profiles_guard_201 BEFORE INSERT OR UPDATE OR DELETE ON public.client_company_profiles
  FOR EACH ROW EXECUTE FUNCTION public.client_company_profiles_guard_201();

-- Documentos constitutivos: reutilizan el almacenamiento privado (antivirus y huella). La
-- categoría solo clasifica; no fija qué documentos exige la institución.
CREATE TABLE IF NOT EXISTS public.client_company_documents (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  file_id uuid NOT NULL,
  category varchar(30) NOT NULL,
  title varchar(180) NOT NULL,
  sha256 char(64) NOT NULL,
  uploaded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key uuid NOT NULL,
  CONSTRAINT client_company_documents_pkey PRIMARY KEY (id),
  CONSTRAINT client_company_documents_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT client_company_documents_idempotency_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT client_company_documents_file_key UNIQUE (tenant_id, client_id, sha256),
  CONSTRAINT client_company_documents_client_fk FOREIGN KEY (tenant_id, client_id) REFERENCES public.clients(tenant_id, id),
  CONSTRAINT client_company_documents_file_fk FOREIGN KEY (tenant_id, file_id) REFERENCES public.stored_files(tenant_id, id),
  CONSTRAINT client_company_documents_uploader_fk FOREIGN KEY (tenant_id, uploaded_by) REFERENCES public.memberships(tenant_id, user_id),
  CONSTRAINT client_company_documents_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT client_company_documents_category_check CHECK (category IN
    ('INCORPORATION','BYLAWS','COMMERCIAL_REGISTRY','TAX_REGISTRATION','MINUTES','POWER_OF_ATTORNEY','OTHER')),
  CONSTRAINT client_company_documents_title_check CHECK (length(btrim(title)) >= 3),
  CONSTRAINT client_company_documents_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$')
);
CREATE INDEX IF NOT EXISTS client_company_documents_client_201
  ON public.client_company_documents (tenant_id, client_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.client_company_documents_guard_201()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = NEW.tenant_id
                     AND c.id = NEW.client_id AND c.party_type = 'COMPANY') THEN
      RAISE EXCEPTION 'CLIENT_COMPANY_PROFILE_REQUIRES_COMPANY';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'CLIENT_COMPANY_DOCUMENT_IMMUTABLE';
END $$;
DROP TRIGGER IF EXISTS client_company_documents_guard_201 ON public.client_company_documents;
CREATE TRIGGER client_company_documents_guard_201 BEFORE INSERT OR UPDATE OR DELETE ON public.client_company_documents
  FOR EACH ROW EXECUTE FUNCTION public.client_company_documents_guard_201();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_company_profiles','client_company_documents'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
    -- La sucursal se hereda del cliente empresa: lo que no se ve del cliente no se ve aquí.
    EXECUTE format('DROP POLICY IF EXISTS client_scope_201 ON public.%I', t);
    EXECUTE format('CREATE POLICY client_scope_201 ON public.%I AS RESTRICTIVE USING (EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = %I.tenant_id AND c.id = %I.client_id))', t, t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_no_truncate_201', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.%I()',
      t || '_no_truncate_201', t, CASE t WHEN 'client_company_profiles' THEN 'client_company_profiles_guard_201' ELSE 'client_company_documents_guard_201' END);
  END LOOP;
END $$;

INSERT INTO public.schema_migrations(version, name) VALUES (201, 'business_clients') ON CONFLICT (version) DO NOTHING;
COMMIT;
