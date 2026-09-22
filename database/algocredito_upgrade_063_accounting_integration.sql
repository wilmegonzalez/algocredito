-- PrestaFlow 063: integración contable de Caja.
--
-- Cada operación financiera confirmada (fondeo de bóveda, entregas al
-- oficial y al cajero, pagos, desembolsos, entradas y salidas de efectivo,
-- transferencias, devoluciones, sobrantes, faltantes, depósitos y retiros
-- bancarios, y cierres) genera un evento contable dentro de la misma
-- transacción que la confirma.
--
-- El motor es genérico y desacoplado: el módulo de Caja, Pagos y Préstamos
-- solo declaran "ocurrió esta operación, en esta sucursal, por este monto",
-- sin conocer cuentas ni asientos. La resolución de qué cuenta debitar y
-- cuál acreditar vive enteramente en el catálogo y el mapeo configurables
-- por tenant, para que PrestaFlow pueda tener contabilidad interna o, más
-- adelante, exportar hacia un sistema contable externo sin tocar Caja.
--
-- Un asiento confirmado (POSTING) nunca se edita ni se borra: solo se
-- reversa con un asiento compensatorio. Un cierre de caja o de bóveda no
-- mueve dinero por sí mismo —el efectivo ya se contabilizó en cada
-- movimiento— así que genera un evento de tipo CHECKPOINT, sin líneas, que
-- deja constancia auditable del cierre sin duplicar el asiento económico.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Catálogo de cuentas, configurable por tenant.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_chart_of_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code varchar(20) NOT NULL,
  name varchar(140) NOT NULL,
  account_type varchar(20) NOT NULL,
  normal_balance varchar(6) NOT NULL,
  description varchar(500),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  CONSTRAINT accounting_account_type_valid_063 CHECK (
    account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE')
  ),
  CONSTRAINT accounting_account_balance_valid_063 CHECK (
    normal_balance IN ('DEBIT', 'CREDIT')
  )
);

-- ---------------------------------------------------------------------------
-- 2. Períodos contables: abiertos por defecto, cerrables por el tenant.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  period_start date NOT NULL,
  period_end date NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'OPEN',
  closed_by uuid,
  closed_at timestamptz,
  closed_reason varchar(500),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, period_start),
  UNIQUE (tenant_id, id),
  CONSTRAINT accounting_period_status_valid_063 CHECK (status IN ('OPEN', 'CLOSED')),
  CONSTRAINT accounting_period_range_valid_063 CHECK (period_end > period_start),
  CONSTRAINT accounting_period_closed_fields_063 CHECK (
    (status = 'OPEN' AND closed_by IS NULL AND closed_at IS NULL)
    OR (status = 'CLOSED' AND closed_by IS NOT NULL AND closed_at IS NOT NULL
        AND closed_reason IS NOT NULL)
  )
);

-- ---------------------------------------------------------------------------
-- 3. Mapeo entre tipos de operación y cuentas contables.
--
-- Una fila por tenant + tipo de operación + moneda, opcionalmente acotada a
-- una sucursal (branch_id NULL aplica a todas). Solo una fila ACTIVE a la
-- vez por combinación: guardar una nueva desactiva la anterior y conserva el
-- historial, igual que las políticas de tolerancia de diferencias.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_operation_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid,
  operation_type varchar(30) NOT NULL,
  currency char(3) NOT NULL,
  debit_account_id uuid NOT NULL,
  credit_account_id uuid NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'ACTIVE',
  change_reason varchar(500) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  disabled_by uuid,
  disabled_at timestamptz,
  CONSTRAINT accounting_mapping_status_valid_063 CHECK (status IN ('ACTIVE', 'INACTIVE')),
  CONSTRAINT accounting_mapping_operation_valid_063 CHECK (
    operation_type IN (
      'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
      'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT',
      'LOAN_DISBURSEMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER',
      'OVERAGE', 'SHORTAGE', 'BANK_DEPOSIT', 'BANK_WITHDRAWAL'
    )
  ),
  CONSTRAINT accounting_mapping_currency_valid_063 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT accounting_mapping_debit_fk_063
    FOREIGN KEY (tenant_id, debit_account_id)
    REFERENCES accounting_chart_of_accounts (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_mapping_credit_fk_063
    FOREIGN KEY (tenant_id, credit_account_id)
    REFERENCES accounting_chart_of_accounts (tenant_id, id) ON DELETE RESTRICT
);

-- Una sola política activa por tenant + sucursal (o "todas") + tipo + moneda.
CREATE UNIQUE INDEX IF NOT EXISTS accounting_mapping_one_active_063
  ON accounting_operation_mappings (
    tenant_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid),
    operation_type, currency
  )
  WHERE status = 'ACTIVE';

-- ---------------------------------------------------------------------------
-- 4. Asientos contables (journal entries).
--
-- entry_kind = 'POSTING' exige exactamente dos líneas balanceadas (débito y
-- crédito). entry_kind = 'CHECKPOINT' (cierres de caja y de bóveda) no mueve
-- dinero por sí mismo y no lleva líneas: el efectivo ya se contabilizó en
-- cada movimiento que compuso la jornada o la custodia.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  entry_kind varchar(10) NOT NULL DEFAULT 'POSTING',
  operation_type varchar(30) NOT NULL,
  source_type varchar(40) NOT NULL,
  source_id uuid NOT NULL,
  currency char(3) NOT NULL,
  operational_date date NOT NULL,
  period_id uuid NOT NULL,
  amount numeric(18,2) NOT NULL,
  description varchar(500) NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'POSTED',
  idempotency_key varchar(160) NOT NULL,
  reversal_of_entry_id uuid,
  reversed_by_entry_id uuid,
  export_batch_id uuid,
  exported_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, id),
  CONSTRAINT accounting_entry_kind_valid_063 CHECK (entry_kind IN ('POSTING', 'CHECKPOINT')),
  CONSTRAINT accounting_entry_operation_valid_063 CHECK (
    operation_type IN (
      'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
      'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT',
      'LOAN_DISBURSEMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER',
      'OVERAGE', 'SHORTAGE', 'BANK_DEPOSIT', 'BANK_WITHDRAWAL',
      'CASHIER_CLOSURE', 'VAULT_CLOSURE'
    )
  ),
  CONSTRAINT accounting_entry_status_valid_063 CHECK (status IN ('POSTED', 'REVERSED')),
  CONSTRAINT accounting_entry_amount_positive_063 CHECK (
    (entry_kind = 'POSTING' AND amount > 0)
    OR (entry_kind = 'CHECKPOINT' AND amount >= 0)
  ),
  CONSTRAINT accounting_entry_currency_valid_063 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT accounting_entry_period_fk_063
    FOREIGN KEY (tenant_id, period_id)
    REFERENCES accounting_periods (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_entry_reversal_fk_063
    FOREIGN KEY (tenant_id, reversal_of_entry_id)
    REFERENCES accounting_journal_entries (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_entry_reversed_by_fk_063
    FOREIGN KEY (tenant_id, reversed_by_entry_id)
    REFERENCES accounting_journal_entries (tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS accounting_entries_by_branch_date_063
  ON accounting_journal_entries (tenant_id, branch_id, operational_date);
CREATE INDEX IF NOT EXISTS accounting_entries_by_source_063
  ON accounting_journal_entries (tenant_id, source_type, source_id);
CREATE INDEX IF NOT EXISTS accounting_entries_unexported_063
  ON accounting_journal_entries (tenant_id, currency, operational_date)
  WHERE export_batch_id IS NULL AND entry_kind = 'POSTING';

-- ---------------------------------------------------------------------------
-- 5. Líneas del asiento: insert-only, nunca se editan ni se borran.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_journal_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entry_id uuid NOT NULL,
  account_id uuid NOT NULL,
  direction varchar(6) NOT NULL,
  amount numeric(18,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT accounting_line_direction_valid_063 CHECK (direction IN ('DEBIT', 'CREDIT')),
  CONSTRAINT accounting_line_amount_positive_063 CHECK (amount > 0),
  CONSTRAINT accounting_line_entry_fk_063
    FOREIGN KEY (tenant_id, entry_id)
    REFERENCES accounting_journal_entries (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_line_account_fk_063
    FOREIGN KEY (tenant_id, account_id)
    REFERENCES accounting_chart_of_accounts (tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS accounting_lines_by_entry_063
  ON accounting_journal_lines (tenant_id, entry_id);
CREATE INDEX IF NOT EXISTS accounting_lines_by_account_063
  ON accounting_journal_lines (tenant_id, account_id);

-- ---------------------------------------------------------------------------
-- 6. Operaciones sin cuenta configurada: no bloquean la operación de Caja,
-- quedan en cola para que el contable configure el mapeo y las reprocese.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_unmapped_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  operation_type varchar(30) NOT NULL,
  source_type varchar(40) NOT NULL,
  source_id uuid NOT NULL,
  currency char(3) NOT NULL,
  amount numeric(18,2) NOT NULL,
  operational_date date NOT NULL,
  description varchar(500) NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'PENDING',
  resolved_entry_id uuid,
  resolved_by uuid,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, source_type, source_id, operation_type),
  CONSTRAINT accounting_unmapped_status_valid_063 CHECK (status IN ('PENDING', 'RESOLVED')),
  CONSTRAINT accounting_unmapped_resolved_fields_063 CHECK (
    (status = 'PENDING' AND resolved_entry_id IS NULL AND resolved_by IS NULL
      AND resolved_at IS NULL)
    OR (status = 'RESOLVED' AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL)
  ),
  CONSTRAINT accounting_unmapped_resolved_entry_fk_063
    FOREIGN KEY (tenant_id, resolved_entry_id)
    REFERENCES accounting_journal_entries (tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS accounting_unmapped_pending_063
  ON accounting_unmapped_operations (tenant_id, branch_id, status);

-- ---------------------------------------------------------------------------
-- 7. Lotes de exportación hacia sistemas contables externos.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_export_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid,
  format varchar(10) NOT NULL,
  from_date date NOT NULL,
  to_date date NOT NULL,
  currency char(3),
  entry_count integer NOT NULL DEFAULT 0,
  total_debit numeric(18,2) NOT NULL DEFAULT 0,
  total_credit numeric(18,2) NOT NULL DEFAULT 0,
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  CONSTRAINT accounting_export_format_valid_063 CHECK (format IN ('CSV', 'JSON')),
  CONSTRAINT accounting_export_range_valid_063 CHECK (to_date >= from_date),
  CONSTRAINT accounting_export_balanced_063 CHECK (total_debit = total_credit)
);

ALTER TABLE accounting_journal_entries
  ADD CONSTRAINT accounting_entry_export_fk_063
  FOREIGN KEY (tenant_id, export_batch_id)
  REFERENCES accounting_export_batches (tenant_id, id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- 8. Débito = crédito, siempre. Verificado en PostgreSQL, no solo en la
-- aplicación: una restricción diferida que suma las líneas de cada asiento
-- al terminar la transacción.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_entry_balanced_063() RETURNS trigger AS $$
DECLARE
  target_entry_id uuid;
  debit_total numeric(18,2);
  credit_total numeric(18,2);
  expected_amount numeric(18,2);
  expected_kind varchar(10);
  line_count integer;
BEGIN
  target_entry_id := COALESCE(NEW.entry_id, OLD.entry_id);

  SELECT
    coalesce(sum(amount) FILTER (WHERE direction = 'DEBIT'), 0),
    coalesce(sum(amount) FILTER (WHERE direction = 'CREDIT'), 0),
    count(*)
  INTO debit_total, credit_total, line_count
  FROM accounting_journal_lines
  WHERE entry_id = target_entry_id;

  SELECT entry.amount, entry.entry_kind INTO expected_amount, expected_kind
  FROM accounting_journal_entries AS entry
  WHERE entry.id = target_entry_id;

  IF expected_kind = 'CHECKPOINT' THEN
    IF line_count > 0 THEN
      RAISE EXCEPTION 'ACCOUNTING_CHECKPOINT_CANNOT_HAVE_LINES'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NULL;
  END IF;

  IF line_count <> 2 THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_REQUIRES_EXACTLY_TWO_LINES'
      USING ERRCODE = 'P0001';
  END IF;
  IF debit_total <> credit_total THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_NOT_BALANCED' USING ERRCODE = 'P0001';
  END IF;
  IF debit_total <> expected_amount THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_AMOUNT_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS accounting_entry_balanced_063 ON accounting_journal_lines;
CREATE CONSTRAINT TRIGGER accounting_entry_balanced_063
AFTER INSERT OR UPDATE OR DELETE ON accounting_journal_lines
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION accounting_entry_balanced_063();

-- Las líneas son insert-only: ni se editan ni se borran jamás.
CREATE OR REPLACE FUNCTION accounting_line_immutable_063() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ACCOUNTING_LINE_IMMUTABLE' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS accounting_line_no_update_063 ON accounting_journal_lines;
CREATE TRIGGER accounting_line_no_update_063
BEFORE UPDATE ON accounting_journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting_line_immutable_063();

DROP TRIGGER IF EXISTS accounting_line_no_delete_063 ON accounting_journal_lines;
CREATE TRIGGER accounting_line_no_delete_063
BEFORE DELETE ON accounting_journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting_line_immutable_063();

-- ---------------------------------------------------------------------------
-- 9. Un asiento confirmado no se edita. Solo admite: pasar de POSTED a
-- REVERSED una única vez, y que se le fije el lote de exportación una única
-- vez. Nunca se borra.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_entry_guard_063() RETURNS trigger AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.entry_kind <> OLD.entry_kind
     OR NEW.operation_type <> OLD.operation_type
     OR NEW.source_type <> OLD.source_type
     OR NEW.source_id <> OLD.source_id
     OR NEW.currency <> OLD.currency
     OR NEW.operational_date <> OLD.operational_date
     OR NEW.period_id <> OLD.period_id
     OR NEW.amount <> OLD.amount
     OR NEW.description <> OLD.description
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.created_by <> OLD.created_by THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status = 'REVERSED' AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_ALREADY_REVERSED' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status = 'REVERSED' AND OLD.reversed_by_entry_id IS NOT NULL
     AND NEW.reversed_by_entry_id IS DISTINCT FROM OLD.reversed_by_entry_id THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_ALREADY_REVERSED' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.export_batch_id IS NOT NULL
     AND NEW.export_batch_id IS DISTINCT FROM OLD.export_batch_id THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_ALREADY_EXPORTED' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS accounting_entry_guard_063 ON accounting_journal_entries;
CREATE TRIGGER accounting_entry_guard_063
BEFORE UPDATE ON accounting_journal_entries
FOR EACH ROW EXECUTE FUNCTION accounting_entry_guard_063();

CREATE OR REPLACE FUNCTION accounting_entry_no_delete_063() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ACCOUNTING_ENTRY_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS accounting_entry_no_delete_063 ON accounting_journal_entries;
CREATE TRIGGER accounting_entry_no_delete_063
BEFORE DELETE ON accounting_journal_entries
FOR EACH ROW EXECUTE FUNCTION accounting_entry_no_delete_063();

-- Un asiento solo puede insertarse en un período abierto. Protege incluso
-- ante un error de la aplicación: la ventana la decide PostgreSQL.
CREATE OR REPLACE FUNCTION accounting_entry_period_open_063() RETURNS trigger AS $$
DECLARE
  period_status varchar(10);
BEGIN
  SELECT status INTO period_status
  FROM accounting_periods
  WHERE tenant_id = NEW.tenant_id AND id = NEW.period_id;

  IF period_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS accounting_entry_period_open_063 ON accounting_journal_entries;
CREATE TRIGGER accounting_entry_period_open_063
BEFORE INSERT ON accounting_journal_entries
FOR EACH ROW EXECUTE FUNCTION accounting_entry_period_open_063();

-- ---------------------------------------------------------------------------
-- 10. Cuenta usada por un mapeo activo o por cualquier línea histórica no se
-- puede desactivar en silencio sin que el catálogo lo sepa: basta con la FK
-- RESTRICT ya declarada arriba (no se puede borrar una cuenta referenciada).
-- Aquí solo se documenta que is_active se maneja como marca administrativa
-- y no invalida asientos ya posteados.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 11. Semilla por tenant: catálogo por defecto, mapeo por defecto para cada
-- moneda en uso y el período del mes en curso. Un tenant nuevo puede editar
-- o desactivar cualquiera de estas filas: nacen activas, no obligatorias.
-- ---------------------------------------------------------------------------
DO $seed$
DECLARE
  organization_record record;
  currency_record record;
  system_actor uuid;
  account_vault uuid;
  account_cashier uuid;
  account_officer uuid;
  account_bank uuid;
  account_receivable uuid;
  account_overage_income uuid;
  account_shortage_expense uuid;
  current_period_id uuid;
  today date := CURRENT_DATE;
BEGIN
  FOR organization_record IN SELECT id, currency FROM organizations LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);

    SELECT membership.user_id INTO system_actor
    FROM memberships AS membership
    WHERE membership.tenant_id = organization_record.id
      AND membership.role = 'OWNER'
    ORDER BY membership.created_at
    LIMIT 1;
    IF system_actor IS NULL THEN
      CONTINUE;
    END IF;

    INSERT INTO accounting_chart_of_accounts (
      tenant_id, code, name, account_type, normal_balance, description, created_by
    ) VALUES
      (organization_record.id, '1100', 'Efectivo en bóveda', 'ASSET', 'DEBIT',
       'Efectivo bajo custodia directa de la bóveda de cada sucursal.', system_actor),
      (organization_record.id, '1105', 'Efectivo en caja (cajero)', 'ASSET', 'DEBIT',
       'Efectivo en poder de un cajero durante su jornada.', system_actor),
      (organization_record.id, '1108', 'Efectivo bajo custodia (oficial)', 'ASSET', 'DEBIT',
       'Efectivo asignado a un oficial de caja como custodia.', system_actor),
      (organization_record.id, '1120', 'Bancos', 'ASSET', 'DEBIT',
       'Cuentas bancarias de la empresa.', system_actor),
      (organization_record.id, '1200', 'Cartera de préstamos por cobrar', 'ASSET', 'DEBIT',
       'Saldo pendiente de la cartera de préstamos activa.', system_actor),
      (organization_record.id, '4900', 'Ingresos por sobrantes de caja', 'INCOME', 'CREDIT',
       'Efectivo hallado de más en un cuadre o arqueo.', system_actor),
      (organization_record.id, '5900', 'Gastos por faltantes de caja', 'EXPENSE', 'DEBIT',
       'Efectivo faltante en un cuadre o arqueo, ya aprobado.', system_actor)
    ON CONFLICT (tenant_id, code) DO NOTHING;

    SELECT id INTO account_vault FROM accounting_chart_of_accounts
      WHERE tenant_id = organization_record.id AND code = '1100';
    SELECT id INTO account_cashier FROM accounting_chart_of_accounts
      WHERE tenant_id = organization_record.id AND code = '1105';
    SELECT id INTO account_officer FROM accounting_chart_of_accounts
      WHERE tenant_id = organization_record.id AND code = '1108';
    SELECT id INTO account_bank FROM accounting_chart_of_accounts
      WHERE tenant_id = organization_record.id AND code = '1120';
    SELECT id INTO account_receivable FROM accounting_chart_of_accounts
      WHERE tenant_id = organization_record.id AND code = '1200';
    SELECT id INTO account_overage_income FROM accounting_chart_of_accounts
      WHERE tenant_id = organization_record.id AND code = '4900';
    SELECT id INTO account_shortage_expense FROM accounting_chart_of_accounts
      WHERE tenant_id = organization_record.id AND code = '5900';

    FOR currency_record IN
      SELECT DISTINCT branch.currency AS currency
      FROM branches AS branch
      WHERE branch.tenant_id = organization_record.id
      UNION
      SELECT organization_record.currency
    LOOP
      INSERT INTO accounting_operation_mappings (
        tenant_id, branch_id, operation_type, currency,
        debit_account_id, credit_account_id, change_reason, created_by
      ) VALUES
        (organization_record.id, NULL, 'VAULT_FUNDING', currency_record.currency,
         account_vault, account_bank, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'VAULT_WITHDRAWAL', currency_record.currency,
         account_bank, account_vault, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'OFFICER_FUNDING', currency_record.currency,
         account_officer, account_vault, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'CASHIER_FUNDING', currency_record.currency,
         account_cashier, account_officer, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'CASHIER_FUND_RETURN', currency_record.currency,
         account_officer, account_cashier, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'OFFICER_FUND_RETURN', currency_record.currency,
         account_vault, account_officer, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'LOAN_PAYMENT', currency_record.currency,
         account_cashier, account_receivable, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'LOAN_DISBURSEMENT', currency_record.currency,
         account_receivable, account_bank, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'CASH_INFLOW', currency_record.currency,
         account_cashier, account_bank, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'CASH_OUTFLOW', currency_record.currency,
         account_bank, account_cashier, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'CASH_TRANSFER', currency_record.currency,
         account_vault, account_vault, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'OVERAGE', currency_record.currency,
         account_vault, account_overage_income, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'SHORTAGE', currency_record.currency,
         account_shortage_expense, account_vault, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'BANK_DEPOSIT', currency_record.currency,
         account_bank, account_cashier, 'Mapeo por defecto instalado con la integración contable.', system_actor),
        (organization_record.id, NULL, 'BANK_WITHDRAWAL', currency_record.currency,
         account_cashier, account_bank, 'Mapeo por defecto instalado con la integración contable.', system_actor)
      ON CONFLICT DO NOTHING;
    END LOOP;

    INSERT INTO accounting_periods (
      tenant_id, period_start, period_end, status
    ) VALUES (
      organization_record.id,
      date_trunc('month', today)::date,
      (date_trunc('month', today) + interval '1 month' - interval '1 day')::date,
      'OPEN'
    )
    ON CONFLICT (tenant_id, period_start) DO NOTHING;
  END LOOP;
END
$seed$;

-- ---------------------------------------------------------------------------
-- 12. RLS: igual patrón que el resto de Caja.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'accounting_chart_of_accounts',
    'accounting_periods',
    'accounting_operation_mappings',
    'accounting_journal_entries',
    'accounting_journal_lines',
    'accounting_unmapped_operations',
    'accounting_export_batches'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', relation_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (
         tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
       )
       WITH CHECK (
         tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
       )',
      relation_name
    );
  END LOOP;
END
$$;

DROP POLICY IF EXISTS branch_scope_restriction_063 ON accounting_operation_mappings;
CREATE POLICY branch_scope_restriction_063 ON accounting_operation_mappings
  AS RESTRICTIVE
  USING (branch_id IS NULL OR branch_scope_allows_043(branch_id))
  WITH CHECK (branch_id IS NULL OR branch_scope_allows_043(branch_id));

DROP POLICY IF EXISTS branch_scope_restriction_063 ON accounting_journal_entries;
CREATE POLICY branch_scope_restriction_063 ON accounting_journal_entries
  AS RESTRICTIVE
  USING (branch_scope_allows_043(branch_id))
  WITH CHECK (branch_scope_allows_043(branch_id));

DROP POLICY IF EXISTS branch_scope_restriction_063 ON accounting_unmapped_operations;
CREATE POLICY branch_scope_restriction_063 ON accounting_unmapped_operations
  AS RESTRICTIVE
  USING (branch_scope_allows_043(branch_id))
  WITH CHECK (branch_scope_allows_043(branch_id));

DROP POLICY IF EXISTS branch_scope_restriction_063 ON accounting_export_batches;
CREATE POLICY branch_scope_restriction_063 ON accounting_export_batches
  AS RESTRICTIVE
  USING (branch_id IS NULL OR branch_scope_allows_043(branch_id))
  WITH CHECK (branch_id IS NULL OR branch_scope_allows_043(branch_id));

INSERT INTO schema_migrations (version, name)
VALUES (63, 'accounting_integration')
ON CONFLICT (version) DO NOTHING;

COMMIT;
