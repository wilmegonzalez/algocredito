-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS public.report_risk_evidence_229 (
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('OWNERSHIP','COVERAGE','RECOVERY','REVERSAL')),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  effective_on date NOT NULL CHECK (isfinite(effective_on)),
  expires_on date CHECK (expires_on IS NULL OR (isfinite(expires_on) AND expires_on>effective_on)),
  account_id uuid,
  origin_installment_id uuid,
  payment_id uuid,
  workout_id uuid,
  reverses_id uuid,
  amount numeric(18,2) CHECK (amount>0),
  details jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(details)='object'),
  evidence_file_id uuid NOT NULL,
  evidence_sha256 char(64) NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text CHECK (length(btrim(decision_reason)) BETWEEN 10 AND 1000),
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES public.customer_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,origin_installment_id) REFERENCES public.installments(tenant_id,id),
  FOREIGN KEY (tenant_id,payment_id) REFERENCES public.payments(tenant_id,id),
  FOREIGN KEY (tenant_id,workout_id) REFERENCES public.loan_workouts(tenant_id,id),
  FOREIGN KEY (tenant_id,reverses_id) REFERENCES public.report_risk_evidence_229(tenant_id,id),
  FOREIGN KEY (tenant_id,evidence_file_id) REFERENCES public.stored_files(tenant_id,id),
  FOREIGN KEY (tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK ((status='PROPOSED' AND decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL)
    OR (status<>'PROPOSED' AND decided_by IS NOT NULL AND decided_by<>prepared_by AND decided_at IS NOT NULL AND decision_reason IS NOT NULL)),
  CHECK (CASE kind
    WHEN 'OWNERSHIP' THEN account_id IS NOT NULL AND payment_id IS NULL AND origin_installment_id IS NULL AND reverses_id IS NULL AND workout_id IS NULL AND amount IS NULL
    WHEN 'COVERAGE' THEN account_id IS NULL AND payment_id IS NULL AND origin_installment_id IS NULL AND reverses_id IS NULL AND workout_id IS NULL AND amount IS NOT NULL
    WHEN 'RECOVERY' THEN account_id IS NULL AND payment_id IS NOT NULL AND origin_installment_id IS NOT NULL AND reverses_id IS NULL AND amount IS NOT NULL AND expires_on IS NULL
    ELSE account_id IS NULL AND payment_id IS NULL AND origin_installment_id IS NULL AND reverses_id IS NOT NULL AND workout_id IS NULL AND amount IS NULL AND expires_on IS NULL END)
);
CREATE UNIQUE INDEX IF NOT EXISTS report_risk_ownership_date_229 ON public.report_risk_evidence_229(tenant_id,account_id,effective_on)
  WHERE kind='OWNERSHIP' AND status='APPROVED';
CREATE UNIQUE INDEX IF NOT EXISTS report_risk_policy_date_229 ON public.report_risk_evidence_229(tenant_id,currency,effective_on)
  WHERE kind='COVERAGE' AND status='APPROVED';
CREATE UNIQUE INDEX IF NOT EXISTS report_risk_reversal_229 ON public.report_risk_evidence_229(tenant_id,reverses_id)
  WHERE kind='REVERSAL' AND status='APPROVED';
CREATE UNIQUE INDEX IF NOT EXISTS report_risk_submission_229 ON public.report_risk_evidence_229(tenant_id,kind,evidence_file_id);
CREATE INDEX IF NOT EXISTS report_risk_recovery_payment_229 ON public.report_risk_evidence_229(tenant_id,payment_id)
  WHERE kind='RECOVERY' AND status='APPROVED';
CREATE INDEX IF NOT EXISTS report_risk_recovery_origin_229 ON public.report_risk_evidence_229(tenant_id,origin_installment_id)
  WHERE kind='RECOVERY' AND status='APPROVED';
ALTER TABLE public.report_risk_evidence_229 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_risk_evidence_229 FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.report_risk_evidence_229 FROM PUBLIC;
DROP POLICY IF EXISTS report_risk_tenant_229 ON public.report_risk_evidence_229;
CREATE POLICY report_risk_tenant_229 ON public.report_risk_evidence_229
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));

CREATE OR REPLACE FUNCTION public.report_risk_guard_229() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; permission_key text; today date; payment record; obligation record;
        recovered numeric; origin_paid numeric; payment_used numeric; origin_used numeric;
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'REPORT_RISK_IMMUTABLE'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'PROPOSED' THEN RAISE EXCEPTION 'REPORT_RISK_PROPOSAL_REQUIRED'; END IF;
    actor:=NEW.prepared_by;
    permission_key:=CASE NEW.kind WHEN 'OWNERSHIP' THEN 'accounts.manage' WHEN 'COVERAGE' THEN 'accounting.settings.manage' ELSE 'collection-goals.manage' END;
    NEW.prepared_at:=clock_timestamp();
  ELSE
    IF OLD.status<>'PROPOSED' OR NEW.status NOT IN ('APPROVED','REJECTED') OR NEW.decided_by=OLD.prepared_by
      OR (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_reason'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_reason']) THEN
      RAISE EXCEPTION 'REPORT_RISK_INDEPENDENT_DECISION';
    END IF;
    actor:=NEW.decided_by;
    permission_key:='accounting.period.manage';
    NEW.decided_at:=clock_timestamp();
  END IF;
  IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.report_risk_actor',true),'')::uuid
    OR NOT EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
      JOIN public.roles r ON (r.tenant_id,r.id)=(m.tenant_id,m.role_id)
      JOIN public.organizations org ON org.id=m.tenant_id
      WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,actor) AND m.is_active AND u.is_active AND org.is_active AND NOT u.must_change_password AND r.code<>'COLLECTOR'
        AND (m.role='OWNER' OR (public.membership_effective_permissions_058(m.tenant_id,m.id) @>
          (ARRAY['reports.view','branches.view-all',permission_key]::text[] || CASE NEW.kind
            WHEN 'OWNERSHIP' THEN ARRAY['accounts.view','clients.view']
            WHEN 'COVERAGE' THEN ARRAY['accounts.view','accounting.view','clients.view']
            ELSE ARRAY['collections.view','payments.view','loans.view'] END)
          AND NOT ('portfolio.assigned'=ANY(public.membership_effective_permissions_058(m.tenant_id,m.id)))))) THEN
    RAISE EXCEPTION 'REPORT_RISK_ACTOR_FORBIDDEN';
  END IF;
  IF NEW.status='REJECTED' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stored_files f WHERE (f.tenant_id,f.id)=(NEW.tenant_id,NEW.evidence_file_id)
        AND f.created_by=NEW.prepared_by AND f.malware_scan_status IN ('CLEAN','SKIPPED_DEVELOPMENT') AND f.sha256=NEW.evidence_sha256 AND f.storage_key LIKE NEW.tenant_id::text||'/report-risk-evidence/%') THEN
    RAISE EXCEPTION 'REPORT_RISK_INVALID_EVIDENCE';
  END IF;
  SELECT (clock_timestamp() AT TIME ZONE o.timezone)::date INTO today FROM public.organizations o WHERE o.id=NEW.tenant_id;
  IF NEW.kind='OWNERSHIP' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_accounts a JOIN public.account_product_types t ON t.code=a.product_type
      WHERE (a.tenant_id,a.id,a.currency)=(NEW.tenant_id,NEW.account_id,NEW.currency) AND t.regulatory_class='DEPOSIT_TAKING')
      OR jsonb_typeof(NEW.details->'participants') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_OWNERSHIP'; END IF;
    IF jsonb_array_length(NEW.details->'participants') NOT BETWEEN 1 AND 30
      OR EXISTS (SELECT 1 FROM jsonb_to_recordset(NEW.details->'participants') AS s("clientId" uuid,bps integer)
        LEFT JOIN public.clients c ON (c.tenant_id,c.id)=(NEW.tenant_id,s."clientId")
        WHERE c.id IS NULL OR c.is_anonymized OR c.is_archived OR s.bps IS NULL OR s.bps NOT BETWEEN 1 AND 10000)
      OR (SELECT sum(s.bps)<>10000 OR count(*)<>count(DISTINCT s."clientId")
          FROM jsonb_to_recordset(NEW.details->'participants') AS s("clientId" uuid,bps integer))
      OR NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(NEW.details->'participants') AS s("clientId" uuid,bps integer)
        JOIN public.customer_account_parties h ON (h.tenant_id,h.account_id,h.client_id)=(NEW.tenant_id,NEW.account_id,s."clientId")
        JOIN public.organizations o ON o.id=h.tenant_id
        WHERE h.role='PRIMARY_HOLDER'
          AND h.valid_from<(NEW.effective_on+1)::timestamp AT TIME ZONE o.timezone
          AND (h.valid_until IS NULL OR h.valid_until>=(NEW.effective_on+1)::timestamp AT TIME ZONE o.timezone)) THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_OWNERSHIP'; END IF;
  ELSIF NEW.kind='COVERAGE' THEN
    IF coalesce(NEW.details->>'bps','') !~ '^(0|[1-9][0-9]{0,3}|10000)$'
      OR jsonb_typeof(NEW.details->'excludedProducts') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_POLICY'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(NEW.details->'excludedProducts') x(code)
        WHERE NOT EXISTS (SELECT 1 FROM public.account_product_types t WHERE t.code=x.code AND t.regulatory_class='DEPOSIT_TAKING')) THEN
      RAISE EXCEPTION 'REPORT_RISK_INVALID_POLICY'; END IF;
  ELSE
    IF NEW.effective_on>today THEN RAISE EXCEPTION 'REPORT_RISK_RECOVERY_DATE'; END IF;
    IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'REPORT_RISK_ISOLATION_REQUIRED'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('report-risk-recovery:'||NEW.tenant_id::text,0));
    IF NEW.kind='REVERSAL' THEN
      IF NOT EXISTS (SELECT 1 FROM public.report_risk_evidence_229 e WHERE (e.tenant_id,e.id)=(NEW.tenant_id,NEW.reverses_id)
        AND e.kind='RECOVERY' AND e.status='APPROVED' AND e.currency=NEW.currency AND e.effective_on<=NEW.effective_on) THEN
        RAISE EXCEPTION 'REPORT_RISK_INVALID_REVERSAL'; END IF;
      RETURN NEW;
    END IF;
    SELECT p.id,p.loan_id,p.status,p.currency,p.operational_date,p.created_at,l.client_id INTO payment FROM public.payments p JOIN public.loans l ON (l.tenant_id,l.id)=(p.tenant_id,p.loan_id)
      WHERE (p.tenant_id,p.id)=(NEW.tenant_id,NEW.payment_id) FOR SHARE OF p;
    SELECT i.id,i.loan_id,i.principal_amount,l.client_id,l.currency INTO obligation FROM public.installments i JOIN public.loans l ON (l.tenant_id,l.id)=(i.tenant_id,i.loan_id)
      WHERE (i.tenant_id,i.id)=(NEW.tenant_id,NEW.origin_installment_id) FOR SHARE OF i;
    IF payment.id IS NULL OR obligation.id IS NULL OR payment.status<>'CONFIRMED' OR payment.currency<>NEW.currency
      OR obligation.currency<>NEW.currency OR payment.client_id<>obligation.client_id OR payment.operational_date>NEW.effective_on
      OR obligation.loan_id=payment.loan_id THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_RECOVERY'; END IF;
    IF NEW.workout_id IS NOT NULL THEN
      IF NEW.details->>'relation' IS DISTINCT FROM 'WORKOUT' OR NOT EXISTS (SELECT 1 FROM public.loan_workouts w WHERE (w.tenant_id,w.id)=(NEW.tenant_id,NEW.workout_id)
        AND w.source_loan_id=obligation.loan_id AND w.resulting_loan_id=payment.loan_id AND w.status='APPLIED'
        AND w.applied_at<=payment.created_at) THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_RELATION'; END IF;
    ELSIF NEW.details->>'relation'='CHARGE_OFF' THEN
      IF NOT EXISTS (SELECT 1 FROM public.loan_charge_offs c WHERE c.tenant_id=NEW.tenant_id AND c.loan_id=obligation.loan_id
        AND c.status='APPLIED' AND c.decided_at<=payment.created_at) THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_RELATION'; END IF;
    ELSIF NEW.details->>'relation' IS DISTINCT FROM 'SUBSTITUTION' THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_RELATION'; END IF;
    SELECT coalesce(sum(a.principal_amount),0) INTO recovered FROM public.payment_allocations a
      WHERE (a.tenant_id,a.payment_id)=(NEW.tenant_id,NEW.payment_id);
    SELECT coalesce(sum(a.principal_amount),0) INTO origin_paid FROM public.payment_allocations a
      JOIN public.payments p ON (p.tenant_id,p.id)=(a.tenant_id,a.payment_id)
      WHERE (a.tenant_id,a.installment_id)=(NEW.tenant_id,NEW.origin_installment_id) AND p.status='CONFIRMED';
    SELECT coalesce(sum(e.amount) FILTER (WHERE e.payment_id=NEW.payment_id),0),
           coalesce(sum(e.amount) FILTER (WHERE e.origin_installment_id=NEW.origin_installment_id),0)
      INTO payment_used,origin_used FROM public.report_risk_evidence_229 e
      JOIN public.payments p ON (p.tenant_id,p.id)=(e.tenant_id,e.payment_id) AND p.status='CONFIRMED'
      WHERE e.tenant_id=NEW.tenant_id AND e.kind='RECOVERY' AND e.status='APPROVED'
        AND (e.payment_id=NEW.payment_id OR e.origin_installment_id=NEW.origin_installment_id)
        AND NOT EXISTS (SELECT 1 FROM public.report_risk_evidence_229 x WHERE x.tenant_id=e.tenant_id AND x.reverses_id=e.id AND x.kind='REVERSAL' AND x.status='APPROVED');
    IF EXISTS (SELECT 1 FROM public.report_risk_evidence_229 e
      WHERE (e.tenant_id,e.payment_id,e.origin_installment_id)=(NEW.tenant_id,NEW.payment_id,NEW.origin_installment_id)
        AND e.kind='RECOVERY' AND e.status='APPROVED' AND NOT EXISTS (
          SELECT 1 FROM public.report_risk_evidence_229 x WHERE (x.tenant_id,x.reverses_id)=(e.tenant_id,e.id)
            AND x.kind='REVERSAL' AND x.status='APPROVED')) THEN RAISE EXCEPTION 'REPORT_RISK_RECOVERY_DUPLICATE'; END IF;
    IF payment_used+NEW.amount>recovered OR origin_paid+origin_used+NEW.amount>obligation.principal_amount THEN
      RAISE EXCEPTION 'REPORT_RISK_RECOVERY_LIMIT'; END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS report_risk_rows_229 ON public.report_risk_evidence_229;
CREATE TRIGGER report_risk_rows_229 BEFORE INSERT OR UPDATE OR DELETE ON public.report_risk_evidence_229
  FOR EACH ROW EXECUTE FUNCTION public.report_risk_guard_229();
DROP TRIGGER IF EXISTS report_risk_truncate_229 ON public.report_risk_evidence_229;
CREATE TRIGGER report_risk_truncate_229 BEFORE TRUNCATE ON public.report_risk_evidence_229
  FOR EACH STATEMENT EXECUTE FUNCTION public.report_risk_guard_229();
REVOKE EXECUTE ON FUNCTION public.report_risk_guard_229() FROM PUBLIC;
INSERT INTO public.schema_migrations(version,name) VALUES(229,'Approved ownership coverage and recovery reporting evidence') ON CONFLICT (version) DO NOTHING;
COMMIT;
