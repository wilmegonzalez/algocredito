-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=157) OR
    to_regclass('public.cashier_identities_132') IS NULL OR
    to_regclass('public.cashier_identity_counters_132') IS NULL OR
    to_regclass('public.cash_cashier_sequences') IS NULL OR
    to_regclass('public.commercial_numbering_issues') IS NULL THEN
  RAISE EXCEPTION 'Schema157 with cashier identities, cashier sequences and commercial numbering is required';
 END IF;
END $$;
-- Existing codes are kept verbatim: every one of them must already satisfy the
-- new rule. Read per tenant through RLS; the check never changes data.
DO $$ DECLARE empresa record; invalid integer := 0; BEGIN
 FOR empresa IN SELECT id FROM organizations ORDER BY id LOOP
  PERFORM set_config('app.tenant_id', empresa.id::text, true);
  SELECT invalid + count(*) INTO invalid FROM cashier_identities_132
   WHERE tenant_id = empresa.id
     AND cashier_code !~ '^[A-Z0-9][A-Z0-9_-]{0,18}[A-Z0-9]$';
 END LOOP;
 PERFORM set_config('app.tenant_id', '', true);
 IF invalid > 0 THEN
  RAISE EXCEPTION 'There are % cashier codes outside the 158 format; resolve them before upgrading', invalid;
 END IF;
END $$;
