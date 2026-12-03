-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=222) AS apply_222 \gset
\if :apply_222
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 221
    OR to_regclass('public.report_collection_results') IS NULL THEN
    RAISE EXCEPTION 'REPORT_OBLIGATIONS_222_REQUIRES_221';
  END IF;
END $$;

CREATE TABLE public.report_obligation_evidence (
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  origin text NOT NULL CHECK (origin IN ('installments','loan_disbursements','payments','payment_allocations')),
  source_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('INSERT','UPDATE','DELETE')),
  transaction_id xid8 NOT NULL DEFAULT pg_current_xact_id(),
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  previous jsonb,
  observed jsonb,
  PRIMARY KEY (tenant_id,sequence),
  CHECK ((action='INSERT' AND previous IS NULL AND observed IS NOT NULL)
      OR (action='UPDATE' AND previous IS NOT NULL AND observed IS NOT NULL AND previous<>observed)
      OR (action='DELETE' AND previous IS NOT NULL AND observed IS NULL))
);

CREATE INDEX report_obligation_evidence_loan_222
  ON public.report_obligation_evidence (tenant_id,loan_id,sequence);
CREATE INDEX report_obligation_evidence_source_222
  ON public.report_obligation_evidence (tenant_id,origin,source_id,sequence DESC);
ALTER TABLE public.report_obligation_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_obligation_evidence FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.report_obligation_evidence FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.report_obligation_evidence_sequence_seq FROM PUBLIC;

CREATE POLICY tenant_isolation ON public.report_obligation_evidence
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
CREATE POLICY report_obligations_branch_222 ON public.report_obligation_evidence AS RESTRICTIVE FOR SELECT
  USING ((SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
    OR (SELECT current_setting('app.branch_all',true)='true')
    OR branch_id=ANY(((SELECT string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[]))::uuid[]));

CREATE FUNCTION public.report_obligation_evidence_guard_222() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP<>'INSERT' OR pg_trigger_depth()<2 OR current_user<>(
    SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.capture_report_obligation_222()'::regprocedure
  ) THEN
    RAISE EXCEPTION 'REPORT_OBLIGATION_EVIDENCE_APPEND_ONLY';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER report_obligation_evidence_rows_222 BEFORE INSERT OR UPDATE OR DELETE ON public.report_obligation_evidence
  FOR EACH ROW EXECUTE FUNCTION public.report_obligation_evidence_guard_222();
CREATE TRIGGER report_obligation_evidence_truncate_222 BEFORE TRUNCATE ON public.report_obligation_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION public.report_obligation_evidence_guard_222();

CREATE FUNCTION public.capture_report_obligation_222() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  previous_row jsonb;
  observed_row jsonb;
  source_row jsonb;
  tenant uuid;
  loan uuid;
  branch uuid;
  allowed_keys text[];
BEGIN
  IF TG_RELID NOT IN ('public.installments'::regclass,'public.loan_disbursements'::regclass,
      'public.payments'::regclass,'public.payment_allocations'::regclass) THEN
    RAISE EXCEPTION 'REPORT_OBLIGATION_UNKNOWN_SOURCE';
  END IF;
  IF TG_OP<>'INSERT' THEN previous_row:=to_jsonb(OLD); END IF;
  IF TG_OP<>'DELETE' THEN observed_row:=to_jsonb(NEW); END IF;
  source_row:=coalesce(observed_row,previous_row);
  tenant:=(source_row->>'tenant_id')::uuid;
  IF tenant IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'')::uuid THEN
    RAISE EXCEPTION 'REPORT_OBLIGATION_CONTEXT_MISSING';
  END IF;
  IF TG_TABLE_NAME='payment_allocations' THEN
    SELECT p.loan_id INTO loan FROM public.payments p
      WHERE p.tenant_id=tenant AND p.id=(source_row->>'payment_id')::uuid;
    IF loan IS NULL AND TG_OP='DELETE' THEN
      -- The parent payment's DELETE event records cancellation of the entire
      -- payment. The cascade runs after the parent is no longer visible.
      RETURN NULL;
    END IF;
    allowed_keys:=ARRAY['payment_id','installment_id','installment_number_snapshot','principal_amount'];
  ELSE
    loan:=(source_row->>'loan_id')::uuid;
    CASE TG_TABLE_NAME
      WHEN 'installments' THEN
        allowed_keys:=ARRAY['installment_number','due_date','principal_amount','is_active'];
      WHEN 'loan_disbursements' THEN
        allowed_keys:=ARRAY['operational_date','origin','status','amount','currency','disbursed_at'];
      WHEN 'payments' THEN
        allowed_keys:=ARRAY['operational_date','status','classification','voided_at','responsible_user_id','currency'];
      ELSE RAISE EXCEPTION 'REPORT_OBLIGATION_UNKNOWN_SOURCE';
    END CASE;
  END IF;
  -- Project only the financial keys listed above. Never serialize evidence,
  -- customer details, receipt notes, payment method details or other PII.
  IF previous_row IS NOT NULL THEN
    SELECT jsonb_object_agg(key,value) INTO previous_row FROM jsonb_each(previous_row) WHERE key=ANY(allowed_keys);
  END IF;
  IF observed_row IS NOT NULL THEN
    SELECT jsonb_object_agg(key,value) INTO observed_row FROM jsonb_each(observed_row) WHERE key=ANY(allowed_keys);
  END IF;
  IF previous_row IS NOT DISTINCT FROM observed_row THEN RETURN NULL; END IF;

  SELECT l.servicing_branch_id INTO branch FROM public.loans l WHERE l.tenant_id=tenant AND l.id=loan;
  -- Read only the authoritative loan within the tenant already verified
  -- above, even when cash handling takes place at a different branch.
  IF loan IS NULL OR branch IS NULL THEN RAISE EXCEPTION 'REPORT_OBLIGATION_CONTEXT_MISSING'; END IF;

  IF TG_TABLE_NAME='loan_disbursements' AND TG_OP='INSERT' THEN
    SELECT observed_row||jsonb_build_object('executedSchedule',coalesce(jsonb_agg(
      jsonb_build_object('id',i.id,'number',i.installment_number,'dueOn',i.due_date,'principal',i.principal_amount)
      ORDER BY i.installment_number,i.id),'[]'::jsonb)) INTO observed_row
    FROM public.installments i WHERE (i.tenant_id,i.loan_id)=(tenant,loan) AND i.is_active;
    IF observed_row->>'origin'='WORKOUT_RESTRUCTURE_INTERNAL' THEN
      observed_row:=observed_row||jsonb_build_object('workoutId',source_row->'metadata'->>'workoutId',
        'sourceLoanId',source_row->'metadata'->>'sourceLoanId');
    END IF;
  END IF;

  INSERT INTO public.report_obligation_evidence(tenant_id,loan_id,branch_id,origin,source_id,action,previous,observed)
  VALUES (tenant,loan,branch,TG_TABLE_NAME,(source_row->>'id')::uuid,TG_OP,previous_row,observed_row);
  RETURN NULL;
END $$;

REVOKE EXECUTE ON FUNCTION public.capture_report_obligation_222() FROM PUBLIC;

CREATE TRIGGER report_obligation_capture_222 AFTER INSERT OR UPDATE OR DELETE ON public.installments
  FOR EACH ROW EXECUTE FUNCTION public.capture_report_obligation_222();
CREATE TRIGGER report_obligation_capture_222 AFTER INSERT OR UPDATE OR DELETE ON public.loan_disbursements
  FOR EACH ROW EXECUTE FUNCTION public.capture_report_obligation_222();
CREATE TRIGGER report_obligation_capture_222 AFTER INSERT OR UPDATE OR DELETE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.capture_report_obligation_222();
CREATE TRIGGER report_obligation_capture_222 AFTER INSERT OR UPDATE OR DELETE ON public.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION public.capture_report_obligation_222();

CREATE TABLE public.report_collection_revisions (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  opens_on date NOT NULL,
  closes_on date NOT NULL,
  version integer NOT NULL CHECK (version>0),
  method_version integer NOT NULL,
  recorded_through timestamptz NOT NULL DEFAULT statement_timestamp(),
  evidence_snapshot pg_snapshot NOT NULL DEFAULT pg_current_snapshot(),
  insertion_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
  proposed_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  decided_at timestamptz,
  decided_by uuid,
  decision_reason text CHECK (length(btrim(decision_reason)) BETWEEN 10 AND 1000),
  evidence_complete boolean NOT NULL,
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,opens_on,closes_on,version),
  FOREIGN KEY(tenant_id,opens_on) REFERENCES public.report_collection_boundaries(tenant_id,boundary_date),
  FOREIGN KEY(tenant_id,closes_on) REFERENCES public.report_collection_boundaries(tenant_id,boundary_date),
  FOREIGN KEY(tenant_id,method_version) REFERENCES public.report_collection_methods(tenant_id,version),
  FOREIGN KEY(tenant_id,proposed_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK (closes_on>opens_on),
  CHECK ((status='PROPOSED' AND num_nonnulls(decided_at,decided_by,decision_reason)=0)
     OR (status<>'PROPOSED' AND num_nonnulls(decided_at,decided_by,decision_reason)=3 AND proposed_by<>decided_by)),
  CHECK (status<>'APPROVED' OR evidence_complete)
);
CREATE TABLE public.report_collection_revision_amounts (
  tenant_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  opening_overdue numeric NOT NULL CHECK(opening_overdue>=0),
  period_due numeric NOT NULL CHECK(period_due>=0),
  originated_due numeric NOT NULL CHECK(originated_due>=0),
  recovered numeric NOT NULL CHECK(recovered>=0),
  prior_reversals numeric NOT NULL CHECK(prior_reversals>=0),
  PRIMARY KEY(tenant_id,revision_id,currency),
  FOREIGN KEY(tenant_id,revision_id) REFERENCES public.report_collection_revisions(tenant_id,id),
  CHECK (recovered<=opening_overdue+period_due+originated_due)
);

CREATE FUNCTION public.report_collection_revision_guard_222() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; required_permission text;
BEGIN
  IF TG_OP='INSERT' AND NEW.status='PROPOSED' THEN
    NEW.insertion_tx:=pg_current_xact_id();
    actor:=NEW.proposed_by;
    required_permission:='collection-goals.manage';
  ELSIF TG_OP='UPDATE' AND OLD.status='PROPOSED' AND NEW.status IN ('APPROVED','REJECTED')
    AND (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_reason'])
      IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_reason']) THEN
    actor:=NEW.decided_by;
    required_permission:='accounting.period.manage';
    NEW.decided_at:=statement_timestamp();
  ELSE RAISE EXCEPTION 'REPORT_COLLECTION_REVISION_IMMUTABLE';
  END IF;
  IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.report_collection_actor',true),'')::uuid
    OR NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
      CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS keys) p
      WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,actor) AND m.is_active AND u.is_active
        AND (p.keys @> ARRAY['*'] OR (p.keys @> ARRAY[required_permission,'branches.view-all','reports.view','collections.view','payments.view']
          AND NOT (p.keys @> ARRAY['portfolio.assigned'])))
    ) THEN RAISE EXCEPTION 'REPORT_COLLECTION_REVISION_ACTOR_FORBIDDEN'; END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION public.report_collection_revision_amount_guard_222() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP<>'INSERT' OR NOT EXISTS (
    SELECT 1 FROM public.report_collection_revisions r
    WHERE (r.tenant_id,r.id)=(NEW.tenant_id,NEW.revision_id) AND r.status='PROPOSED'
      AND r.insertion_tx=pg_current_xact_id()
      AND r.proposed_by=nullif(current_setting('app.report_collection_actor',true),'')::uuid
  ) THEN RAISE EXCEPTION 'REPORT_COLLECTION_REVISION_IMMUTABLE'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER report_collection_revision_guard_222 BEFORE INSERT OR UPDATE OR DELETE ON public.report_collection_revisions
  FOR EACH ROW EXECUTE FUNCTION public.report_collection_revision_guard_222();
CREATE TRIGGER report_collection_revision_truncate_222 BEFORE TRUNCATE ON public.report_collection_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION public.report_collection_revision_guard_222();
CREATE TRIGGER report_collection_revision_amount_guard_222 BEFORE INSERT OR UPDATE OR DELETE ON public.report_collection_revision_amounts
  FOR EACH ROW EXECUTE FUNCTION public.report_collection_revision_amount_guard_222();
CREATE TRIGGER report_collection_revision_amount_truncate_222 BEFORE TRUNCATE ON public.report_collection_revision_amounts
  FOR EACH STATEMENT EXECUTE FUNCTION public.report_collection_revision_amount_guard_222();
ALTER TABLE public.report_collection_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_collection_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.report_collection_revision_amounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_collection_revision_amounts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.report_collection_revisions,public.report_collection_revision_amounts FROM PUBLIC;
CREATE POLICY tenant_isolation ON public.report_collection_revisions USING (
  tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid) AND
  (SELECT current_setting('app.branch_scope_enabled',true)='true' AND current_setting('app.branch_all',true)='true'));
CREATE POLICY tenant_isolation ON public.report_collection_revision_amounts USING (
  tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid) AND
  (SELECT current_setting('app.branch_scope_enabled',true)='true' AND current_setting('app.branch_all',true)='true'));

INSERT INTO public.schema_migrations(version,name) VALUES (222,'Executed obligation evidence');
\endif
COMMIT;
