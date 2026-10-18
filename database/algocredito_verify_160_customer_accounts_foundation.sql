-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=160 AND name IN ('customer_accounts_foundation','baseline_v160')) THEN
  RAISE EXCEPTION 'Customer accounts foundation migration is missing'; END IF;
 -- Platform catalogs: exact seeds, only SAVINGS_DEMAND available.
 IF (SELECT count(*) FROM account_regulatory_classes) <> 3
    OR (SELECT string_agg(code||':'||requires_authorization, ',' ORDER BY code) FROM account_regulatory_classes)
       <> 'CUSTOMER_BALANCE:true,DEPOSIT_TAKING:true,INTERNAL_ONLY:false' THEN
  RAISE EXCEPTION 'Regulatory class catalog differs'; END IF;
 IF (SELECT string_agg(code||':'||family||':'||numbering_module||':'||is_available, ',' ORDER BY code) FROM account_product_types)
    <> 'CURRENT_ACCOUNT:CTE:ACCOUNT_CURRENT:false,CUSTOMER_BALANCE:SAF:ACCOUNT_BALANCE:false,INTERNAL_ACCOUNT:INT:ACCOUNT_INTERNAL:false,SAVINGS_DEMAND:AHO:ACCOUNT_SAVINGS:true,TERM_DEPOSIT:DPF:ACCOUNT_TERM:false' THEN
  RAISE EXCEPTION 'Account product type catalog differs'; END IF;
 -- Tenant tables: RLS forced with tenant isolation.
 FOREACH t IN ARRAY ARRAY['account_regulatory_authorizations','tenant_terminology','client_compliance_profiles',
   'client_compliance_reviews','party_affiliations','account_products','account_product_versions',
   'customer_accounts','customer_account_parties','customer_account_status_events'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity) OR
     NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='tenant_isolation') THEN
   RAISE EXCEPTION 'RLS missing on %', t; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='customer_accounts'
     AND policyname='branch_scope_restriction_160' AND permissive='RESTRICTIVE') THEN
  RAISE EXCEPTION 'Branch scope policy missing on customer_accounts'; END IF;
 -- No balance column and no movement table in phase 1.
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='customer_accounts'
     AND column_name ~ 'balance|amount') OR to_regclass('public.customer_account_transactions') IS NOT NULL THEN
  RAISE EXCEPTION 'Phase 1 must not store balances or movements'; END IF;
 -- Guards and history protection.
 FOREACH t IN ARRAY ARRAY['account_regulatory_classes_immutable_160','account_product_types_immutable_160',
   'account_regulatory_authorizations_immutable_160','client_compliance_profiles_immutable_160',
   'client_compliance_reviews_immutable_160','party_affiliation_guard_160','account_product_guard_160',
   'account_product_version_guard_160','account_product_versions_immutable_160','customer_account_insert_guard_160',
   'customer_account_holder_required_160','customer_account_update_guard_160','customer_account_party_guard_160',
   'customer_account_parties_immutable_160','customer_account_status_events_immutable_160',
   'client_compliance_profile_guard_160','client_compliance_review_guard_160',
   'customer_accounts_no_truncate_160','customer_account_status_events_no_truncate_160',
   'account_regulatory_authorizations_no_truncate_160'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname=t AND tgenabled='O') THEN
   RAISE EXCEPTION 'Trigger missing: %', t; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='customer_accounts'::regclass
     AND conname='customer_accounts_tenant_id_account_number_key' AND contype='u') THEN
  RAISE EXCEPTION 'Account number uniqueness missing'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='customer_account_one_primary_holder_160') THEN
  RAISE EXCEPTION 'Primary holder uniqueness missing'; END IF;
 -- Authorization writer is a bounded SECURITY DEFINER function.
 IF NOT (SELECT prosecdef AND proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp'] FROM pg_proc
          WHERE oid=to_regprocedure('public.account_authorization_record_160(uuid,character varying,character varying,character varying,character varying,character varying,date,date,character,character varying,character varying,character varying,character varying,character varying)')) THEN
  RAISE EXCEPTION 'Authorization writer must be SECURITY DEFINER with fixed search_path'; END IF;
 -- Numbering modules.
 FOREACH t IN ARRAY ARRAY['commercial_numbering_formats','commercial_numbering_issues'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.'||t) AND conname=t||'_module_check'
      AND convalidated AND pg_get_constraintdef(oid) LIKE '%ACCOUNT_SAVINGS%' AND pg_get_constraintdef(oid) LIKE '%ACCOUNT_INTERNAL%'
      AND pg_get_constraintdef(oid) LIKE '%CASH_EGRESS%') THEN
   RAISE EXCEPTION 'Numbering module check missing on %', t; END IF;
 END LOOP;
 -- Retention keeps account and compliance audit; the 147 contract stays.
 IF NOT (SELECT prosecdef AND proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp']
           AND prosrc LIKE '%ACCOUNT\\_%' AND prosrc LIKE '%CLIENT\\_COMPLIANCE\\_%' AND prosrc LIKE '%ACCOUNTING\\_%'
          FROM pg_proc WHERE oid=to_regprocedure('public.audit_purge_expired_147(uuid)')) THEN
  RAISE EXCEPTION 'Audit retention must preserve account and compliance events'; END IF;
END $$;
