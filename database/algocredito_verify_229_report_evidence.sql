-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.report_risk_evidence_229'::regclass AND relrowsecurity AND relforcerowsecurity)
    OR (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.report_risk_evidence_229'::regclass AND tgname IN ('report_risk_rows_229','report_risk_truncate_229') AND tgenabled='O')<>2
    OR (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE i.indrelid='public.report_risk_evidence_229'::regclass
      AND i.indisunique AND i.indisvalid AND c.relname IN ('report_risk_ownership_date_229','report_risk_policy_date_229',
        'report_risk_reversal_229','report_risk_submission_229'))<>4
    OR EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE p.oid='public.report_risk_guard_229()'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE')
    OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='report_risk_evidence_229' AND policyname='report_risk_tenant_229') THEN
    RAISE EXCEPTION 'REPORT_RISK_CONTRACT_229';
  END IF;
END $$;
