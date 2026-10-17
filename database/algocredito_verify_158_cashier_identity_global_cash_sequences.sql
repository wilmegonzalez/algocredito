-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=158 AND name='cashier_identity_global_cash_sequences') THEN
  RAISE EXCEPTION 'Cashier identity / global cash sequence migration is missing'; END IF;
 IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
     AND table_name='cashier_identities_132' AND column_name='cashier_code' AND character_maximum_length=20) OR
    NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='cashier_identities_132'::regclass
     AND conname='cashier_identity_code_158' AND convalidated) OR
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='cashier_identities_132'::regclass
     AND conname='cashier_identity_code_132') OR
    NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='cashier_identities_132'::regclass
     AND contype='u' AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, cashier_code)') THEN
  RAISE EXCEPTION 'Cashier identity code rule or uniqueness missing'; END IF;
 IF to_regprocedure('public.ensure_cashier_identity_158(uuid,uuid)') IS NULL OR
    NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('public.ensure_cashier_identity_132(uuid,uuid)')
     AND prosrc LIKE '%ensure_cashier_identity_158%') OR
    NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
     AND table_name='cashier_identity_counters_132' AND column_name='next_default_value') THEN
  RAISE EXCEPTION 'Default cashier identity generator missing'; END IF;
 FOREACH t IN ARRAY ARRAY['commercial_numbering_formats','commercial_numbering_issues'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.'||t)
     AND conname=t||'_module_check' AND convalidated
     AND pg_get_constraintdef(oid) LIKE '%CASH_INCOME%' AND pg_get_constraintdef(oid) LIKE '%CASH_EGRESS%') THEN
   RAISE EXCEPTION 'Cash numbering modules missing: %',t; END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['cash_sequence_legacy_codes','commercial_numbering_formats','commercial_numbering_issues','cashier_identities_132'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity) OR
     NOT EXISTS(SELECT 1 FROM pg_policies WHERE tablename=t AND schemaname='public' AND policyname='tenant_isolation') THEN
   RAISE EXCEPTION 'Tenant isolation missing: %',t; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='cash_sequence_legacy_codes'::regclass
     AND tgname='cash_sequence_legacy_code_immutable_158' AND tgenabled='O') OR
    NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='cash_sequence_legacy_codes'::regclass
     AND tgname='cash_sequence_legacy_code_no_truncate_158' AND tgenabled='O') OR
    NOT EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.cash_sequence_legacy_codes_ordinal_158') AND indisvalid) OR
    NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='commercial_numbering_issues'::regclass
     AND tgname='commercial_numbering_issue_immutable_155' AND tgenabled='O') THEN
  RAISE EXCEPTION 'Historical cash sequence protection missing'; END IF;
END $$;
