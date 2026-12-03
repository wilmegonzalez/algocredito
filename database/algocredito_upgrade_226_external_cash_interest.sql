-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog,public,pg_temp;
DO $migration$
DECLARE patch record; definition text; original text; fragment text;
BEGIN
IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=226 AND name='Cash settlement of savings interest') THEN
  RETURN;
END IF;
IF coalesce((SELECT max(version) FROM public.schema_migrations),0)<>225
  OR NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=225 AND name='External interest reservation guard') THEN
  RAISE EXCEPTION 'EXTERNAL_CASH_INTEREST_226_REQUIRES_225';
END IF;

CREATE TABLE IF NOT EXISTS public.external_interest_cash_rules_226 (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  product_id uuid NOT NULL,
  currency char(3) NOT NULL,
  mode text NOT NULL CHECK (mode='CASH'),
  effective_from date NOT NULL CHECK (isfinite(effective_from)),
  effective_until date CHECK (isfinite(effective_until) AND effective_until>=effective_from),
  enabled boolean NOT NULL,
  payable_account_id uuid NOT NULL,
  cash_account_id uuid NOT NULL,
  tax_account_id uuid,
  tax_mode text NOT NULL CHECK (tax_mode IN ('EXEMPT','WITHHOLD')),
  rate_bps integer NOT NULL,
  exempt_through numeric(18,2) NOT NULL CHECK (exempt_through>=0),
  evidence text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 5 AND 500),
  proposed_by uuid NOT NULL,
  proposed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decision text CHECK (decision IN ('APPROVED','REJECTED')),
  decided_by uuid,
  decided_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,product_id) REFERENCES public.account_products(tenant_id,id),
  FOREIGN KEY (tenant_id,payable_account_id) REFERENCES public.accounting_chart_of_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,cash_account_id) REFERENCES public.accounting_chart_of_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,tax_account_id) REFERENCES public.accounting_chart_of_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,proposed_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK (payable_account_id<>cash_account_id AND (tax_account_id IS NULL OR tax_account_id NOT IN (payable_account_id,cash_account_id))),
  CHECK ((tax_mode='EXEMPT' AND rate_bps=0 AND exempt_through=0 AND tax_account_id IS NULL)
    OR (tax_mode='WITHHOLD' AND rate_bps BETWEEN 1 AND 9999 AND tax_account_id IS NOT NULL)),
  CHECK (num_nonnulls(decision,decided_by,decided_at)=0 OR
    (num_nonnulls(decision,decided_by,decided_at)=3 AND decided_by<>proposed_by))
);
CREATE UNIQUE INDEX IF NOT EXISTS external_interest_cash_rules_active_226 ON public.external_interest_cash_rules_226
  (tenant_id,product_id,currency,mode,effective_from) WHERE decision='APPROVED';

ALTER TABLE public.external_interest_reservations_225 ADD COLUMN IF NOT EXISTS approved_cash_rule_226 uuid;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='external_interest_reservations_225'::regclass
 AND conname='external_interest_approved_rule_226') THEN
 ALTER TABLE external_interest_reservations_225 ADD CONSTRAINT external_interest_approved_rule_226
 FOREIGN KEY (tenant_id,approved_cash_rule_226) REFERENCES public.external_interest_cash_rules_226(tenant_id,id);
END IF;

CREATE TABLE IF NOT EXISTS public.external_interest_cash_postings_226 (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  request_id uuid NOT NULL,
  account_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('PAYMENT','RETURN')),
  original_id uuid,
  currency char(3) NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  gross numeric(18,2) NOT NULL CHECK (gross>0),
  withheld numeric(18,2) NOT NULL CHECK (withheld>=0),
  net numeric(18,2) NOT NULL CHECK (net>0 AND gross=net+withheld),
  operational_date date NOT NULL,
  actor_id uuid NOT NULL,
  evidence text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 5 AND 500),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  application_txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  institution_name text NOT NULL,
  institution_timezone text NOT NULL,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,request_id) REFERENCES public.external_interest_reservations_225(tenant_id,request_id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES public.customer_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES public.branches(tenant_id,id),
  FOREIGN KEY (tenant_id,rule_id) REFERENCES public.external_interest_cash_rules_226(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,original_id) REFERENCES public.external_interest_cash_postings_226(tenant_id,id),
  CHECK ((kind='RETURN')=(original_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS external_interest_cash_payment_once_226 ON public.external_interest_cash_postings_226
  (tenant_id,request_id) WHERE kind='PAYMENT';
CREATE UNIQUE INDEX IF NOT EXISTS external_interest_cash_return_once_226 ON public.external_interest_cash_postings_226
  (tenant_id,original_id) WHERE kind='RETURN';
CREATE INDEX IF NOT EXISTS external_interest_cash_account_226 ON public.external_interest_cash_postings_226
  (tenant_id,account_id,ends_on) WHERE kind='PAYMENT';

CREATE TABLE IF NOT EXISTS public.external_interest_return_requests_226 (
  tenant_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 500),
  evidence text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 5 AND 500),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  approved_by uuid,
  approved_at timestamptz,
  withholding_unremitted boolean,
  PRIMARY KEY (tenant_id,payment_id),
  FOREIGN KEY (tenant_id,payment_id) REFERENCES public.external_interest_cash_postings_226(tenant_id,id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES public.branches(tenant_id,id),
  FOREIGN KEY (tenant_id,requested_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,approved_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK (num_nonnulls(approved_by,approved_at,withholding_unremitted)=0
    OR (num_nonnulls(approved_by,approved_at,withholding_unremitted)=3 AND approved_by<>requested_by))
);

ALTER TABLE public.external_interest_cash_rules_226 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_interest_cash_rules_226 FORCE ROW LEVEL SECURITY;
ALTER TABLE public.external_interest_cash_postings_226 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_interest_cash_postings_226 FORCE ROW LEVEL SECURITY;
ALTER TABLE public.external_interest_return_requests_226 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_interest_return_requests_226 FORCE ROW LEVEL SECURITY;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='public'
 AND tablename='external_interest_cash_rules_226' AND policyname='external_interest_cash_rules_tenant_226') THEN
 CREATE POLICY external_interest_cash_rules_tenant_226 ON public.external_interest_cash_rules_226
 USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='public'
 AND tablename='external_interest_cash_postings_226' AND policyname='external_interest_cash_postings_scope_226') THEN
 CREATE POLICY external_interest_cash_postings_scope_226 ON public.external_interest_cash_postings_226
 USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid) AND public.branch_scope_allows_043(branch_id));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='public'
 AND tablename='external_interest_return_requests_226' AND policyname='external_interest_return_requests_scope_226') THEN
 CREATE POLICY external_interest_return_requests_scope_226 ON public.external_interest_return_requests_226
 USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid) AND public.branch_scope_allows_043(branch_id));
END IF;
REVOKE ALL ON public.external_interest_cash_rules_226,public.external_interest_cash_postings_226,
  public.external_interest_return_requests_226 FROM PUBLIC;

CREATE FUNCTION public.external_interest_actor_226(p_tenant uuid,p_actor uuid,p_permissions text[]) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $f$
SELECT coalesce(p_tenant=nullif(current_setting('app.tenant_id',true),'')::uuid
 AND p_actor=nullif(current_setting('app.external_interest_actor',true),'')::uuid
 AND current_setting('app.branch_scope_enabled',true)='true'
 AND EXISTS (
  SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
  WHERE (m.tenant_id,m.user_id)=(p_tenant,p_actor) AND m.is_active AND u.is_active
    AND (public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY['*']
      OR public.membership_effective_permissions_058(m.tenant_id,m.id) @> p_permissions)
 ),false)
$f$;

CREATE FUNCTION public.external_interest_role_account_226(p_tenant uuid,p_branch uuid,p_currency text,p_role text)
RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $f$
 SELECT r.account_id FROM public.accounting_account_roles r
 JOIN public.accounting_chart_of_accounts a ON (a.tenant_id,a.id)=(r.tenant_id,r.account_id)
 WHERE r.tenant_id=p_tenant AND (r.branch_id=p_branch OR r.branch_id IS NULL)
   AND r.currency=p_currency AND r.role_code=p_role
   AND r.status='ACTIVE' AND a.is_active AND a.allows_posting
 ORDER BY (r.branch_id IS NOT NULL) DESC LIMIT 1
$f$;

CREATE FUNCTION public.external_interest_rule_guard_226() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $f$
BEGIN
 IF TG_OP NOT IN ('INSERT','UPDATE') THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_IMMUTABLE_226'; END IF;
 IF current_setting('app.branch_all',true) IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_FORBIDDEN_226'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('external-interest-preparation:'||NEW.tenant_id::text,0));
 IF TG_OP='INSERT' THEN
   IF num_nonnulls(NEW.decision,NEW.decided_by,NEW.decided_at)<>0
     OR NOT public.external_interest_actor_226(NEW.tenant_id,NEW.proposed_by,ARRAY['accounts.view','branches.view-all','accounting.mappings.manage','fiscal.manage'])
   THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_FORBIDDEN_226'; END IF;
   NEW.proposed_at:=clock_timestamp();
 ELSE
   IF OLD.decision IS NOT NULL OR NEW.decision IS NULL OR NEW.decided_by=OLD.proposed_by
     OR (to_jsonb(NEW)-ARRAY['decision','decided_by','decided_at']) IS DISTINCT FROM
        (to_jsonb(OLD)-ARRAY['decision','decided_by','decided_at'])
     OR NOT public.external_interest_actor_226(NEW.tenant_id,NEW.decided_by,ARRAY['accounts.view','branches.view-all','accounts.interest.approve','fiscal.manage'])
   THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_FORBIDDEN_226'; END IF;
   NEW.decided_at:=clock_timestamp();
 END IF;
 IF NEW.decision IS DISTINCT FROM 'REJECTED' AND (
   NOT EXISTS (SELECT 1 FROM public.account_products p WHERE (p.tenant_id,p.id)=(NEW.tenant_id,NEW.product_id)
       AND p.regulatory_class='DEPOSIT_TAKING')
   OR NOT EXISTS (SELECT 1 FROM public.accounting_chart_of_accounts a WHERE (a.tenant_id,a.id)=(NEW.tenant_id,NEW.payable_account_id)
       AND a.is_active AND a.allows_posting AND a.account_type='LIABILITY')
   OR NOT EXISTS (SELECT 1 FROM public.accounting_chart_of_accounts a WHERE (a.tenant_id,a.id)=(NEW.tenant_id,NEW.cash_account_id)
       AND a.is_active AND a.allows_posting AND a.account_type='ASSET' AND a.controlled_by='CASH')
   OR (NEW.tax_account_id IS NOT NULL AND NOT EXISTS (
     SELECT 1 FROM public.accounting_chart_of_accounts a WHERE (a.tenant_id,a.id)=(NEW.tenant_id,NEW.tax_account_id)
       AND a.is_active AND a.allows_posting AND a.account_type='LIABILITY' AND a.controlled_by IS NULL
       AND NOT public.account_liability_controlled_165(NEW.tenant_id,a.id)
       AND NOT public.account_interest_payable_controlled_173(NEW.tenant_id,a.id)))
 ) THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_RULE_INVALID_226'; END IF;
 RETURN NEW;
END
$f$;
CREATE TRIGGER external_interest_rule_guard_226 BEFORE INSERT OR UPDATE OR DELETE ON public.external_interest_cash_rules_226
 FOR EACH ROW EXECUTE FUNCTION public.external_interest_rule_guard_226();

CREATE FUNCTION public.external_interest_return_request_guard_226() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $f$
DECLARE original public.external_interest_cash_postings_226%ROWTYPE;
BEGIN
 IF TG_OP NOT IN ('INSERT','UPDATE') THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_IMMUTABLE_226'; END IF;
 SELECT * INTO original FROM public.external_interest_cash_postings_226
  WHERE (tenant_id,id)=(NEW.tenant_id,NEW.payment_id) AND kind='PAYMENT';
 IF original.id IS NULL OR public.branch_scope_allows_043(original.branch_id) IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'EXTERNAL_INTEREST_FORBIDDEN_226';
 END IF;
 IF TG_OP='INSERT' THEN
   IF num_nonnulls(NEW.approved_by,NEW.approved_at,NEW.withholding_unremitted)<>0
     OR NOT public.external_interest_actor_226(NEW.tenant_id,NEW.requested_by,ARRAY['accounts.view','accounts.interest.reverse'])
   THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_FORBIDDEN_226'; END IF;
   NEW.branch_id:=original.branch_id;
   NEW.requested_at:=clock_timestamp();
 ELSE
   IF OLD.approved_by IS NOT NULL OR NEW.approved_by IN (OLD.requested_by,original.actor_id)
     OR NEW.withholding_unremitted IS DISTINCT FROM true
     OR (to_jsonb(NEW)-ARRAY['approved_by','approved_at','withholding_unremitted']) IS DISTINCT FROM
        (to_jsonb(OLD)-ARRAY['approved_by','approved_at','withholding_unremitted'])
     OR NOT public.external_interest_actor_226(NEW.tenant_id,NEW.approved_by,ARRAY['accounts.view','accounts.interest.approve','cash.movements.reverse'])
   THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_FORBIDDEN_226'; END IF;
   NEW.approved_at:=clock_timestamp();
 END IF;
 RETURN NEW;
END
$f$;
CREATE TRIGGER external_interest_return_request_guard_226 BEFORE INSERT OR UPDATE OR DELETE ON public.external_interest_return_requests_226
 FOR EACH ROW EXECUTE FUNCTION public.external_interest_return_request_guard_226();

CREATE FUNCTION public.external_interest_cursor_226(p_tenant uuid,p_account uuid) RETURNS date
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $f$
 SELECT coalesce(
   -- A restitution can reopen a historical cycle while later ones stay settled.
   (SELECT min(p.starts_on) FROM public.external_interest_cash_postings_226 p
     WHERE (p.tenant_id,p.account_id,p.kind)=(p_tenant,p_account,'PAYMENT')
       AND EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 r
         WHERE (r.tenant_id,r.original_id)=(p.tenant_id,p.id))
       AND NOT EXISTS (SELECT 1 FROM public.customer_account_interest_postings moved
         WHERE (moved.tenant_id,moved.account_id)=(p_tenant,p_account)
           AND moved.period_start<=p.starts_on AND moved.period_end>=p.ends_on)
       AND NOT EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 settled
         WHERE (settled.tenant_id,settled.account_id,settled.kind)=(p_tenant,p_account,'PAYMENT')
           AND settled.starts_on=p.starts_on AND settled.ends_on=p.ends_on
           AND NOT EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 r
             WHERE (r.tenant_id,r.original_id)=(settled.tenant_id,settled.id)))
   ),
   (SELECT max(x.ends_on)+1 FROM (
   SELECT p.period_end AS ends_on FROM public.customer_account_interest_postings p
    WHERE (p.tenant_id,p.account_id)=(p_tenant,p_account)
   UNION ALL
   SELECT p.ends_on FROM public.external_interest_cash_postings_226 p
    WHERE (p.tenant_id,p.account_id)=(p_tenant,p_account) AND p.kind='PAYMENT'
      AND NOT EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 r
        WHERE r.tenant_id=p.tenant_id AND r.original_id=p.id)
 ) x),(SELECT min(a.period_start) FROM public.customer_account_interest_accruals a
   WHERE (a.tenant_id,a.account_id)=(p_tenant,p_account)))
$f$;

CREATE FUNCTION public.external_interest_cash_rule_226(
 p_tenant uuid,p_product uuid,p_branch uuid,p_currency text,p_day date
) RETURNS uuid LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $f$
DECLARE rule public.external_interest_cash_rules_226%ROWTYPE;
BEGIN
 SELECT * INTO rule FROM public.external_interest_cash_rules_226 r
  WHERE (r.tenant_id,r.product_id,r.currency,r.mode)=(p_tenant,p_product,p_currency,'CASH')
   AND r.decision='APPROVED' AND r.effective_from<=p_day ORDER BY r.effective_from DESC LIMIT 1;
 IF rule.id IS NULL OR NOT rule.enabled OR p_day>rule.effective_until
    OR rule.payable_account_id IS DISTINCT FROM public.external_interest_role_account_226(p_tenant,p_branch,p_currency,'CUSTOMER_SAVINGS_INTEREST_PAYABLE')
    OR rule.cash_account_id IS DISTINCT FROM public.external_interest_role_account_226(p_tenant,p_branch,p_currency,'CASHIER_CASH_CONTROL')
    OR (rule.tax_mode='WITHHOLD' AND NOT EXISTS (
      SELECT 1 FROM public.accounting_chart_of_accounts a WHERE (a.tenant_id,a.id)=(p_tenant,rule.tax_account_id)
      AND a.is_active AND a.allows_posting AND a.account_type='LIABILITY' AND a.controlled_by IS NULL
      AND NOT public.account_liability_controlled_165(p_tenant,a.id)
      AND NOT public.account_interest_payable_controlled_173(p_tenant,a.id)))
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_RULE_INVALID_226'; END IF;
 RETURN rule.id;
END
$f$;

CREATE FUNCTION public.external_interest_reservation_command_226(
 p_tenant uuid,p_account uuid,p_request uuid,p_actor uuid,p_expires timestamptz,p_reason text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $f$
DECLARE request_row public.external_interest_preparations_224%ROWTYPE;
 r public.external_interest_reservations_225%ROWTYPE;
 rule_id uuid;
BEGIN
 IF NOT public.external_interest_actor_226(p_tenant,p_actor,ARRAY['accounts.view','accounts.interest.approve'])
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_FORBIDDEN_226'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('external-interest-preparation:'||p_tenant::text,0));
 SELECT * INTO request_row FROM public.external_interest_preparations_224 p
  WHERE (p.tenant_id,p.id,p.account_id)=(p_tenant,p_request,p_account) AND p.kind='REQUEST' AND p.status='APPROVED' AND p.mode='CASH';
 IF request_row.id IS NULL OR p_actor=request_row.prepared_by OR public.branch_scope_allows_043(request_row.branch_id) IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_FORBIDDEN_226'; END IF;
 PERFORM 1 FROM public.customer_accounts a WHERE (a.tenant_id,a.id)=(p_tenant,p_account) FOR UPDATE;
 SELECT * INTO r FROM public.external_interest_reservations_225
  WHERE (tenant_id,request_id)=(p_tenant,p_request) FOR UPDATE;
 IF p_expires IS NOT NULL THEN
   IF p_actor<>request_row.decided_by OR p_reason IS NOT NULL
   THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_FORBIDDEN_226'; END IF;
   IF r.request_id IS NOT NULL THEN
     IF r.expires_at=p_expires AND r.reserved_by=p_actor THEN RETURN 'REPLAY'; END IF;
     RAISE EXCEPTION 'EXTERNAL_INTEREST_CONFLICT_226';
   END IF;
   rule_id:=public.external_interest_cash_rule_226(p_tenant,request_row.product_id,request_row.branch_id,request_row.currency,
     public.account_interest_today_173(p_tenant));
   INSERT INTO public.external_interest_reservations_225(tenant_id,request_id,reserved_by,expires_at,approved_cash_rule_226)
    VALUES(p_tenant,p_request,p_actor,p_expires,rule_id);
   RETURN 'RESERVED';
 END IF;
 IF r.request_id IS NULL OR EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 p
     WHERE (p.tenant_id,p.request_id,p.kind)=(p_tenant,p_request,'PAYMENT'))
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_CONFLICT_226'; END IF;
 IF r.released_at IS NOT NULL THEN
   IF r.released_by=p_actor AND r.release_reason=p_reason THEN RETURN 'REPLAY'; END IF;
   RAISE EXCEPTION 'EXTERNAL_INTEREST_CONFLICT_226';
 END IF;
 UPDATE public.external_interest_reservations_225 SET released_by=p_actor,release_reason=p_reason,
  release_kind=CASE WHEN expires_at<=clock_timestamp() THEN 'EXPIRED' ELSE 'CANCELLED' END
 WHERE (tenant_id,request_id)=(p_tenant,p_request) RETURNING * INTO r;
 RETURN r.release_kind;
END
$f$;

CREATE FUNCTION public.external_interest_posting_guard_226() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $f$
DECLARE
 r public.external_interest_reservations_225%ROWTYPE;
 req public.external_interest_preparations_224%ROWTYPE;
 rule public.external_interest_cash_rules_226%ROWTYPE;
 paid public.external_interest_cash_postings_226%ROWTYPE;
 reviewed public.external_interest_return_requests_226%ROWTYPE;
 a public.customer_accounts%ROWTYPE;
 facts record;
 expected_rule uuid;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_IMMUTABLE_226'; END IF;
 IF current_setting('transaction_isolation')<>'read committed'
   OR NOT public.external_interest_actor_226(NEW.tenant_id,NEW.actor_id,ARRAY['accounts.view','cash.movements.create','cash.sessions.operate','cash.view'])
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_FORBIDDEN_226'; END IF;
 IF NEW.kind='PAYMENT' THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('external-interest-preparation:'||NEW.tenant_id::text,0));
 ELSE
   SELECT * INTO paid FROM public.external_interest_cash_postings_226
    WHERE (tenant_id,id,kind)=(NEW.tenant_id,NEW.original_id,'PAYMENT');
   IF paid.id IS NULL THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_CONFLICT_226'; END IF;
   NEW.request_id:=paid.request_id;
 END IF;
 SELECT * INTO r FROM public.external_interest_reservations_225
   WHERE (tenant_id,request_id)=(NEW.tenant_id,NEW.request_id);
 IF r.request_id IS NULL OR NEW.account_id IS DISTINCT FROM r.account_id
   OR public.branch_scope_allows_043(r.branch_id) IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_FORBIDDEN_226'; END IF;
 SELECT * INTO a FROM public.customer_accounts WHERE (tenant_id,id)=(r.tenant_id,r.account_id) FOR UPDATE;
 PERFORM public.external_interest_take_fence_225(r.tenant_id,r.account_id);
 NEW.recorded_at:=clock_timestamp();
 NEW.application_txid:=pg_current_xact_id();
 SELECT coalesce(o.legal_name,o.name),o.timezone INTO NEW.institution_name,NEW.institution_timezone
   FROM public.financial_organizations_177 o WHERE o.id=NEW.tenant_id;
 IF NEW.operational_date IS DISTINCT FROM public.account_interest_today_173(r.tenant_id)
   OR a.status IS DISTINCT FROM 'ACTIVE' OR (a.branch_id,a.currency) IS DISTINCT FROM (r.branch_id,r.currency)
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_OBSOLETE_226'; END IF;
 NEW.branch_id:=r.branch_id;
 NEW.currency:=r.currency;
 NEW.starts_on:=r.starts_on;
 NEW.ends_on:=r.ends_on;
 NEW.gross:=r.gross_amount;
 IF NEW.kind='RETURN' THEN
   SELECT * INTO reviewed FROM public.external_interest_return_requests_226
    WHERE (tenant_id,payment_id)=(NEW.tenant_id,paid.id);
   IF reviewed.approved_by IS NULL OR reviewed.withholding_unremitted IS DISTINCT FROM true
     OR NEW.actor_id IN (reviewed.approved_by,reviewed.requested_by)
     OR NEW.operational_date<paid.operational_date
     OR NOT EXISTS (
       SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
       WHERE (m.tenant_id,m.user_id)=(r.tenant_id,reviewed.approved_by) AND m.is_active AND u.is_active
         AND (public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY['*']
           OR public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY['accounts.view','accounts.interest.approve','cash.movements.reverse'])
     )
     OR EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 q
       WHERE (q.tenant_id,q.original_id)=(paid.tenant_id,paid.id))
   THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_CONFLICT_226'; END IF;
   NEW.rule_id:=paid.rule_id;
   NEW.withheld:=paid.withheld;
   NEW.net:=paid.net;
   RETURN NEW;
 END IF;

 SELECT * INTO req FROM public.external_interest_preparations_224
  WHERE (tenant_id,id)=(r.tenant_id,r.request_id) AND kind='REQUEST' AND status='APPROVED' AND mode='CASH';
 IF r.released_at IS NOT NULL OR r.expires_at<=NEW.recorded_at OR req.id IS NULL
   OR NEW.actor_id IN (r.reserved_by,req.prepared_by,req.decided_by)
   OR a.restriction IN ('NO_DEBITS','TOTAL')
   OR NOT EXISTS (
     SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
     WHERE (m.tenant_id,m.user_id)=(r.tenant_id,req.decided_by) AND m.is_active AND u.is_active
       AND (public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY['*']
         OR public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY['accounts.view','accounts.interest.approve'])
   )
   OR NOT EXISTS (
     SELECT 1 FROM public.customer_account_parties h
     JOIN public.clients c ON (c.tenant_id,c.id)=(h.tenant_id,h.client_id)
     WHERE (h.tenant_id,h.account_id)=(r.tenant_id,r.account_id) AND h.role='PRIMARY_HOLDER' AND h.valid_until IS NULL
       AND c.approval_status='APPROVED' AND NOT c.is_archived AND NOT c.is_anonymized AND c.document_number IS NOT NULL
   )
   OR public.account_class_authorized_161(r.tenant_id,'DEPOSIT_TAKING') IS DISTINCT FROM true
   OR public.external_interest_cursor_226(r.tenant_id,r.account_id) IS DISTINCT FROM r.starts_on
   OR NOT EXISTS (
     SELECT 1 FROM public.external_interest_preparations_224 p
     JOIN LATERAL (SELECT id,enabled FROM public.external_interest_preparations_224
       WHERE tenant_id=r.tenant_id AND kind='POLICY' AND status='APPROVED'
       ORDER BY decided_at DESC,id DESC LIMIT 1) head ON head.id=p.parent_id AND head.enabled
     WHERE p.tenant_id=r.tenant_id AND p.id=req.parent_id AND p.product_id=a.product_id
       AND p.mode='CASH' AND p.status='APPROVED'
       AND p.id=(SELECT x.id FROM public.external_interest_preparations_224 x
         WHERE (x.tenant_id,x.parent_id,x.product_id)=(p.tenant_id,p.parent_id,p.product_id)
          AND x.kind='PRODUCT' AND x.status='APPROVED' ORDER BY x.decided_at DESC,x.id DESC LIMIT 1)
   )
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_OBSOLETE_226'; END IF;
 expected_rule:=NEW.rule_id;
 NEW.rule_id:=public.external_interest_cash_rule_226(r.tenant_id,a.product_id,r.branch_id,r.currency,NEW.operational_date);
 IF NEW.rule_id IS DISTINCT FROM expected_rule OR NEW.rule_id IS DISTINCT FROM r.approved_cash_rule_226 THEN
   RAISE EXCEPTION 'EXTERNAL_INTEREST_OBSOLETE_226';
 END IF;
 SELECT * INTO rule FROM public.external_interest_cash_rules_226 WHERE (tenant_id,id)=(r.tenant_id,NEW.rule_id);
 SELECT sum(d.amount) AS gross,jsonb_agg(d.id ORDER BY d.period_start) AS ids,
   bool_and(d.status='ACCRUED' AND d.posting_id IS NULL AND (d.amount=0 OR EXISTS (
     SELECT 1 FROM public.accounting_journal_lines l WHERE (l.tenant_id,l.entry_id,l.account_id,l.direction,l.amount)=
       (d.tenant_id,d.journal_entry_id,rule.payable_account_id,'CREDIT',d.amount)
   ))) AS open INTO facts
 FROM public.customer_account_interest_accruals d
 WHERE (d.tenant_id,d.account_id)=(r.tenant_id,r.account_id) AND d.period_start<=r.ends_on AND d.period_end>=r.starts_on;
 IF facts.gross IS DISTINCT FROM r.gross_amount OR facts.ids IS DISTINCT FROM req.accruals OR facts.open IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_OBSOLETE_226'; END IF;
 NEW.withheld:=CASE WHEN rule.tax_mode='EXEMPT' OR NEW.gross<=rule.exempt_through THEN 0
    ELSE round(NEW.gross*rule.rate_bps/10000,2) END;
 NEW.net:=NEW.gross-NEW.withheld;
 IF NEW.net<=0 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_ZERO_NET_226'; END IF;
 RETURN NEW;
END
$f$;
CREATE TRIGGER external_interest_posting_guard_226 BEFORE INSERT OR UPDATE OR DELETE ON public.external_interest_cash_postings_226
 FOR EACH ROW EXECUTE FUNCTION public.external_interest_posting_guard_226();

-- Extend only the live allowlists. Their previous checks remain in the new predicates.
FOR patch IN SELECT * FROM (VALUES
  ('cash_movements','cash_movements_type_valid_116','movement_type IN (''SAVINGS_INTEREST_CASH'',''SAVINGS_INTEREST_RETURN'')'),
  ('cash_movements','cash_movements_source_valid_118','source_type IN (''savings_interest_cash'',''savings_interest_return'')'),
  ('cash_denomination_movements','cash_denomination_movements_source_valid_118','source_type IN (''SAVINGS_INTEREST_CASH'',''SAVINGS_INTEREST_RETURN'')'),
  ('accounting_events','accounting_event_operation_valid_140','operation_type=''SAVINGS_INTEREST_CASH'' AND source_type=''cash_movement'''),
  ('accounting_journal_entries','accounting_entry_operation_valid_140','operation_type=''SAVINGS_INTEREST_CASH'' AND source_type=''cash_movement''')
) AS x(rel,con,addition)
LOOP
 SELECT pg_get_expr(c.conbin,c.conrelid) INTO original FROM pg_constraint c
  WHERE c.conrelid=to_regclass('public.'||patch.rel) AND c.conname=patch.con AND c.contype='c';
 IF original IS NULL THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_226_CONTRACT_DRIFT: %',patch.con; END IF;
 EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',patch.rel,patch.con);
 EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK ((%s) OR (%s))',patch.rel,patch.con,original,patch.addition);
END LOOP;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='cash_movements'::regclass
 AND conname='cash_movements_interest_source_226') THEN
 ALTER TABLE cash_movements ADD CONSTRAINT cash_movements_interest_source_226 CHECK (
 (movement_type='SAVINGS_INTEREST_CASH')=(source_type IS NOT DISTINCT FROM 'savings_interest_cash')
 AND (movement_type='SAVINGS_INTEREST_RETURN')=(source_type IS NOT DISTINCT FROM 'savings_interest_return')
 AND (movement_type NOT IN ('SAVINGS_INTEREST_CASH','SAVINGS_INTEREST_RETURN') OR (
 source_id IS NOT NULL AND sequence_code IS NOT NULL AND bank_account_id IS NULL AND status='POSTED'
 AND direction=CASE WHEN movement_type='SAVINGS_INTEREST_CASH' THEN 'OUTFLOW' ELSE 'INFLOW' END
 )));
END IF;
CREATE UNIQUE INDEX IF NOT EXISTS external_interest_cash_leg_226 ON public.cash_movements
 (tenant_id,source_type,source_id) WHERE source_type IN ('savings_interest_cash','savings_interest_return');
CREATE UNIQUE INDEX IF NOT EXISTS external_interest_cash_event_226 ON public.accounting_events (tenant_id,source_id)
 WHERE operation_type='SAVINGS_INTEREST_CASH' AND reversal_of_event_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS external_interest_cash_reverse_event_226 ON public.accounting_events (tenant_id,source_id)
 WHERE operation_type='SAVINGS_INTEREST_CASH' AND reversal_of_event_id IS NOT NULL;

-- Modify narrow, explicitly checked locations in live canonical guards.
-- Fail closed on source drift rather than replacing a newer historical body.
definition:=pg_get_functiondef('public.accounting_line_guard_124()'::regprocedure);
fragment:=$piece$OR (origen = 'customer_account_interest_posting' AND operacion = 'ACCOUNT_INTEREST_CREDIT'), false)$piece$;
IF position(fragment IN definition)=0 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_226_CONTRACT_DRIFT: interest payable'; END IF;
EXECUTE replace(definition,fragment,
 $piece$OR (origen = 'customer_account_interest_posting' AND operacion = 'ACCOUNT_INTEREST_CREDIT')
                    OR (origen = 'cash_movement' AND operacion = 'SAVINGS_INTEREST_CASH'), false)$piece$);

definition:=pg_get_functiondef('public.accounting_line_operational_dimensions_141()'::regprocedure);
fragment:=$piece$  IF source_record.source_type='cash_movement' THEN$piece$;
IF position(fragment IN definition)=0 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_226_CONTRACT_DRIFT: cash dimensions'; END IF;
EXECUTE replace(definition,fragment,$piece$  IF source_record.source_type='cash_movement' AND EXISTS (
    SELECT 1 FROM public.accounting_journal_entries j
    WHERE (j.tenant_id,j.id,j.operation_type)=(NEW.tenant_id,NEW.entry_id,'SAVINGS_INTEREST_CASH')
      AND j.reversal_of_entry_id IS NOT NULL
  ) THEN
    SELECT s.cash_register_id,s.responsible_user_id INTO NEW.cash_register_id,NEW.officer_user_id
     FROM public.cash_movements original
     JOIN public.external_interest_cash_postings_226 p ON (p.tenant_id,p.original_id)=(original.tenant_id,original.source_id)
     JOIN public.cash_movements m ON (m.tenant_id,m.source_type,m.source_id)=(p.tenant_id,'savings_interest_return',p.id)
     JOIN public.cash_sessions s ON (s.tenant_id,s.id)=(m.tenant_id,m.cash_session_id)
     WHERE (original.tenant_id,original.id,original.source_type)=(NEW.tenant_id,source_record.source_id,'savings_interest_cash');
  ELSIF source_record.source_type='cash_movement' THEN$piece$);

definition:=pg_get_functiondef('public.customer_account_interest_posting_guard_173()'::regprocedure);
fragment:=$piece$expected := coalesce((SELECT max(p.period_end) + 1 FROM public.customer_account_interest_postings p
                           WHERE p.tenant_id = NEW.tenant_id AND p.account_id = NEW.account_id),
                         (SELECT min(x.period_start) FROM public.customer_account_interest_accruals x
                           WHERE x.tenant_id = NEW.tenant_id AND x.account_id = NEW.account_id));$piece$;
IF position(fragment IN definition)=0 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_226_CONTRACT_DRIFT: posting cursor'; END IF;
EXECUTE replace(definition,fragment,'expected := public.external_interest_cursor_226(NEW.tenant_id,NEW.account_id);');

definition:=pg_get_functiondef('public.customer_account_interest_close_guard_173()'::regprocedure);
fragment:=$piece$AND a.account_id = NEW.id AND a.status IN ('PROCESSING','ACCRUED') AND a.amount > 0)$piece$;
IF position(fragment IN definition)=0 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_226_CONTRACT_DRIFT: close guard'; END IF;
EXECUTE replace(definition,fragment,$piece$AND a.account_id = NEW.id AND a.status IN ('PROCESSING','ACCRUED') AND a.amount > 0
              AND (a.status='PROCESSING' OR a.period_end>=public.external_interest_cursor_226(NEW.tenant_id,NEW.id)))$piece$);

definition:=pg_get_functiondef('public.external_interest_preparations_guard_224()'::regprocedure);
fragment:=$piece$(SELECT min(a.period_start) FROM public.customer_account_interest_accruals a
       WHERE (a.tenant_id,a.account_id)=(NEW.tenant_id,NEW.account_id)
         AND a.status='ACCRUED' AND a.posting_id IS NULL)$piece$;
IF position(fragment IN definition)=0 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_226_CONTRACT_DRIFT: preparation cursor'; END IF;
EXECUTE replace(definition,fragment,'public.external_interest_cursor_226(NEW.tenant_id,NEW.account_id)');

definition:=pg_get_functiondef('public.external_interest_preparations_guard_224()'::regprocedure);
fragment:=$piece$AND p.status IN ('PROPOSED','APPROVED') AND p.accruals ?| ARRAY(SELECT jsonb_array_elements_text(facts.accruals)))$piece$;
IF position(fragment IN definition)=0 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_226_CONTRACT_DRIFT: renewal'; END IF;
EXECUTE replace(definition,fragment,$piece$AND p.status IN ('PROPOSED','APPROVED') AND p.accruals ?| ARRAY(SELECT jsonb_array_elements_text(facts.accruals))
        AND NOT EXISTS (
          SELECT 1 FROM public.external_interest_reservations_225 r WHERE (r.tenant_id,r.request_id)=(p.tenant_id,p.id)
          AND (r.released_at IS NOT NULL OR r.expires_at<=clock_timestamp() OR EXISTS (
            SELECT 1 FROM public.external_interest_cash_postings_226 paid
            JOIN public.external_interest_cash_postings_226 returned ON (returned.tenant_id,returned.original_id)=(paid.tenant_id,paid.id)
            WHERE (paid.tenant_id,paid.request_id,paid.kind)=(r.tenant_id,r.request_id,'PAYMENT')
          ))
        ))$piece$);

definition:=pg_get_functiondef('public.external_interest_reservation_guard_225()'::regprocedure);
fragment:=$piece$earlier.status='ACCRUED' AND earlier.posting_id IS NULL AND earlier.period_start<request_row.starts_on$piece$;
IF position(fragment IN definition)=0 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_226_CONTRACT_DRIFT: reservation cursor'; END IF;
EXECUTE replace(definition,fragment,$piece$earlier.status='ACCRUED' AND earlier.posting_id IS NULL
        AND earlier.period_start>=public.external_interest_cursor_226(NEW.tenant_id,request_row.account_id)
        AND earlier.period_start<request_row.starts_on$piece$);

definition:=pg_get_functiondef('public.external_interest_reservation_guard_225()'::regprocedure);
fragment:=$piece$public.account_interest_authorized_174(NEW.tenant_id,'DEPOSIT_TAKING')$piece$;
IF position(fragment IN definition)=0 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_226_CONTRACT_DRIFT: reservation fiscal eligibility'; END IF;
EXECUTE replace(definition,fragment,$piece$public.account_class_authorized_161(NEW.tenant_id,'DEPOSIT_TAKING')$piece$);

definition:=pg_get_functiondef('public.external_interest_capitalization_guard_225()'::regprocedure);
fragment:=$piece$IF EXISTS (
    SELECT 1 FROM public.external_interest_reservations_225 r$piece$;
IF position(fragment IN definition)=0 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_226_CONTRACT_DRIFT: capitalization exclusion'; END IF;
EXECUTE replace(definition,fragment,$piece$IF EXISTS (
    SELECT 1 FROM public.external_interest_cash_postings_226 p
     WHERE (p.tenant_id,p.account_id,p.kind)=(NEW.tenant_id,NEW.account_id,'PAYMENT')
       AND p.starts_on<=NEW.period_end AND p.ends_on>=NEW.period_start
       AND NOT EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 x WHERE (x.tenant_id,x.original_id)=(p.tenant_id,p.id))
  ) OR EXISTS (
    SELECT 1 FROM public.external_interest_reservations_225 r$piece$);
definition:=pg_get_functiondef('public.external_interest_capitalization_guard_225()'::regprocedure);
fragment:=$piece$r.released_at IS NULL AND r.expires_at>clock_timestamp()$piece$;
IF position(fragment IN definition)=0 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_226_CONTRACT_DRIFT: reservation exclusion'; END IF;
EXECUTE replace(definition,fragment,$piece$r.released_at IS NULL AND r.expires_at>clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 p
        WHERE (p.tenant_id,p.request_id,p.kind)=(r.tenant_id,r.request_id,'PAYMENT'))$piece$);

CREATE FUNCTION public.external_interest_cash_leg_guard_226() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $f$
DECLARE p public.external_interest_cash_postings_226%ROWTYPE; s record; denom record;
BEGIN
 SELECT * INTO p FROM public.external_interest_cash_postings_226 WHERE (tenant_id,id)=(NEW.tenant_id,NEW.source_id);
 IF p.id IS NULL OR p.application_txid IS DISTINCT FROM pg_current_xact_id() OR p.actor_id IS DISTINCT FROM NEW.created_by
  OR NOT public.external_interest_actor_226(NEW.tenant_id,NEW.created_by,ARRAY['accounts.view','cash.movements.create','cash.sessions.operate','cash.view'])
  OR (p.branch_id,p.currency,p.operational_date) IS DISTINCT FROM (NEW.branch_id,NEW.currency,NEW.operational_date)
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_CASH_LEG_226'; END IF;
 SELECT cs.*,r.register_type,r.status AS register_status INTO s FROM public.cash_sessions cs
 JOIN public.cash_registers r ON (r.tenant_id,r.id)=(cs.tenant_id,cs.cash_register_id)
 WHERE (cs.tenant_id,cs.id)=(NEW.tenant_id,NEW.cash_session_id) FOR UPDATE OF cs;
 IF s.id IS NULL OR s.status NOT IN ('OPEN','REOPENED') OR s.register_type<>'PHYSICAL' OR s.register_status<>'ACTIVE'
   OR (s.branch_id,s.currency,s.operational_date,s.responsible_user_id)
      IS DISTINCT FROM (p.branch_id,p.currency,p.operational_date,p.actor_id)
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_CASH_LEG_226'; END IF;
 IF public.cash_audit_lock_active_061(NEW.tenant_id,s.cash_register_id,NULL,p.actor_id) THEN
   RAISE EXCEPTION 'EXTERNAL_INTEREST_CASH_LEG_226';
 END IF;
 IF TG_TABLE_NAME='cash_movements' THEN
   IF (NEW.amount,NEW.source_type) IS DISTINCT FROM (p.net,CASE WHEN p.kind='PAYMENT' THEN 'savings_interest_cash' ELSE 'savings_interest_return' END)
   THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_CASH_LEG_226'; END IF;
 ELSE
   SELECT * INTO denom FROM public.currency_denominations WHERE id=NEW.denomination_id;
   IF denom.currency IS DISTINCT FROM p.currency OR NEW.cashier_user_id<>p.actor_id OR NEW.cash_register_id<>s.cash_register_id
     OR (NEW.direction,NEW.source_type) IS DISTINCT FROM
        (CASE WHEN p.kind='PAYMENT' THEN 'OUT' ELSE 'IN' END,
         CASE WHEN p.kind='PAYMENT' THEN 'SAVINGS_INTEREST_CASH' ELSE 'SAVINGS_INTEREST_RETURN' END)
     OR (p.kind='PAYMENT' AND NEW.quantity>coalesce((SELECT sum(CASE d.direction WHEN 'IN' THEN d.quantity ELSE -d.quantity END)
       FROM public.cash_denomination_movements d WHERE
       (d.tenant_id,d.cash_session_id,d.denomination_id)=(NEW.tenant_id,NEW.cash_session_id,NEW.denomination_id)),0))
   THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_CASH_LEG_226'; END IF;
 END IF;
 RETURN NEW;
END
$f$;
CREATE TRIGGER external_interest_cash_leg_guard_226 BEFORE INSERT ON public.cash_movements
 FOR EACH ROW WHEN (NEW.source_type IN ('savings_interest_cash','savings_interest_return'))
 EXECUTE FUNCTION public.external_interest_cash_leg_guard_226();
CREATE TRIGGER external_interest_denomination_guard_226 BEFORE INSERT ON public.cash_denomination_movements
 FOR EACH ROW WHEN (NEW.source_type IN ('SAVINGS_INTEREST_CASH','SAVINGS_INTEREST_RETURN'))
 EXECUTE FUNCTION public.external_interest_cash_leg_guard_226();

CREATE FUNCTION public.external_interest_cash_immutable_226() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $f$
BEGIN
 IF NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_IMMUTABLE_226'; END IF;
 RETURN NEW;
END
$f$;
CREATE TRIGGER external_interest_cash_immutable_226 BEFORE UPDATE ON public.cash_movements
 FOR EACH ROW WHEN (OLD.source_type IN ('savings_interest_cash','savings_interest_return'))
 EXECUTE FUNCTION public.external_interest_cash_immutable_226();

CREATE FUNCTION public.external_interest_complete_226() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $f$
DECLARE p public.external_interest_cash_postings_226%ROWTYPE;
 rule public.external_interest_cash_rules_226%ROWTYPE;
 m public.cash_movements%ROWTYPE; origin uuid;
 e public.accounting_events%ROWTYPE; reversed_event uuid;
 amount numeric; consistent boolean;
BEGIN
 CASE TG_TABLE_NAME
 WHEN 'external_interest_cash_postings_226' THEN
   SELECT * INTO p FROM public.external_interest_cash_postings_226 WHERE (tenant_id,id)=(NEW.tenant_id,NEW.id);
 WHEN 'accounting_events' THEN
   SELECT source_id INTO origin FROM public.cash_movements WHERE (tenant_id,id,source_type)=(NEW.tenant_id,NEW.source_id,'savings_interest_cash');
   IF NEW.reversal_of_event_id IS NULL THEN
     SELECT * INTO p FROM public.external_interest_cash_postings_226 WHERE (tenant_id,id,kind)=(NEW.tenant_id,origin,'PAYMENT');
   ELSE
     SELECT * INTO p FROM public.external_interest_cash_postings_226 WHERE (tenant_id,original_id,kind)=(NEW.tenant_id,origin,'RETURN');
   END IF;
 ELSE RAISE EXCEPTION 'EXTERNAL_INTEREST_INCOMPLETE_226';
 END CASE;
 IF p.id IS NULL THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_INCOMPLETE_226'; END IF;
 SELECT * INTO rule FROM public.external_interest_cash_rules_226 WHERE (tenant_id,id)=(p.tenant_id,p.rule_id);
 SELECT * INTO m FROM public.cash_movements WHERE (tenant_id,source_id,source_type)=(p.tenant_id,p.id,
  CASE WHEN p.kind='PAYMENT' THEN 'savings_interest_cash' ELSE 'savings_interest_return' END);
 IF m.id IS NULL THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_INCOMPLETE_226'; END IF;
 SELECT sum(d.quantity*u.face_value),bool_and((d.cash_session_id,d.branch_id,d.operational_date,d.created_by)=
   (m.cash_session_id,m.branch_id,p.operational_date,p.actor_id)) INTO amount,consistent
 FROM public.cash_denomination_movements d JOIN public.currency_denominations u ON u.id=d.denomination_id
 WHERE (d.tenant_id,d.source_id,d.source_type)=(p.tenant_id,p.id,
   CASE WHEN p.kind='PAYMENT' THEN 'SAVINGS_INTEREST_CASH' ELSE 'SAVINGS_INTEREST_RETURN' END);
 IF amount IS DISTINCT FROM p.net OR consistent IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'EXTERNAL_INTEREST_INCOMPLETE_226';
 END IF;
 IF p.kind='PAYMENT' THEN
   origin:=m.id;
 ELSE
   SELECT id INTO origin FROM public.cash_movements WHERE (tenant_id,source_id,source_type)=(p.tenant_id,p.original_id,'savings_interest_cash');
   SELECT x.id INTO reversed_event FROM public.accounting_events x
     WHERE (x.tenant_id,x.source_type,x.source_id,x.operation_type,x.status)=(p.tenant_id,'cash_movement',origin,'SAVINGS_INTEREST_CASH','REVERSED')
       AND x.reversal_of_event_id IS NULL;
   IF reversed_event IS NULL THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_INCOMPLETE_226'; END IF;
 END IF;
 SELECT * INTO e FROM public.accounting_events x WHERE
  (x.tenant_id,x.source_type,x.source_id,x.operation_type)=(p.tenant_id,'cash_movement',origin,'SAVINGS_INTEREST_CASH')
  AND x.reversal_of_event_id IS NOT DISTINCT FROM reversed_event;
 IF e.id IS NULL OR (e.branch_id,e.currency,e.amount,e.business_date,e.created_by) IS DISTINCT FROM
    (p.branch_id,p.currency,p.gross,p.operational_date,p.actor_id)
    OR e.status<>'POSTED' OR e.journal_entry_id IS NULL
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_INCOMPLETE_226'; END IF;

 IF (SELECT count(*) FROM public.accounting_journal_lines l WHERE (l.tenant_id,l.entry_id)=(p.tenant_id,e.journal_entry_id))
      <> (CASE WHEN p.withheld=0 THEN 2 ELSE 3 END)
    OR EXISTS (
      SELECT 1 FROM (VALUES
       (rule.payable_account_id,CASE WHEN p.kind='PAYMENT' THEN 'DEBIT' ELSE 'CREDIT' END,p.gross),
       (rule.cash_account_id,CASE WHEN p.kind='PAYMENT' THEN 'CREDIT' ELSE 'DEBIT' END,p.net),
       (rule.tax_account_id,CASE WHEN p.kind='PAYMENT' THEN 'CREDIT' ELSE 'DEBIT' END,p.withheld)) AS required(account_id,direction,amount)
      WHERE required.amount>0 AND NOT EXISTS (
       SELECT 1 FROM public.accounting_journal_lines l
       WHERE (l.tenant_id,l.entry_id,l.account_id,l.direction,l.amount,l.branch_id)=
            (p.tenant_id,e.journal_entry_id,required.account_id,required.direction,required.amount,p.branch_id)
      )
    )
 THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_INCOMPLETE_226'; END IF;
 RETURN NULL;
END
$f$;
CREATE CONSTRAINT TRIGGER external_interest_complete_226 AFTER INSERT ON public.external_interest_cash_postings_226
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.external_interest_complete_226();
CREATE CONSTRAINT TRIGGER external_interest_event_complete_226 AFTER INSERT ON public.accounting_events
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.operation_type='SAVINGS_INTEREST_CASH')
 EXECUTE FUNCTION public.external_interest_complete_226();

-- Runtime grants are explicit in the bootstrap script. Do not inherit writes
-- to existing reservations or direct execution of internal trigger functions.
REVOKE ALL ON FUNCTION public.external_interest_actor_226(uuid,uuid,text[]),
 public.external_interest_role_account_226(uuid,uuid,text,text),
 public.external_interest_rule_guard_226(), public.external_interest_return_request_guard_226(),
 public.external_interest_cursor_226(uuid,uuid), public.external_interest_cash_rule_226(uuid,uuid,uuid,text,date),
 public.external_interest_reservation_command_226(uuid,uuid,uuid,uuid,timestamptz,text),
 public.external_interest_posting_guard_226(),public.external_interest_cash_leg_guard_226(),public.external_interest_complete_226(),
 public.external_interest_cash_immutable_226() FROM PUBLIC;
FOR patch IN SELECT DISTINCT c.oid::regclass AS relation,r.rolname
 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN pg_roles r ON r.oid=a.grantee
 WHERE c.relnamespace='public'::regnamespace AND c.relname IN
  ('external_interest_cash_rules_226','external_interest_cash_postings_226','external_interest_return_requests_226')
 AND a.grantee<>c.relowner
LOOP
 EXECUTE format('REVOKE ALL ON TABLE %s FROM %I CASCADE',patch.relation,patch.rolname);
END LOOP;
FOR patch IN SELECT DISTINCT p.oid::regprocedure AS routine,r.rolname
 FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a JOIN pg_roles r ON r.oid=a.grantee
 WHERE p.pronamespace='public'::regnamespace AND p.proname LIKE 'external_interest_%_226' AND a.grantee<>p.proowner
LOOP
 EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %I CASCADE',patch.routine,patch.rolname);
END LOOP;

INSERT INTO public.schema_migrations(version,name) VALUES (226,'Cash settlement of savings interest');
END
$migration$;
COMMIT;
