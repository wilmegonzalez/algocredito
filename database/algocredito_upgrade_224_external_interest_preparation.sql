-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
DO $migration$
BEGIN
IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=224 AND name='External interest preparation') THEN
  RETURN;
END IF;
IF coalesce((SELECT max(version) FROM public.schema_migrations),0)<>223 THEN
  RAISE EXCEPTION 'EXTERNAL_INTEREST_224_REQUIRES_223';
END IF;

IF to_regclass('public.external_interest_preparations_224') IS NOT NULL THEN
  RAISE EXCEPTION 'EXTERNAL_INTEREST_PREPARATION_UNEXPECTED_TABLE';
END IF;

CREATE TABLE IF NOT EXISTS public.external_interest_preparations_224 (
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('POLICY','PRODUCT','REQUEST')),
  product_id uuid,
  account_id uuid,
  branch_id uuid,
  parent_id uuid,
  enabled boolean,
  mode text CHECK (mode IN ('DISABLED','CAPITALIZATION','CASH','BANK_TRANSFER')),
  accounting_reference text CHECK (length(btrim(accounting_reference)) BETWEEN 3 AND 300),
  fiscal_reference text CHECK (length(btrim(fiscal_reference)) BETWEEN 3 AND 300),
  starts_on date,
  ends_on date,
  accruals jsonb,
  currency char(3),
  amount numeric(18,2),
  evidence_reference text,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,parent_id) REFERENCES public.external_interest_preparations_224(tenant_id,id),
  FOREIGN KEY (tenant_id,product_id) REFERENCES public.account_products(tenant_id,id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES public.customer_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES public.branches(tenant_id,id),
  FOREIGN KEY (tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK (
    (kind='POLICY' AND enabled IS NOT NULL AND num_nonnulls(product_id,account_id,branch_id,parent_id,mode,
      accounting_reference,fiscal_reference,starts_on,ends_on,accruals,currency,amount,evidence_reference)=0)
    OR (kind='PRODUCT' AND num_nonnulls(product_id,parent_id,mode)=3 AND
      num_nonnulls(account_id,branch_id,enabled,starts_on,ends_on,accruals,currency,amount,evidence_reference)=0
      AND (mode NOT IN ('CASH','BANK_TRANSFER') OR
        (coalesce(length(btrim(accounting_reference)),0) BETWEEN 3 AND 300
         AND coalesce(length(btrim(fiscal_reference)),0) BETWEEN 3 AND 300)))
    OR (kind='REQUEST' AND num_nonnulls(product_id,account_id,branch_id,parent_id,mode,
      starts_on,ends_on,accruals,currency,amount,evidence_reference)=11
      AND num_nonnulls(enabled,accounting_reference,fiscal_reference)=0
      AND mode IN ('CASH','BANK_TRANSFER') AND starts_on<=ends_on AND amount>0
      AND jsonb_typeof(accruals)='array' AND jsonb_array_length(accruals) BETWEEN 1 AND 3
      AND length(btrim(evidence_reference)) BETWEEN 3 AND 300)
  ),
  CHECK ((status='PROPOSED' AND num_nonnulls(decided_by,decided_at,decision_reason)=0)
    OR (status<>'PROPOSED' AND num_nonnulls(decided_by,decided_at,decision_reason)=3
      AND decided_by<>prepared_by AND length(btrim(decision_reason)) BETWEEN 3 AND 500))
);
CREATE INDEX IF NOT EXISTS external_interest_preparations_scope_224 ON public.external_interest_preparations_224
  (tenant_id,kind,product_id,account_id,decided_at DESC);
ALTER TABLE public.external_interest_preparations_224 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_interest_preparations_224 FORCE ROW LEVEL SECURITY;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='public'
  AND tablename='external_interest_preparations_224' AND policyname='external_interest_preparations_scope_224') THEN
CREATE POLICY external_interest_preparations_scope_224 ON public.external_interest_preparations_224
 USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid)
   AND (branch_id IS NULL OR public.branch_scope_allows_043(branch_id)));
END IF;
REVOKE ALL ON public.external_interest_preparations_224 FROM PUBLIC;

CREATE FUNCTION public.external_interest_preparations_guard_224() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $guard$
DECLARE
  actor uuid;
  permission_key text;
  policy_row public.external_interest_preparations_224%ROWTYPE;
  product_row public.external_interest_preparations_224%ROWTYPE;
  facts record;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'PROPOSED' THEN RAISE EXCEPTION 'INTEREST_PREPARATION_INVALID'; END IF;
    actor:=NEW.prepared_by;
    permission_key:='accounts.interest.manage';
    NEW.prepared_at:=clock_timestamp();
  ELSIF TG_OP='UPDATE' THEN
    IF OLD.status<>'PROPOSED' OR NEW.status NOT IN ('APPROVED','REJECTED')
      OR (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_reason'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_reason']) THEN
      RAISE EXCEPTION 'INTEREST_PREPARATION_INVALID';
    END IF;
    actor:=NEW.decided_by;
    permission_key:='accounts.interest.approve';
    NEW.decided_at:=clock_timestamp();
  ELSE RAISE EXCEPTION 'INTEREST_PREPARATION_INVALID';
  END IF;
  IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.external_interest_actor',true),'')::uuid
    OR NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
      WHERE m.tenant_id=NEW.tenant_id AND m.user_id=actor AND m.is_active AND u.is_active
        AND (public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY['*']
          OR (public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY[permission_key,'accounts.view']
            AND (NEW.kind='REQUEST' OR public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY['branches.view-all'])))
    ) THEN RAISE EXCEPTION 'INTEREST_PREPARATION_FORBIDDEN';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('external-interest-preparation:'||NEW.tenant_id::text,0));
  IF NEW.kind<>'REQUEST' AND (current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true'
    OR current_setting('app.branch_all',true) IS DISTINCT FROM 'true') THEN
    RAISE EXCEPTION 'INTEREST_PREPARATION_FORBIDDEN';
  END IF;
  IF TG_OP='UPDATE' AND NEW.status='REJECTED' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.kind IN ('POLICY','PRODUCT') AND EXISTS (
    SELECT 1 FROM public.external_interest_preparations_224 p WHERE p.tenant_id=NEW.tenant_id
      AND p.kind=NEW.kind AND p.product_id IS NOT DISTINCT FROM NEW.product_id
      AND p.status='APPROVED' AND (p.prepared_at,p.id)>(NEW.prepared_at,NEW.id)
  ) THEN RAISE EXCEPTION 'INTEREST_PREPARATION_INVALID'; END IF;
  IF NEW.kind='POLICY' THEN RETURN NEW; END IF;

  SELECT * INTO policy_row FROM public.external_interest_preparations_224
    WHERE tenant_id=NEW.tenant_id AND kind='POLICY' AND status='APPROVED'
    ORDER BY decided_at DESC,id DESC LIMIT 1;
  IF NEW.kind='PRODUCT' THEN
    IF NOT EXISTS (SELECT 1 FROM public.account_products p
         WHERE (p.tenant_id,p.id)=(NEW.tenant_id,NEW.product_id) AND p.regulatory_class='DEPOSIT_TAKING')
      OR NEW.parent_id IS DISTINCT FROM policy_row.id OR
      (NEW.mode IN ('CASH','BANK_TRANSFER') AND NOT coalesce(policy_row.enabled,false)) THEN
      RAISE EXCEPTION 'INTEREST_PREPARATION_INVALID';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO product_row FROM public.external_interest_preparations_224
    WHERE tenant_id=NEW.tenant_id AND kind='PRODUCT' AND product_id=NEW.product_id
      AND status='APPROVED' AND parent_id=policy_row.id
    ORDER BY decided_at DESC,id DESC LIMIT 1;
  IF NOT coalesce(policy_row.enabled,false) OR NEW.parent_id IS DISTINCT FROM product_row.id
    OR NEW.mode IS DISTINCT FROM product_row.mode OR NOT EXISTS (
      SELECT 1 FROM public.customer_accounts a JOIN public.financial_organizations_177 o ON o.id=a.tenant_id
      WHERE (a.tenant_id,a.id,a.product_id,a.branch_id,a.currency)=(NEW.tenant_id,NEW.account_id,NEW.product_id,NEW.branch_id,NEW.currency)
        AND a.status='ACTIVE' AND NEW.ends_on<(clock_timestamp() AT TIME ZONE o.timezone)::date
        AND NEW.ends_on=public.customer_account_interest_period_end_173(a.tenant_id,a.product_id,NEW.starts_on)
    ) THEN RAISE EXCEPTION 'INTEREST_PREPARATION_INVALID';
  END IF;
  SELECT coalesce(sum(a.amount),0) AS amount,
    coalesce(sum(a.days),0) AS days,
    jsonb_agg(a.id ORDER BY a.period_start) AS accruals INTO facts
  FROM public.customer_account_interest_accruals a
  WHERE (a.tenant_id,a.account_id)=(NEW.tenant_id,NEW.account_id)
    AND a.period_start>=NEW.starts_on AND a.period_end<=NEW.ends_on
    AND a.status='ACCRUED' AND a.posting_id IS NULL;
  IF NEW.starts_on IS DISTINCT FROM (SELECT min(a.period_start) FROM public.customer_account_interest_accruals a
       WHERE (a.tenant_id,a.account_id)=(NEW.tenant_id,NEW.account_id)
         AND a.status='ACCRUED' AND a.posting_id IS NULL)
    OR facts.amount<=0 OR facts.days<>(NEW.ends_on-NEW.starts_on+1)
    OR EXISTS (SELECT 1 FROM public.external_interest_preparations_224 p
      WHERE (p.tenant_id,p.account_id)=(NEW.tenant_id,NEW.account_id) AND p.id<>NEW.id
        AND p.status IN ('PROPOSED','APPROVED') AND p.accruals ?| ARRAY(SELECT jsonb_array_elements_text(facts.accruals))) THEN
    RAISE EXCEPTION 'INTEREST_PREPARATION_INVALID';
  END IF;
  IF TG_OP='INSERT' THEN
    NEW.amount:=facts.amount;
    NEW.accruals:=facts.accruals;
  ELSIF NEW.amount<>facts.amount OR NEW.accruals IS DISTINCT FROM facts.accruals THEN
    RAISE EXCEPTION 'INTEREST_PREPARATION_INVALID';
  END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION public.external_interest_preparations_guard_224() FROM PUBLIC;
CREATE TRIGGER external_interest_preparations_guard_224
  BEFORE INSERT OR UPDATE OR DELETE ON public.external_interest_preparations_224
  FOR EACH ROW EXECUTE FUNCTION public.external_interest_preparations_guard_224();
CREATE TRIGGER external_interest_preparations_no_truncate_224
  BEFORE TRUNCATE ON public.external_interest_preparations_224
  FOR EACH STATEMENT EXECUTE FUNCTION public.external_interest_preparations_guard_224();

INSERT INTO public.schema_migrations(version,name) VALUES (224,'External interest preparation');
END
$migration$;
COMMIT;
