-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS public.loan_credit_assessments (
  tenant_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  author_id uuid NOT NULL REFERENCES public.users(id),
  author_name text NOT NULL CHECK (length(trim(author_name)) > 0),
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 1000),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object' AND snapshot @> '{"format":1}'),
  snapshot_sha256 text GENERATED ALWAYS AS (encode(public.digest(snapshot::text, 'sha256'), 'hex')) STORED,
  PRIMARY KEY (tenant_id, loan_id, version),
  UNIQUE (tenant_id, loan_id, idempotency_key),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES public.loans(tenant_id, id)
);
ALTER TABLE public.loan_credit_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loan_credit_assessments FORCE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION public.loan_credit_assessment_visible_196(target_tenant uuid, target_loan uuid, actor uuid, portfolio text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT actor IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.loans l WHERE l.tenant_id = target_tenant AND l.id = target_loan
      AND (portfolio = 'all' OR l.assigned_to = actor)
  );
$$;
DROP POLICY IF EXISTS loan_credit_assessment_scope ON public.loan_credit_assessments;
CREATE POLICY loan_credit_assessment_scope ON public.loan_credit_assessments
  USING (
    tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
    AND public.loan_credit_assessment_visible_196(
      tenant_id, loan_id,
      (SELECT nullif(current_setting('app.credit_assessment_actor', true), '')::uuid),
      (SELECT current_setting('app.credit_assessment_portfolio', true))
    )
  );
DROP POLICY IF EXISTS loan_credit_assessment_author ON public.loan_credit_assessments;
CREATE POLICY loan_credit_assessment_author ON public.loan_credit_assessments AS RESTRICTIVE FOR INSERT
  WITH CHECK (author_id = (SELECT nullif(current_setting('app.credit_assessment_actor', true), '')::uuid));
CREATE OR REPLACE FUNCTION public.loan_credit_assessment_immutable_196() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'LOAN_CREDIT_ASSESSMENT_IMMUTABLE';
END;
$$;
DROP TRIGGER IF EXISTS loan_credit_assessment_immutable_196 ON public.loan_credit_assessments;
CREATE TRIGGER loan_credit_assessment_immutable_196 BEFORE UPDATE OR DELETE OR TRUNCATE
  ON public.loan_credit_assessments FOR EACH STATEMENT
  EXECUTE FUNCTION public.loan_credit_assessment_immutable_196();

INSERT INTO public.schema_migrations(version, name) VALUES(196, 'Versioned loan credit assessments') ON CONFLICT (version) DO NOTHING;
COMMIT;
