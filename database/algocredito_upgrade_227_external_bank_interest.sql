-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog,public,pg_temp;
DO $migration$
DECLARE p record; d text; f text; predicate text;
BEGIN
 IF EXISTS (SELECT 1 FROM schema_migrations WHERE version=227 AND name='Simulated bank settlement of savings interest') THEN RETURN; END IF;
 IF (SELECT max(version) FROM schema_migrations) IS DISTINCT FROM 226 THEN
   RAISE EXCEPTION 'BANK_INTEREST_REQUIRES_226';
 END IF;

 CREATE TABLE IF NOT EXISTS public.interest_bank_beneficiaries_227 (
  tenant_id uuid NOT NULL, branch_id uuid NOT NULL, account_id uuid NOT NULL, id uuid NOT NULL,
  destination uuid NOT NULL, prepared_by uuid NOT NULL, approved_by uuid,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES branches(tenant_id,id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES customer_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,prepared_by) REFERENCES memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,approved_by) REFERENCES memberships(tenant_id,user_id),
  CHECK (approved_by<>prepared_by)
 );
 CREATE TABLE IF NOT EXISTS public.interest_bank_orders_227 (
  tenant_id uuid NOT NULL, branch_id uuid NOT NULL, account_id uuid NOT NULL, id uuid NOT NULL,
  request_id uuid NOT NULL, beneficiary_id uuid NOT NULL, rule_id uuid NOT NULL,
  provider text NOT NULL DEFAULT 'SIMULATED' CHECK (provider='SIMULATED'),
  state text NOT NULL DEFAULT 'PREPARED' CHECK (state IN
   ('PREPARED','APPROVED','SENT','PROCESSING','UNCERTAIN','CONFIRMED','REJECTED','CANCELLED','REVERSED')),
  starts_on date NOT NULL, ends_on date NOT NULL, currency char(3) NOT NULL,
  gross numeric(18,2) NOT NULL CHECK (gross>0), withheld numeric(18,2) NOT NULL CHECK (withheld>=0),
  net numeric(18,2) NOT NULL CHECK (net>0 AND gross=net+withheld),
  prepared_by uuid NOT NULL, approved_by uuid, dispatch_by uuid, return_requested_by uuid, return_approved_by uuid, withholding_unremitted boolean,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), dispatched_at timestamptz, hold_ended_at timestamptz,
  PRIMARY KEY (tenant_id,id), UNIQUE (tenant_id,request_id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES branches(tenant_id,id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES customer_accounts(tenant_id,id),
  FOREIGN KEY (tenant_id,request_id) REFERENCES external_interest_reservations_225(tenant_id,request_id),
  FOREIGN KEY (tenant_id,rule_id) REFERENCES external_interest_cash_rules_226(tenant_id,id),
  FOREIGN KEY (tenant_id,beneficiary_id) REFERENCES interest_bank_beneficiaries_227(tenant_id,id)
 );
 CREATE INDEX IF NOT EXISTS interest_bank_orders_cycle_227 ON public.interest_bank_orders_227 (tenant_id,account_id,starts_on,ends_on);

 CREATE TABLE IF NOT EXISTS public.interest_bank_inbox_227 (
  tenant_id uuid NOT NULL, branch_id uuid NOT NULL, order_id uuid NOT NULL, id uuid NOT NULL,
  provider text NOT NULL CHECK (provider='SIMULATED'),
  result text NOT NULL CHECK (result IN ('PROCESSING','UNCERTAIN','CONFIRMED','REJECTED','REVERSED')),
  payload jsonb NOT NULL, signature text NOT NULL CHECK (signature~'^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,order_id) REFERENCES interest_bank_orders_227(tenant_id,id)
 );

 ALTER TABLE interest_bank_beneficiaries_227 ENABLE ROW LEVEL SECURITY;
 ALTER TABLE interest_bank_beneficiaries_227 FORCE ROW LEVEL SECURITY;
 ALTER TABLE interest_bank_orders_227 ENABLE ROW LEVEL SECURITY;
 ALTER TABLE interest_bank_orders_227 FORCE ROW LEVEL SECURITY;
 ALTER TABLE interest_bank_inbox_227 ENABLE ROW LEVEL SECURITY;
 ALTER TABLE interest_bank_inbox_227 FORCE ROW LEVEL SECURITY;
 DROP POLICY IF EXISTS interest_bank_beneficiary_scope_227 ON interest_bank_beneficiaries_227;
 CREATE POLICY interest_bank_beneficiary_scope_227 ON interest_bank_beneficiaries_227 USING
  (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid) AND public.branch_scope_allows_043(branch_id));

 DROP POLICY IF EXISTS interest_bank_order_scope_227 ON interest_bank_orders_227;
 CREATE POLICY interest_bank_order_scope_227 ON interest_bank_orders_227 USING
  (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid) AND public.branch_scope_allows_043(branch_id));

 DROP POLICY IF EXISTS interest_bank_inbox_scope_227 ON interest_bank_inbox_227;
 CREATE POLICY interest_bank_inbox_scope_227 ON interest_bank_inbox_227 USING
  (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid) AND public.branch_scope_allows_043(branch_id));


 -- Reuse the rule book and add only the simulated-bank mode.
 SELECT c.conname INTO f FROM pg_constraint c
 WHERE c.conrelid='public.external_interest_cash_rules_226'::regclass AND c.contype='c'
   AND pg_get_expr(c.conbin,c.conrelid) ~ '^\(?mode = ''CASH''::text\)?$';
 IF f IS NULL THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 EXECUTE format('ALTER TABLE external_interest_cash_rules_226 DROP CONSTRAINT %I',f);
 EXECUTE format('ALTER TABLE external_interest_cash_rules_226 ADD CONSTRAINT %I CHECK (mode IN (''CASH'',''BANK_TRANSFER''))',f);
 d:=pg_get_functiondef('public.external_interest_rule_guard_226()'::regprocedure);
 f:=$p$AND a.is_active AND a.allows_posting AND a.account_type='ASSET' AND a.controlled_by='CASH'$p$;
 IF position(f IN d)=0 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 EXECUTE replace(d,f,$p$AND a.is_active AND a.allows_posting AND a.account_type='ASSET'
       AND ((NEW.mode='CASH' AND a.controlled_by='CASH') OR
         (NEW.mode='BANK_TRANSFER' AND a.controlled_by='BANK' AND EXISTS (
           SELECT 1 FROM public.accounting_bank_accounts b WHERE (b.tenant_id,b.gl_account_id,b.currency)=(a.tenant_id,a.id,NEW.currency)
             AND b.is_active)))$p$);

 CREATE FUNCTION public.interest_bank_holds_227(p_tenant uuid,p_request uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $f$
 SELECT EXISTS (SELECT 1 FROM public.interest_bank_orders_227 o
   JOIN public.external_interest_reservations_225 r ON (r.tenant_id,r.request_id)=(o.tenant_id,o.request_id)
   WHERE (o.tenant_id,o.request_id)=(p_tenant,p_request)
    AND (o.state IN ('SENT','PROCESSING','UNCERTAIN','CONFIRMED')
      OR (o.state IN ('PREPARED','APPROVED') AND r.expires_at>statement_timestamp())))
 $f$;

 -- Existing preparation and reservation guards still validate the exact accrual set.
 d:=pg_get_functiondef('public.external_interest_reservation_guard_225()'::regprocedure);
 f:=$p$kind='REQUEST' AND status='APPROVED' AND mode='CASH'$p$;
 IF position(f IN d)=0 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 d:=replace(d,f,$p$kind='REQUEST' AND status='APPROVED' AND mode IN ('CASH','BANK_TRANSFER')$p$);
 f:=$p$r.released_at IS NULL AND r.expires_at>clock_timestamp()$p$;
 IF position(f IN d)=0 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 EXECUTE replace(d,f,$p$r.released_at IS NULL AND (public.interest_bank_holds_227(r.tenant_id,r.request_id)
        OR (r.expires_at>clock_timestamp() AND NOT EXISTS (SELECT 1 FROM public.interest_bank_orders_227 bo
          WHERE (bo.tenant_id,bo.request_id)=(r.tenant_id,r.request_id))))$p$);

 d:=pg_get_functiondef('public.external_interest_capitalization_guard_225()'::regprocedure);
 f:=$p$r.released_at IS NULL AND r.expires_at>clock_timestamp()$p$;
 IF position(f IN d)=0 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 EXECUTE replace(d,f,$p$r.released_at IS NULL
      AND (public.interest_bank_holds_227(r.tenant_id,r.request_id)
        OR (r.expires_at>clock_timestamp() AND NOT EXISTS (SELECT 1 FROM public.interest_bank_orders_227 bo
          WHERE (bo.tenant_id,bo.request_id)=(r.tenant_id,r.request_id))))$p$);
 d:=pg_get_functiondef('public.external_interest_preparations_guard_224()'::regprocedure);
 f:=$p$r.released_at IS NOT NULL OR r.expires_at<=clock_timestamp() OR EXISTS ($p$;
 IF position(f IN d)=0 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 EXECUTE replace(d,f,$p$r.released_at IS NOT NULL OR
              (NOT public.interest_bank_holds_227(r.tenant_id,r.request_id) AND
               (r.expires_at<=clock_timestamp() OR EXISTS (SELECT 1 FROM public.interest_bank_orders_227 bo
                 WHERE (bo.tenant_id,bo.request_id)=(r.tenant_id,r.request_id)))) OR EXISTS ($p$);

 d:=pg_get_functiondef('public.external_interest_cursor_226(uuid,uuid)'::regprocedure);
 f:=$p$SELECT coalesce($p$;
 IF position(f IN d)=0 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 d:=replace(d,f,$p$SELECT coalesce(
   (SELECT min(o.starts_on) FROM public.interest_bank_orders_227 o
    WHERE (o.tenant_id,o.account_id,o.state)=(p_tenant,p_account,'REVERSED')
    AND NOT EXISTS (SELECT 1 FROM public.interest_bank_orders_227 b WHERE (b.tenant_id,b.account_id,b.starts_on,b.state)=
      (o.tenant_id,o.account_id,o.starts_on,'CONFIRMED'))
    AND NOT EXISTS (SELECT 1 FROM public.customer_account_interest_postings c WHERE (c.tenant_id,c.account_id)=(o.tenant_id,o.account_id)
      AND c.period_start<=o.starts_on AND c.period_end>=o.ends_on)
    AND NOT EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 c
      WHERE (c.tenant_id,c.account_id,c.starts_on,c.kind)=(o.tenant_id,o.account_id,o.starts_on,'PAYMENT')
      AND NOT EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 r WHERE (r.tenant_id,r.original_id)=(c.tenant_id,c.id)))),$p$);
 f:=$p$AND NOT EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 settled$p$;
 IF position(f IN d)=0 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 d:=replace(d,f,$p$AND NOT EXISTS (SELECT 1 FROM public.interest_bank_orders_227 b
         WHERE (b.tenant_id,b.account_id,b.starts_on,b.ends_on,b.state)=(p.tenant_id,p.account_id,p.starts_on,p.ends_on,'CONFIRMED'))
       AND NOT EXISTS (SELECT 1 FROM public.external_interest_cash_postings_226 settled$p$);
 f:=$p$SELECT p.period_end AS ends_on FROM public.customer_account_interest_postings p$p$;
 IF position(f IN d)=0 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 EXECUTE replace(d,f,$p$SELECT o.ends_on FROM public.interest_bank_orders_227 o
   WHERE (o.tenant_id,o.account_id,o.state)=(p_tenant,p_account,'CONFIRMED')
   UNION ALL
   SELECT p.period_end AS ends_on FROM public.customer_account_interest_postings p$p$);

 FOR p IN SELECT * FROM (VALUES
  ('accounting_events','accounting_event_operation_valid_140','operation_type=''SAVINGS_INTEREST_BANK'' AND source_type=''interest_bank_order'''),
  ('accounting_journal_entries','accounting_entry_operation_valid_140','operation_type=''SAVINGS_INTEREST_BANK'' AND source_type=''interest_bank_order'''),
  ('accounting_events','accounting_event_source_valid_140','source_type=''interest_bank_order'''),
  ('accounting_journal_entries','accounting_entry_source_valid_140','source_type=''interest_bank_order''')
 ) AS x(rel,con,addition) LOOP
  SELECT pg_get_expr(c.conbin,c.conrelid) INTO predicate FROM pg_constraint c WHERE c.conrelid=to_regclass('public.'||p.rel) AND c.conname=p.con;
  IF predicate IS NULL THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
  EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',p.rel,p.con);
  EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK ((%s) OR (%s))',p.rel,p.con,predicate,p.addition);
 END LOOP;
 d:=pg_get_functiondef('public.accounting_source_exists_124(uuid,text,uuid)'::regprocedure);
 f:=$p$WHEN 'cash_movement' THEN$p$;
 IF position(f IN d)=0 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 EXECUTE replace(d,f,$p$WHEN 'interest_bank_order' THEN EXISTS (SELECT 1 FROM public.interest_bank_orders_227 WHERE (tenant_id,id)=(p_tenant_id,p_source_id))
    WHEN 'cash_movement' THEN$p$);
 d:=pg_get_functiondef('public.accounting_line_guard_124()'::regprocedure);
 f:=$p$OR (origen = 'cash_movement' AND operacion = 'SAVINGS_INTEREST_CASH'), false)$p$;
 IF position(f IN d)=0 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 d:=replace(d,f,$p$OR (origen = 'cash_movement' AND operacion = 'SAVINGS_INTEREST_CASH')
      OR (origen='interest_bank_order' AND operacion='SAVINGS_INTEREST_BANK'), false)$p$);
 f:=$p$'customer_account_bank_deposit')$p$;
 IF position(f IN d)=0 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
 EXECUTE replace(d,f,$p$'customer_account_bank_deposit','interest_bank_order')$p$);

 -- Provisioned by the owner of the disposable test database. The app
 -- cannot designate a tenant or bank account as synthetic.
 CREATE TABLE IF NOT EXISTS public.interest_bank_sandbox_227 (
   tenant_id uuid NOT NULL, bank_account_id uuid NOT NULL,
   PRIMARY KEY (tenant_id,bank_account_id),
   FOREIGN KEY (tenant_id,bank_account_id) REFERENCES public.accounting_bank_accounts(tenant_id,id)
 );
 ALTER TABLE interest_bank_sandbox_227 ENABLE ROW LEVEL SECURITY;
 ALTER TABLE interest_bank_sandbox_227 FORCE ROW LEVEL SECURITY;
 DROP POLICY IF EXISTS interest_bank_sandbox_scope_227 ON interest_bank_sandbox_227;
 CREATE POLICY interest_bank_sandbox_scope_227 ON interest_bank_sandbox_227 USING
  (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));


 CREATE TABLE IF NOT EXISTS public.interest_bank_sim_key_227 (
  singleton boolean PRIMARY KEY CHECK (singleton), secret bytea NOT NULL
 );
 INSERT INTO public.interest_bank_sim_key_227 VALUES (true,public.gen_random_bytes(32)) ON CONFLICT DO NOTHING;
 ALTER TABLE interest_bank_orders_227 ADD COLUMN IF NOT EXISTS observation_id uuid;

 CREATE FUNCTION public.interest_bank_authorized_227(p_tenant uuid,p_actor uuid,p_permission text)
 RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $f$
 SELECT public.external_interest_actor_226(p_tenant,p_actor,ARRAY['accounts.view',p_permission])
 $f$;

 CREATE FUNCTION public.interest_bank_beneficiary_guard_227() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $f$
 BEGIN
  IF TG_OP NOT IN ('INSERT','UPDATE') THEN RAISE EXCEPTION 'BANK_INTEREST_CONFLICT_227'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.approved_by IS NOT NULL OR NOT public.interest_bank_authorized_227(NEW.tenant_id,NEW.prepared_by,'accounts.interest.manage')
      OR public.account_class_authorized_161(NEW.tenant_id,'DEPOSIT_TAKING') IS DISTINCT FROM true
      OR (rule.tax_mode='WITHHOLD' AND NOT EXISTS (SELECT 1 FROM public.accounting_chart_of_accounts a WHERE
          (a.tenant_id,a.id)=(NEW.tenant_id,rule.tax_account_id) AND a.is_active AND a.allows_posting
          AND a.account_type='LIABILITY' AND a.controlled_by IS NULL AND NOT public.account_liability_controlled_165(a.tenant_id,a.id)
          AND NOT public.account_interest_payable_controlled_173(a.tenant_id,a.id)))
      OR NOT EXISTS (SELECT 1 FROM public.customer_accounts a WHERE (a.tenant_id,a.id,a.branch_id)=(NEW.tenant_id,NEW.account_id,NEW.branch_id))
    THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
  ELSIF OLD.approved_by IS NOT NULL OR NEW.approved_by IS NOT DISTINCT FROM OLD.prepared_by
    OR NOT public.interest_bank_authorized_227(NEW.tenant_id,NEW.approved_by,'accounts.interest.approve')
    OR (to_jsonb(NEW)-'approved_by') IS DISTINCT FROM (to_jsonb(OLD)-'approved_by')
  THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
  RETURN NEW;
 END
 $f$;
 CREATE TRIGGER interest_bank_beneficiary_guard_227 BEFORE INSERT OR UPDATE OR DELETE ON interest_bank_beneficiaries_227
  FOR EACH ROW EXECUTE FUNCTION public.interest_bank_beneficiary_guard_227();

 CREATE UNIQUE INDEX IF NOT EXISTS interest_bank_provider_terminal_227 ON interest_bank_inbox_227(tenant_id,order_id)
   WHERE result IN ('CONFIRMED','REJECTED');
 CREATE UNIQUE INDEX IF NOT EXISTS interest_bank_provider_return_227 ON interest_bank_inbox_227(tenant_id,order_id)
   WHERE result='REVERSED';

 -- The simulator can be polled but cannot be registered for a real rail. Its
 -- persisted responses are authenticated, bound to the order and write-once.
 CREATE FUNCTION public.interest_bank_simulate_227(p_tenant uuid,p_order uuid,p_event uuid,p_actor uuid,p_result text)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $f$
 DECLARE o public.interest_bank_orders_227%ROWTYPE; prior public.interest_bank_inbox_227%ROWTYPE; body jsonb; signing bytea;
 BEGIN
  IF NOT public.interest_bank_authorized_227(p_tenant,p_actor,'accounting.journal.post')
  THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
  SELECT * INTO o FROM public.interest_bank_orders_227 WHERE (tenant_id,id,provider)=(p_tenant,p_order,'SIMULATED') FOR UPDATE;
  IF o.id IS NULL OR o.dispatch_by IS DISTINCT FROM p_actor OR public.branch_scope_allows_043(o.branch_id) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
  SELECT * INTO prior FROM public.interest_bank_inbox_227 WHERE (tenant_id,id)=(p_tenant,p_event);
  IF prior.id IS NOT NULL THEN
    IF (prior.order_id,prior.result) IS DISTINCT FROM (p_order,p_result) THEN RAISE EXCEPTION 'BANK_INTEREST_CONFLICT_227'; END IF;
    RETURN prior.id;
  END IF;
  IF NOT ((o.state IN ('SENT','PROCESSING','UNCERTAIN') AND p_result IN ('PROCESSING','UNCERTAIN','CONFIRMED','REJECTED'))
      OR (o.state='CONFIRMED' AND p_result='REVERSED' AND o.return_approved_by IS NOT NULL))
    OR EXISTS (SELECT 1 FROM public.interest_bank_inbox_227 i WHERE (i.tenant_id,i.order_id)=(p_tenant,p_order)
      AND i.result IN ('CONFIRMED','REJECTED') AND p_result<>'REVERSED')
  THEN RAISE EXCEPTION 'BANK_INTEREST_CONFLICT_227'; END IF;
  body:=jsonb_build_object('tenant',p_tenant,'order',p_order,'event',p_event,'provider','SIMULATED',
    'result',p_result,'amount',o.net,'currency',o.currency,'beneficiary',o.beneficiary_id);
  SELECT secret INTO STRICT signing FROM public.interest_bank_sim_key_227 WHERE singleton;
  INSERT INTO public.interest_bank_inbox_227(tenant_id,branch_id,order_id,id,provider,result,payload,signature)
   VALUES (p_tenant,o.branch_id,p_order,p_event,'SIMULATED',p_result,body,
    encode(public.hmac(convert_to(body::text,'UTF8'),signing,'sha256'),'hex'));
  RETURN p_event;
 END
 $f$;

 CREATE FUNCTION public.interest_bank_order_guard_227() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $f$
 DECLARE request public.external_interest_preparations_224%ROWTYPE; rule public.external_interest_cash_rules_226%ROWTYPE;
  r public.external_interest_reservations_225%ROWTYPE; i public.interest_bank_inbox_227%ROWTYPE;
  actor uuid:=nullif(current_setting('app.external_interest_actor',true),'')::uuid; signing bytea;
 BEGIN
  IF TG_OP NOT IN ('INSERT','UPDATE') OR current_setting('transaction_isolation')<>'read committed'
  THEN RAISE EXCEPTION 'BANK_INTEREST_CONFLICT_227'; END IF;
  SELECT * INTO request FROM public.external_interest_preparations_224 p
   WHERE (p.tenant_id,p.id,p.account_id,p.kind,p.status,p.mode)=(NEW.tenant_id,NEW.request_id,NEW.account_id,'REQUEST','APPROVED','BANK_TRANSFER');
  IF request.id IS NULL OR public.branch_scope_allows_043(request.branch_id) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
  IF TG_OP='INSERT' THEN
   IF NEW.state<>'PREPARED' OR NEW.provider<>'SIMULATED' OR actor IS DISTINCT FROM request.decided_by OR actor IS DISTINCT FROM NEW.prepared_by
    OR num_nonnulls(NEW.approved_by,NEW.dispatch_by,NEW.observation_id,NEW.return_requested_by,NEW.return_approved_by,NEW.withholding_unremitted,NEW.dispatched_at,NEW.hold_ended_at)<>0
    OR NOT public.interest_bank_authorized_227(NEW.tenant_id,actor,'accounts.interest.approve')
    OR NOT EXISTS (SELECT 1 FROM public.interest_bank_beneficiaries_227 b WHERE
      (b.tenant_id,b.id,b.account_id,b.branch_id)=(NEW.tenant_id,NEW.beneficiary_id,NEW.account_id,request.branch_id) AND b.approved_by IS NOT NULL)
   THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
  ELSE
   IF (to_jsonb(NEW)-ARRAY['state','approved_by','dispatch_by','observation_id','return_requested_by','return_approved_by','withholding_unremitted'])
       IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','approved_by','dispatch_by','observation_id','return_requested_by','return_approved_by','withholding_unremitted'])
   THEN RAISE EXCEPTION 'BANK_INTEREST_CONFLICT_227'; END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('external-interest-preparation:'||NEW.tenant_id::text,0));
  PERFORM 1 FROM public.customer_accounts a WHERE (a.tenant_id,a.id)=(NEW.tenant_id,NEW.account_id) FOR UPDATE;
  PERFORM public.external_interest_take_fence_225(NEW.tenant_id,NEW.account_id);

  IF TG_OP='INSERT' OR (OLD.state='APPROVED' AND NEW.state='SENT') THEN
    SELECT * INTO rule FROM public.external_interest_cash_rules_226 v
     WHERE (v.tenant_id,v.product_id,v.currency,v.mode)=(NEW.tenant_id,request.product_id,request.currency,'BANK_TRANSFER')
      AND v.decision='APPROVED' AND v.effective_from<=public.account_interest_today_173(NEW.tenant_id)
     ORDER BY v.effective_from DESC LIMIT 1;
    IF rule.id IS DISTINCT FROM NEW.rule_id OR rule.enabled IS DISTINCT FROM true
      OR rule.effective_until<public.account_interest_today_173(NEW.tenant_id)
      OR rule.payable_account_id IS DISTINCT FROM public.external_interest_role_account_226(NEW.tenant_id,request.branch_id,request.currency,'CUSTOMER_SAVINGS_INTEREST_PAYABLE')
      OR NOT EXISTS (SELECT 1 FROM public.accounting_bank_accounts b JOIN public.accounting_chart_of_accounts a
        ON (a.tenant_id,a.id)=(b.tenant_id,b.gl_account_id)
        JOIN public.interest_bank_sandbox_227 sb ON (sb.tenant_id,sb.bank_account_id)=(b.tenant_id,b.id)
        WHERE (b.tenant_id,b.branch_id,b.currency,b.gl_account_id)=(NEW.tenant_id,request.branch_id,request.currency,rule.cash_account_id)
          AND b.is_active AND a.is_active AND a.allows_posting)
      OR NOT EXISTS (SELECT 1 FROM public.customer_accounts a WHERE (a.tenant_id,a.id,a.status)=(NEW.tenant_id,NEW.account_id,'ACTIVE')
         AND a.restriction NOT IN ('TOTAL','NO_DEBITS'))
      OR NOT EXISTS (
        SELECT 1 FROM public.customer_account_parties h JOIN public.clients c
          ON (c.tenant_id,c.id)=(h.tenant_id,h.client_id)
        WHERE (h.tenant_id,h.account_id)=(NEW.tenant_id,NEW.account_id) AND h.role='PRIMARY_HOLDER'
          AND h.valid_until IS NULL AND c.approval_status='APPROVED' AND NOT c.is_archived
          AND NOT c.is_anonymized AND c.document_number IS NOT NULL
      )
      OR NOT EXISTS (SELECT 1 FROM public.external_interest_preparations_224 p
        JOIN public.external_interest_preparations_224 institutional ON (institutional.tenant_id,institutional.id)=(p.tenant_id,p.parent_id)
        WHERE (p.tenant_id,p.id,p.mode,p.status)=(request.tenant_id,request.parent_id,'BANK_TRANSFER','APPROVED')
          AND institutional.enabled AND institutional.status='APPROVED'
          AND institutional.id=(SELECT id FROM public.external_interest_preparations_224
            WHERE tenant_id=p.tenant_id AND kind='POLICY' AND status='APPROVED' ORDER BY decided_at DESC,id DESC LIMIT 1)
          AND p.id=(SELECT id FROM public.external_interest_preparations_224 WHERE tenant_id=p.tenant_id AND kind='PRODUCT'
            AND product_id=p.product_id AND parent_id=p.parent_id AND status='APPROVED' ORDER BY decided_at DESC,id DESC LIMIT 1))
    THEN RAISE EXCEPTION 'BANK_INTEREST_RULE_227'; END IF;
  END IF;

  IF TG_OP='INSERT' THEN
   IF EXISTS (SELECT 1 FROM public.customer_account_interest_accruals a
     WHERE (a.tenant_id,a.account_id)=(NEW.tenant_id,NEW.account_id) AND request.accruals ? a.id::text AND a.amount>0
       AND NOT EXISTS (SELECT 1 FROM public.accounting_journal_lines l WHERE
         (l.tenant_id,l.entry_id,l.account_id,l.direction,l.amount)=(a.tenant_id,a.journal_entry_id,rule.payable_account_id,'CREDIT',a.amount)))
   THEN RAISE EXCEPTION 'BANK_INTEREST_RULE_227'; END IF;
   INSERT INTO public.external_interest_reservations_225 (tenant_id,request_id,reserved_by,expires_at,approved_cash_rule_226)
    VALUES(NEW.tenant_id,NEW.request_id,actor,clock_timestamp()+interval '1 day',NEW.rule_id) RETURNING * INTO r;
   NEW.branch_id:=r.branch_id; NEW.starts_on:=r.starts_on; NEW.ends_on:=r.ends_on; NEW.currency:=r.currency;
   NEW.gross:=r.gross_amount;
   NEW.withheld:=CASE WHEN rule.tax_mode='EXEMPT' OR NEW.gross<=rule.exempt_through THEN 0 ELSE round(NEW.gross*rule.rate_bps/10000,2) END;
   NEW.net:=NEW.gross-NEW.withheld;
   NEW.created_at:=clock_timestamp();
   RETURN NEW;
  END IF;

  -- Each action admits only its own immutable evidence and actor columns.
  IF OLD.state='PREPARED' AND NEW.state='APPROVED' THEN
   IF actor=OLD.prepared_by OR NOT public.interest_bank_authorized_227(NEW.tenant_id,actor,'accounts.interest.approve')
    OR (to_jsonb(NEW)-ARRAY['state','approved_by']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','approved_by'])
   THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
   NEW.approved_by:=actor;
  ELSIF OLD.state='APPROVED' AND NEW.state='SENT' THEN
   IF actor IN (OLD.prepared_by,OLD.approved_by) OR NOT public.interest_bank_authorized_227(NEW.tenant_id,actor,'accounting.journal.post')
    OR (to_jsonb(NEW)-ARRAY['state','dispatch_by']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','dispatch_by'])
   THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
   IF NOT EXISTS (SELECT 1 FROM public.external_interest_reservations_225 r WHERE
    (r.tenant_id,r.request_id)=(NEW.tenant_id,NEW.request_id) AND r.released_at IS NULL AND r.expires_at>clock_timestamp())
     OR NOT EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
       WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,OLD.approved_by) AND m.is_active AND u.is_active
       AND (public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY['*']
         OR public.membership_effective_permissions_058(m.tenant_id,m.id) @> ARRAY['accounts.view','accounts.interest.approve']))
   THEN RAISE EXCEPTION 'BANK_INTEREST_CONFLICT_227'; END IF;
   NEW.dispatch_by:=actor;
   NEW.dispatched_at:=clock_timestamp();
  ELSIF OLD.state IN ('PREPARED','APPROVED') AND NEW.state='CANCELLED' THEN
   IF NOT public.interest_bank_authorized_227(NEW.tenant_id,actor,'accounts.interest.approve')
    OR actor=request.prepared_by OR (to_jsonb(NEW)-'state') IS DISTINCT FROM (to_jsonb(OLD)-'state')
   THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
   UPDATE public.external_interest_reservations_225 SET released_by=actor,release_reason='Orden bancaria cancelada antes del envío',
     release_kind=CASE WHEN expires_at<=clock_timestamp() THEN 'EXPIRED' ELSE 'CANCELLED' END
   WHERE (tenant_id,request_id)=(NEW.tenant_id,NEW.request_id);
  ELSIF OLD.state='CONFIRMED' AND NEW.state='CONFIRMED' AND OLD.return_requested_by IS NULL
    AND NEW.return_requested_by=actor THEN
   IF NOT public.interest_bank_authorized_227(NEW.tenant_id,actor,'accounts.interest.reverse')
    OR (to_jsonb(NEW)-'return_requested_by') IS DISTINCT FROM (to_jsonb(OLD)-'return_requested_by')
   THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
  ELSIF OLD.state='CONFIRMED' AND NEW.state='CONFIRMED' AND OLD.return_requested_by IS NOT NULL
    AND OLD.return_approved_by IS NULL AND NEW.return_approved_by=actor THEN
   IF actor IN (OLD.return_requested_by,OLD.dispatch_by)
    OR NOT public.interest_bank_authorized_227(NEW.tenant_id,actor,'accounts.interest.approve')
    OR NOT public.interest_bank_authorized_227(NEW.tenant_id,actor,'fiscal.manage')
    OR NEW.withholding_unremitted IS DISTINCT FROM true
    OR (to_jsonb(NEW)-ARRAY['return_approved_by','withholding_unremitted']) IS DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['return_approved_by','withholding_unremitted'])
   THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
  ELSE
   IF NOT public.interest_bank_authorized_227(NEW.tenant_id,actor,'accounting.journal.post') OR actor IS DISTINCT FROM OLD.dispatch_by
    OR NOT ((OLD.state IN ('SENT','PROCESSING','UNCERTAIN') AND NEW.state IN ('PROCESSING','UNCERTAIN','CONFIRMED','REJECTED'))
      OR (OLD.state='CONFIRMED' AND NEW.state='REVERSED' AND OLD.return_approved_by IS NOT NULL))
    OR (to_jsonb(NEW)-ARRAY['state','observation_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','observation_id'])
   THEN RAISE EXCEPTION 'BANK_INTEREST_FORBIDDEN_227'; END IF;
   SELECT * INTO i FROM public.interest_bank_inbox_227 WHERE (tenant_id,order_id,id,provider,result)=
      (NEW.tenant_id,NEW.id,NEW.observation_id,NEW.provider,NEW.state);
   SELECT secret INTO STRICT signing FROM public.interest_bank_sim_key_227 WHERE singleton;
   IF i.id IS NULL OR NEW.observation_id IS NOT DISTINCT FROM OLD.observation_id
     OR i.signature IS DISTINCT FROM encode(public.hmac(convert_to(i.payload::text,'UTF8'),signing,'sha256'),'hex')
     OR i.payload IS DISTINCT FROM jsonb_build_object('tenant',NEW.tenant_id,'order',NEW.id,'event',i.id,
        'provider','SIMULATED','result',NEW.state,'amount',NEW.net,'currency',NEW.currency,'beneficiary',NEW.beneficiary_id)
     OR EXISTS (SELECT 1 FROM public.interest_bank_inbox_227 later WHERE (later.tenant_id,later.order_id)=(i.tenant_id,i.order_id)
       AND (later.created_at,later.id)>(i.created_at,i.id))
   THEN RAISE EXCEPTION 'BANK_INTEREST_EVIDENCE_227'; END IF;
  END IF;
  IF OLD.hold_ended_at IS NULL AND NEW.state IN ('CONFIRMED','REJECTED','CANCELLED') THEN
    NEW.hold_ended_at:=clock_timestamp();
  END IF;
  RETURN NEW;
 END
 $f$;
 CREATE TRIGGER interest_bank_order_guard_227 BEFORE INSERT OR UPDATE OR DELETE ON interest_bank_orders_227
  FOR EACH ROW EXECUTE FUNCTION public.interest_bank_order_guard_227();

 CREATE UNIQUE INDEX IF NOT EXISTS interest_bank_event_once_227 ON accounting_events (tenant_id,source_id,(reversal_of_event_id IS NULL))
  WHERE operation_type='SAVINGS_INTEREST_BANK';

 CREATE FUNCTION public.interest_bank_journal_guard_227() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $f$
 BEGIN
  IF NEW.source_type IS DISTINCT FROM 'interest_bank_order' OR NEW.operation_type IS DISTINCT FROM 'SAVINGS_INTEREST_BANK'
   OR NEW.entry_kind IS DISTINCT FROM 'POSTING' OR NOT EXISTS (SELECT 1 FROM public.accounting_events e WHERE
    (e.tenant_id,e.id,e.source_type,e.source_id,e.operation_type)=(NEW.tenant_id,NEW.event_id,NEW.source_type,NEW.source_id,NEW.operation_type))
  THEN RAISE EXCEPTION 'BANK_INTEREST_LEDGER_227'; END IF;
  RETURN NEW;
 END
 $f$;
 CREATE TRIGGER interest_bank_journal_guard_227 BEFORE INSERT ON accounting_journal_entries FOR EACH ROW
  WHEN (NEW.source_type='interest_bank_order' OR NEW.operation_type='SAVINGS_INTEREST_BANK')
  EXECUTE FUNCTION public.interest_bank_journal_guard_227();

 CREATE FUNCTION public.interest_bank_complete_227() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $f$
 DECLARE o public.interest_bank_orders_227%ROWTYPE; e public.accounting_events%ROWTYPE;
  r public.external_interest_cash_rules_226%ROWTYPE; returning_funds boolean; original uuid;
 BEGIN
  IF TG_TABLE_NAME='accounting_events' THEN
   IF NEW.source_type<>'interest_bank_order' OR NEW.operation_type<>'SAVINGS_INTEREST_BANK'
   THEN RAISE EXCEPTION 'BANK_INTEREST_LEDGER_227'; END IF;
   SELECT * INTO o FROM public.interest_bank_orders_227 WHERE (tenant_id,id)=(NEW.tenant_id,NEW.source_id);
   returning_funds:=NEW.reversal_of_event_id IS NOT NULL;
  ELSE
   SELECT * INTO o FROM public.interest_bank_orders_227 WHERE (tenant_id,id)=(NEW.tenant_id,NEW.id);
   returning_funds:=NEW.state='REVERSED';
  END IF;
  IF o.id IS NULL OR (returning_funds AND o.state<>'REVERSED') OR (NOT returning_funds AND o.state NOT IN ('CONFIRMED','REVERSED'))
  THEN RAISE EXCEPTION 'BANK_INTEREST_LEDGER_227'; END IF;
  IF returning_funds THEN
   SELECT id INTO original FROM public.accounting_events WHERE (tenant_id,source_type,source_id,operation_type,status)=
    (o.tenant_id,'interest_bank_order',o.id,'SAVINGS_INTEREST_BANK','REVERSED') AND reversal_of_event_id IS NULL;
   IF original IS NULL THEN RAISE EXCEPTION 'BANK_INTEREST_LEDGER_227'; END IF;
  END IF;
  SELECT * INTO e FROM public.accounting_events x WHERE (x.tenant_id,x.source_type,x.source_id,x.operation_type)=
   (o.tenant_id,'interest_bank_order',o.id,'SAVINGS_INTEREST_BANK') AND x.reversal_of_event_id IS NOT DISTINCT FROM original;
  SELECT * INTO r FROM public.external_interest_cash_rules_226 WHERE (tenant_id,id)=(o.tenant_id,o.rule_id);
  IF e.id IS NULL OR e.journal_entry_id IS NULL OR (e.amount,e.currency,e.branch_id,e.created_by)
    IS DISTINCT FROM (o.gross,o.currency,o.branch_id,o.dispatch_by)
   OR (e.status<>'POSTED' AND NOT (NOT returning_funds AND o.state='REVERSED' AND e.status='REVERSED'))
   OR (SELECT count(*) FROM public.accounting_journal_lines l WHERE (l.tenant_id,l.entry_id)=(o.tenant_id,e.journal_entry_id))
     <> (CASE WHEN o.withheld>0 THEN 3 ELSE 2 END)
   OR EXISTS (SELECT 1 FROM (VALUES
    (r.payable_account_id,CASE WHEN returning_funds THEN 'CREDIT' ELSE 'DEBIT' END,o.gross),
    (r.cash_account_id,CASE WHEN returning_funds THEN 'DEBIT' ELSE 'CREDIT' END,o.net),
    (r.tax_account_id,CASE WHEN returning_funds THEN 'DEBIT' ELSE 'CREDIT' END,o.withheld)
   ) AS expected(account,direction,amount) WHERE expected.amount>0 AND NOT EXISTS (
    SELECT 1 FROM public.accounting_journal_lines l WHERE (l.tenant_id,l.entry_id,l.account_id,l.direction,l.amount,l.branch_id)=
     (o.tenant_id,e.journal_entry_id,expected.account,expected.direction,expected.amount,o.branch_id)))
  THEN RAISE EXCEPTION 'BANK_INTEREST_LEDGER_227'; END IF;
  RETURN NULL;
 END
 $f$;
 CREATE CONSTRAINT TRIGGER interest_bank_order_complete_227 AFTER UPDATE ON interest_bank_orders_227
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state IN ('CONFIRMED','REVERSED') AND OLD.state IS DISTINCT FROM NEW.state)
  EXECUTE FUNCTION public.interest_bank_complete_227();
 CREATE CONSTRAINT TRIGGER interest_bank_event_complete_227 AFTER INSERT ON accounting_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.source_type='interest_bank_order' OR NEW.operation_type='SAVINGS_INTEREST_BANK')
  EXECUTE FUNCTION public.interest_bank_complete_227();

 CREATE OR REPLACE VIEW public.interest_bank_facts_227 WITH (security_invoker=true) AS
 SELECT o.tenant_id,o.id,o.account_id,o.branch_id,o.request_id,o.starts_on,o.ends_on,o.currency,
   o.gross,o.withheld,o.net,e.business_date AS operational_date,e.created_at AS recorded_at,e.journal_entry_id,
   CASE WHEN e.reversal_of_event_id IS NULL THEN 'PAYMENT' ELSE 'RETURN' END AS kind
 FROM interest_bank_orders_227 o JOIN accounting_events e ON
  (e.tenant_id,e.source_id,e.source_type,e.operation_type)=(o.tenant_id,o.id,'interest_bank_order','SAVINGS_INTEREST_BANK')
 WHERE e.status IN ('POSTED','REVERSED') AND e.journal_entry_id IS NOT NULL;

 FOR p IN SELECT DISTINCT c.oid::regclass AS object_name,r.rolname FROM pg_class c
   CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN pg_roles r ON r.oid=a.grantee
   WHERE c.relnamespace='public'::regnamespace AND c.relname IN
   ('interest_bank_beneficiaries_227','interest_bank_orders_227','interest_bank_inbox_227','interest_bank_sim_key_227','interest_bank_sandbox_227','interest_bank_facts_227')
    AND c.relowner<>a.grantee
 LOOP
   EXECUTE format('REVOKE ALL ON TABLE %s FROM %I CASCADE',p.object_name,p.rolname);
 END LOOP;
 REVOKE ALL ON interest_bank_beneficiaries_227,interest_bank_orders_227,interest_bank_inbox_227,interest_bank_sim_key_227,interest_bank_sandbox_227,interest_bank_facts_227 FROM PUBLIC;
 FOR p IN SELECT DISTINCT fn.oid::regprocedure AS object_name,r.rolname
  FROM pg_proc fn CROSS JOIN LATERAL aclexplode(coalesce(fn.proacl,acldefault('f',fn.proowner))) a
  LEFT JOIN pg_roles r ON r.oid=a.grantee WHERE fn.pronamespace='public'::regnamespace
  AND fn.proname IN ('interest_bank_simulate_227','interest_bank_order_guard_227','interest_bank_beneficiary_guard_227',
      'interest_bank_complete_227','interest_bank_journal_guard_227','interest_bank_holds_227','interest_bank_authorized_227')
  AND a.grantee<>fn.proowner
 LOOP
  IF p.rolname IS NULL THEN EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC',p.object_name);
  ELSE EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %I CASCADE',p.object_name,p.rolname); END IF;
 END LOOP;

 INSERT INTO schema_migrations(version,name) VALUES (227,'Simulated bank settlement of savings interest') ON CONFLICT (version) DO NOTHING;
END
$migration$;
COMMIT;
