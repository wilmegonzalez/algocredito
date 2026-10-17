-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version IN (158,159)) THEN
  RAISE EXCEPTION 'Schema158 is required before cash identifier guards';
 END IF;
 FOREACH t IN ARRAY ARRAY['payments','cash_movements','cash_fund_deliveries','cash_transfers','cash_sessions','commercial_numbering_issues'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity) THEN
   RAISE EXCEPTION 'Required tenant isolation missing: %',t;
  END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='commercial_numbering_issues'::regclass
  AND tgname='commercial_numbering_issue_immutable_155' AND tgenabled='O') THEN
  RAISE EXCEPTION 'Append-only numbering reservations required';
 END IF;
END $$;
