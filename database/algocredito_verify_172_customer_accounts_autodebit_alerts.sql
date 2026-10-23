-- verify-mode: read-only
-- Verify 172: alertas operativas de débitos automáticos. Acepta historia real o baseline_v172.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) < 172 THEN RAISE EXCEPTION 'Missing172'; END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname LIKE '%\_172' AND prosecdef) THEN
    RAISE EXCEPTION 'Verify 172: autodebit alert guards must run as invoker';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
        AND table_name = 'customer_account_autodebit_settings' AND column_name = 'overdue_alert_minutes') <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_account_autodebit_settings_overdue_alert_172') THEN
    RAISE EXCEPTION 'Verify 172: processing margin missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
                  WHERE r.relname = 'customer_account_autodebit_alerts' AND c.contype = 'u'
                    AND pg_get_constraintdef(c.oid) = 'UNIQUE (tenant_id, execution_id, alert_kind)') THEN
    RAISE EXCEPTION 'Verify 172: one alert per execution and kind is required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
                  WHERE r.relname = 'customer_account_autodebit_alert_events' AND c.contype = 'u'
                    AND pg_get_constraintdef(c.oid) = 'UNIQUE (tenant_id, alert_id, alert_version)') THEN
    RAISE EXCEPTION 'Verify 172: one history event per alert version is required';
  END IF;
  IF public.customer_account_autodebit_alert_priority_172('OVERDUE_UNPROCESSED', NULL) <> 'CRITICAL'
     OR public.customer_account_autodebit_alert_priority_172('RETRIES_EXHAUSTED', 'INSUFFICIENT_FUNDS') <> 'MEDIUM'
     OR public.customer_account_autodebit_alert_category_172('RETRIES_EXHAUSTED', 'TECHNICAL_ERROR') <> 'TECHNICAL' THEN
    RAISE EXCEPTION 'Verify 172: alert classification changed';
  END IF;
END $$;
SELECT public.customer_accounts_schema_contract_172();
