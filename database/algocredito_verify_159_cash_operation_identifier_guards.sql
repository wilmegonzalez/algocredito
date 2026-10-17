-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; item record; BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=159 AND name IN ('cash_operation_identifier_guards','baseline_v159')) THEN
  RAISE EXCEPTION 'Cash identifier guards migration missing';
 END IF;
 FOR item IN SELECT * FROM (VALUES
  ('commercial_numbering_issues','issued_xid_159','xid8'),
  ('payments','cash_identifier_created_xid_159','xid8'),
  ('cash_movements','cash_identifier_created_xid_159','xid8'),
  ('cash_fund_deliveries','cash_identifier_confirmation_xid_159','xid8'),
  ('cash_sessions','cash_identifier_pending_159','bool')) AS c(tbl,col,typ) LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_attribute a JOIN pg_type ty ON ty.oid=a.atttypid
   WHERE a.attrelid=to_regclass('public.'||item.tbl) AND a.attname=item.col AND ty.typname=item.typ
    AND NOT a.attisdropped AND NOT a.atthasdef AND NOT a.attnotnull) THEN
   RAISE EXCEPTION 'Identifier provenance missing or historical default introduced: %',item.tbl;
  END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['payments','cash_movements','cash_fund_deliveries','cash_transfers','cash_sessions','commercial_numbering_issues'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity AND relforcerowsecurity) THEN
   RAISE EXCEPTION 'Required tenant isolation missing: %',t;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.'||t)
   AND tgname=CASE WHEN t='commercial_numbering_issues' THEN 'numbering_issue_stamp_159' ELSE 'cash_operation_identifier_159' END
   AND tgenabled='O' AND NOT tgisinternal
   AND tgfoid=to_regprocedure(CASE WHEN t='commercial_numbering_issues' THEN 'public.stamp_numbering_issue_159()' ELSE 'public.cash_operation_identifier_guard_159()' END)) THEN
   RAISE EXCEPTION 'Identifier guard missing: %',t;
  END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['public.stamp_numbering_issue_159()','public.cash_operation_identifier_guard_159()'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure(t) AND NOT prosecdef
   AND proconfig @> ARRAY['search_path=pg_catalog, public']) THEN
   RAISE EXCEPTION 'Identifier guard must be invoker with fixed search path: %',t;
  END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='commercial_numbering_issues'::regclass
  AND tgname='commercial_numbering_issue_immutable_155' AND tgenabled='O') THEN
  RAISE EXCEPTION 'Append-only numbering reservations missing';
 END IF;
END $$;
