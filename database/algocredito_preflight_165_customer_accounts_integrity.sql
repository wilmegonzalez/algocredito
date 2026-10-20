-- Read-only. Abort on inconsistent liability history, never repair money.
\set ON_ERROR_STOP on
DO $$ DECLARE t uuid;previous text;bad bigint;BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version=164) THEN RAISE EXCEPTION 'Preflight165 requires164'; END IF;
 previous:=current_setting('app.tenant_id',true);
 FOR t IN SELECT id FROM public.organizations ORDER BY id LOOP
  PERFORM set_config('app.tenant_id',t::text,true);
  SELECT count(*) INTO bad FROM public.accounting_journal_lines l
  JOIN public.accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
  WHERE l.tenant_id=t AND EXISTS(SELECT 1 FROM public.accounting_account_roles r WHERE r.tenant_id=t
  AND r.account_id=l.account_id AND r.role_code='CUSTOMER_DEPOSITS_LIABILITY')
  AND (e.source_type<>'cash_movement' OR e.operation_type NOT IN ('CUSTOMER_ACCOUNT_DEPOSIT','CUSTOMER_ACCOUNT_WITHDRAWAL'));
  IF bad>0 THEN RAISE EXCEPTION 'ACCOUNT_LIABILITY_HISTORY_REQUIRES_REVIEW: % rows',bad; END IF;
 END LOOP;
 PERFORM set_config('app.tenant_id',coalesce(previous,''),true);
END $$;
