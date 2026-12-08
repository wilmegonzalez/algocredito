\set ON_ERROR_STOP on
BEGIN;

-- One row per membership, shared by all sessions and API instances.
CREATE TABLE public.client_lookup_budgets (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  day_utc date NOT NULL,
  attempts smallint NOT NULL CHECK (attempts BETWEEN 1 AND 120),
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships (tenant_id, user_id) ON DELETE CASCADE
);

ALTER TABLE public.client_lookup_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_lookup_budgets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.client_lookup_budgets
USING (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
  AND user_id = (SELECT nullif(current_setting('app.client_actor', true), '')::uuid)
)
WITH CHECK (
  tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
  AND user_id = (SELECT nullif(current_setting('app.client_actor', true), '')::uuid)
);

INSERT INTO public.schema_migrations (version, name) VALUES (233, 'client_lookup_budget');
COMMIT;
