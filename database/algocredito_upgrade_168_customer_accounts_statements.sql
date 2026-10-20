-- Cuentas de Clientes fase 2D (168): estados de cuenta emitidos.
-- Solo documentos: no escribe ni altera movimientos, saldos, Caja, Contabilidad,
-- préstamos ni pagos. Las cifras se derivan del subledger (162) y la base las
-- vuelve a comprobar al emitir; el documento emitido es inmutable.
\set ON_ERROR_STOP on
BEGIN;

-- 1. Numeración propia de los estados de cuenta (EDC por defecto). Mismo nombre
--    de restricción, todos los módulos anteriores y uno nuevo.
ALTER TABLE commercial_numbering_formats DROP CONSTRAINT IF EXISTS commercial_numbering_formats_module_check;
ALTER TABLE commercial_numbering_formats ADD CONSTRAINT commercial_numbering_formats_module_check
 CHECK(module IN ('LOANS','CONTRACTS','RECEIPTS','EMPLOYEES','PAYROLL','CASH_INCOME','CASH_EGRESS',
   'ACCOUNT_SAVINGS','ACCOUNT_BALANCE','ACCOUNT_CURRENT','ACCOUNT_TERM','ACCOUNT_INTERNAL','ACCOUNT_VOUCHER','ACCOUNT_STMT'));
ALTER TABLE commercial_numbering_issues DROP CONSTRAINT IF EXISTS commercial_numbering_issues_module_check;
ALTER TABLE commercial_numbering_issues ADD CONSTRAINT commercial_numbering_issues_module_check
 CHECK(module IN ('LOANS','CONTRACTS','RECEIPTS','EMPLOYEES','PAYROLL','CASH_INCOME','CASH_EGRESS',
   'ACCOUNT_SAVINGS','ACCOUNT_BALANCE','ACCOUNT_CURRENT','ACCOUNT_TERM','ACCOUNT_INTERNAL','ACCOUNT_VOUCHER','ACCOUNT_STMT'));

-- 2. Estado de cuenta emitido: período, cifras, snapshot y huellas. El PDF se
--    reconstruye de forma determinista desde el snapshot con su versión de
--    plantilla; document_sha256 demuestra que la reimpresión es idéntica.
CREATE TABLE IF NOT EXISTS customer_account_statements (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  statement_number varchar(32) NOT NULL CHECK (length(btrim(statement_number)) > 0),
  period_from date NOT NULL,
  period_to date NOT NULL,
  currency char(3) NOT NULL,
  opening_balance numeric(20,2) NOT NULL,
  total_credits numeric(20,2) NOT NULL CHECK (total_credits >= 0),
  total_debits numeric(20,2) NOT NULL CHECK (total_debits >= 0),
  closing_balance numeric(20,2) NOT NULL,
  movement_count integer NOT NULL CHECK (movement_count >= 0),
  last_sequence bigint,
  template_version varchar(32) NOT NULL CHECK (template_version ~ '^[A-Z][A-Z0-9_]{2,31}$'),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256 char(64) NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  document_sha256 char(64) NOT NULL CHECK (document_sha256 ~ '^[0-9a-f]{64}$'),
  document_pages integer NOT NULL CHECK (document_pages > 0),
  document_bytes integer NOT NULL CHECK (document_bytes > 0),
  issued_via varchar(16) NOT NULL CHECK (issued_via IN ('STAFF','SELF_SERVICE')),
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL,
  issued_by uuid NOT NULL REFERENCES users(id),
  issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (period_from <= period_to),
  CHECK (opening_balance + total_credits - total_debits = closing_balance),
  CHECK ((movement_count = 0) = (last_sequence IS NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, statement_number),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS customer_account_statements_account_168
  ON customer_account_statements (tenant_id, account_id, issued_at DESC, id);
COMMENT ON TABLE customer_account_statements IS
  'Estados de cuenta emitidos (168). Inmutables; cifras comprobadas contra el subledger al emitir. La reimpresión reconstruye el PDF desde el snapshot y lo compara con document_sha256.';

-- 3. Guardas. Corren como el llamador: tenant y RLS aplican.
CREATE OR REPLACE FUNCTION customer_account_statement_immutable_168() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'ACCOUNT_STATEMENT_IMMUTABLE';
END $$;

CREATE OR REPLACE FUNCTION customer_account_statement_guard_168() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account record;
  today date;
  period record;
BEGIN
  SELECT a.currency, a.activated_at, o.timezone INTO account
    FROM public.customer_accounts a JOIN public.organizations o ON o.id = a.tenant_id
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id;
  IF account.currency IS NULL OR account.activated_at IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_STATEMENT_NOT_AVAILABLE';
  END IF;
  IF NEW.currency IS DISTINCT FROM account.currency THEN
    RAISE EXCEPTION 'ACCOUNT_STATEMENT_CURRENCY_MISMATCH';
  END IF;
  today := (CURRENT_TIMESTAMP AT TIME ZONE account.timezone)::date;
  IF NEW.period_to > today THEN
    RAISE EXCEPTION 'ACCOUNT_STATEMENT_PERIOD_FUTURE';
  END IF;
  IF NEW.issued_at IS DISTINCT FROM CURRENT_TIMESTAMP THEN
    RAISE EXCEPTION 'ACCOUNT_STATEMENT_ISSUED_AT_INVALID';
  END IF;
  -- Las cifras son las del subledger en esta transacción, nunca las del llamador.
  SELECT count(*)::integer AS movements, max(m.sequence) AS last_sequence,
         COALESCE(sum(m.amount) FILTER (WHERE m.direction = 'CREDIT'), 0)::numeric(20,2) AS credits,
         COALESCE(sum(m.amount) FILTER (WHERE m.direction = 'DEBIT'), 0)::numeric(20,2) AS debits
    INTO period
    FROM public.customer_account_movements m
   WHERE m.tenant_id = NEW.tenant_id AND m.account_id = NEW.account_id
     AND m.operational_date BETWEEN NEW.period_from AND NEW.period_to;
  IF NEW.opening_balance IS DISTINCT FROM public.customer_account_ledger_balance_162(NEW.tenant_id, NEW.account_id, NEW.period_from - 1)
     OR NEW.closing_balance IS DISTINCT FROM public.customer_account_ledger_balance_162(NEW.tenant_id, NEW.account_id, NEW.period_to)
     OR NEW.total_credits IS DISTINCT FROM period.credits OR NEW.total_debits IS DISTINCT FROM period.debits
     OR NEW.movement_count IS DISTINCT FROM period.movements OR NEW.last_sequence IS DISTINCT FROM period.last_sequence THEN
    RAISE EXCEPTION 'ACCOUNT_STATEMENT_TOTALS_MISMATCH';
  END IF;
  -- El snapshot declara exactamente las mismas cifras, período, cuenta y número.
  IF NEW.snapshot->>'statementNumber' IS DISTINCT FROM NEW.statement_number
     OR NEW.snapshot->>'statementId' IS DISTINCT FROM NEW.id::text
     OR NEW.snapshot->>'templateVersion' IS DISTINCT FROM NEW.template_version
     OR NEW.snapshot->>'issuedAt' IS DISTINCT FROM to_char(NEW.issued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
     OR NEW.snapshot->'account'->>'id' IS DISTINCT FROM NEW.account_id::text
     OR NEW.snapshot->'account'->>'currency' IS DISTINCT FROM NEW.currency
     OR NEW.snapshot->'period'->>'from' IS DISTINCT FROM NEW.period_from::text
     OR NEW.snapshot->'period'->>'to' IS DISTINCT FROM NEW.period_to::text
     OR NEW.snapshot->'summary'->>'openingBalance' IS DISTINCT FROM NEW.opening_balance::text
     OR NEW.snapshot->'summary'->>'totalCredits' IS DISTINCT FROM NEW.total_credits::text
     OR NEW.snapshot->'summary'->>'totalDebits' IS DISTINCT FROM NEW.total_debits::text
     OR NEW.snapshot->'summary'->>'closingBalance' IS DISTINCT FROM NEW.closing_balance::text
     OR jsonb_typeof(NEW.snapshot->'movements') IS DISTINCT FROM 'array'
     OR jsonb_array_length(NEW.snapshot->'movements') IS DISTINCT FROM NEW.movement_count THEN
    RAISE EXCEPTION 'ACCOUNT_STATEMENT_SNAPSHOT_MISMATCH';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS customer_account_statement_guard_168 ON customer_account_statements;
CREATE TRIGGER customer_account_statement_guard_168 BEFORE INSERT ON customer_account_statements
  FOR EACH ROW EXECUTE FUNCTION customer_account_statement_guard_168();
DROP TRIGGER IF EXISTS customer_account_statements_immutable_168 ON customer_account_statements;
CREATE TRIGGER customer_account_statements_immutable_168 BEFORE UPDATE OR DELETE ON customer_account_statements
  FOR EACH ROW EXECUTE FUNCTION customer_account_statement_immutable_168();
DROP TRIGGER IF EXISTS customer_account_statements_no_truncate_168 ON customer_account_statements;
CREATE TRIGGER customer_account_statements_no_truncate_168 BEFORE TRUNCATE ON customer_account_statements
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_statement_immutable_168();

-- 4. Aislamiento por empresa.
ALTER TABLE customer_account_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_account_statements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON customer_account_statements;
CREATE POLICY tenant_isolation ON customer_account_statements
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));

INSERT INTO schema_migrations(version,name) VALUES(168,'customer_accounts_statements') ON CONFLICT(version) DO NOTHING;
COMMIT;
