-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS public.client_income_versions (
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  effective_on date NOT NULL,
  amount numeric(14,2),
  currency text,
  frequency text,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (tenant_id, client_id, version),
  FOREIGN KEY (tenant_id, client_id) REFERENCES public.clients(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (recorded_by) REFERENCES public.users(id),
  CHECK ((amount IS NULL AND currency IS NULL AND frequency IS NULL)
    OR (amount IS NOT NULL AND amount > 0 AND currency IS NOT NULL AND currency ~ '^[A-Z]{3}$'
        AND frequency IS NOT NULL AND frequency IN ('MONTHLY','SEMIMONTHLY','BIWEEKLY')))
);

ALTER TABLE public.client_income_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_income_versions FORCE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION public.rls_client_income_215(target_tenant uuid, target_client uuid, purpose text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.clients c
    WHERE c.tenant_id=target_tenant AND c.id=target_client AND c.party_type='PERSON'
      AND (purpose='read' OR (purpose='insert' AND NOT c.is_anonymized AND NOT c.is_archived)
          OR (purpose='erase' AND c.is_anonymized)));
$$;
DROP POLICY IF EXISTS client_income_read_215 ON public.client_income_versions;
CREATE POLICY client_income_read_215 ON public.client_income_versions FOR SELECT USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
  AND public.rls_client_income_215(tenant_id,client_id,'read')
);
DROP POLICY IF EXISTS client_income_insert_215 ON public.client_income_versions;
CREATE POLICY client_income_insert_215 ON public.client_income_versions FOR INSERT WITH CHECK (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
  AND recorded_by = (SELECT nullif(current_setting('app.client_income_actor', true), '')::uuid)
  AND public.rls_client_income_215(tenant_id,client_id,'insert')
);
DROP POLICY IF EXISTS client_income_erase_215 ON public.client_income_versions;
CREATE POLICY client_income_erase_215 ON public.client_income_versions FOR DELETE USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
  AND public.rls_client_income_215(tenant_id,client_id,'erase')
);
CREATE OR REPLACE FUNCTION public.erase_anonymized_client_income_215() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.client_income_versions WHERE tenant_id=NEW.tenant_id AND client_id=NEW.id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS erase_anonymized_client_income_215 ON public.clients;
CREATE TRIGGER erase_anonymized_client_income_215 AFTER UPDATE OF is_anonymized ON public.clients
  FOR EACH ROW WHEN (NEW.is_anonymized AND NOT OLD.is_anonymized)
  EXECUTE FUNCTION public.erase_anonymized_client_income_215();
REVOKE ALL ON TABLE public.client_income_versions FROM PUBLIC;

INSERT INTO public.schema_migrations(version,name) VALUES (215,'Versioned client income') ON CONFLICT (version) DO NOTHING;
COMMIT;
