-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
DO $migration$
DECLARE grants record;
BEGIN
IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=225 AND name='External interest reservation guard') THEN
  RETURN;
END IF;
IF coalesce((SELECT max(version) FROM public.schema_migrations),0)<>224 THEN
  RAISE EXCEPTION 'EXTERNAL_INTEREST_225_REQUIRES_224';
END IF;

CREATE TABLE IF NOT EXISTS public.external_interest_fences_225 (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  revision bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id,account_id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES public.customer_accounts(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS public.external_interest_reservations_225 (
  tenant_id uuid NOT NULL,
  request_id uuid NOT NULL,
  account_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  currency char(3) NOT NULL,
  gross_amount numeric(18,2) NOT NULL CHECK (gross_amount>0),
  reserved_by uuid NOT NULL,
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  released_at timestamptz,
  released_by uuid,
  release_kind text CHECK (release_kind IN ('CANCELLED','EXPIRED')),
  release_reason text,
  PRIMARY KEY (tenant_id,request_id),
  FOREIGN KEY (tenant_id,request_id) REFERENCES public.external_interest_preparations_224(tenant_id,id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES public.customer_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES public.branches(tenant_id,id),
  FOREIGN KEY (tenant_id,reserved_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,released_by) REFERENCES public.memberships(tenant_id,user_id),
  CHECK (starts_on<=ends_on AND expires_at>reserved_at),
  CHECK (num_nonnulls(released_at,released_by,release_kind,release_reason)=0
    OR (num_nonnulls(released_at,released_by,release_kind,release_reason)=4
      AND released_at>=reserved_at AND length(btrim(release_reason)) BETWEEN 3 AND 500
      AND ((release_kind='EXPIRED' AND released_at>=expires_at)
        OR (release_kind='CANCELLED' AND released_at<expires_at))))
);
CREATE INDEX IF NOT EXISTS external_interest_reservations_open_225 ON public.external_interest_reservations_225
  (tenant_id,account_id,expires_at) WHERE released_at IS NULL;

ALTER TABLE public.external_interest_fences_225 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_interest_fences_225 FORCE ROW LEVEL SECURITY;
ALTER TABLE public.external_interest_reservations_225 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_interest_reservations_225 FORCE ROW LEVEL SECURITY;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='public'
  AND tablename='external_interest_fences_225' AND policyname='external_interest_fences_tenant_225') THEN
CREATE POLICY external_interest_fences_tenant_225 ON public.external_interest_fences_225
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='public'
  AND tablename='external_interest_reservations_225' AND policyname='external_interest_reservations_scope_225') THEN
CREATE POLICY external_interest_reservations_scope_225 ON public.external_interest_reservations_225
  USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid)
    AND public.branch_scope_allows_043(branch_id));
END IF;
REVOKE ALL ON public.external_interest_fences_225,public.external_interest_reservations_225 FROM PUBLIC;

CREATE FUNCTION public.external_interest_take_fence_225(p_tenant uuid,p_account uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $fence$
BEGIN
  -- A lock alone does not refresh an older transaction snapshot. Writing this
  -- row forces overlapping repeatable-read transactions to abort and retry.
  INSERT INTO public.external_interest_fences_225(tenant_id,account_id) VALUES (p_tenant,p_account)
    ON CONFLICT (tenant_id,account_id) DO UPDATE SET revision=external_interest_fences_225.revision+1;
END
$fence$;

CREATE FUNCTION public.external_interest_capitalization_guard_225() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $guard$
BEGIN
  -- 173 already holds the account lock on a posting insert.
  PERFORM public.external_interest_take_fence_225(NEW.tenant_id,NEW.account_id);
  IF EXISTS (
    SELECT 1 FROM public.external_interest_reservations_225 r
    WHERE (r.tenant_id,r.account_id)=(NEW.tenant_id,NEW.account_id)
      AND r.released_at IS NULL AND r.expires_at>clock_timestamp()
      AND r.starts_on<=NEW.period_end AND r.ends_on>=NEW.period_start
  ) THEN RAISE EXCEPTION 'ACCOUNT_INTEREST_RESERVED_225' USING ERRCODE='check_violation'; END IF;
  RETURN NEW;
END
$guard$;

CREATE FUNCTION public.external_interest_reservation_guard_225() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $guard$
DECLARE
  request_row public.external_interest_preparations_224%ROWTYPE;
  policy_id uuid;
  policy_enabled boolean;
  product_config_id uuid;
  facts record;
  actor uuid;
BEGIN
  IF TG_OP NOT IN ('INSERT','UPDATE') THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_RESERVATION_IMMUTABLE_225'; END IF;
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'EXTERNAL_INTEREST_RESERVATION_REQUIRES_READ_COMMITTED_225';
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'')::uuid
    OR current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'EXTERNAL_INTEREST_RESERVATION_FORBIDDEN_225';
  END IF;
  SELECT * INTO request_row FROM public.external_interest_preparations_224
    WHERE (tenant_id,id)=(NEW.tenant_id,NEW.request_id) AND kind='REQUEST' AND status='APPROVED' AND mode='CASH';
  actor := CASE WHEN TG_OP='INSERT' THEN NEW.reserved_by ELSE NEW.released_by END;
  IF request_row.id IS NULL OR actor IS NULL OR actor=request_row.prepared_by
    OR actor IS DISTINCT FROM nullif(current_setting('app.external_interest_actor',true),'')::uuid
    OR public.branch_scope_allows_043(request_row.branch_id) IS DISTINCT FROM true
    OR NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
      WHERE m.tenant_id=NEW.tenant_id AND m.user_id=actor AND m.is_active AND u.is_active
        AND (public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY['*']
          OR public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY['accounts.view','accounts.interest.approve'])
    ) THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_RESERVATION_FORBIDDEN_225'; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.released_at IS NOT NULL OR NEW.release_kind IS NULL
      OR (to_jsonb(NEW)-ARRAY['released_at','released_by','release_kind','release_reason'])
         IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['released_at','released_by','release_kind','release_reason']) THEN
      RAISE EXCEPTION 'EXTERNAL_INTEREST_RESERVATION_IMMUTABLE_225';
    END IF;
    NEW.released_at:=clock_timestamp();
    RETURN NEW;
  END IF;

  IF actor<>request_row.decided_by OR num_nonnulls(NEW.released_at,NEW.released_by,NEW.release_kind,NEW.release_reason)<>0 THEN
    RAISE EXCEPTION 'EXTERNAL_INTEREST_RESERVATION_FORBIDDEN_225';
  END IF;
  IF NOT isfinite(NEW.expires_at) THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_RESERVATION_EXPIRY_INVALID_225'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('external-interest-preparation:'||NEW.tenant_id::text,0));
  SELECT id,enabled INTO policy_id,policy_enabled FROM public.external_interest_preparations_224
    WHERE tenant_id=NEW.tenant_id AND kind='POLICY' AND status='APPROVED' ORDER BY decided_at DESC,id DESC LIMIT 1;
  SELECT id INTO product_config_id FROM public.external_interest_preparations_224
    WHERE tenant_id=NEW.tenant_id AND kind='PRODUCT' AND product_id=request_row.product_id
      AND status='APPROVED' AND parent_id=policy_id ORDER BY decided_at DESC,id DESC LIMIT 1;
  IF NOT coalesce(policy_enabled,false) OR request_row.parent_id IS DISTINCT FROM product_config_id THEN
    RAISE EXCEPTION 'EXTERNAL_INTEREST_RESERVATION_OBSOLETE_225';
  END IF;

  PERFORM 1 FROM public.customer_accounts a
    JOIN public.account_products p ON (p.tenant_id,p.id)=(a.tenant_id,a.product_id)
    WHERE (a.tenant_id,a.id,a.product_id,a.branch_id,a.currency)=(NEW.tenant_id,request_row.account_id,
      request_row.product_id,request_row.branch_id,request_row.currency)
      AND a.status='ACTIVE' AND p.regulatory_class='DEPOSIT_TAKING' FOR UPDATE OF a;
  IF NOT FOUND OR request_row.ends_on>=public.account_interest_today_173(NEW.tenant_id)
    OR request_row.ends_on IS DISTINCT FROM public.customer_account_interest_period_end_173(
      NEW.tenant_id,request_row.product_id,request_row.starts_on)
    OR public.account_interest_authorized_174(NEW.tenant_id,'DEPOSIT_TAKING') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_RESERVATION_OBSOLETE_225'; END IF;
  PERFORM public.external_interest_take_fence_225(NEW.tenant_id,request_row.account_id);
  SELECT min(a.period_start) AS first_day,max(a.period_end) AS last_day,sum(a.days) AS days,
    sum(a.amount) AS amount,bool_and(a.status='ACCRUED' AND a.posting_id IS NULL) AS open,
    jsonb_agg(a.id ORDER BY a.period_start) AS accruals INTO facts
  FROM public.customer_account_interest_accruals a
  WHERE (a.tenant_id,a.account_id)=(NEW.tenant_id,request_row.account_id)
    AND a.period_start<=request_row.ends_on AND a.period_end>=request_row.starts_on;
  IF facts.first_day IS DISTINCT FROM request_row.starts_on OR facts.last_day IS DISTINCT FROM request_row.ends_on
    OR facts.days IS DISTINCT FROM (request_row.ends_on-request_row.starts_on+1)::bigint
    OR facts.amount IS DISTINCT FROM request_row.amount OR facts.open IS DISTINCT FROM true
    OR facts.accruals IS DISTINCT FROM request_row.accruals
    OR EXISTS (
      SELECT 1 FROM public.customer_account_interest_accruals earlier
      WHERE (earlier.tenant_id,earlier.account_id)=(NEW.tenant_id,request_row.account_id)
        AND earlier.status='ACCRUED' AND earlier.posting_id IS NULL AND earlier.period_start<request_row.starts_on
    )
    OR EXISTS (
      SELECT 1 FROM public.customer_account_interest_postings p
      WHERE (p.tenant_id,p.account_id)=(NEW.tenant_id,request_row.account_id)
        AND p.period_start<=request_row.ends_on AND p.period_end>=request_row.starts_on
    )
    OR EXISTS (
      SELECT 1 FROM public.external_interest_reservations_225 r
      WHERE (r.tenant_id,r.account_id)=(NEW.tenant_id,request_row.account_id)
        AND r.released_at IS NULL AND r.expires_at>clock_timestamp()
        AND r.starts_on<=request_row.ends_on AND r.ends_on>=request_row.starts_on
    )
  THEN RAISE EXCEPTION 'EXTERNAL_INTEREST_RESERVATION_OBSOLETE_225'; END IF;
  NEW.account_id:=request_row.account_id;
  NEW.branch_id:=request_row.branch_id;
  NEW.starts_on:=request_row.starts_on;
  NEW.ends_on:=request_row.ends_on;
  NEW.currency:=request_row.currency;
  NEW.gross_amount:=request_row.amount;
  NEW.reserved_at:=clock_timestamp();
  RETURN NEW;
END
$guard$;

REVOKE ALL ON FUNCTION public.external_interest_take_fence_225(uuid,uuid),
  public.external_interest_capitalization_guard_225(),public.external_interest_reservation_guard_225() FROM PUBLIC;
CREATE TRIGGER zz_external_interest_posting_guard_225 BEFORE INSERT ON public.customer_account_interest_postings
  FOR EACH ROW EXECUTE FUNCTION public.external_interest_capitalization_guard_225();
CREATE TRIGGER zz_external_interest_credit_guard_225 BEFORE UPDATE OF status ON public.customer_account_interest_accruals
  FOR EACH ROW WHEN (OLD.status='ACCRUED' AND NEW.status='CREDITED')
  EXECUTE FUNCTION public.external_interest_capitalization_guard_225();
CREATE TRIGGER external_interest_reservation_guard_225 BEFORE INSERT OR UPDATE OR DELETE ON public.external_interest_reservations_225
  FOR EACH ROW EXECUTE FUNCTION public.external_interest_reservation_guard_225();
CREATE TRIGGER external_interest_reservation_no_truncate_225 BEFORE TRUNCATE ON public.external_interest_reservations_225
  FOR EACH STATEMENT EXECUTE FUNCTION public.external_interest_reservation_guard_225();

-- Installation may inherit default runtime ACLs. Strip them before COMMIT,
-- leaving only the existing read grant on the reservation ledger.
FOR grants IN
  SELECT c.oid::regclass AS relation,c.relname,r.rolname,bool_or(a.privilege_type='SELECT') AS readable
    FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
    JOIN pg_roles r ON r.oid=a.grantee
    WHERE c.relnamespace='public'::regnamespace AND c.relname IN
      ('external_interest_fences_225','external_interest_reservations_225') AND a.grantee<>c.relowner
    GROUP BY c.oid,c.relname,r.rolname
LOOP
  EXECUTE format('REVOKE ALL ON TABLE %s FROM %I CASCADE',grants.relation,grants.rolname);
  IF grants.relname='external_interest_reservations_225' AND grants.readable THEN
    EXECUTE format('GRANT SELECT ON TABLE %s TO %I',grants.relation,grants.rolname);
  END IF;
END LOOP;
FOR grants IN
  SELECT DISTINCT p.oid::regprocedure AS routine,r.rolname
    FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
    JOIN pg_roles r ON r.oid=a.grantee
    WHERE p.pronamespace='public'::regnamespace AND p.proname IN
      ('external_interest_take_fence_225','external_interest_capitalization_guard_225','external_interest_reservation_guard_225')
      AND a.grantee<>p.proowner
LOOP
  EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %I',grants.routine,grants.rolname);
END LOOP;

INSERT INTO public.schema_migrations(version,name) VALUES (225,'External interest reservation guard');
END
$migration$;
COMMIT;
