-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=161 AND name IN ('customer_accounts_security','baseline_v161')) THEN
  RAISE EXCEPTION 'Customer accounts security migration is missing'; END IF;
 FOREACH t IN ARRAY ARRAY['account_signed_authorizations','user_client_links','user_client_link_events',
   'conflict_declarations','conflict_declaration_relations','conflict_declaration_reviews'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity) OR
     NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='tenant_isolation') THEN
   RAISE EXCEPTION 'RLS missing on %', t; END IF;
 END LOOP;
 IF to_regclass('public.platform_installation_identity') IS NULL THEN
  RAISE EXCEPTION 'Installation identity table missing'; END IF;
 FOREACH t IN ARRAY ARRAY['platform_installation_identity_immutable_161','platform_installation_identity_no_truncate_161',
   'account_signed_authorizations_immutable_161','account_signed_authorizations_no_truncate_161',
   'customer_account_decision_guard_161','customer_account_actor_guard_161','client_compliance_profile_conflict_161',
   'client_compliance_review_conflict_161','user_client_link_guard_161','user_client_link_history_161',
   'user_client_link_events_immutable_161','conflict_declaration_guard_161','conflict_declaration_relation_guard_161',
   'conflict_declaration_review_guard_161','conflict_declarations_immutable_161','conflict_declaration_relations_immutable_161',
   'conflict_declaration_reviews_immutable_161','user_client_links_no_truncate_161','conflict_declarations_no_truncate_161'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname=t AND tgenabled='O') THEN
   RAISE EXCEPTION 'Trigger missing: %', t; END IF;
 END LOOP;
 -- Writers are bounded SECURITY DEFINER functions without PUBLIC EXECUTE.
 FOREACH t IN ARRAY ARRAY['public.account_authorization_import_161(uuid,text,character varying,character,character varying,character varying)',
   'public.platform_installation_id_161()',
   'public.account_authorization_record_160(uuid,character varying,character varying,character varying,character varying,character varying,date,date,character,character varying,character varying,character varying,character varying,character varying)'] LOOP
  IF NOT (SELECT prosecdef AND proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp']
            FROM pg_proc WHERE oid=to_regprocedure(t)) THEN
   RAISE EXCEPTION 'Bounded writer invalid: %', t; END IF;
  -- EXECUTE for PUBLIC/runtime: a baseline restored with --no-privileges gets it
  -- back and lib/runtime-privileges.sql removes it again afterwards (checked by
  -- deployment-contract and upgrade-160-161), as in verify 147.
 END LOOP;
 -- The unsigned 160 writer is retired and the 160 gate delegates to signed documents.
 IF (SELECT prosrc FROM pg_proc WHERE oid=to_regprocedure('public.account_authorization_record_160(uuid,character varying,character varying,character varying,character varying,character varying,date,date,character,character varying,character varying,character varying,character varying,character varying)'))
      NOT LIKE '%ACCOUNT_AUTHORIZATION_UNSIGNED_RETIRED%'
    OR (SELECT prosrc FROM pg_proc WHERE oid=to_regprocedure('public.account_class_authorized_160(uuid,character varying)'))
      NOT LIKE '%account_class_authorized_161%' THEN
  RAISE EXCEPTION 'Unsigned authorizations must not enable regulated products'; END IF;
 IF public.identity_document_normalize_161(' 001-0000000-1 ') <> '00100000001' THEN
  RAISE EXCEPTION 'Document normalization differs'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='user_client_links_open_161') THEN
  RAISE EXCEPTION 'Open link uniqueness missing'; END IF;
 IF NOT (SELECT prosrc LIKE '%IDENTITY\\_%' AND prosrc LIKE '%PLATFORM\\_ACCOUNT\\_AUTHORIZATION\\_%' AND prosrc LIKE '%ACCOUNT\\_%'
           FROM pg_proc WHERE oid=to_regprocedure('public.audit_purge_expired_147(uuid)')) THEN
  RAISE EXCEPTION 'Audit retention must preserve identity and authorization events'; END IF;
 -- Still no balances or movements.
 IF to_regclass('public.customer_account_transactions') IS NOT NULL THEN
  RAISE EXCEPTION 'Phase 1.5 must not store movements'; END IF;
 RAISE NOTICE 'OK 161: identity links, conflict guards and signed authorizations';
END $$;
