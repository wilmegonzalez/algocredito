-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version=141) THEN
    RAISE EXCEPTION 'FALLO 141: versión no registrada';
  END IF;
  SELECT string_agg(name,', ') INTO missing FROM (VALUES
    ('accounting_bank_accounts'),('accounting_operational_expenses'),
    ('accounting_operational_expense_payments'),('accounting_payroll_payments'),
    ('accounting_bank_reconciliations'),('accounting_bank_reconciliation_lines')
  ) AS expected(name)
  WHERE NOT EXISTS (SELECT 1 FROM pg_class WHERE relname=expected.name
                     AND relrowsecurity AND relforcerowsecurity);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 141: tablas sin RLS forzada: %',missing;
  END IF;
  SELECT string_agg(name,', ') INTO missing FROM (VALUES
    ('cash_register_id'),('bank_account_id'),('officer_user_id')
  ) AS expected(name)
  WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_name='accounting_journal_lines' AND column_name=expected.name);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 141: dimensiones ausentes: %',missing;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='accounting_event_operation_valid_140'
      AND pg_get_constraintdef(oid) LIKE '%OPERATIONAL_EXPENSE_PAYMENT%'
      AND pg_get_constraintdef(oid) LIKE '%PAYROLL_PAYMENT%')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='accounting_entry_source_valid_140'
      AND pg_get_constraintdef(oid) LIKE '%payroll_payment%') THEN
    RAISE EXCEPTION 'FALLO 141: vocabulario del diario incompleto';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname='accounting_operational_expense_one_payment_141'
      AND indexdef LIKE '%UNIQUE%')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='accounting_operational_expense_payments'::regclass
       AND contype='u' AND pg_get_constraintdef(oid) LIKE '%tenant_id, idempotency_key%')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='accounting_bank_reconciliation_lines'::regclass
       AND contype='u' AND pg_get_constraintdef(oid) LIKE '%tenant_id, journal_line_id%') THEN
    RAISE EXCEPTION 'FALLO 141: protección contra pagos o conciliaciones duplicadas ausente';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='accounting_line_y_bank_posting_guard_141')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='accounting_bank_match_guard_141')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='accounting_operational_expense_guard_141')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='accounting_payroll_payment_guard_141')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='accounting_expense_source_posted_141'
       AND tgdeferrable AND tginitdeferred)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='accounting_expense_payment_source_posted_141'
       AND tgdeferrable AND tginitdeferred)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='accounting_payroll_payment_source_posted_141'
       AND tgdeferrable AND tginitdeferred) THEN
    RAISE EXCEPTION 'FALLO 141: guardas operativas ausentes';
  END IF;
END $$;

DO $$
DECLARE organization_record record; broken integer;
BEGIN
  FOR organization_record IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id',organization_record.id::text,true);
    PERFORM set_config('app.branch_scope_enabled','false',true);
    SELECT count(*) INTO broken FROM accounting_operational_expenses e
      WHERE e.tenant_id=organization_record.id AND NOT EXISTS (
        SELECT 1 FROM accounting_events event WHERE event.tenant_id=e.tenant_id
          AND event.source_type='operational_expense' AND event.source_id=e.id
          AND event.operation_type='OPERATIONAL_EXPENSE' AND event.status='POSTED');
    IF broken>0 THEN RAISE EXCEPTION 'FALLO 141: % gastos sin hecho contable',broken; END IF;
    SELECT count(*) INTO broken FROM accounting_operational_expense_payments p
      WHERE p.tenant_id=organization_record.id AND p.status='POSTED' AND NOT EXISTS (
        SELECT 1 FROM accounting_events event WHERE event.tenant_id=p.tenant_id
          AND event.source_type='operational_expense_payment' AND event.source_id=p.id
          AND event.operation_type='OPERATIONAL_EXPENSE_PAYMENT' AND event.status='POSTED');
    IF broken>0 THEN RAISE EXCEPTION 'FALLO 141: % pagos de gasto sin hecho contable',broken; END IF;
    SELECT count(*) INTO broken FROM accounting_payroll_payments p
      WHERE p.tenant_id=organization_record.id AND NOT EXISTS (
        SELECT 1 FROM accounting_events event WHERE event.tenant_id=p.tenant_id
          AND event.source_type='payroll_payment' AND event.source_id=p.id
          AND event.operation_type='PAYROLL_PAYMENT' AND event.status='POSTED');
    IF broken>0 THEN RAISE EXCEPTION 'FALLO 141: % pagos de nómina sin hecho contable',broken; END IF;
    SELECT count(*) INTO broken FROM accounting_bank_reconciliations r
      JOIN accounting_bank_accounts b ON b.tenant_id=r.tenant_id AND b.id=r.bank_account_id
      WHERE r.tenant_id=organization_record.id AND r.status='RECONCILED'
        AND (r.statement_balance IS DISTINCT FROM (
          SELECT coalesce(sum(l.debit-l.credit),0) FROM accounting_journal_lines l
            JOIN accounting_journal_entries j ON j.tenant_id=l.tenant_id AND j.id=l.entry_id
           WHERE l.tenant_id=r.tenant_id AND l.account_id=b.gl_account_id
             AND j.entry_kind='POSTING' AND j.operational_date<=r.statement_date)
        OR EXISTS (SELECT 1 FROM accounting_journal_lines l
          JOIN accounting_journal_entries j ON j.tenant_id=l.tenant_id AND j.id=l.entry_id
          LEFT JOIN accounting_bank_reconciliation_lines m
            ON m.tenant_id=l.tenant_id AND m.journal_line_id=l.id
          WHERE l.tenant_id=r.tenant_id AND l.account_id=b.gl_account_id
            AND j.entry_kind='POSTING' AND j.operational_date<=r.statement_date
            AND m.id IS NULL));
    IF broken>0 THEN RAISE EXCEPTION 'FALLO 141: % conciliaciones bancarias descuadradas',broken; END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id','00000000-0000-0000-0000-000000000000',true);
  PERFORM set_config('app.branch_scope_enabled','',true);
  RAISE NOTICE 'VERIFY 141 OK';
END $$;
