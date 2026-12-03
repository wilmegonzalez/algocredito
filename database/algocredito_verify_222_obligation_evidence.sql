-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=222
        AND name IN ('Executed obligation evidence','baseline_v222'))
    OR (SELECT count(*) FROM pg_class WHERE oid IN ('public.report_obligation_evidence'::regclass,
      'public.report_collection_revisions'::regclass,'public.report_collection_revision_amounts'::regclass)
      AND relrowsecurity AND relforcerowsecurity)<>3
    OR (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND NOT tgisinternal
      AND tgrelid IN ('public.report_collection_revisions'::regclass,'public.report_collection_revision_amounts'::regclass))<>4
    OR (SELECT count(*) FROM pg_trigger
      WHERE tgname='report_obligation_capture_222' AND tgenabled='O'
      AND tgrelid IN ('public.installments'::regclass,'public.payments'::regclass,
        'public.loan_disbursements'::regclass,'public.payment_allocations'::regclass))<>4
    OR (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.report_obligation_evidence'::regclass
      AND tgname IN ('report_obligation_evidence_rows_222','report_obligation_evidence_truncate_222') AND tgenabled='O')<>2 THEN
    RAISE EXCEPTION 'REPORT_OBLIGATIONS_222_INCOMPLETE';
  END IF;
END $$;
