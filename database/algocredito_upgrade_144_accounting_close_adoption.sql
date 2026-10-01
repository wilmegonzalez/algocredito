-- AlgoCrédito 144: cierre anual, adopción de la contabilidad, soporte y
-- retención, conciliación y salud contable.
--
--   1. Cierre anual. El resultado del ejercicio se traslada con un asiento de
--      cierre (FISCAL_YEAR_CLOSE) a la cuenta de resultado del ejercicio y, el
--      primer día del siguiente, a resultados acumulados
--      (FISCAL_YEAR_RESULT_TRANSFER). Con el ejercicio cerrado ningún hecho ni
--      asiento entra en sus fechas, aunque su período mensual no exista aún.
--      Reabrir un período de un ejercicio cerrado exige revertir antes el
--      cierre; solo el período final se reabre para hacerlo.
--   2. Adopción. Una empresa con historia operativa inicia su contabilidad por
--      una de dos vías explícitas: saldos iniciales a una fecha de corte
--      (OPENING_BALANCE_DATE, un hecho de apertura con la posición de cada
--      préstamo, caja, bancos y demás saldos, preparado y aprobado por
--      personas distintas) o reconstrucción desde los hechos contables
--      canónicos ya registrados (HISTORICAL_REPLAY), permitida solo si la
--      integridad histórica se demostró. Nunca se fabrican movimientos.
--   3. Soporte documental de asientos, inmutable.
--   4. Retención: política por empresa (mínimo 10 años) y clases de registros;
--      los soportes contables no se borran por operaciones de usuario.
--   5. Corridas de conciliación (resumen persistido para la salud) y detector
--      de violaciones de período cerrado.
--
-- Solo agrega objetos y reemplaza guardas vigentes; la historia 001-143 es inmutable.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Cierre anual.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_year_end_settings (
  tenant_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE RESTRICT,
  result_account_id uuid NOT NULL,
  retained_earnings_account_id uuid NOT NULL,
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, result_account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, retained_earnings_account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_year_end_distinct_144 CHECK (result_account_id <> retained_earnings_account_id)
);

CREATE OR REPLACE FUNCTION accounting_year_end_settings_guard_144() RETURNS trigger AS $$
BEGIN
  IF (SELECT count(*) FROM accounting_chart_of_accounts
       WHERE tenant_id = NEW.tenant_id AND id IN (NEW.result_account_id, NEW.retained_earnings_account_id)
         AND account_type = 'EQUITY' AND allows_posting AND is_active) <> 2 THEN
    RAISE EXCEPTION 'ACCOUNTING_YEAR_END_ACCOUNT_INVALID' USING ERRCODE = 'P0001',
      DETAIL = 'El resultado del ejercicio y los resultados acumulados son cuentas de patrimonio activas y posteables.';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER accounting_year_end_settings_guard_144 BEFORE INSERT OR UPDATE ON accounting_year_end_settings
  FOR EACH ROW EXECUTE FUNCTION accounting_year_end_settings_guard_144();

CREATE TABLE IF NOT EXISTS accounting_fiscal_year_closes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  fiscal_year smallint NOT NULL,
  currency char(3) NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  transfer_date date NOT NULL,
  income_total numeric(18,2) NOT NULL,
  expense_total numeric(18,2) NOT NULL,
  result_amount numeric(18,2) NOT NULL,
  result_account_id uuid NOT NULL,
  retained_earnings_account_id uuid NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'CLOSED',
  reason varchar(1000) NOT NULL,
  closed_by uuid NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  reversed_by uuid,
  reversed_at timestamptz,
  reversal_reason varchar(1000),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, result_account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, retained_earnings_account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, closed_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, reversed_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_year_close_values_144 CHECK (
    fiscal_year BETWEEN 2000 AND 2100 AND currency ~ '^[A-Z]{3}$' AND period_start <= period_end
    AND transfer_date = period_end + 1
    AND result_amount = income_total - expense_total AND length(btrim(reason)) >= 10
    AND status IN ('CLOSED', 'REVERSED')),
  CONSTRAINT accounting_year_close_reversal_144 CHECK (
    (status = 'CLOSED' AND reversed_by IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL)
    OR (status = 'REVERSED' AND reversed_by IS NOT NULL AND reversed_at IS NOT NULL
        AND length(btrim(reversal_reason)) >= 10))
);
CREATE UNIQUE INDEX IF NOT EXISTS accounting_year_close_one_144
  ON accounting_fiscal_year_closes(tenant_id, fiscal_year, currency) WHERE status = 'CLOSED';
CREATE INDEX IF NOT EXISTS accounting_year_close_range_144
  ON accounting_fiscal_year_closes(tenant_id, currency, period_start, period_end) WHERE status = 'CLOSED';

CREATE OR REPLACE FUNCTION accounting_year_close_guard_144() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_YEAR_CLOSE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'CLOSED' THEN
      RAISE EXCEPTION 'ACCOUNTING_YEAR_CLOSE_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'CLOSED' OR NEW.status <> 'REVERSED'
     OR (to_jsonb(NEW) - ARRAY['status', 'reversed_by', 'reversed_at', 'reversal_reason'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'reversed_by', 'reversed_at', 'reversal_reason']) THEN
    RAISE EXCEPTION 'ACCOUNTING_YEAR_CLOSE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER accounting_year_close_guard_144 BEFORE INSERT OR UPDATE OR DELETE ON accounting_fiscal_year_closes
  FOR EACH ROW EXECUTE FUNCTION accounting_year_close_guard_144();

/* Si una fecha cae en un ejercicio cerrado de la empresa (en esa moneda). */
CREATE OR REPLACE FUNCTION accounting_year_closed_144(p_tenant_id uuid, p_date date, p_currency text)
RETURNS boolean AS $$
  SELECT EXISTS (SELECT 1 FROM public.accounting_fiscal_year_closes c
                  WHERE c.tenant_id = p_tenant_id AND c.status = 'CLOSED'
                    AND c.currency = p_currency AND p_date BETWEEN c.period_start AND c.period_end);
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 2. Adopción de la contabilidad en una empresa con historia.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_adoptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  strategy varchar(20) NOT NULL,
  currency char(3) NOT NULL,
  cutover_date date NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'DRAFT',
  integrity jsonb NOT NULL,
  integrity_checked_at timestamptz NOT NULL,
  opening_offset_account_id uuid,
  totals jsonb NOT NULL DEFAULT '{}'::jsonb,
  progress jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes varchar(1000),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT now(),
  approved_by uuid,
  approved_at timestamptz,
  completed_at timestamptz,
  canceled_by uuid,
  canceled_at timestamptz,
  cancel_reason varchar(1000),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, opening_offset_account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, prepared_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, approved_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, canceled_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_adoption_values_144 CHECK (
    strategy IN ('OPENING_BALANCE_DATE', 'HISTORICAL_REPLAY')
    AND status IN ('DRAFT', 'APPROVED', 'COMPLETED', 'CANCELED')
    AND currency ~ '^[A-Z]{3}$'
    AND jsonb_typeof(integrity) = 'object' AND jsonb_typeof(totals) = 'object' AND jsonb_typeof(progress) = 'object'
    AND ((strategy = 'OPENING_BALANCE_DATE') = (opening_offset_account_id IS NOT NULL))),
  -- Maker-checker: quien prepara no aprueba.
  CONSTRAINT accounting_adoption_approval_144 CHECK (
    (status = 'DRAFT' AND approved_by IS NULL AND approved_at IS NULL AND completed_at IS NULL)
    OR (status IN ('APPROVED', 'COMPLETED') AND approved_by IS NOT NULL AND approved_at IS NOT NULL
        AND approved_by <> prepared_by AND (status = 'APPROVED') = (completed_at IS NULL))
    OR (status = 'CANCELED' AND canceled_by IS NOT NULL AND canceled_at IS NOT NULL
        AND length(btrim(cancel_reason)) >= 10 AND completed_at IS NULL))
);
-- Una adopción viva por empresa y moneda; una completada es definitiva.
CREATE UNIQUE INDEX IF NOT EXISTS accounting_adoption_one_live_144
  ON accounting_adoptions(tenant_id, currency) WHERE status <> 'CANCELED';

CREATE TABLE IF NOT EXISTS accounting_adoption_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  adoption_id uuid NOT NULL,
  line_number integer NOT NULL,
  kind varchar(20) NOT NULL,
  account_id uuid NOT NULL,
  direction varchar(6) NOT NULL,
  amount numeric(18,2) NOT NULL,
  branch_id uuid NOT NULL,
  loan_id uuid,
  component varchar(30),
  evidence varchar(500) NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, adoption_id, line_number),
  FOREIGN KEY (tenant_id, adoption_id) REFERENCES accounting_adoptions(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_adoption_line_values_144 CHECK (
    kind IN ('LOAN_POSITION', 'CASH_CUSTODY', 'BANK_STATEMENT', 'MANUAL', 'EQUITY_OFFSET')
    AND direction IN ('DEBIT', 'CREDIT') AND amount > 0 AND line_number > 0 AND length(btrim(evidence)) >= 3
    AND ((kind = 'LOAN_POSITION') = (loan_id IS NOT NULL AND component IS NOT NULL))
    AND (component IS NULL OR component IN ('ADOPTION_PRINCIPAL', 'ADOPTION_INTEREST', 'ADOPTION_LATE_FEE', 'ADOPTION_FEE')))
);

CREATE OR REPLACE FUNCTION accounting_adoption_guard_144() RETURNS trigger AS $$
DECLARE cuenta record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_ADOPTION_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'ACCOUNTING_ADOPTION_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.opening_offset_account_id IS NOT NULL THEN
      SELECT account_type, allows_posting, is_active, controlled_by INTO cuenta FROM accounting_chart_of_accounts
       WHERE tenant_id = NEW.tenant_id AND id = NEW.opening_offset_account_id;
      IF cuenta.account_type IS DISTINCT FROM 'EQUITY' OR NOT cuenta.allows_posting OR NOT cuenta.is_active
         OR cuenta.controlled_by IS NOT NULL THEN
        RAISE EXCEPTION 'ACCOUNTING_ADOPTION_OFFSET_INVALID' USING ERRCODE = 'P0001',
          DETAIL = 'La contrapartida de la apertura es una cuenta de patrimonio posteable.';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- Lo preparado no cambia: solo avanza su estado y el progreso de la reconstrucción.
  IF (to_jsonb(NEW) - ARRAY['status', 'approved_by', 'approved_at', 'completed_at', 'canceled_by', 'canceled_at',
                            'cancel_reason', 'progress'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'approved_by', 'approved_at', 'completed_at', 'canceled_by',
                                               'canceled_at', 'cancel_reason', 'progress'])
     OR OLD.status IN ('COMPLETED', 'CANCELED')
     OR NOT ((OLD.status = 'DRAFT' AND NEW.status IN ('APPROVED', 'CANCELED'))
          OR (OLD.status = 'APPROVED' AND NEW.status IN ('APPROVED', 'COMPLETED'))) THEN
    RAISE EXCEPTION 'ACCOUNTING_ADOPTION_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER accounting_adoption_guard_144 BEFORE INSERT OR UPDATE OR DELETE ON accounting_adoptions
  FOR EACH ROW EXECUTE FUNCTION accounting_adoption_guard_144();

CREATE OR REPLACE FUNCTION accounting_adoption_line_guard_144() RETURNS trigger AS $$
DECLARE estado text; estrategia text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'ACCOUNTING_ADOPTION_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  SELECT status, strategy INTO estado, estrategia FROM accounting_adoptions
   WHERE tenant_id = NEW.tenant_id AND id = NEW.adoption_id;
  IF estado IS DISTINCT FROM 'DRAFT' OR estrategia <> 'OPENING_BALANCE_DATE' THEN
    RAISE EXCEPTION 'ACCOUNTING_ADOPTION_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  -- Una línea manual solo toca cuentas de balance que ningún subledger controla.
  IF NEW.kind = 'MANUAL' AND NOT EXISTS (
       SELECT 1 FROM accounting_chart_of_accounts
        WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id AND allows_posting AND is_active
          AND account_type IN ('ASSET', 'LIABILITY', 'EQUITY') AND controlled_by IS NULL
          AND NOT EXISTS (SELECT 1 FROM accounting_bank_accounts b
                           WHERE b.tenant_id = NEW.tenant_id AND b.gl_account_id = NEW.account_id)) THEN
    RAISE EXCEPTION 'ACCOUNTING_ADOPTION_LINE_INVALID' USING ERRCODE = 'P0001',
      DETAIL = 'Un saldo manual va a una cuenta de balance no controlada por cartera, caja o bancos.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER accounting_adoption_line_guard_144 BEFORE INSERT OR UPDATE OR DELETE ON accounting_adoption_lines
  FOR EACH ROW EXECUTE FUNCTION accounting_adoption_line_guard_144();

-- ---------------------------------------------------------------------------
-- 3. Guardas sobre hechos y asientos: cierre anual y origen de cierre/adopción.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_event_close_adoption_guard_144() RETURNS trigger AS $$
DECLARE adopcion record;
BEGIN
  IF (NEW.source_type = 'accounting_year_close')
     <> (NEW.operation_type IN ('FISCAL_YEAR_CLOSE', 'FISCAL_YEAR_RESULT_TRANSFER')) THEN
    RAISE EXCEPTION 'ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED' USING ERRCODE = 'P0001',
      DETAIL = 'El cierre anual solo nace de su registro de cierre.';
  END IF;
  IF (NEW.source_type = 'accounting_adoption') <> (NEW.operation_type = 'ADOPTION_OPENING') THEN
    RAISE EXCEPTION 'ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED' USING ERRCODE = 'P0001',
      DETAIL = 'La apertura por adopción solo nace de su adopción.';
  END IF;
  IF NEW.source_type = 'accounting_adoption' AND NEW.reversal_of_event_id IS NULL THEN
    SELECT status, approved_by, prepared_by, strategy, cutover_date, currency INTO adopcion
      FROM accounting_adoptions WHERE tenant_id = NEW.tenant_id AND id = NEW.source_id;
    IF adopcion.status IS DISTINCT FROM 'APPROVED' OR adopcion.approved_by = adopcion.prepared_by
       OR adopcion.strategy <> 'OPENING_BALANCE_DATE' OR adopcion.cutover_date <> NEW.business_date
       OR adopcion.currency <> NEW.currency THEN
      RAISE EXCEPTION 'ACCOUNTING_ADOPTION_NOT_APPROVED' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.operation_type NOT IN ('FISCAL_YEAR_CLOSE')
     AND accounting_year_closed_144(NEW.tenant_id, NEW.business_date, NEW.currency) THEN
    RAISE EXCEPTION 'ACCOUNTING_FISCAL_YEAR_CLOSED' USING ERRCODE = 'P0001',
      DETAIL = 'El ejercicio de ' || NEW.business_date || ' está cerrado: no admite hechos nuevos.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER accounting_event_close_adoption_guard_144 BEFORE INSERT ON accounting_events
  FOR EACH ROW EXECUTE FUNCTION accounting_event_close_adoption_guard_144();

CREATE OR REPLACE FUNCTION accounting_entry_fiscal_year_guard_144() RETURNS trigger AS $$
BEGIN
  IF NEW.operation_type NOT IN ('FISCAL_YEAR_CLOSE')
     AND accounting_year_closed_144(NEW.tenant_id, NEW.operational_date, NEW.currency) THEN
    RAISE EXCEPTION 'ACCOUNTING_FISCAL_YEAR_CLOSED' USING ERRCODE = 'P0001',
      DETAIL = 'El ejercicio de ' || NEW.operational_date || ' está cerrado: no admite asientos.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER accounting_entry_fiscal_year_guard_144 BEFORE INSERT ON accounting_journal_entries
  FOR EACH ROW EXECUTE FUNCTION accounting_entry_fiscal_year_guard_144();

-- Reabrir un período de un ejercicio cerrado exige revertir antes el cierre;
-- el período que contiene el último día se puede reabrir para eso.
CREATE OR REPLACE FUNCTION accounting_period_year_guard_144() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'CLOSED' AND NEW.status <> 'CLOSED' AND EXISTS (
       SELECT 1 FROM accounting_fiscal_year_closes c
        WHERE c.tenant_id = NEW.tenant_id AND c.status = 'CLOSED'
          AND NEW.period_start BETWEEN c.period_start AND c.period_end
          AND NOT (c.period_end BETWEEN NEW.period_start AND NEW.period_end)) THEN
    RAISE EXCEPTION 'ACCOUNTING_FISCAL_YEAR_CLOSED' USING ERRCODE = 'P0001',
      DETAIL = 'El ejercicio está cerrado: revierte primero su cierre desde el período final.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER accounting_period_year_guard_144 BEFORE UPDATE ON accounting_periods
  FOR EACH ROW EXECUTE FUNCTION accounting_period_year_guard_144();

-- El cierre blando admite, además de ajustes manuales y de apertura, el
-- asiento de cierre anual y la apertura por adopción.
CREATE OR REPLACE FUNCTION accounting_period_accepts_139(p_status text, p_operation_type text)
RETURNS boolean AS $$
  SELECT p_status IN ('OPEN', 'REOPENED')
      OR (p_status = 'SOFT_CLOSED' AND p_operation_type IN
          ('MANUAL_JOURNAL', 'OPENING_BALANCE', 'FISCAL_YEAR_CLOSE', 'ADOPTION_OPENING'));
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

/*
 * Violaciones de período cerrado: asientos creados en un período ya cerrado
 * después de su cierre. Las guardas lo hacen imposible; la salud lo comprueba.
 */
CREATE INDEX IF NOT EXISTS accounting_entries_by_period_144 ON accounting_journal_entries(tenant_id, period_id);

CREATE OR REPLACE FUNCTION accounting_closed_period_violations_144(p_tenant_id uuid)
RETURNS integer AS $$
  SELECT count(*)::integer
    FROM public.accounting_journal_entries e
    JOIN public.accounting_periods p ON p.tenant_id = e.tenant_id AND p.id = e.period_id
   WHERE e.tenant_id = p_tenant_id AND p.status = 'CLOSED' AND p.closed_at IS NOT NULL
     AND e.created_at > p.closed_at;
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 4. Soporte documental de asientos.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_entry_supports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entry_id uuid NOT NULL,
  kind varchar(20) NOT NULL,
  reference varchar(200) NOT NULL,
  description varchar(500) NOT NULL,
  content_sha256 char(64),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, entry_id, kind, reference),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES accounting_journal_entries(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_entry_support_values_144 CHECK (
    kind IN ('RECEIPT', 'INVOICE', 'FISCAL_DOCUMENT', 'BANK_STATEMENT', 'CONTRACT', 'MINUTES', 'OTHER')
    AND length(btrim(reference)) >= 1 AND length(btrim(description)) >= 3
    AND (content_sha256 IS NULL OR content_sha256 ~ '^[0-9a-f]{64}$'))
);

CREATE OR REPLACE FUNCTION accounting_append_only_144() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ACCOUNTING_RECORD_APPEND_ONLY' USING ERRCODE = 'P0001',
    DETAIL = 'Este registro contable solo se añade: no se edita ni se borra.';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER accounting_entry_support_append_only_144 BEFORE UPDATE OR DELETE ON accounting_entry_supports
  FOR EACH ROW EXECUTE FUNCTION accounting_append_only_144();

-- ---------------------------------------------------------------------------
-- 5. Retención de registros y soportes contables.
-- ---------------------------------------------------------------------------
-- Clases de registros sujetos a retención (catálogo global): tabla, columna de
-- fecha que inicia el plazo y años mínimos. La empresa puede ampliar el plazo,
-- nunca bajarlo de 10 años.
CREATE TABLE IF NOT EXISTS accounting_retention_classes (
  code varchar(40) PRIMARY KEY,
  table_name varchar(63) NOT NULL UNIQUE,
  date_column varchar(63) NOT NULL,
  minimum_years smallint NOT NULL,
  description varchar(300) NOT NULL,
  CONSTRAINT accounting_retention_class_values_144 CHECK (minimum_years >= 10)
);
INSERT INTO accounting_retention_classes (code, table_name, date_column, minimum_years, description) VALUES
  ('JOURNAL_ENTRIES', 'accounting_journal_entries', 'operational_date', 10, 'Asientos del diario general'),
  ('JOURNAL_LINES', 'accounting_journal_lines', 'created_at', 10, 'Líneas de asientos'),
  ('ACCOUNTING_EVENTS', 'accounting_events', 'business_date', 10, 'Hechos contables y su reparto'),
  ('MANUAL_ENTRIES', 'accounting_manual_entries', 'accounting_date', 10, 'Asientos manuales y de apertura'),
  ('ENTRY_SUPPORTS', 'accounting_entry_supports', 'created_at', 10, 'Soportes documentales de asientos'),
  ('PERIOD_TRANSITIONS', 'accounting_period_transitions', 'created_at', 10, 'Cierres y reaperturas de períodos'),
  ('YEAR_CLOSES', 'accounting_fiscal_year_closes', 'closed_at', 10, 'Cierres anuales'),
  ('ADOPTIONS', 'accounting_adoptions', 'prepared_at', 10, 'Adopción de la contabilidad y saldos iniciales'),
  ('FISCAL_DOCUMENTS', 'fiscal_documents', 'issue_date', 10, 'Comprobantes fiscales NCF/e-CF'),
  ('FISCAL_EXPORTS', 'fiscal_report_exports', 'generated_at', 10, 'Formatos 606-609 e IR-2 exportados y presentados'),
  ('PAYMENTS', 'payments', 'operational_date', 10, 'Cobros y su reparto'),
  ('PAYMENT_ALLOCATIONS', 'payment_allocations', 'created_at', 10, 'Reparto de cobros'),
  ('PAYMENT_RECEIPTS', 'payment_receipts', 'generated_at', 10, 'Recibos de cobro'),
  ('LOAN_DISBURSEMENTS', 'loan_disbursements', 'operational_date', 10, 'Desembolsos'),
  ('LOAN_CONTRACTS', 'loan_contracts', 'generated_at', 10, 'Contratos de préstamo'),
  ('LOAN_WORKOUTS', 'loan_workouts', 'requested_at', 10, 'Reestructuraciones y refinanciamientos'),
  ('OPERATIONAL_EXPENSES', 'accounting_operational_expenses', 'business_date', 10, 'Gastos operativos'),
  ('EXPORT_BATCHES', 'accounting_export_batches', 'requested_at', 10, 'Exportaciones del diario'),
  ('UNMAPPED_OPERATIONS', 'accounting_unmapped_operations', 'created_at', 10, 'Cola de operaciones sin cuenta')
ON CONFLICT (code) DO NOTHING;
CREATE OR REPLACE TRIGGER accounting_retention_class_immutable_144 BEFORE UPDATE OR DELETE ON accounting_retention_classes
  FOR EACH ROW EXECUTE FUNCTION accounting_append_only_144();

CREATE TABLE IF NOT EXISTS accounting_retention_policies (
  tenant_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE RESTRICT,
  retention_years smallint NOT NULL DEFAULT 10,
  legal_basis varchar(500) NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_retention_policy_values_144 CHECK (retention_years BETWEEN 10 AND 50
    AND length(btrim(legal_basis)) >= 3)
);

CREATE OR REPLACE FUNCTION accounting_retention_policy_guard_144() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_RETENTION_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  -- El plazo solo se amplía: acortarlo dejaría registros vivos fuera de política.
  IF TG_OP = 'UPDATE' AND NEW.retention_years < OLD.retention_years THEN
    RAISE EXCEPTION 'ACCOUNTING_RETENTION_REQUIRED' USING ERRCODE = 'P0001',
      DETAIL = 'El plazo de conservación no se reduce.';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER accounting_retention_policy_guard_144 BEFORE INSERT OR UPDATE OR DELETE ON accounting_retention_policies
  FOR EACH ROW EXECUTE FUNCTION accounting_retention_policy_guard_144();

/*
 * Borrado de un registro sujeto a retención. Una operación normal nunca borra
 * un soporte contable con hechos financieros: solo se admite quitar un
 * préstamo o gasto que nunca produjo un hecho contable (un borrador), y la
 * depuración de lo vencido exige el procedimiento de retención
 * (`app.retention_purge`), no una petición de usuario.
 */
CREATE OR REPLACE FUNCTION accounting_retention_delete_guard_144() RETURNS trigger AS $$
DECLARE anos smallint; fecha date; clase record;
BEGIN
  IF current_setting('app.retention_purge', true) = 'on' THEN
    SELECT * INTO clase FROM accounting_retention_classes WHERE table_name = TG_TABLE_NAME;
    SELECT greatest(coalesce(p.retention_years, 10), coalesce(clase.minimum_years, 10)) INTO anos
      FROM (SELECT 1) x LEFT JOIN accounting_retention_policies p ON p.tenant_id = OLD.tenant_id;
    EXECUTE format('SELECT ($1).%I::date', clase.date_column) INTO fecha USING OLD;
    IF fecha IS NOT NULL AND fecha < (CURRENT_DATE - make_interval(years => anos)) THEN
      RETURN OLD;
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'loans' THEN
    -- Un préstamo sin desembolso ni cobros no es soporte contable todavía.
    IF NOT EXISTS (SELECT 1 FROM loan_disbursements d WHERE d.tenant_id = OLD.tenant_id AND d.loan_id = OLD.id)
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.tenant_id = OLD.tenant_id AND p.loan_id = OLD.id)
       AND NOT EXISTS (SELECT 1 FROM accounting_event_components c WHERE c.tenant_id = OLD.tenant_id AND c.loan_id = OLD.id) THEN
      RETURN OLD;
    END IF;
  END IF;
  IF TG_TABLE_NAME IN ('loan_workouts', 'accounting_operational_expenses') THEN
    -- Una reestructuración o un gasto que ningún hecho contable cita no dejó huella en el mayor.
    IF NOT EXISTS (SELECT 1 FROM accounting_events e WHERE e.tenant_id = OLD.tenant_id AND e.source_id = OLD.id
                     AND e.source_type = CASE TG_TABLE_NAME WHEN 'loan_workouts' THEN 'loan_workout' ELSE 'operational_expense' END) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'ACCOUNTING_RETENTION_REQUIRED' USING ERRCODE = 'P0001',
    DETAIL = 'El registro está sujeto a conservación contable (mínimo 10 años): no se borra.';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DO $$ DECLARE tabla text; BEGIN
  FOREACH tabla IN ARRAY ARRAY['payments', 'payment_allocations', 'payment_receipts', 'loan_disbursements',
    'loan_contracts', 'loan_workouts', 'accounting_operational_expenses', 'accounting_export_batches',
    'accounting_unmapped_operations', 'loans'] LOOP
    IF to_regclass('public.' || tabla) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS accounting_retention_delete_guard_144 ON %I', tabla);
      EXECUTE format('CREATE TRIGGER accounting_retention_delete_guard_144 BEFORE DELETE ON %I '
                     'FOR EACH ROW EXECUTE FUNCTION accounting_retention_delete_guard_144()', tabla);
    END IF;
  END LOOP;
END $$;

-- La auditoría de decisiones contables y fiscales también se conserva: la
-- limpieza de bitácora operativa no la toca.
CREATE OR REPLACE FUNCTION accounting_audit_retention_guard_144() RETURNS trigger AS $$
BEGIN
  IF (OLD.action LIKE 'ACCOUNTING\_%' OR OLD.action LIKE 'FISCAL\_%' OR OLD.action LIKE 'LOAN\_CHARGE\_OFF\_%'
      OR OLD.entity_type LIKE 'accounting-%' OR OLD.entity_type LIKE 'fiscal-%')
     AND OLD.created_at >= CURRENT_TIMESTAMP - interval '10 years'
     AND current_setting('app.retention_purge', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'ACCOUNTING_RETENTION_REQUIRED' USING ERRCODE = 'P0001',
      DETAIL = 'La auditoría contable se conserva al menos 10 años.';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_audit_retention_guard_144 ON audit_logs;
CREATE TRIGGER accounting_audit_retention_guard_144 BEFORE DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION accounting_audit_retention_guard_144();

-- ---------------------------------------------------------------------------
-- 6. Corridas de conciliación: el último resultado alimenta la salud barata.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_reconciliation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  as_of date NOT NULL,
  status varchar(10) NOT NULL,
  summary jsonb NOT NULL,
  run_by uuid,
  run_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, run_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_reconciliation_run_values_144 CHECK (
    status IN ('OK', 'WARNING', 'ERROR') AND jsonb_typeof(summary) = 'object')
);
CREATE INDEX IF NOT EXISTS accounting_reconciliation_run_latest_144 ON accounting_reconciliation_runs(tenant_id, run_at DESC);
CREATE OR REPLACE TRIGGER accounting_reconciliation_run_append_only_144 BEFORE UPDATE OR DELETE ON accounting_reconciliation_runs
  FOR EACH ROW EXECUTE FUNCTION accounting_append_only_144();

-- ---------------------------------------------------------------------------
-- 7. Vocabulario 144: componentes, operaciones y orígenes del diario.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_event_components DROP CONSTRAINT IF EXISTS accounting_component_valid_140;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_140;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_140;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_140;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_140;

CREATE OR REPLACE FUNCTION accounting_component_role_140(p_component text)
RETURNS TABLE (role_code varchar, direction varchar, reversible boolean) AS $$
  SELECT r.role_code::varchar, r.direction::varchar, r.reversible
    FROM (VALUES
      ('PRINCIPAL', 'LOAN_PRINCIPAL_RECEIVABLE', 'CREDIT', false),
      ('INTEREST', 'INTEREST_INCOME', 'CREDIT', false),
      ('LATE_FEE', 'LATE_FEE_INCOME', 'CREDIT', false),
      ('CHARGES', 'OTHER_CHARGE_INCOME', 'CREDIT', false),
      ('OTHER', 'OTHER_CHARGE_INCOME', 'CREDIT', false),
      ('PRINCIPAL_INCREASE', 'LOAN_PRINCIPAL_RECEIVABLE', 'DEBIT', false),
      ('CAPITALIZATION', 'WORKOUT_CAPITALIZATION', 'CREDIT', false),
      ('PRINCIPAL_DECREASE', 'LOAN_PRINCIPAL_RECEIVABLE', 'CREDIT', false),
      ('WRITEDOWN', 'WORKOUT_PRINCIPAL_WRITEDOWN', 'DEBIT', false),
      ('GROSS_EARNINGS', 'PAYROLL_EXPENSE', 'DEBIT', false),
      ('NET_PAYABLE', 'PAYROLL_NET_PAYABLE', 'CREDIT', false),
      ('DEDUCTIONS_WITHHELD', 'PAYROLL_DEDUCTIONS_PAYABLE', 'CREDIT', false),
      ('ADVANCE_RECOVERY', 'PAYROLL_NET_PAYABLE', 'CREDIT', false),
      ('VAULT_CASH_IN', 'VAULT_CASH_CONTROL', 'DEBIT', false),
      ('VAULT_CASH_OUT', 'VAULT_CASH_CONTROL', 'CREDIT', false),
      ('CASHIER_CASH_IN', 'CASHIER_CASH_CONTROL', 'DEBIT', false),
      ('CASHIER_CASH_OUT', 'CASHIER_CASH_CONTROL', 'CREDIT', false),
      ('OFFICER_CASH_IN', 'OFFICER_CASH_CONTROL', 'DEBIT', false),
      ('OFFICER_CASH_OUT', 'OFFICER_CASH_CONTROL', 'CREDIT', false),
      ('TRANSIT_CASH_IN', 'CASH_IN_TRANSIT_CONTROL', 'DEBIT', false),
      ('TRANSIT_CASH_OUT', 'CASH_IN_TRANSIT_CONTROL', 'CREDIT', false),
      ('LEGACY_CASH_IN', 'LEGACY_CASH_OPENING', 'DEBIT', false),
      -- 140: el cobro liquida lo reconocido; lo no reconocido va a ingreso
      -- con los componentes de siempre (INTEREST, LATE_FEE, CHARGES).
      ('INTEREST_SETTLED', 'INTEREST_RECEIVABLE', 'CREDIT', false),
      ('LATE_FEE_SETTLED', 'LATE_FEE_RECEIVABLE', 'CREDIT', false),
      ('FEE_SETTLED', 'LOAN_FEE_RECEIVABLE', 'CREDIT', false),
      ('RECOVERY', 'CHARGED_OFF_RECOVERY_INCOME', 'CREDIT', false),
      -- 140: ajustes del motor (reconocen con su lado; deshacen con el otro).
      ('INTEREST_ACCRUED', 'INTEREST_RECEIVABLE', 'DEBIT', true),
      ('INTEREST_ACCRUED_INCOME', 'INTEREST_INCOME', 'CREDIT', true),
      ('LATE_FEE_ACCRUED', 'LATE_FEE_RECEIVABLE', 'DEBIT', true),
      ('LATE_FEE_ACCRUED_INCOME', 'LATE_FEE_INCOME', 'CREDIT', true),
      ('FEE_RECOGNIZED', 'LOAN_FEE_RECEIVABLE', 'DEBIT', true),
      ('FEE_RECOGNIZED_INCOME', 'LOAN_FEE_INCOME', 'CREDIT', true),
      ('FEE_RECOGNIZED_DEFERRED', 'LOAN_FEE_DEFERRED_INCOME', 'CREDIT', true),
      ('FEE_RECOGNIZED_PASS_THROUGH', 'LOAN_FEE_PASS_THROUGH_PAYABLE', 'CREDIT', true),
      ('FEE_RECOGNIZED_TAX', 'LOAN_FEE_TAX_PAYABLE', 'CREDIT', true),
      ('FEE_RECOGNIZED_COST_RECOVERY', 'LOAN_FEE_COST_RECOVERY', 'CREDIT', true),
      ('FEE_AMORTIZED_DEFERRED', 'LOAN_FEE_DEFERRED_INCOME', 'DEBIT', true),
      ('FEE_AMORTIZED_INCOME', 'INTEREST_INCOME', 'CREDIT', true),
      ('CAPITALIZATION_REALIZED', 'WORKOUT_CAPITALIZATION', 'DEBIT', true),
      ('CAPITALIZATION_REALIZED_INCOME', 'INTEREST_INCOME', 'CREDIT', true),
      ('PROVISION_EXPENSE', 'CREDIT_LOSS_EXPENSE', 'DEBIT', true),
      ('PROVISION_ALLOWANCE', 'CREDIT_LOSS_ALLOWANCE', 'CREDIT', true),
      -- 140: castigo.
      ('CHARGE_OFF_ALLOWANCE', 'CREDIT_LOSS_ALLOWANCE', 'DEBIT', false),
      ('CHARGE_OFF_LOSS', 'CHARGE_OFF_LOSS_EXPENSE', 'DEBIT', false),
      ('CHARGE_OFF_DEFERRED_FEE', 'LOAN_FEE_DEFERRED_INCOME', 'DEBIT', false),
      ('CHARGE_OFF_CAPITALIZATION', 'WORKOUT_CAPITALIZATION', 'DEBIT', false),
      ('CHARGE_OFF_PRINCIPAL', 'LOAN_PRINCIPAL_RECEIVABLE', 'CREDIT', false),
      ('CHARGE_OFF_INTEREST', 'INTEREST_RECEIVABLE', 'CREDIT', false),
      ('CHARGE_OFF_LATE_FEE', 'LATE_FEE_RECEIVABLE', 'CREDIT', false),
      ('CHARGE_OFF_FEE', 'LOAN_FEE_RECEIVABLE', 'CREDIT', false),
      -- 140: reestructuración que capitaliza lo ya reconocido.
      ('WORKOUT_INTEREST_CAPITALIZED', 'INTEREST_RECEIVABLE', 'CREDIT', false),
      ('WORKOUT_FEE_CAPITALIZED', 'LOAN_FEE_RECEIVABLE', 'CREDIT', false),
      -- Lo capitalizado por realizar del sustituido pasa al resultante (o
      -- absorbe la condonación): nunca se vuelve ingreso por reestructurar.
      ('CAPITALIZATION_TRANSFERRED', 'WORKOUT_CAPITALIZATION', 'DEBIT', false),
      -- 144: posición de apertura de un préstamo al adoptar la contabilidad en
      -- una fecha de corte. Solo los lleva el hecho de adopción.
      ('ADOPTION_PRINCIPAL', 'LOAN_PRINCIPAL_RECEIVABLE', 'DEBIT', false),
      ('ADOPTION_INTEREST', 'INTEREST_RECEIVABLE', 'DEBIT', false),
      ('ADOPTION_LATE_FEE', 'LATE_FEE_RECEIVABLE', 'DEBIT', false),
      ('ADOPTION_FEE', 'LOAN_FEE_RECEIVABLE', 'DEBIT', false)
    ) AS r (component, role_code, direction, reversible)
   WHERE r.component = p_component;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

ALTER TABLE accounting_event_components ADD CONSTRAINT accounting_component_valid_140 CHECK (component IN (
  'PRINCIPAL', 'INTEREST', 'LATE_FEE', 'CHARGES', 'OTHER',
  'PRINCIPAL_INCREASE', 'CAPITALIZATION', 'PRINCIPAL_DECREASE', 'WRITEDOWN',
  'GROSS_EARNINGS', 'NET_PAYABLE', 'DEDUCTIONS_WITHHELD', 'ADVANCE_RECOVERY',
  'VAULT_CASH_IN', 'VAULT_CASH_OUT', 'CASHIER_CASH_IN', 'CASHIER_CASH_OUT',
  'OFFICER_CASH_IN', 'OFFICER_CASH_OUT', 'TRANSIT_CASH_IN', 'TRANSIT_CASH_OUT', 'LEGACY_CASH_IN',
  'INTEREST_SETTLED', 'LATE_FEE_SETTLED', 'FEE_SETTLED', 'RECOVERY',
  'INTEREST_ACCRUED', 'INTEREST_ACCRUED_INCOME', 'LATE_FEE_ACCRUED', 'LATE_FEE_ACCRUED_INCOME',
  'FEE_RECOGNIZED', 'FEE_RECOGNIZED_INCOME', 'FEE_RECOGNIZED_DEFERRED', 'FEE_RECOGNIZED_PASS_THROUGH',
  'FEE_RECOGNIZED_TAX', 'FEE_RECOGNIZED_COST_RECOVERY', 'FEE_AMORTIZED_DEFERRED', 'FEE_AMORTIZED_INCOME',
  'CAPITALIZATION_REALIZED', 'CAPITALIZATION_REALIZED_INCOME', 'PROVISION_EXPENSE', 'PROVISION_ALLOWANCE',
  'CHARGE_OFF_ALLOWANCE', 'CHARGE_OFF_LOSS', 'CHARGE_OFF_DEFERRED_FEE', 'CHARGE_OFF_CAPITALIZATION',
  'CHARGE_OFF_PRINCIPAL', 'CHARGE_OFF_INTEREST', 'CHARGE_OFF_LATE_FEE', 'CHARGE_OFF_FEE',
  'WORKOUT_INTEREST_CAPITALIZED', 'WORKOUT_FEE_CAPITALIZED', 'CAPITALIZATION_TRANSFERRED',
  'ADOPTION_PRINCIPAL', 'ADOPTION_INTEREST', 'ADOPTION_LATE_FEE', 'ADOPTION_FEE'
));

ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_operation_valid_140 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_SHORTAGE', 'CASHIER_OVERAGE',
  'OFFICER_SHORTAGE', 'OFFICER_OVERAGE', 'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD',
  'LOAN_DISBURSEMENT_CASH', 'LOAN_WORKOUT', 'PAYROLL_ACCRUAL',
  'LOAN_BRANCH_TRANSFER', 'LOAN_PAYMENT_RECLASSIFICATION',
  'CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT', 'LEGACY_CASH_REGULARIZATION',
  'MANUAL_JOURNAL', 'OPENING_BALANCE',
  'LOAN_INTEREST_ACCRUAL', 'LOAN_LATE_FEE_ACCRUAL', 'LOAN_FEE_RECOGNITION',
  'LOAN_FEE_AMORTIZATION', 'LOAN_CAPITALIZATION_REALIZATION', 'LOAN_CREDIT_LOSS_PROVISION',
  'LOAN_CHARGE_OFF', 'OPERATIONAL_EXPENSE', 'OPERATIONAL_EXPENSE_PAYMENT', 'PAYROLL_PAYMENT',
  'FISCAL_YEAR_CLOSE', 'FISCAL_YEAR_RESULT_TRANSFER', 'ADOPTION_OPENING'
));

ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_operation_valid_140 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_CLOSURE', 'VAULT_CLOSURE',
  'CASHIER_SHORTAGE', 'CASHIER_OVERAGE', 'OFFICER_SHORTAGE', 'OFFICER_OVERAGE',
  'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD', 'LOAN_DISBURSEMENT_CASH',
  'LOAN_WORKOUT', 'PAYROLL_ACCRUAL', 'LOAN_BRANCH_TRANSFER', 'LOAN_PAYMENT_RECLASSIFICATION',
  'CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT', 'LEGACY_CASH_REGULARIZATION',
  'MANUAL_JOURNAL', 'OPENING_BALANCE',
  'LOAN_INTEREST_ACCRUAL', 'LOAN_LATE_FEE_ACCRUAL', 'LOAN_FEE_RECOGNITION',
  'LOAN_FEE_AMORTIZATION', 'LOAN_CAPITALIZATION_REALIZATION', 'LOAN_CREDIT_LOSS_PROVISION',
  'LOAN_CHARGE_OFF', 'OPERATIONAL_EXPENSE', 'OPERATIONAL_EXPENSE_PAYMENT', 'PAYROLL_PAYMENT',
  'FISCAL_YEAR_CLOSE', 'FISCAL_YEAR_RESULT_TRANSFER', 'ADOPTION_OPENING'
));

ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization',
  'accounting_manual_entry', 'loan_accounting_adjustment', 'loan_charge_off',
  'operational_expense', 'operational_expense_payment', 'payroll_payment',
  'accounting_year_close', 'accounting_adoption'
));

ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'cash_session_closure', 'cash_vault_day', 'cash_officer_custody',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization',
  'accounting_manual_entry', 'loan_accounting_adjustment', 'loan_charge_off',
  'operational_expense', 'operational_expense_payment', 'payroll_payment',
  'accounting_year_close', 'accounting_adoption'
));

CREATE OR REPLACE FUNCTION accounting_source_exists_124(p_tenant_id uuid, p_source_type text, p_source_id uuid)
RETURNS boolean AS $$
BEGIN
  IF p_source_id IS NULL THEN RETURN false; END IF;
  RETURN CASE p_source_type
    WHEN 'payment' THEN EXISTS (SELECT 1 FROM public.payments WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_disbursement' THEN EXISTS (SELECT 1 FROM public.loan_disbursements WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_workout' THEN EXISTS (SELECT 1 FROM public.loan_workouts WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_branch_transfer' THEN EXISTS (SELECT 1 FROM public.loan_branch_transfers WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_movement' THEN EXISTS (SELECT 1 FROM public.cash_movements WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_vault_movement' THEN EXISTS (SELECT 1 FROM public.cash_vault_movements WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_fund_delivery' THEN EXISTS (SELECT 1 FROM public.cash_fund_deliveries WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_transfer' THEN EXISTS (SELECT 1 FROM public.cash_transfers WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_reconciliation_difference' THEN EXISTS (SELECT 1 FROM public.cash_reconciliation_differences WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'payroll_period' THEN EXISTS (SELECT 1 FROM public.payroll_periods WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_session_closure' THEN EXISTS (SELECT 1 FROM public.cash_session_closures WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_vault_day' THEN EXISTS (SELECT 1 FROM public.cash_vault_days WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_officer_custody' THEN EXISTS (SELECT 1 FROM public.cash_officer_custodies WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_legacy_regularization' THEN EXISTS (SELECT 1 FROM public.cash_legacy_regularizations WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'accounting_manual_entry' THEN EXISTS (SELECT 1 FROM public.accounting_manual_entries WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_accounting_adjustment' THEN EXISTS (SELECT 1 FROM public.loan_accounting_adjustments WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_charge_off' THEN EXISTS (SELECT 1 FROM public.loan_charge_offs WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'operational_expense' THEN EXISTS (SELECT 1 FROM public.accounting_operational_expenses WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'operational_expense_payment' THEN EXISTS (SELECT 1 FROM public.accounting_operational_expense_payments WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'payroll_payment' THEN EXISTS (SELECT 1 FROM public.accounting_payroll_payments WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'accounting_year_close' THEN EXISTS (SELECT 1 FROM public.accounting_fiscal_year_closes WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'accounting_adoption' THEN EXISTS (SELECT 1 FROM public.accounting_adoptions WHERE tenant_id = p_tenant_id AND id = p_source_id)
    ELSE false
  END;
END;
$$ LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp;

CREATE OR REPLACE FUNCTION accounting_line_guard_124() RETURNS trigger AS $$
DECLARE
  cuenta record;
  origen varchar(60);
  operacion varchar(30);
BEGIN
  SELECT is_active, allows_posting, controlled_by, code INTO cuenta
    FROM public.accounting_chart_of_accounts
   WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id;
  IF cuenta.code IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_INVALID' USING ERRCODE = 'P0001';
  END IF;
  IF NOT cuenta.is_active THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_INACTIVE'
      USING ERRCODE = 'P0001', DETAIL = 'La cuenta ' || cuenta.code || ' está inactiva.';
  END IF;
  IF NOT cuenta.allows_posting THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_NOT_POSTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'La cuenta ' || cuenta.code || ' no admite líneas.';
  END IF;
  IF cuenta.controlled_by IS NOT NULL THEN
    SELECT source_type, operation_type INTO origen, operacion
      FROM public.accounting_journal_entries
     WHERE tenant_id = NEW.tenant_id AND id = NEW.entry_id;
    IF (cuenta.controlled_by = 'CASH' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'cash_fund_delivery', 'cash_transfer',
          'cash_reconciliation_difference', 'payment', 'loan_disbursement',
          'cash_legacy_regularization', 'operational_expense_payment', 'accounting_adoption'))
       OR (cuenta.controlled_by = 'LOANS' AND origen NOT IN (
          'payment', 'loan_disbursement', 'loan_workout', 'loan_branch_transfer', 'loan_charge_off', 'accounting_adoption'))
       OR (cuenta.controlled_by = 'BANK' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'payment', 'loan_disbursement',
          'operational_expense', 'operational_expense_payment', 'payroll_payment', 'accounting_adoption')
          AND NOT (origen = 'accounting_manual_entry' AND operacion = 'OPENING_BALANCE')) THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || cuenta.code || ' la administra el subledger '
                       || cuenta.controlled_by || ': solo sus hechos la mueven.';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM accounting_bank_accounts b
             WHERE b.tenant_id=NEW.tenant_id AND b.gl_account_id=NEW.account_id) THEN
    IF origen IS NULL THEN
      SELECT source_type,operation_type INTO origen,operacion FROM accounting_journal_entries
       WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id;
    END IF;
    IF origen NOT IN ('cash_vault_movement','cash_movement','payment','loan_disbursement',
                     'operational_expense','operational_expense_payment','payroll_payment','accounting_adoption')
       AND NOT (origen='accounting_manual_entry' AND operacion='OPENING_BALANCE') THEN
      RAISE EXCEPTION 'ACCOUNTING_BANK_ACCOUNT_CONTROLLED' USING ERRCODE='P0001';
    END IF;
    IF origen='cash_movement' AND EXISTS (
      SELECT 1 FROM cash_movements m JOIN accounting_bank_accounts b
        ON b.tenant_id=m.tenant_id AND b.id=m.bank_account_id
      WHERE m.tenant_id=NEW.tenant_id AND m.id=(SELECT source_id FROM accounting_journal_entries
        WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id)
        AND b.gl_account_id<>NEW.account_id) THEN
      RAISE EXCEPTION 'ACCOUNTING_BANK_SOURCE_MISMATCH' USING ERRCODE='P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;


/*
 * Salud contable de la plataforma: solo conteos, empresa por empresa con su
 * propio contexto de RLS (sin BYPASSRLS ni consultas entre empresas).
 */
CREATE OR REPLACE FUNCTION accounting_platform_health_144()
RETURNS TABLE (tenants integer, with_unmapped integer, with_violations integer,
               with_reconciliation_error integer, last_posting_at timestamptz) AS $$
DECLARE empresa uuid; ultimo timestamptz; previo text;
BEGIN
  previo := current_setting('app.tenant_id', true);
  tenants := 0; with_unmapped := 0; with_violations := 0; with_reconciliation_error := 0; last_posting_at := NULL;
  FOR empresa IN SELECT id FROM organizations ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', empresa::text, true);
    IF NOT EXISTS (SELECT 1 FROM accounting_settings WHERE tenant_id = empresa AND initialized_at IS NOT NULL) THEN
      CONTINUE;
    END IF;
    tenants := tenants + 1;
    IF EXISTS (SELECT 1 FROM accounting_unmapped_operations WHERE tenant_id = empresa AND status = 'PENDING') THEN
      with_unmapped := with_unmapped + 1;
    END IF;
    IF accounting_closed_period_violations_144(empresa) > 0 THEN
      with_violations := with_violations + 1;
    END IF;
    IF (SELECT status FROM accounting_reconciliation_runs WHERE tenant_id = empresa ORDER BY run_at DESC LIMIT 1) = 'ERROR' THEN
      with_reconciliation_error := with_reconciliation_error + 1;
    END IF;
    SELECT created_at INTO ultimo FROM accounting_journal_entries WHERE tenant_id = empresa ORDER BY entry_number DESC LIMIT 1;
    IF ultimo IS NOT NULL AND (last_posting_at IS NULL OR ultimo > last_posting_at) THEN
      last_posting_at := ultimo;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', coalesce(previo, ''), true);
  RETURN NEXT;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- Tipo y módulo del asiento: el cierre anual es su propio tipo; la apertura por
-- adopción es un saldo de apertura. Ambos pertenecen a Contabilidad.
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_type_valid_139;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_type_valid_139 CHECK (
  entry_type IN ('OPERATIONAL', 'MANUAL', 'OPENING_BALANCE', 'REVERSAL', 'CHECKPOINT', 'CLOSING')
);
CREATE OR REPLACE FUNCTION accounting_entry_type_139(
  p_entry_kind text, p_operation_type text, p_reversal_of uuid
) RETURNS varchar AS $$
  SELECT CASE
    WHEN p_entry_kind = 'CHECKPOINT' THEN 'CHECKPOINT'
    WHEN p_reversal_of IS NOT NULL THEN 'REVERSAL'
    WHEN p_operation_type = 'MANUAL_JOURNAL' THEN 'MANUAL'
    WHEN p_operation_type IN ('OPENING_BALANCE', 'ADOPTION_OPENING') THEN 'OPENING_BALANCE'
    WHEN p_operation_type IN ('FISCAL_YEAR_CLOSE', 'FISCAL_YEAR_RESULT_TRANSFER') THEN 'CLOSING'
    ELSE 'OPERATIONAL'
  END::varchar;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE FUNCTION accounting_source_module_139(p_source_type text) RETURNS varchar AS $$
  SELECT CASE
    WHEN p_source_type = 'payment' THEN 'PAYMENTS'
    WHEN p_source_type LIKE 'loan\_%' THEN 'LOANS'
    WHEN p_source_type LIKE 'cash\_%' THEN 'CASH'
    WHEN p_source_type = 'payroll_period' THEN 'PAYROLL'
    WHEN p_source_type IN ('accounting_manual_entry', 'accounting_year_close', 'accounting_adoption') THEN 'ACCOUNTING'
    ELSE 'OTHER'
  END::varchar;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 8. Aislamiento por empresa.
-- ---------------------------------------------------------------------------
DO $$ DECLARE relation_name text; BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'accounting_year_end_settings', 'accounting_fiscal_year_closes', 'accounting_adoptions', 'accounting_adoption_lines',
    'accounting_entry_supports', 'accounting_retention_policies', 'accounting_reconciliation_runs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', relation_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))', relation_name);
  END LOOP;
END $$;


-- El cierre y su traslado nacen del mismo registro de cierre: son dos tramos
-- vivos distintos del mismo origen, como el despacho de un traspaso.
CREATE OR REPLACE FUNCTION accounting_event_leg_128(p_operation_type text) RETURNS text AS $$
  SELECT CASE p_operation_type
    WHEN 'LOAN_PAYMENT_RECLASSIFICATION' THEN 'RECLASSIFICATION'
    WHEN 'CASH_TRANSFER_DISPATCH' THEN 'DISPATCH'
    WHEN 'FISCAL_YEAR_RESULT_TRANSFER' THEN 'RESULT_TRANSFER'
    ELSE 'MAIN'
  END;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 10. Hechos sustituidos por la apertura.
-- ---------------------------------------------------------------------------
/*
 * Una adopción por saldos de apertura completada asienta la posición al corte
 * y anula, con auditoría, los hechos contables que hasta esa fecha no tenían
 * asiento. Esos hechos de negocio están cubiertos por la apertura: la
 * cobertura y el cierre de período los aceptan como tales, y nada los reversa
 * (su efecto ya está dentro del saldo de apertura).
 */
CREATE OR REPLACE FUNCTION accounting_adoption_covers_144(p_tenant_id uuid, p_currency text, p_date date)
RETURNS boolean AS $$
  SELECT EXISTS (SELECT 1 FROM accounting_adoptions
                  WHERE tenant_id = p_tenant_id AND currency = p_currency AND strategy = 'OPENING_BALANCE_DATE'
                    AND status = 'COMPLETED' AND cutover_date >= p_date);
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

-- Bloqueadores de cierre de período (141) con la única diferencia de aceptar
-- los hechos sustituidos por la apertura.
CREATE OR REPLACE FUNCTION accounting_period_blockers_124(p_tenant_id uuid, p_period_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  periodo accounting_periods%ROWTYPE;
  desde date;
  hasta date;
  bloqueadores jsonb := '[]'::jsonb;
  n integer;
  muestra text[];
  caja_activa boolean;
  alcance_previo text;
BEGIN
  SELECT * INTO periodo FROM accounting_periods WHERE tenant_id = p_tenant_id AND id = p_period_id;
  IF periodo.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  desde := periodo.period_start;
  hasta := periodo.period_end;
  alcance_previo := current_setting('app.branch_scope_enabled', true);
  PERFORM set_config('app.branch_scope_enabled', 'false', true);

  -- Hechos sin cuenta.
  SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra
    FROM accounting_events
   WHERE tenant_id = p_tenant_id AND status = 'UNMAPPED' AND business_date BETWEEN desde AND hasta;
  bloqueadores := bloqueadores || accounting_blocker_124('UNMAPPED_EVENTS', n, muestra);
  -- Hechos que no terminaron de asentarse.
  SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra
    FROM accounting_events
   WHERE tenant_id = p_tenant_id AND status IN ('PENDING', 'READY') AND business_date BETWEEN desde AND hasta;
  bloqueadores := bloqueadores || accounting_blocker_124('UNRESOLVED_EVENTS', n, muestra);
  -- Hechos contables sin hecho de negocio (H5).
  SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra
    FROM accounting_events evento
   WHERE evento.tenant_id = p_tenant_id AND evento.business_date BETWEEN desde AND hasta
     AND NOT accounting_source_exists_124(evento.tenant_id, evento.source_type, evento.source_id);
  bloqueadores := bloqueadores || accounting_blocker_124('ORPHAN_ACCOUNTING_EVENTS', n, muestra);
  -- Hechos de negocio sin hecho contable, o con un estado que no corresponde.
  WITH hechos AS (
    SELECT 'payment'::text AS source_type, pago.id AS source_id,
           CASE WHEN pago.status = 'CONFIRMED' THEN ARRAY['POSTED', 'UNMAPPED']::text[] ELSE ARRAY['REVERSED', 'CANCELED']::text[] END AS expected,
           (pago.status = 'CONFIRMED') AS event_required
      FROM payments pago
     WHERE pago.tenant_id = p_tenant_id AND pago.status IN ('CONFIRMED', 'VOIDED') AND pago.operational_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'loan_disbursement', desembolso.id,
           CASE WHEN desembolso.status = 'CONFIRMED' THEN ARRAY['POSTED', 'UNMAPPED'] ELSE ARRAY['REVERSED', 'CANCELED'] END,
           (desembolso.status = 'CONFIRMED')
      FROM loan_disbursements desembolso
     WHERE desembolso.tenant_id = p_tenant_id AND desembolso.origin = 'REAL_DISBURSEMENT' AND desembolso.operational_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'loan_workout', workout.id, ARRAY['POSTED', 'UNMAPPED', 'NO_GL_EFFECT'], true
      FROM loan_workouts workout
      JOIN loans resultante ON resultante.tenant_id = workout.tenant_id AND resultante.id = workout.resulting_loan_id
     WHERE workout.tenant_id = p_tenant_id AND workout.status = 'APPLIED'
       AND coalesce(resultante.disbursement_date, workout.applied_at::date) BETWEEN desde AND hasta
    UNION ALL
    SELECT 'loan_branch_transfer', traslado.id, ARRAY['POSTED', 'UNMAPPED', 'NO_GL_EFFECT'], true
      FROM loan_branch_transfers traslado
     WHERE traslado.tenant_id = p_tenant_id AND traslado.effective_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'payroll_period', periodo_nomina.id,
           CASE WHEN periodo_nomina.status IN ('APPROVED', 'CLOSED') THEN ARRAY['POSTED', 'UNMAPPED', 'NO_GL_EFFECT'] ELSE ARRAY['REVERSED', 'CANCELED', 'NO_GL_EFFECT'] END,
           (periodo_nomina.status IN ('APPROVED', 'CLOSED'))
      FROM payroll_periods periodo_nomina
     WHERE periodo_nomina.tenant_id = p_tenant_id
       AND (periodo_nomina.status IN ('APPROVED', 'CLOSED') OR (periodo_nomina.status = 'CANCELED' AND periodo_nomina.approved_at IS NOT NULL))
       AND periodo_nomina.pay_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'cash_movement', movimiento.id,
           CASE WHEN movimiento.status = 'POSTED' THEN ARRAY['POSTED', 'UNMAPPED'] ELSE ARRAY['REVERSED', 'CANCELED'] END,
           (movimiento.status = 'POSTED')
      FROM cash_movements movimiento
      JOIN cash_sessions sesion ON sesion.tenant_id = movimiento.tenant_id AND sesion.id = movimiento.cash_session_id
     WHERE movimiento.tenant_id = p_tenant_id AND movimiento.source_type IS NULL AND sesion.operational_date BETWEEN desde AND hasta
       AND NOT EXISTS (SELECT 1 FROM accounting_operational_expense_payments ep
                        WHERE ep.tenant_id=movimiento.tenant_id AND ep.cash_movement_id=movimiento.id)
    UNION ALL
    SELECT 'cash_vault_movement', movimiento.id, ARRAY['POSTED', 'UNMAPPED'], true
      FROM cash_vault_movements movimiento
     WHERE movimiento.tenant_id = p_tenant_id AND movimiento.status = 'POSTED'
       AND (movimiento.source_type IS NULL OR movimiento.source_type IN ('VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_ALLOCATION', 'OFFICER_RETURN'))
       AND movimiento.operational_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'cash_fund_delivery', entrega.id, ARRAY['POSTED', 'UNMAPPED'], true
      FROM cash_fund_deliveries entrega
     WHERE entrega.tenant_id = p_tenant_id AND entrega.status = 'CONFIRMED' AND entrega.operational_date BETWEEN desde AND hasta
    UNION ALL
    -- 131: un traspaso ya no se evalúa como un hecho suelto. Sus tramos
    -- obligatorios se exigen uno a uno más abajo, porque encontrarle «algún»
    -- hecho aceptable daba por cubierto un traspaso recibido al que le faltaba
    -- la recepción.
    SELECT 'cash_reconciliation_difference', diferencia.id, ARRAY['POSTED', 'UNMAPPED'], true
      FROM cash_reconciliation_differences diferencia
     WHERE diferencia.tenant_id = p_tenant_id AND diferencia.status = 'CLOSED'
       AND (diferencia.compensation_movement_id IS NOT NULL OR diferencia.compensation_vault_movement_id IS NOT NULL OR diferencia.custody_kind = 'OFFICER')
       AND diferencia.operational_date BETWEEN desde AND hasta
    UNION ALL
    -- 130 (M-1). El reconocimiento de un saldo histórico es un hecho de
    -- negocio como cualquier otro: si existe la fila, tiene que existir su
    -- hecho contable. Sin esto, la fila apagaba `PENDING_LEGACY_CASH` desde el
    -- momento en que se escribía, aunque el asiento no llegara nunca.
    SELECT 'cash_legacy_regularization', reconocimiento.id, ARRAY['POSTED', 'UNMAPPED'], true
      FROM cash_legacy_regularizations reconocimiento
     WHERE reconocimiento.tenant_id = p_tenant_id AND reconocimiento.status = 'POSTED'
       AND reconocimiento.operational_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'operational_expense', gasto.id, ARRAY['POSTED'], true
      FROM accounting_operational_expenses gasto
     WHERE gasto.tenant_id=p_tenant_id AND gasto.business_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'operational_expense_payment', pago.id,
           CASE WHEN pago.status='POSTED' THEN ARRAY['POSTED'] ELSE ARRAY['REVERSED'] END,
           (pago.status='POSTED')
      FROM accounting_operational_expense_payments pago
     WHERE pago.tenant_id=p_tenant_id AND pago.business_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'payroll_payment', pago.id, ARRAY['POSTED'], true
      FROM accounting_payroll_payments pago
     WHERE pago.tenant_id=p_tenant_id AND pago.business_date BETWEEN desde AND hasta
  ),
  evaluados AS (
    SELECT hecho.*, evento.id AS event_id, evento.status AS event_status,
           -- 144: hecho sin asiento sustituido por la apertura de la adopción.
           (evento.status = 'CANCELED' AND evento.journal_entry_id IS NULL) AS superseded
      FROM hechos hecho
      LEFT JOIN accounting_events evento
        ON evento.tenant_id = p_tenant_id AND evento.source_type = hecho.source_type
       AND evento.source_id = hecho.source_id AND evento.reversal_of_event_id IS NULL
       AND evento.operation_type <> 'LOAN_PAYMENT_RECLASSIFICATION'
       -- 130 (H-1). Un hecho anulado antes de asentarse no movió ninguna
       -- cuenta y ya no es el hecho vivo de ese origen: la 129 lo sacó del
       -- índice de unicidad por tramo y aquí sale de la cobertura por la
       -- misma razón. Si el origen se queda sin ningún otro hecho, la línea
       -- de abajo lo sigue reclamando; y un anulado que sí llegó a tener
       -- asiento no se oculta, porque solo salen los que no lo tienen.
       AND NOT (evento.status = 'CANCELED' AND evento.journal_entry_id IS NULL
                AND NOT accounting_adoption_covers_144(evento.tenant_id, evento.currency, evento.business_date))
  )
  SELECT count(*), (array_agg(source_type || ':' || source_id::text ORDER BY source_type, source_id))[1:5] INTO n, muestra
    FROM evaluados
   WHERE (event_id IS NULL AND event_required) OR (event_id IS NOT NULL AND NOT (event_status = ANY(expected)) AND NOT superseded);
  bloqueadores := bloqueadores || accounting_blocker_124('MISSING_ACCOUNTING_EVENTS', n, muestra);

  -- 131 (clase 3). Los tramos de cada traspaso, uno a uno. Un traspaso que
  -- salió debe su despacho; uno que además entró debe su recepción; uno que se
  -- deshizo debe los reversos de los tramos que llegó a tener. Se cuenta el
  -- tramo, no el traspaso: así la falta de uno no la tapa la presencia de otro,
  -- ni aquí ni en otro traspaso.
  WITH tramos AS (
    SELECT traspaso.id AS transfer_id, traspaso.transfer_code, exigido.leg, exigido.must_be_reversed
      FROM cash_transfers traspaso
      CROSS JOIN LATERAL cash_transfer_required_legs_131(p_tenant_id, traspaso.id) AS exigido
     WHERE traspaso.tenant_id = p_tenant_id AND traspaso.operational_date BETWEEN desde AND hasta
  ),
  evaluados_tramo AS (
    SELECT tramo.*, estado.event_id, estado.event_status, estado.reversed
      FROM tramos tramo
      LEFT JOIN LATERAL cash_transfer_leg_state_131(p_tenant_id, tramo.transfer_id, tramo.leg) AS estado ON true
  )
  SELECT count(*), (array_agg(transfer_code || ' ' || leg || ': ' ||
                              CASE WHEN event_id IS NULL THEN 'sin hecho contable'
                                   WHEN must_be_reversed AND NOT reversed THEN 'deshecho sin reversar'
                                   ELSE 'hecho ' || coalesce(event_status, 'ausente') END
                              ORDER BY transfer_code, leg))[1:5]
    INTO n, muestra
    FROM evaluados_tramo
   WHERE event_id IS NULL
      OR event_status NOT IN ('POSTED', 'UNMAPPED')
      OR (must_be_reversed AND NOT reversed);
  bloqueadores := bloqueadores || accounting_blocker_124('MISSING_TRANSFER_LEGS', n, muestra);

  -- 131 (clase 3, sobrantes). Un tramo contabilizado que el estado del traspaso
  -- no pide: un despacho sin despachar, una recepción sin recibir.
  SELECT count(*), (array_agg(traspaso.transfer_code || ' ' || accounting_event_leg_128(evento.operation_type)
                              ORDER BY traspaso.transfer_code))[1:5]
    INTO n, muestra
    FROM accounting_events evento
    JOIN cash_transfers traspaso
      ON traspaso.tenant_id = evento.tenant_id AND traspaso.id = evento.source_id
   WHERE evento.tenant_id = p_tenant_id AND evento.source_type = 'cash_transfer'
     AND evento.reversal_of_event_id IS NULL AND evento.status <> 'CANCELED'
     AND traspaso.operational_date BETWEEN desde AND hasta
     AND NOT EXISTS (
       SELECT 1 FROM cash_transfer_required_legs_131(p_tenant_id, traspaso.id) exigido
        WHERE exigido.leg = accounting_event_leg_128(evento.operation_type));
  bloqueadores := bloqueadores || accounting_blocker_124('UNEXPECTED_TRANSFER_LEGS', n, muestra);

  -- 131 (clase 2). La salida física que sostiene un despacho contabilizado
  -- sigue en pie: ni anulada, ni reasignada, ni ausente. Vale también para lo
  -- que ya estuviera escrito antes de esta migración.
  SELECT count(*), (array_agg(traspaso.transfer_code ORDER BY traspaso.transfer_code))[1:5]
    INTO n, muestra
    FROM accounting_events evento
    JOIN cash_transfers traspaso
      ON traspaso.tenant_id = evento.tenant_id AND traspaso.id = evento.source_id
   WHERE evento.tenant_id = p_tenant_id AND evento.source_type = 'cash_transfer'
     AND evento.operation_type = 'CASH_TRANSFER_DISPATCH' AND evento.reversal_of_event_id IS NULL
     AND evento.status IN ('POSTED', 'READY', 'UNMAPPED')
     AND traspaso.operational_date BETWEEN desde AND hasta
     AND NOT cash_transfer_dispatch_evidence_130(p_tenant_id, traspaso.id);
  bloqueadores := bloqueadores || accounting_blocker_124('TRANSFER_EVIDENCE_INVALID', n, muestra);

  -- 131 (clase 5). Un hecho contable y su asiento, vistos desde los dos lados.
  SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra
    FROM accounting_events evento
   WHERE evento.tenant_id = p_tenant_id AND evento.business_date BETWEEN desde AND hasta
     AND (
       (evento.status = 'POSTED' AND evento.journal_entry_id IS NULL)
       OR (evento.journal_entry_id IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM accounting_journal_entries asiento
              WHERE asiento.tenant_id = evento.tenant_id AND asiento.id = evento.journal_entry_id
                AND asiento.event_id = evento.id))
       OR EXISTS (
             SELECT 1 FROM accounting_journal_entries asiento
              WHERE asiento.tenant_id = evento.tenant_id AND asiento.event_id = evento.id
                AND evento.journal_entry_id IS DISTINCT FROM asiento.id
                AND asiento.status <> 'REVERSED'));
  bloqueadores := bloqueadores || accounting_blocker_124('EVENT_ENTRY_INCONSISTENT', n, muestra);
  -- Reversos inconsistentes.
  SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra FROM (
    SELECT original.id FROM accounting_journal_entries original
     WHERE original.tenant_id = p_tenant_id AND original.operational_date BETWEEN desde AND hasta AND original.status = 'REVERSED'
       AND NOT EXISTS (
         SELECT 1 FROM accounting_journal_entries reverso
          WHERE reverso.tenant_id = original.tenant_id AND reverso.id = original.reversed_by_entry_id
            AND reverso.reversal_of_entry_id = original.id AND reverso.status = 'POSTED')
    UNION
    SELECT reverso.id FROM accounting_journal_entries reverso
     WHERE reverso.tenant_id = p_tenant_id AND reverso.operational_date BETWEEN desde AND hasta AND reverso.reversal_of_entry_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM accounting_journal_entries original
          WHERE original.tenant_id = reverso.tenant_id AND original.id = reverso.reversal_of_entry_id
            AND original.status = 'REVERSED' AND original.reversed_by_entry_id = reverso.id)
  ) t;
  bloqueadores := bloqueadores || accounting_blocker_124('INCONSISTENT_REVERSALS', n, muestra);
  -- Asientos inválidos.
  SELECT count(*), (array_agg(asiento.id::text ORDER BY asiento.id))[1:5] INTO n, muestra
    FROM accounting_journal_entries asiento
   WHERE asiento.tenant_id = p_tenant_id AND asiento.entry_kind = 'POSTING' AND asiento.operational_date BETWEEN desde AND hasta
     AND (
       (SELECT count(*) FROM accounting_journal_lines l WHERE l.tenant_id = asiento.tenant_id AND l.entry_id = asiento.id) < 2
       OR (SELECT coalesce(sum(CASE WHEN l.direction = 'DEBIT' THEN l.amount ELSE 0 END), 0) FROM accounting_journal_lines l WHERE l.tenant_id = asiento.tenant_id AND l.entry_id = asiento.id) <> asiento.amount
       OR (SELECT coalesce(sum(CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE 0 END), 0) FROM accounting_journal_lines l WHERE l.tenant_id = asiento.tenant_id AND l.entry_id = asiento.id) <> asiento.amount
       OR asiento.event_id IS NULL
       OR asiento.operational_date NOT BETWEEN (SELECT p.period_start FROM accounting_periods p WHERE p.tenant_id = asiento.tenant_id AND p.id = asiento.period_id)
                                          AND (SELECT p.period_end FROM accounting_periods p WHERE p.tenant_id = asiento.tenant_id AND p.id = asiento.period_id)
     );
  bloqueadores := bloqueadores || accounting_blocker_124('INVALID_JOURNALS', n, muestra);
  -- Nóminas aprobadas sin devengo.
  SELECT count(*), (array_agg(periodo_nomina.id::text ORDER BY periodo_nomina.id))[1:5] INTO n, muestra
    FROM payroll_periods periodo_nomina
   WHERE periodo_nomina.tenant_id = p_tenant_id AND periodo_nomina.status IN ('APPROVED', 'CLOSED') AND periodo_nomina.pay_date BETWEEN desde AND hasta
     AND NOT EXISTS (
       SELECT 1 FROM accounting_events evento
        WHERE evento.tenant_id = periodo_nomina.tenant_id AND evento.source_type = 'payroll_period' AND evento.source_id = periodo_nomina.id
          AND evento.reversal_of_event_id IS NULL AND evento.status IN ('POSTED', 'NO_GL_EFFECT'));
  bloqueadores := bloqueadores || accounting_blocker_124('PENDING_PAYROLL_ACCOUNTING', n, muestra);
  -- Cartera: total por moneda (subledger vs mayor por el rol de cartera).
  WITH cuentas_cartera AS (
    SELECT DISTINCT rol.account_id FROM accounting_account_roles rol
     WHERE rol.tenant_id = p_tenant_id AND rol.role_code = 'LOAN_PRINCIPAL_RECEIVABLE' AND rol.status = 'ACTIVE'
  ),
  ambitos AS (
    SELECT DISTINCT prestamo.servicing_branch_id AS branch_id, prestamo.currency
      FROM loans prestamo
     WHERE prestamo.tenant_id = p_tenant_id AND prestamo.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')
    UNION
    SELECT rol.branch_id, rol.currency FROM accounting_account_roles rol
     WHERE rol.tenant_id = p_tenant_id AND rol.role_code = 'LOAN_PRINCIPAL_RECEIVABLE' AND rol.status = 'ACTIVE' AND rol.branch_id IS NOT NULL
    UNION
    SELECT DISTINCT linea.branch_id, asiento.currency
      FROM accounting_journal_lines linea
      JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
     WHERE linea.tenant_id = p_tenant_id AND asiento.entry_kind = 'POSTING' AND linea.account_id IN (SELECT account_id FROM cuentas_cartera)
  ),
  cuentas AS (
    SELECT ambito.branch_id, ambito.currency,
           (SELECT rol.account_id FROM accounting_account_roles rol
              JOIN accounting_chart_of_accounts cuenta ON cuenta.tenant_id = rol.tenant_id AND cuenta.id = rol.account_id
             WHERE rol.tenant_id = p_tenant_id AND rol.role_code = 'LOAN_PRINCIPAL_RECEIVABLE' AND rol.currency = ambito.currency
               AND rol.status = 'ACTIVE' AND (rol.branch_id = ambito.branch_id OR rol.branch_id IS NULL)
             ORDER BY (rol.branch_id IS NOT NULL) DESC LIMIT 1) AS account_id
      FROM ambitos ambito
  ),
  saldos AS (
    SELECT cuenta.currency, cuenta.account_id,
           coalesce((SELECT sum(prestamo.principal - coalesce((
                       SELECT sum(reparto.principal_amount) FROM payment_allocations reparto
                         JOIN payments pago ON pago.tenant_id = reparto.tenant_id AND pago.id = reparto.payment_id
                        WHERE pago.tenant_id = prestamo.tenant_id AND pago.loan_id = prestamo.id AND pago.status = 'CONFIRMED'), 0))
                       FROM loans prestamo
                      WHERE prestamo.tenant_id = p_tenant_id AND prestamo.servicing_branch_id = cuenta.branch_id
                        AND prestamo.currency = cuenta.currency AND prestamo.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')
                        -- 140: un préstamo castigado ya no está en la cartera del mayor.
                        AND NOT loan_is_charged_off_140(prestamo.tenant_id, prestamo.id)), 0) AS subledger,
           coalesce((SELECT sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END)
                       FROM accounting_journal_lines linea
                       JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
                      WHERE asiento.tenant_id = p_tenant_id AND linea.branch_id = cuenta.branch_id AND asiento.currency = cuenta.currency
                        AND asiento.entry_kind = 'POSTING' AND linea.account_id = cuenta.account_id), 0) AS ledger
      FROM cuentas cuenta
  ),
  totales AS (
    SELECT currency, sum(subledger) AS subledger, sum(ledger) AS ledger, bool_or(account_id IS NULL) AS sin_cuenta
      FROM saldos GROUP BY currency
  )
  SELECT count(*), (array_agg(currency || ': subledger ' || subledger::text || ' / mayor ' || ledger::text ORDER BY currency))[1:5] INTO n, muestra
    FROM totales WHERE sin_cuenta OR subledger <> ledger;
  bloqueadores := bloqueadores || accounting_blocker_124('LOAN_RECONCILIATION_MISMATCH', n, muestra);
  -- Caja física: solo con el módulo activo.
  SELECT cash_module_enabled INTO caja_activa FROM organizations WHERE id = p_tenant_id;
  IF coalesce(caja_activa, false) THEN
    WITH custodias AS (
      SELECT sucursal.id AS branch_id, sucursal.name AS branch_name, sucursal.currency, rol.custody, rol.role_code
        FROM branches sucursal
        CROSS JOIN (VALUES ('VAULT', 'VAULT_CASH_CONTROL'), ('CASHIER', 'CASHIER_CASH_CONTROL'), ('OFFICER', 'OFFICER_CASH_CONTROL')) AS rol (custody, role_code)
       WHERE sucursal.tenant_id = p_tenant_id AND sucursal.status = 'ACTIVE'
    ),
    saldos AS (
      SELECT c.branch_name, c.currency, c.custody, rolcuenta.account_id,
             CASE c.custody
               WHEN 'VAULT' THEN coalesce((SELECT sum(CASE WHEN direction = 'INFLOW' THEN amount ELSE -amount END) FROM cash_vault_movements
                                            WHERE tenant_id = p_tenant_id AND branch_id = c.branch_id AND currency = c.currency AND status = 'POSTED'), 0)
               WHEN 'CASHIER' THEN coalesce((SELECT sum(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END * d.face_value)
                                              FROM cash_denomination_movements m JOIN currency_denominations d ON d.id = m.denomination_id
                                             WHERE m.tenant_id = p_tenant_id AND m.branch_id = c.branch_id AND m.currency = c.currency), 0)
               ELSE coalesce((SELECT sum(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END * d.face_value)
                                FROM cash_officer_denomination_movements m JOIN currency_denominations d ON d.id = m.denomination_id
                               WHERE m.tenant_id = p_tenant_id AND m.branch_id = c.branch_id AND m.currency = c.currency), 0)
             END AS subledger,
             coalesce((SELECT sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END)
                         FROM accounting_journal_lines linea
                         JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
                        WHERE linea.tenant_id = p_tenant_id AND linea.branch_id = c.branch_id AND asiento.currency = c.currency
                          AND asiento.entry_kind = 'POSTING' AND linea.account_id = rolcuenta.account_id), 0) AS ledger
        FROM custodias c
        LEFT JOIN LATERAL (
          SELECT rol.account_id FROM accounting_account_roles rol
            JOIN accounting_chart_of_accounts plan ON plan.tenant_id = rol.tenant_id AND plan.id = rol.account_id
           WHERE rol.tenant_id = p_tenant_id AND rol.role_code = c.role_code AND rol.currency = c.currency
             AND rol.status = 'ACTIVE' AND (rol.branch_id = c.branch_id OR rol.branch_id IS NULL)
           ORDER BY (rol.branch_id IS NOT NULL) DESC LIMIT 1
        ) rolcuenta ON true
    )
    SELECT count(*), (array_agg(branch_name || ' ' || currency || ' ' || custody || ': ' || subledger::numeric(18,2)::text || ' / ' || ledger::numeric(18,2)::text
                                || CASE WHEN account_id IS NULL THEN ' (sin rol)' ELSE '' END ORDER BY branch_name, currency, custody))[1:5]
      INTO n, muestra
      FROM saldos WHERE account_id IS NULL OR subledger <> ledger;
    bloqueadores := bloqueadores || accounting_blocker_124('CASH_RECONCILIATION_MISMATCH', n, muestra);
    SELECT count(*), (array_agg(id::text ORDER BY id))[1:5] INTO n, muestra
      FROM cash_vault_days WHERE tenant_id = p_tenant_id AND status <> 'CLOSED' AND business_date BETWEEN desde AND hasta;
    bloqueadores := bloqueadores || accounting_blocker_124('OPEN_VAULT_DAYS', n, muestra);

    -- 128 (M-legacy). Cobros en efectivo sin jornada: su importe sigue dentro
    -- de una cuenta de control de caja aunque no exista jornada, movimiento ni
    -- billete que lo respalde. Son los de antes del módulo de Caja, marcados
    -- `LEGACY_UNLINKED` por la 049, y los que el propietario o quien tenía el
    -- bypass registró mientras el módulo estuvo apagado (`DIRECT_OWNER`,
    -- `DIRECT_BYPASS`): con el módulo encendido ya no pueden nacer más, porque
    -- el efectivo entra siempre por una jornada. Mientras no se reconozca por
    -- su trámite, el descuadre es real y el período no cierra. No se
    -- regulariza solo: hace falta el acto administrativo.
    WITH control AS (
      SELECT DISTINCT rol.account_id,
             CASE rol.role_code
               WHEN 'VAULT_CASH_CONTROL' THEN 'VAULT'
               WHEN 'CASHIER_CASH_CONTROL' THEN 'CASHIER'
               ELSE 'OFFICER'
             END AS custody
        FROM accounting_account_roles rol
       WHERE rol.tenant_id = p_tenant_id AND rol.status = 'ACTIVE'
         AND rol.role_code IN ('VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL', 'OFFICER_CASH_CONTROL')
    ),
    historico AS (
      SELECT linea.branch_id, asiento.currency, control.custody,
             sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END) AS importe
        FROM accounting_journal_lines linea
        JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
        JOIN payments pago ON pago.tenant_id = asiento.tenant_id AND pago.id = asiento.source_id
        JOIN control ON control.account_id = linea.account_id
       WHERE linea.tenant_id = p_tenant_id AND asiento.entry_kind = 'POSTING'
         AND asiento.source_type = 'payment' AND pago.method = 'CASH'
         AND pago.cash_session_id IS NULL
         AND pago.cash_link_status IN ('LEGACY_UNLINKED', 'DIRECT_OWNER', 'DIRECT_BYPASS')
       GROUP BY linea.branch_id, asiento.currency, control.custody
    ),
    reconocido AS (
      SELECT branch_id, currency, custody, sum(amount) AS importe
        FROM cash_legacy_regularizations
       WHERE tenant_id = p_tenant_id AND status = 'POSTED'
       GROUP BY branch_id, currency, custody
    ),
    /*
     * 129 (C1): las dos direcciones. Con histórico sin reconocer queda saldo
     * pendiente; con reconocido de más —o reconocido sin ningún histórico que
     * lo explique— el saldo sale negativo. Antes se unía por la izquierda
     * desde el histórico, así que una regularización inventada sobre un
     * alcance sin histórico no tenía fila desde la que aparecer y servía para
     * tapar un faltante físico real.
     */
    pendiente AS (
      SELECT coalesce(h.branch_id, r.branch_id) AS branch_id,
             coalesce(h.currency, r.currency) AS currency,
             coalesce(h.custody, r.custody) AS custody,
             coalesce(h.importe, 0) - coalesce(r.importe, 0) AS saldo
        FROM historico h
        FULL JOIN reconocido r
          ON r.branch_id = h.branch_id AND r.currency = h.currency AND r.custody = h.custody
    )
    SELECT count(*), (array_agg((SELECT name FROM branches WHERE id = p.branch_id) || ' ' || p.currency
                                || ' ' || p.custody || ': ' || p.saldo::numeric(18,2)::text
                                ORDER BY p.branch_id, p.currency, p.custody))[1:5]
      INTO n, muestra
      FROM pendiente p WHERE p.saldo <> 0;
    bloqueadores := bloqueadores || accounting_blocker_124('PENDING_LEGACY_CASH', n, muestra);

    -- 128 (M-transit). El efectivo despachado y todavía no recibido vive en
    -- la cuenta de tránsito: el mayor tiene que decir exactamente lo que los
    -- traspasos en curso dicen. Un traspaso perdido, devuelto sin cerrar su
    -- tránsito o contabilizado dos veces aparece aquí, y ese sí bloquea.
    -- 131 (clase 4). Primero traspaso por traspaso: lo que ese traspaso dejó en
    -- la cuenta de tránsito contra lo que sus tramos exigen. Así un exceso y un
    -- defecto de dos traspasos distintos no se anulan. El agregado por moneda
    -- se conserva justo debajo para informar y para ver un tránsito que no
    -- pertenezca a ningún traspaso.
    SELECT count(*), (array_agg(traspaso.transfer_code || ': mayor '
                                || cash_transfer_transit_balance_131(p_tenant_id, traspaso.id)::numeric(18,2)::text
                                || ' / esperado '
                                || cash_transfer_expected_transit_131(p_tenant_id, traspaso.id)::numeric(18,2)::text
                                ORDER BY traspaso.transfer_code))[1:5]
      INTO n, muestra
      FROM cash_transfers traspaso
     WHERE traspaso.tenant_id = p_tenant_id AND traspaso.operational_date BETWEEN desde AND hasta
       AND cash_transfer_transit_balance_131(p_tenant_id, traspaso.id)
           <> cash_transfer_expected_transit_131(p_tenant_id, traspaso.id);
    bloqueadores := bloqueadores || accounting_blocker_124('TRANSFER_TRANSIT_MISMATCH', n, muestra);

    WITH cuenta_transito AS (
      SELECT rol.currency, rol.account_id
        FROM accounting_account_roles rol
       WHERE rol.tenant_id = p_tenant_id AND rol.role_code = 'CASH_IN_TRANSIT_CONTROL' AND rol.status = 'ACTIVE'
    ),
    mayor AS (
      SELECT asiento.currency,
             sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END) AS importe
        FROM accounting_journal_lines linea
        JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
        JOIN cuenta_transito c ON c.account_id = linea.account_id AND c.currency = asiento.currency
       WHERE linea.tenant_id = p_tenant_id AND asiento.entry_kind = 'POSTING'
       GROUP BY asiento.currency
    ),
    en_curso AS (
      SELECT traspaso.currency, sum(traspaso.amount) AS importe
        FROM cash_transfers traspaso
       WHERE traspaso.tenant_id = p_tenant_id
         AND traspaso.dispatched_at IS NOT NULL AND traspaso.received_at IS NULL
         AND traspaso.reversed_at IS NULL AND traspaso.status IN ('DISPATCHED', 'REJECTED')
       GROUP BY traspaso.currency
    ),
    transito AS (
      SELECT coalesce(m.currency, e.currency) AS currency,
             coalesce(m.importe, 0) AS mayor, coalesce(e.importe, 0) AS en_curso
        FROM mayor m FULL JOIN en_curso e ON e.currency = m.currency
    )
    SELECT count(*), (array_agg(currency || ': mayor ' || mayor::numeric(18,2)::text
                                || ' / en tránsito ' || en_curso::numeric(18,2)::text ORDER BY currency))[1:5]
      INTO n, muestra
      FROM transito WHERE mayor <> en_curso;
    bloqueadores := bloqueadores || accounting_blocker_124('CASH_IN_TRANSIT_MISMATCH', n, muestra);
  END IF;

  PERFORM set_config('app.branch_scope_enabled', coalesce(alcance_previo, ''), true);
  RETURN bloqueadores;
END;
$function$;

INSERT INTO schema_migrations(version, name) VALUES (144, 'accounting_close_adoption') ON CONFLICT (version) DO NOTHING;
COMMIT;
