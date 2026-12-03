\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=200) AS apply_200 \gset
\if :apply_200
-- C4 only reads operational records. All writes are to compliance tables.
CREATE FUNCTION public.compliance_aml_actor_200(p_tenant uuid,p_actor uuid,p_permission text DEFAULT 'compliance.view')
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT public.compliance_confidential_actor_197(p_tenant,p_actor) AND EXISTS (
  SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id AND u.is_active
  JOIN public.roles r ON (r.tenant_id,r.id)=(m.tenant_id,m.role_id)
  CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS keys) p
  WHERE (m.tenant_id,m.user_id)=(p_tenant,p_actor) AND m.is_active
    AND (m.role='OWNER' OR p.keys && ARRAY['*','branches.view-all'])
    AND NOT ('portfolio.assigned'=ANY(p.keys)) AND r.code <> 'COLLECTOR'
    AND p.keys && ARRAY['*',p_permission] AND p.keys && ARRAY['*','compliance.view']
 );
$$;

CREATE TABLE public.compliance_aml_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  code text NOT NULL CHECK(code ~ '^[A-Z0-9][A-Z0-9-]{1,39}$'),
  version integer NOT NULL CHECK(version > 0),
  request_id uuid NOT NULL,
  title text NOT NULL CHECK(length(btrim(title)) BETWEEN 3 AND 180),
  basis text NOT NULL CHECK(length(btrim(basis)) BETWEEN 10 AND 3000),
  configuration jsonb NOT NULL CHECK(jsonb_typeof(configuration)='object'),
  effective_from date NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','ACTIVE','DISABLED')),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  approved_by uuid,
  approved_at timestamptz,
  approval_reason text,
  disabled_by uuid,
  disabled_at timestamptz,
  disable_reason text,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,code,version), UNIQUE(tenant_id,request_id),
  FOREIGN KEY(tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,approved_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,disabled_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK(approved_by IS NULL OR approved_by<>prepared_by),
  CHECK((status<>'DRAFT')=(approved_by IS NOT NULL AND approved_at IS NOT NULL AND length(btrim(approval_reason))>=10)),
  CHECK((status='DISABLED')=(disabled_by IS NOT NULL AND disabled_at IS NOT NULL AND length(btrim(disable_reason))>=10))
);
CREATE UNIQUE INDEX compliance_aml_one_active ON public.compliance_aml_rules(tenant_id,code) WHERE status='ACTIVE';

CREATE TABLE public.compliance_aml_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  request_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  mode text NOT NULL CHECK(mode IN ('SIMULATION','RETROSPECTIVE','PERIODIC')),
  from_day date NOT NULL,
  to_day date NOT NULL,
  scheduled_day date,
  cutoff_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  work_day date NOT NULL,
  last_subject text,
  state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','COMPLETE','FAILED','CANCELED')),
  next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  failures integer NOT NULL DEFAULT 0 CHECK(failures BETWEEN 0 AND 5),
  processed integer NOT NULL DEFAULT 0 CHECK(processed>=0),
  finished_at timestamptz,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,request_id), UNIQUE(tenant_id,rule_id,scheduled_day),
  FOREIGN KEY(tenant_id,rule_id) REFERENCES public.compliance_aml_rules(tenant_id,id),
  FOREIGN KEY(tenant_id,requested_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK(to_day-from_day BETWEEN 0 AND 89),
  CHECK(work_day BETWEEN from_day AND to_day),
  CHECK((mode='PERIODIC')=(scheduled_day IS NOT NULL)),
  CHECK((state='PENDING')=(finished_at IS NULL))
);
CREATE INDEX compliance_aml_pending ON public.compliance_aml_runs(tenant_id,next_attempt_at,id) WHERE state='PENDING';

CREATE TABLE public.compliance_aml_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  run_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  simulation boolean NOT NULL,
  operational_date date NOT NULL,
  subject_kind text NOT NULL CHECK(subject_kind IN ('CLIENT','BRANCH')),
  subject_id uuid NOT NULL,
  currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  measurements jsonb NOT NULL,
  evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='array' AND jsonb_array_length(evidence)>0),
  fingerprint text GENERATED ALWAYS AS (encode(public.digest(measurements::text || evidence::text,'sha256'),'hex')) STORED,
  detected_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,run_id) REFERENCES public.compliance_aml_runs(tenant_id,id),
  FOREIGN KEY(tenant_id,rule_id) REFERENCES public.compliance_aml_rules(tenant_id,id)
);
CREATE UNIQUE INDEX compliance_aml_detection_once ON public.compliance_aml_findings
 (tenant_id,rule_id,operational_date,subject_kind,subject_id,currency,fingerprint) WHERE NOT simulation;
CREATE UNIQUE INDEX compliance_aml_preview_once ON public.compliance_aml_findings
 (tenant_id,run_id,operational_date,subject_kind,subject_id,currency) WHERE simulation;
CREATE INDEX compliance_aml_findings_recent ON public.compliance_aml_findings(tenant_id,detected_at DESC,id DESC);

CREATE TABLE public.compliance_aml_reviews (
  tenant_id uuid NOT NULL,
  finding_id uuid NOT NULL,
  reviewed_by uuid NOT NULL,
  decision text NOT NULL CHECK(decision IN ('FALSE_POSITIVE','REFER')),
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 2000),
  reviewed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY(tenant_id,finding_id),
  FOREIGN KEY(tenant_id,finding_id) REFERENCES public.compliance_aml_findings(tenant_id,id),
  FOREIGN KEY(tenant_id,reviewed_by) REFERENCES public.memberships(tenant_id,user_id)
);

DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['compliance_aml_rules','compliance_aml_runs','compliance_aml_findings','compliance_aml_reviews'] LOOP
   EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')::uuid)',t);
   PERFORM public.compliance_protect_confidential_table_197(format('public.%I',t)::regclass);
   EXECUTE format('CREATE POLICY compliance_aml_institution ON public.%I AS RESTRICTIVE USING (public.compliance_aml_actor_200(tenant_id,public.compliance_acting_user_197()))',t);
   EXECUTE format('CREATE TRIGGER compliance_aml_no_delete BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.compliance_retained_197()',t);
   EXECUTE format('CREATE TRIGGER compliance_aml_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_retained_197()',t);
 END LOOP;
END $$;

CREATE FUNCTION public.compliance_aml_write_200() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid := public.compliance_acting_user_197();
DECLARE run public.compliance_aml_runs%ROWTYPE;
DECLARE rule public.compliance_aml_rules%ROWTYPE;
DECLARE finding public.compliance_aml_findings%ROWTYPE;
BEGIN
 IF NOT public.compliance_aml_actor_200(NEW.tenant_id,actor) THEN RAISE EXCEPTION 'COMPLIANCE_AML_SCOPE'; END IF;
 IF TG_TABLE_NAME='compliance_aml_rules' THEN
   IF TG_OP='INSERT' THEN
     IF NEW.prepared_by<>actor OR NEW.status<>'DRAFT' OR NOT public.compliance_aml_actor_200(NEW.tenant_id,actor,'compliance.policies.manage')
       THEN RAISE EXCEPTION 'COMPLIANCE_AML_TRANSITION'; END IF;
     NEW.prepared_at:=statement_timestamp();
   ELSE
     IF (to_jsonb(NEW)-ARRAY['status','approved_by','approved_at','approval_reason','disabled_by','disabled_at','disable_reason'])
       IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','approved_by','approved_at','approval_reason','disabled_by','disabled_at','disable_reason'])
       OR NOT public.compliance_aml_actor_200(NEW.tenant_id,actor,'compliance.policies.approve')
       THEN RAISE EXCEPTION 'COMPLIANCE_AML_TRANSITION'; END IF;
     IF OLD.status='DRAFT' AND NEW.status='ACTIVE' AND NEW.approved_by=actor AND OLD.prepared_by<>actor AND NEW.disabled_by IS NULL THEN
       NEW.approved_at:=statement_timestamp();
     ELSIF OLD.status='ACTIVE' AND NEW.status='DISABLED' AND NEW.disabled_by=actor
       AND (NEW.approved_by,NEW.approved_at,NEW.approval_reason) IS NOT DISTINCT FROM (OLD.approved_by,OLD.approved_at,OLD.approval_reason) THEN
       NEW.disabled_at:=statement_timestamp();
     ELSE RAISE EXCEPTION 'COMPLIANCE_AML_TRANSITION';
     END IF;
   END IF;
 ELSIF TG_TABLE_NAME='compliance_aml_runs' THEN
   IF TG_OP='INSERT' THEN
     SELECT * INTO rule FROM public.compliance_aml_rules WHERE (tenant_id,id)=(NEW.tenant_id,NEW.rule_id) FOR SHARE;
     IF NOT FOUND OR NEW.requested_by<>actor OR NEW.state<>'PENDING' OR NEW.work_day<>NEW.from_day OR NEW.last_subject IS NOT NULL
       OR NOT public.compliance_aml_actor_200(NEW.tenant_id,actor,'compliance.policies.manage')
       OR (NEW.mode<>'SIMULATION' AND (rule.status<>'ACTIVE' OR NEW.to_day<rule.effective_from))
       THEN RAISE EXCEPTION 'COMPLIANCE_AML_TRANSITION'; END IF;
     NEW.cutoff_at:=statement_timestamp();
   ELSE
     IF OLD.state<>'PENDING' OR NEW.work_day<OLD.work_day OR NEW.processed<OLD.processed
       OR (to_jsonb(NEW)-ARRAY['state','work_day','last_subject','failures','next_attempt_at','processed','finished_at'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','work_day','last_subject','failures','next_attempt_at','processed','finished_at'])
       THEN RAISE EXCEPTION 'COMPLIANCE_AML_TRANSITION'; END IF;
   END IF;
 ELSIF TG_TABLE_NAME='compliance_aml_findings' THEN
   IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'COMPLIANCE_RECORD_RETAINED'; END IF;
   SELECT * INTO run FROM public.compliance_aml_runs WHERE (tenant_id,id)=(NEW.tenant_id,NEW.run_id) FOR SHARE;
   IF NOT FOUND OR run.state<>'PENDING' OR run.rule_id<>NEW.rule_id OR run.work_day<>NEW.operational_date
     OR (run.mode='SIMULATION')<>NEW.simulation THEN RAISE EXCEPTION 'COMPLIANCE_AML_TRANSITION'; END IF;
   IF NOT NEW.simulation AND NOT EXISTS (
     SELECT 1 FROM public.compliance_aml_rules WHERE (tenant_id,id)=(NEW.tenant_id,NEW.rule_id) AND status='ACTIVE' FOR SHARE
   ) THEN RAISE EXCEPTION 'COMPLIANCE_AML_TRANSITION'; END IF;
   NEW.detected_at:=statement_timestamp();
 ELSE
   IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'COMPLIANCE_RECORD_RETAINED'; END IF;
   SELECT * INTO finding FROM public.compliance_aml_findings WHERE (tenant_id,id)=(NEW.tenant_id,NEW.finding_id);
   SELECT * INTO run FROM public.compliance_aml_runs WHERE (tenant_id,id)=(NEW.tenant_id,finding.run_id);
   SELECT * INTO rule FROM public.compliance_aml_rules WHERE (tenant_id,id)=(NEW.tenant_id,finding.rule_id);
   IF finding.id IS NULL OR finding.simulation OR NEW.reviewed_by<>actor OR run.requested_by=actor OR rule.prepared_by=actor
     OR NOT public.compliance_aml_actor_200(NEW.tenant_id,actor,'compliance.policies.approve')
     OR NOT public.user_conflict_declaration_current_161(NEW.tenant_id,actor)
     OR (finding.subject_kind='CLIENT' AND public.user_client_conflicted_161(NEW.tenant_id,actor,finding.subject_id))
     THEN RAISE EXCEPTION 'COMPLIANCE_AML_INDEPENDENT_REVIEW'; END IF;
   NEW.reviewed_at:=statement_timestamp();
 END IF;
 RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['compliance_aml_rules','compliance_aml_runs','compliance_aml_findings','compliance_aml_reviews'] LOOP
  EXECUTE format('CREATE TRIGGER compliance_aml_write BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.compliance_aml_write_200()',t);
 END LOOP;
END $$;

CREATE VIEW public.compliance_aml_operations WITH (security_invoker=true) AS
WITH base AS NOT MATERIALIZED (
 SELECT p.tenant_id, 'PAYMENT'::text AS kind, p.id, l.client_id, coalesce(p.collection_branch_id,l.servicing_branch_id) AS branch_id,
   p.currency, p.amount, p.operational_date AS day, p.created_at AS recorded_at, p.voided_at AS reversed_at,
   p.method::text AS channel, p.classification IN ('PRINCIPAL_PREPAYMENT','PAYOFF') AS prepayment, NULL::boolean AS third_party
 FROM public.payments p JOIN public.loans l ON (l.tenant_id,l.id)=(p.tenant_id,p.loan_id)
 WHERE p.status IN ('CONFIRMED','VOIDED')
 UNION ALL
 SELECT d.tenant_id,'DISBURSEMENT',d.id,l.client_id,coalesce(d.branch_id,l.origin_branch_id),coalesce(d.currency,l.currency),
   coalesce(d.amount,l.principal),d.operational_date,d.disbursed_at,d.reversed_at,d.method,false,NULL
 FROM public.loan_disbursements d JOIN public.loans l ON (l.tenant_id,l.id)=(d.tenant_id,d.loan_id)
 WHERE d.status IN ('CONFIRMED','REVERSED') AND d.origin='REAL_DISBURSEMENT'
 UNION ALL
 SELECT d.tenant_id,'DEPOSIT',d.id,d.client_id,d.branch_id,d.currency,d.amount,d.operational_date,d.created_at,rev.recorded_at,'CASH',false,false
 FROM public.customer_account_deposits d
 LEFT JOIN public.customer_account_movements rev ON rev.tenant_id=d.tenant_id AND rev.reversal_of=d.account_movement_id
 UNION ALL
 SELECT d.tenant_id,'BANK_DEPOSIT',d.id,d.client_id,d.branch_id,d.currency,d.amount,d.operational_date,d.confirmed_at,rev.recorded_at,d.channel,false,
   CASE WHEN length(public.identity_document_normalize_161(d.payer_document))>=5
      AND length(c.normalized_document_number)>=5 THEN public.identity_document_normalize_161(d.payer_document)<>c.normalized_document_number END
 FROM public.customer_account_bank_deposits d JOIN public.clients c ON (c.tenant_id,c.id)=(d.tenant_id,d.client_id)
 LEFT JOIN public.customer_account_movements rev ON rev.tenant_id=d.tenant_id AND rev.reversal_of=d.movement_id
 WHERE d.status IN ('CREDITED','REVERSED')
 UNION ALL
 SELECT w.tenant_id,'WITHDRAWAL',w.id,w.client_id,w.cash_branch_id,w.currency,w.amount,w.operational_date,w.executed_at,rev.recorded_at,'CASH',false,false
 FROM public.customer_account_withdrawals w
 LEFT JOIN public.customer_account_movements rev ON rev.tenant_id=w.tenant_id AND rev.reversal_of=w.account_movement_id
 WHERE w.account_movement_id IS NOT NULL
 UNION ALL
 SELECT t.tenant_id,'TRANSFER_OUT',t.id,t.origin_client_id,t.branch_id,t.currency,t.amount,t.operational_date,t.executed_at,rev.recorded_at,'INTERNAL',false,NULL
 FROM public.customer_account_transfers t
 LEFT JOIN public.customer_account_movements rev ON rev.tenant_id=t.tenant_id AND rev.reversal_of=t.debit_movement_id
 WHERE t.debit_movement_id IS NOT NULL
 UNION ALL
 SELECT t.tenant_id,'TRANSFER_IN',t.id,t.destination_client_id,a.branch_id,t.currency,t.amount,t.operational_date,t.executed_at,rev.recorded_at,'INTERNAL',false,NULL
 FROM public.customer_account_transfers t JOIN public.customer_accounts a ON (a.tenant_id,a.id)=(t.tenant_id,t.destination_account_id)
 LEFT JOIN public.customer_account_movements rev ON rev.tenant_id=t.tenant_id AND rev.reversal_of=t.credit_movement_id
 WHERE t.credit_movement_id IS NOT NULL AND t.destination_client_id<>t.origin_client_id
 UNION ALL
 SELECT c.tenant_id,CASE WHEN c.direction='INFLOW' THEN 'CASH_IN' ELSE 'CASH_OUT' END,c.id,NULL,c.branch_id,c.currency,
   c.amount,c.operational_date,c.created_at,c.reversed_at,'CASH',false,NULL
 FROM public.cash_movements c WHERE c.original_movement_id IS NULL
   AND coalesce(lower(c.source_type),'') NOT IN ('payment','payment_reversal','loan_payment','loan_disbursement','loan_disbursement_reversal',
      'customer_account_deposit','customer_account_withdrawal','account_cash_reversal')
), visible AS NOT MATERIALIZED (
 SELECT b.* FROM base b
 WHERE b.tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
   AND public.compliance_aml_actor_200(nullif(current_setting('app.tenant_id',true),'')::uuid,public.compliance_acting_user_197())
   AND b.recorded_at IS NOT NULL AND b.day IS NOT NULL AND b.branch_id IS NOT NULL
)
SELECT tenant_id,kind,id,client_id,branch_id,currency,amount,day,recorded_at,reversed_at,channel,prepayment,third_party,
  CASE WHEN client_id IS NULL THEN 'BRANCH' ELSE 'CLIENT' END AS subject_kind, coalesce(client_id,branch_id) AS subject_id,
  kind||':'||id::text AS ref_key
FROM visible
UNION ALL
SELECT b.tenant_id,'REVERSAL',b.id,b.client_id,b.branch_id,b.currency,b.amount,(b.reversed_at AT TIME ZONE o.timezone)::date,
  b.reversed_at,NULL,b.channel,false,NULL, CASE WHEN b.client_id IS NULL THEN 'BRANCH' ELSE 'CLIENT' END,
  coalesce(b.client_id,b.branch_id),'REVERSAL:'||b.kind||':'||b.id::text
FROM visible b JOIN public.organizations o ON o.id=b.tenant_id
WHERE b.reversed_at IS NOT NULL;
REVOKE ALL ON public.compliance_aml_operations FROM PUBLIC;
INSERT INTO public.schema_migrations(version,name) VALUES(200,'compliance_monitoring');
\endif
COMMIT;
