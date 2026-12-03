-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=221) AS apply_221 \gset
\if :apply_221
DO $$
BEGIN
  IF coalesce((SELECT max(version) FROM public.schema_migrations), 0) <> 220 THEN
    RAISE EXCEPTION 'BANK_STATEMENT_221_REQUIRES_220';
  END IF;

  CREATE TABLE public.bank_statement_details_221 (
    tenant_id uuid NOT NULL,
    import_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    bank_account_id uuid NOT NULL,
    period_start date NOT NULL,
    period_end date NOT NULL CHECK (period_end >= period_start),
    opening_balance numeric NOT NULL,
    closing_balance numeric NOT NULL,
    mapping jsonb NOT NULL CHECK (jsonb_typeof(mapping)='object'),
    movements jsonb NOT NULL CHECK (
      jsonb_typeof(movements)='array' AND jsonb_array_length(movements) BETWEEN 1 AND 1000),
    PRIMARY KEY (tenant_id, import_id),
    FOREIGN KEY (tenant_id, import_id) REFERENCES public.bank_statement_imports(tenant_id,id),
    FOREIGN KEY (tenant_id, bank_account_id) REFERENCES public.accounting_bank_accounts(tenant_id,id),
    CHECK (abs(opening_balance)<1e16 AND scale(opening_balance)<=2),
    CHECK (abs(closing_balance)<1e16 AND scale(closing_balance)<=2)
  );
  CREATE INDEX bank_statement_period_221
    ON public.bank_statement_details_221(tenant_id,bank_account_id,period_start,period_end);
  ALTER TABLE public.bank_statement_details_221 ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.bank_statement_details_221 FORCE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON public.bank_statement_details_221
    USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
  CREATE POLICY bank_statement_branch_221 ON public.bank_statement_details_221 AS RESTRICTIVE USING (
    (SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
    OR (SELECT current_setting('app.branch_all',true)='true')
    OR branch_id=ANY(((SELECT string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[]))::uuid[])
  );

  CREATE FUNCTION public.bank_statement_detail_guard_221() RETURNS trigger
    LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $guard$
  DECLARE
    original record;
    other record;
    movement record;
    running_balance numeric;
    last_date date;
    ids text[] := '{}';
  BEGIN
    IF TG_OP <> 'INSERT' THEN
      RAISE EXCEPTION 'STATEMENT_EVIDENCE_IMMUTABLE' USING ERRCODE='23514';
    END IF;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'STATEMENT_ISOLATION' USING ERRCODE='23514';
    END IF;
    PERFORM 1 FROM public.accounting_bank_accounts
      WHERE tenant_id=NEW.tenant_id AND id=NEW.bank_account_id AND is_active FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'STATEMENT_BANK_SCOPE' USING ERRCODE='23514'; END IF;
    SELECT i.branch_id,i.bank_account_id,i.currency,i.file_sha256,i.csv_text INTO original
      FROM public.bank_statement_imports i WHERE i.tenant_id=NEW.tenant_id AND i.id=NEW.import_id;
    IF NOT FOUND OR original.branch_id<>NEW.branch_id OR original.bank_account_id<>NEW.bank_account_id
       OR original.file_sha256<>encode(sha256(convert_to(original.csv_text,'UTF8')),'hex')
       OR EXISTS (SELECT 1 FROM public.bank_statement_import_credits
         WHERE tenant_id=NEW.tenant_id AND import_id=NEW.import_id) THEN
      RAISE EXCEPTION 'STATEMENT_IMPORT_SCOPE' USING ERRCODE='23514';
    END IF;
    running_balance := NEW.opening_balance;
    last_date := NEW.period_start;
    FOR movement IN SELECT parsed.* FROM jsonb_array_elements(NEW.movements) WITH ORDINALITY AS j(item,n)
      CROSS JOIN LATERAL jsonb_to_record(j.item) AS parsed(
        "transactionId" text, date date, currency text, reference text, debit numeric, credit numeric, balance numeric)
      ORDER BY j.n
    LOOP
      IF movement."transactionId" IS NULL OR movement."transactionId" !~ '^[A-Za-z0-9._:-]{1,100}$'
         OR movement."transactionId"=ANY(ids) OR movement.date IS NULL
         OR movement.date<last_date OR movement.date>NEW.period_end
         OR movement.currency IS DISTINCT FROM original.currency
         OR movement.reference IS NULL OR length(movement.reference)>160
         OR btrim(movement.reference)='' OR movement.reference ~ '[[:cntrl:]]'
         OR movement.debit IS NULL OR movement.credit IS NULL
         OR movement.debit<0 OR movement.credit<0 OR movement.debit>=1e16 OR movement.credit>=1e16
         OR scale(movement.debit)>2 OR scale(movement.credit)>2
         OR (movement.debit>0)=(movement.credit>0) THEN
        RAISE EXCEPTION 'STATEMENT_ROW_INVALID' USING ERRCODE='23514';
      END IF;
      last_date := movement.date;
      ids := array_append(ids,movement."transactionId");
      running_balance := running_balance + movement.credit - movement.debit;
      IF movement.balance IS NOT NULL AND (movement.balance<>running_balance OR scale(movement.balance)>2) THEN
        RAISE EXCEPTION 'STATEMENT_RUNNING_BALANCE' USING ERRCODE='23514';
      END IF;
    END LOOP;
    IF running_balance<>NEW.closing_balance THEN
      RAISE EXCEPTION 'STATEMENT_CLOSING_BALANCE' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.bank_statement_credits
      WHERE tenant_id=NEW.tenant_id AND bank_account_id=NEW.bank_account_id AND transaction_id=ANY(ids)) THEN
      RAISE EXCEPTION 'STATEMENT_TRANSACTION_EXISTS' USING ERRCODE='23514';
    END IF;

    FOR other IN SELECT d.period_start,d.period_end,d.opening_balance,d.closing_balance,
        EXISTS(SELECT 1 FROM jsonb_array_elements(d.movements) AS j(item)
          WHERE j.item->>'transactionId'=ANY(ids)) AS duplicate
      FROM public.bank_statement_details_221 d
      WHERE d.tenant_id=NEW.tenant_id AND d.bank_account_id=NEW.bank_account_id
    LOOP
      IF other.duplicate THEN RAISE EXCEPTION 'STATEMENT_TRANSACTION_EXISTS' USING ERRCODE='23514'; END IF;
      IF other.period_start<=NEW.period_end AND other.period_end>=NEW.period_start THEN
        RAISE EXCEPTION 'STATEMENT_PERIOD_OVERLAP' USING ERRCODE='23514';
      END IF;
      IF (NEW.period_start-other.period_end=1 AND NEW.opening_balance<>other.closing_balance)
          OR (other.period_start-NEW.period_end=1 AND other.opening_balance<>NEW.closing_balance) THEN
        RAISE EXCEPTION 'STATEMENT_PERIOD_BALANCE' USING ERRCODE='23514';
      END IF;
    END LOOP;
    RETURN NEW;
  END $guard$;

  CREATE TRIGGER bank_statement_detail_guard_221 BEFORE INSERT OR UPDATE OR DELETE
    ON public.bank_statement_details_221 FOR EACH ROW EXECUTE FUNCTION public.bank_statement_detail_guard_221();
  CREATE TRIGGER bank_statement_detail_no_truncate_221 BEFORE TRUNCATE
    ON public.bank_statement_details_221 FOR EACH STATEMENT EXECUTE FUNCTION public.bank_statement_detail_guard_221();

  CREATE FUNCTION public.bank_statement_legacy_credit_guard_221() RETURNS trigger
    LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $guard$
  BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'STATEMENT_ISOLATION' USING ERRCODE='23514';
    END IF;
    PERFORM 1 FROM public.accounting_bank_accounts
      WHERE tenant_id=NEW.tenant_id AND id=NEW.bank_account_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.bank_statement_details_221 d
      WHERE d.tenant_id=NEW.tenant_id AND d.bank_account_id=NEW.bank_account_id
        AND d.movements @> jsonb_build_array(jsonb_build_object('transactionId',NEW.transaction_id))) THEN
      RAISE EXCEPTION 'STATEMENT_TRANSACTION_EXISTS' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END $guard$;
  CREATE TRIGGER bank_statement_legacy_credit_guard_221 BEFORE INSERT
    ON public.bank_statement_credits FOR EACH ROW EXECUTE FUNCTION public.bank_statement_legacy_credit_guard_221();

  CREATE TABLE public.bank_statement_matches_221 (
    tenant_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    import_id uuid NOT NULL,
    id uuid NOT NULL,
    proposal_id uuid,
    action text NOT NULL CHECK (action IN ('MANUAL','AUTO','APPROVE','REJECT','REVERSE')),
    actor_id uuid NOT NULL,
    bank_ids text[] NOT NULL DEFAULT '{}',
    ledger_ids uuid[] NOT NULL DEFAULT '{}',
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id,id),
    FOREIGN KEY (tenant_id, import_id) REFERENCES public.bank_statement_details_221(tenant_id,import_id),
    FOREIGN KEY (tenant_id, proposal_id) REFERENCES public.bank_statement_matches_221(tenant_id,id),
    FOREIGN KEY (tenant_id, actor_id) REFERENCES public.memberships(tenant_id,user_id),
    CHECK ((action IN ('MANUAL','AUTO') AND proposal_id IS NULL
      AND cardinality(bank_ids) BETWEEN 1 AND 50 AND cardinality(ledger_ids) BETWEEN 1 AND 50
      AND (cardinality(bank_ids)=1 OR cardinality(ledger_ids)=1))
      OR (action IN ('APPROVE','REJECT','REVERSE') AND proposal_id IS NOT NULL
        AND cardinality(bank_ids)=0 AND cardinality(ledger_ids)=0))
  );
  CREATE INDEX bank_statement_match_import_221 ON public.bank_statement_matches_221(tenant_id,import_id);
  CREATE UNIQUE INDEX bank_statement_match_decision_221
    ON public.bank_statement_matches_221(tenant_id,proposal_id) WHERE action IN ('APPROVE','REJECT');
  CREATE UNIQUE INDEX bank_statement_match_reversal_221
    ON public.bank_statement_matches_221(tenant_id,proposal_id) WHERE action='REVERSE';
  ALTER TABLE public.bank_statement_matches_221 ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.bank_statement_matches_221 FORCE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON public.bank_statement_matches_221
    USING (tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
  CREATE POLICY bank_statement_match_branch_221 ON public.bank_statement_matches_221 AS RESTRICTIVE USING (
    (SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
    OR (SELECT current_setting('app.branch_all',true)='true')
    OR branch_id=ANY(((SELECT string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[]))::uuid[])
  );

  CREATE FUNCTION public.bank_statement_match_guard_221() RETURNS trigger
    LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $match$
  DECLARE
    statement record;
    proposal record;
    bank_count int;
    ledger_count int;
    bank_amount numeric;
    ledger_amount numeric;
    bank_direction numeric;
    ledger_direction numeric;
    bank_direction_max numeric;
    ledger_direction_max numeric;
    auto_reference boolean;
  BEGIN
    IF TG_OP <> 'INSERT' THEN
      RAISE EXCEPTION 'STATEMENT_EVIDENCE_IMMUTABLE' USING ERRCODE='23514';
    END IF;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'STATEMENT_ISOLATION' USING ERRCODE='23514';
    END IF;
    SELECT d.*, b.gl_account_id, b.currency
      INTO statement FROM public.bank_statement_details_221 d
      JOIN public.accounting_bank_accounts b ON b.tenant_id=d.tenant_id AND b.id=d.bank_account_id
      WHERE d.tenant_id=NEW.tenant_id AND d.import_id=NEW.import_id AND d.branch_id=NEW.branch_id
      FOR UPDATE OF b;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'STATEMENT_IMPORT_SCOPE' USING ERRCODE='23514';
    END IF;
    NEW.created_at := clock_timestamp();
    IF NEW.proposal_id IS NOT NULL THEN
      SELECT p.actor_id INTO proposal FROM public.bank_statement_matches_221 p
        WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.proposal_id
          AND p.import_id=NEW.import_id AND p.action IN ('MANUAL','AUTO');
      IF NOT FOUND THEN
        RAISE EXCEPTION 'STATEMENT_MATCH_INVALID' USING ERRCODE='23514';
      END IF;
      IF proposal.actor_id=NEW.actor_id THEN
        RAISE EXCEPTION 'STATEMENT_MATCH_INDEPENDENT' USING ERRCODE='23514';
      END IF;
      IF NEW.action='REVERSE' AND NOT EXISTS (SELECT 1 FROM public.bank_statement_matches_221 e
        WHERE e.tenant_id=NEW.tenant_id AND e.proposal_id=NEW.proposal_id AND e.action='APPROVE') THEN
        RAISE EXCEPTION 'STATEMENT_MATCH_INVALID' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END IF;

    SELECT count(*)::int, sum(s.credit-s.debit), min(sign(s.credit-s.debit)), max(sign(s.credit-s.debit))
      INTO bank_count, bank_amount, bank_direction, bank_direction_max
      FROM jsonb_to_recordset(statement.movements) s("transactionId" text, credit numeric, debit numeric)
      WHERE s."transactionId"=ANY(NEW.bank_ids);
    SELECT count(*)::int,sum(l.debit-l.credit),min(sign(l.debit-l.credit)),max(sign(l.debit-l.credit))
      INTO ledger_count,ledger_amount,ledger_direction,ledger_direction_max
      FROM public.accounting_journal_lines l
      JOIN public.accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
      WHERE l.tenant_id=NEW.tenant_id AND l.id=ANY(NEW.ledger_ids) AND l.account_id=statement.gl_account_id
        AND l.branch_id=NEW.branch_id AND l.currency=statement.currency AND e.currency=statement.currency
        AND e.entry_kind='POSTING' AND e.operational_date BETWEEN statement.period_start AND statement.period_end;
    IF bank_count<>cardinality(NEW.bank_ids) OR ledger_count<>cardinality(NEW.ledger_ids)
        OR bank_amount IS DISTINCT FROM ledger_amount OR coalesce(bank_amount,0)=0
        OR bank_direction<>sign(bank_amount) OR ledger_direction<>sign(ledger_amount)
        OR bank_direction<>bank_direction_max OR ledger_direction<>ledger_direction_max
    THEN
      RAISE EXCEPTION 'STATEMENT_MATCH_AMOUNT' USING ERRCODE='23514';
    END IF;

    IF NEW.action='AUTO' THEN
      WITH bank_rows AS (
        SELECT * FROM jsonb_to_recordset(statement.movements)
          s("transactionId" text, reference text, date date, credit numeric, debit numeric)
      ), ledger_rows AS (
        SELECT l.id,e.entry_number::text AS reference,e.operational_date AS date,l.debit-l.credit AS amount
        FROM public.accounting_journal_lines l
        JOIN public.accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
        WHERE l.tenant_id=NEW.tenant_id AND l.account_id=statement.gl_account_id
          AND l.branch_id=NEW.branch_id AND l.currency=statement.currency AND e.currency=statement.currency
          AND e.entry_kind='POSTING' AND e.operational_date BETWEEN statement.period_start AND statement.period_end
      ), pairs AS (
        SELECT s."transactionId",l.id,
          count(*) OVER (PARTITION BY s."transactionId") AS bank_candidates,
          count(*) OVER (PARTITION BY l.id) AS ledger_candidates
        FROM bank_rows s JOIN ledger_rows l ON l.date=s.date AND l.reference=s.reference AND l.amount=s.credit-s.debit
      )
      SELECT EXISTS (SELECT 1 FROM pairs
        WHERE "transactionId"=NEW.bank_ids[1] AND id=NEW.ledger_ids[1]
          AND bank_candidates=1 AND ledger_candidates=1) INTO auto_reference;
      IF bank_count<>1 OR ledger_count<>1 OR NOT auto_reference THEN
        RAISE EXCEPTION 'STATEMENT_MATCH_INVALID' USING ERRCODE='23514';
      END IF;
    END IF;

    IF EXISTS (SELECT 1 FROM public.accounting_bank_reconciliation_lines m
      WHERE m.tenant_id=NEW.tenant_id AND m.journal_line_id=ANY(NEW.ledger_ids))
      OR EXISTS (
        SELECT 1 FROM public.bank_statement_matches_221 p
        JOIN public.bank_statement_details_221 d ON d.tenant_id=p.tenant_id AND d.import_id=p.import_id
        WHERE p.tenant_id=NEW.tenant_id AND d.bank_account_id=statement.bank_account_id
          AND p.action IN ('MANUAL','AUTO')
          AND (p.ledger_ids && NEW.ledger_ids OR (p.import_id=NEW.import_id AND p.bank_ids && NEW.bank_ids))
          AND NOT EXISTS (SELECT 1 FROM public.bank_statement_matches_221 e
            WHERE e.tenant_id=p.tenant_id AND e.proposal_id=p.id AND e.action IN ('REJECT','REVERSE'))
      ) THEN
      RAISE EXCEPTION 'STATEMENT_MATCH_RESERVED' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END $match$;
  CREATE TRIGGER bank_statement_match_guard_221 BEFORE INSERT OR UPDATE OR DELETE
    ON public.bank_statement_matches_221 FOR EACH ROW EXECUTE FUNCTION public.bank_statement_match_guard_221();
  CREATE TRIGGER bank_statement_match_no_truncate_221 BEFORE TRUNCATE
    ON public.bank_statement_matches_221 FOR EACH STATEMENT EXECUTE FUNCTION public.bank_statement_match_guard_221();

  CREATE FUNCTION public.bank_statement_legacy_match_guard_221() RETURNS trigger
    LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $match$
  DECLARE bank uuid;
  BEGIN
    SELECT r.bank_account_id INTO bank
      FROM public.accounting_bank_reconciliations r
      WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.reconciliation_id;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'STATEMENT_ISOLATION' USING ERRCODE='23514';
    END IF;
    PERFORM 1 FROM public.accounting_bank_accounts b
      WHERE b.tenant_id=NEW.tenant_id AND b.id=bank FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.bank_statement_matches_221 p
      WHERE p.tenant_id=NEW.tenant_id AND p.action IN ('MANUAL','AUTO') AND NEW.journal_line_id=ANY(p.ledger_ids)
        AND NOT EXISTS (SELECT 1 FROM public.bank_statement_matches_221 e
          WHERE e.tenant_id=p.tenant_id AND e.proposal_id=p.id AND e.action IN ('REJECT','REVERSE'))) THEN
      RAISE EXCEPTION 'STATEMENT_MATCH_RESERVED' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END $match$;
  -- Alphabetical trigger order locks the bank before 141 locks the reconciliation.
  CREATE TRIGGER accounting_bank_a_statement_guard_221 BEFORE INSERT
    ON public.accounting_bank_reconciliation_lines FOR EACH ROW
    EXECUTE FUNCTION public.bank_statement_legacy_match_guard_221();

END $$;
INSERT INTO public.schema_migrations(version,name) VALUES (221,'Integral bank statement evidence');
\endif
COMMIT;
