-- AlgoCrédito 139: períodos con ejercicio y cierre blando, y diario general
-- de partida doble con asientos manuales y saldos de apertura.
--
-- El mayor ya existía y ya era de partida doble: `accounting_journal_entries`
-- y `accounting_journal_lines`, con débito = crédito comprobado al COMMIT
-- contra el importe inmutable del asiento (120), líneas de solo inserción,
-- reverso compensatorio (124) y un hecho contable por asiento (131). Esta
-- migración no crea un segundo diario: completa el que hay.
--
--   1. Períodos. `fiscal_year` (el ejercicio al que pertenece cada mes según
--      el mes de inicio de la empresa, rotulado por el año en que termina) y
--      el estado SOFT_CLOSED: el período deja de admitir asientos operativos
--      y solo acepta asientos manuales y de apertura (y sus reversos). El
--      flujo formal existente sigue siendo el único que cambia el estado:
--      OPEN/REOPENED → SOFT_CLOSED → OPEN/REOPENED, y SOFT_CLOSED → CLOSING →
--      CLOSED. Un período CLOSED no admite ningún asiento.
--
--   2. Asientos. Número secuencial (`entry_number`, monótono por empresa),
--      tipo (OPERATIONAL, MANUAL, OPENING_BALANCE, REVERSAL, CHECKPOINT),
--      módulo de origen, correlación (el reverso hereda la de su original),
--      quién y cuándo lo asentó. Los calcula la base al insertar y no
--      cambian. El diario solo contiene asientos POSTED y REVERSED: un
--      borrador no vive aquí, así que ninguna consulta de saldos puede
--      contarlo por descuido.
--
--   3. Líneas. `debit` y `credit` generadas desde dirección e importe (una y
--      solo una positiva, por construcción), moneda, importe en moneda de la
--      transacción y tipo de cambio (hoy una sola moneda: tipo 1), descripción
--      y dimensiones (sucursal, cliente, préstamo, producto). Las dimensiones
--      de un hecho de préstamo se derivan de su origen; siempre de la misma
--      empresa (claves compuestas).
--
--   4. Asientos manuales y saldos de apertura como documento
--      (`accounting_manual_entries` y sus líneas): DRAFT editable → POSTED por
--      `accounting_post_manual_entry_139`, que en una transacción valida el
--      cuadre, crea el hecho contable, el asiento y sus líneas. Quien lo crea
--      no lo asienta (maker-checker, también en la base). Un saldo de apertura
--      solo toca cuentas de balance (activo, pasivo, patrimonio) y es partida
--      doble como cualquier otro: no hay campo de saldo que editar.
--
--   5. Permisos: `accounting.periods.manage` pasa a llamarse
--      `accounting.period.manage` en los roles existentes.
--
-- No reescribe ningún asiento ni ninguna línea histórica en su contenido
-- contable: solo rellena las columnas nuevas desde lo que ya decían.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE accounting_periods NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_entries NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_lines NO FORCE ROW LEVEL SECURITY;
-- El trigger diferido 131 consulta hechos contables durante el backfill.
-- El propietario debe verlos todos mientras valida el vínculo asiento-hecho.
ALTER TABLE accounting_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_settings NO FORCE ROW LEVEL SECURITY;
ALTER TABLE roles NO FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 1. Permisos: el nombre del plan de trabajo contable.
-- ---------------------------------------------------------------------------
UPDATE roles
   SET permissions = array_replace(permissions, 'accounting.periods.manage', 'accounting.period.manage')
 WHERE 'accounting.periods.manage' = ANY(permissions);

-- ---------------------------------------------------------------------------
-- 2. Períodos: ejercicio y cierre blando.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_fiscal_year_139(p_start_month integer, p_date date)
RETURNS integer AS $$
  SELECT CASE
    WHEN coalesce(p_start_month, 1) = 1 THEN extract(year FROM p_date)::integer
    WHEN extract(month FROM p_date)::integer >= p_start_month THEN extract(year FROM p_date)::integer + 1
    ELSE extract(year FROM p_date)::integer
  END;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

-- SOFT_CLOSED no cabe en los diez caracteres de la 122.
ALTER TABLE accounting_periods ALTER COLUMN status TYPE varchar(12);
ALTER TABLE accounting_period_transitions ALTER COLUMN previous_status TYPE varchar(12);
ALTER TABLE accounting_period_transitions ALTER COLUMN next_status TYPE varchar(12);
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS fiscal_year integer;
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS soft_closed_at timestamptz;
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS soft_closed_by uuid;
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS soft_closed_reason varchar(500);

UPDATE accounting_periods periodo
   SET fiscal_year = accounting_fiscal_year_139(
         coalesce((SELECT ajuste.fiscal_year_start_month FROM accounting_settings ajuste
                    WHERE ajuste.tenant_id = periodo.tenant_id), 1),
         periodo.period_start)
 WHERE fiscal_year IS NULL;
ALTER TABLE accounting_periods ALTER COLUMN fiscal_year SET NOT NULL;

ALTER TABLE accounting_periods DROP CONSTRAINT IF EXISTS accounting_period_status_valid_122;
ALTER TABLE accounting_periods DROP CONSTRAINT IF EXISTS accounting_period_status_valid_139;
ALTER TABLE accounting_periods ADD CONSTRAINT accounting_period_status_valid_139 CHECK (
  status IN ('OPEN', 'SOFT_CLOSED', 'CLOSING', 'CLOSED', 'REOPENED')
);
ALTER TABLE accounting_periods DROP CONSTRAINT IF EXISTS accounting_period_shape_122;
ALTER TABLE accounting_periods DROP CONSTRAINT IF EXISTS accounting_period_shape_139;
ALTER TABLE accounting_periods ADD CONSTRAINT accounting_period_shape_139 CHECK (
  (status = 'OPEN' AND closed_by IS NULL AND closed_at IS NULL AND closed_reason IS NULL
     AND closing_started_at IS NULL AND reopened_at IS NULL AND soft_closed_at IS NULL)
  OR (status = 'SOFT_CLOSED' AND closed_at IS NULL AND closing_started_at IS NULL
     AND soft_closed_at IS NOT NULL AND soft_closed_by IS NOT NULL
     AND length(btrim(soft_closed_reason)) >= 3)
  OR (status = 'CLOSING' AND closed_at IS NULL AND closing_started_at IS NOT NULL
     AND closing_started_by IS NOT NULL)
  OR (status = 'CLOSED' AND closed_by IS NOT NULL AND closed_at IS NOT NULL
     AND length(btrim(closed_reason)) >= 3)
  OR (status = 'REOPENED' AND closed_at IS NULL AND reopened_at IS NOT NULL
     AND reopened_by IS NOT NULL AND length(btrim(reopened_reason)) >= 3 AND reopen_count >= 1
     AND soft_closed_at IS NULL)
);
CREATE INDEX IF NOT EXISTS accounting_periods_fiscal_year_139
  ON accounting_periods (tenant_id, fiscal_year, period_start);

-- El ejercicio de un período nuevo sale de la configuración de la empresa.
CREATE OR REPLACE FUNCTION accounting_period_fiscal_year_139() RETURNS trigger AS $$
BEGIN
  NEW.fiscal_year := public.accounting_fiscal_year_139(
    coalesce((SELECT fiscal_year_start_month FROM public.accounting_settings
               WHERE tenant_id = NEW.tenant_id), 1),
    NEW.period_start);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_period_fiscal_year_139 ON accounting_periods;
CREATE TRIGGER accounting_period_fiscal_year_139
BEFORE INSERT ON accounting_periods
FOR EACH ROW EXECUTE FUNCTION accounting_period_fiscal_year_139();

-- La guarda del período: fechas, ejercicio y rastro no cambian fuera del
-- flujo formal; transiciones con el cierre blando.
CREATE OR REPLACE FUNCTION accounting_period_guard_124() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.period_start <> OLD.period_start
     OR NEW.period_end <> OLD.period_end
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  -- 139: el ejercicio solo lo recalcula el cambio de mes de inicio, y solo
  -- mientras la empresa no tenga asientos ni períodos cerrados.
  IF NEW.fiscal_year IS DISTINCT FROM OLD.fiscal_year
     AND NOT accounting_stack_includes_124('accounting_settings_fiscal_year_139') THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'El ejercicio de un período no se edita.';
  END IF;
  IF NEW.status = OLD.status THEN
    IF NEW.closed_at IS DISTINCT FROM OLD.closed_at
       OR NEW.closed_by IS DISTINCT FROM OLD.closed_by
       OR NEW.closed_reason IS DISTINCT FROM OLD.closed_reason
       OR NEW.reopened_at IS DISTINCT FROM OLD.reopened_at
       OR NEW.reopened_by IS DISTINCT FROM OLD.reopened_by
       OR NEW.reopened_reason IS DISTINCT FROM OLD.reopened_reason
       OR NEW.reopen_count <> OLD.reopen_count
       OR NEW.closing_started_at IS DISTINCT FROM OLD.closing_started_at
       OR NEW.closing_started_by IS DISTINCT FROM OLD.closing_started_by
       OR NEW.soft_closed_at IS DISTINCT FROM OLD.soft_closed_at
       OR NEW.soft_closed_by IS DISTINCT FROM OLD.soft_closed_by
       OR NEW.soft_closed_reason IS DISTINCT FROM OLD.soft_closed_reason THEN
      RAISE EXCEPTION 'ACCOUNTING_PERIOD_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT accounting_stack_includes_124('accounting_period_transition_124') THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El estado de un período solo cambia por el flujo formal, con actor y motivo.';
  END IF;
  IF NOT (
       (OLD.status IN ('OPEN', 'REOPENED') AND NEW.status IN ('CLOSING', 'SOFT_CLOSED'))
    OR (OLD.status = 'SOFT_CLOSED' AND NEW.status IN ('CLOSING', 'OPEN', 'REOPENED'))
    OR (OLD.status = 'CLOSING' AND NEW.status IN ('CLOSED', 'OPEN', 'REOPENED', 'SOFT_CLOSED'))
    OR (OLD.status = 'CLOSED' AND NEW.status = 'REOPENED')
  ) THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_INVALID_TRANSITION'
      USING ERRCODE = 'P0001',
            DETAIL = OLD.status || ' → ' || NEW.status || ' no es una transición del período.';
  END IF;
  IF OLD.status = 'CLOSED' AND NEW.status = 'REOPENED'
     AND (NEW.reopened_reason IS NULL OR length(btrim(NEW.reopened_reason)) < 3) THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_REOPEN_REASON_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- La transición técnica, con el cierre blando y su reapertura.
CREATE OR REPLACE FUNCTION accounting_period_transition_124(
  p_tenant_id uuid, p_period_id uuid, p_next_status character varying, p_actor_id uuid,
  p_reason character varying, p_preflight jsonb DEFAULT '{}'::jsonb
) RETURNS character varying AS $$
DECLARE
  actual accounting_periods%ROWTYPE;
BEGIN
  IF NOT (accounting_stack_includes_124('accounting_period_close_124')
          OR accounting_stack_includes_124('accounting_period_reopen_124')
          OR accounting_stack_includes_124('accounting_period_soft_close_139')
          OR accounting_stack_includes_124('accounting_period_soft_reopen_139')) THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED'
      USING ERRCODE = 'P0001',
            DETAIL = 'La transición técnica solo la invocan el cierre, el cierre blando y las reaperturas formales.';
  END IF;
  SELECT * INTO actual FROM accounting_periods
   WHERE tenant_id = p_tenant_id AND id = p_period_id FOR UPDATE;
  IF actual.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_REASON_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF p_next_status = 'CLOSING' THEN
    UPDATE accounting_periods
       SET status = 'CLOSING', closing_started_at = CURRENT_TIMESTAMP, closing_started_by = p_actor_id
     WHERE tenant_id = p_tenant_id AND id = p_period_id;
  ELSIF p_next_status = 'CLOSED' THEN
    UPDATE accounting_periods
       SET status = 'CLOSED', closed_by = p_actor_id, closed_at = CURRENT_TIMESTAMP,
           closed_reason = p_reason, reopened_at = NULL, reopened_by = NULL, reopened_reason = NULL
     WHERE tenant_id = p_tenant_id AND id = p_period_id;
  ELSIF p_next_status = 'SOFT_CLOSED' THEN
    UPDATE accounting_periods
       SET status = 'SOFT_CLOSED', soft_closed_at = CURRENT_TIMESTAMP, soft_closed_by = p_actor_id,
           soft_closed_reason = p_reason
     WHERE tenant_id = p_tenant_id AND id = p_period_id;
  ELSIF actual.status = 'SOFT_CLOSED' AND p_next_status IN ('OPEN', 'REOPENED') THEN
    -- Deshacer el cierre blando devuelve el período a como estaba.
    UPDATE accounting_periods
       SET status = p_next_status, soft_closed_at = NULL, soft_closed_by = NULL,
           soft_closed_reason = NULL
     WHERE tenant_id = p_tenant_id AND id = p_period_id;
  ELSIF p_next_status = 'REOPENED' THEN
    UPDATE accounting_periods
       SET status = 'REOPENED', reopened_at = CURRENT_TIMESTAMP, reopened_by = p_actor_id,
           reopened_reason = p_reason, reopen_count = reopen_count + 1,
           closed_by = NULL, closed_at = NULL, closed_reason = NULL,
           closing_started_at = NULL, closing_started_by = NULL,
           soft_closed_at = NULL, soft_closed_by = NULL, soft_closed_reason = NULL
     WHERE tenant_id = p_tenant_id AND id = p_period_id;
  ELSE
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_INVALID_TRANSITION' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO accounting_period_transitions
    (tenant_id, period_id, previous_status, next_status, actor_id, reason, preflight)
  VALUES (p_tenant_id, p_period_id, actual.status, p_next_status, p_actor_id, p_reason, coalesce(p_preflight, '{}'::jsonb));
  RETURN p_next_status;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

CREATE OR REPLACE FUNCTION accounting_period_soft_close_139(
  p_tenant_id uuid, p_period_id uuid, p_actor_id uuid, p_reason character varying
) RETURNS character varying AS $$
DECLARE
  actual accounting_periods%ROWTYPE;
BEGIN
  SELECT * INTO actual FROM accounting_periods
   WHERE tenant_id = p_tenant_id AND id = p_period_id FOR UPDATE;
  IF actual.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF actual.status NOT IN ('OPEN', 'REOPENED') THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_INVALID_TRANSITION'
      USING ERRCODE = 'P0001', DETAIL = 'Solo un período abierto se cierra en blando (está ' || actual.status || ').';
  END IF;
  RETURN accounting_period_transition_124(p_tenant_id, p_period_id, 'SOFT_CLOSED', p_actor_id, p_reason, '{}'::jsonb);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

CREATE OR REPLACE FUNCTION accounting_period_soft_reopen_139(
  p_tenant_id uuid, p_period_id uuid, p_actor_id uuid, p_reason character varying
) RETURNS character varying AS $$
DECLARE
  actual accounting_periods%ROWTYPE;
BEGIN
  SELECT * INTO actual FROM accounting_periods
   WHERE tenant_id = p_tenant_id AND id = p_period_id FOR UPDATE;
  IF actual.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF actual.status <> 'SOFT_CLOSED' THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_INVALID_TRANSITION'
      USING ERRCODE = 'P0001', DETAIL = 'El período no está cerrado en blando (está ' || actual.status || ').';
  END IF;
  RETURN accounting_period_transition_124(
    p_tenant_id, p_period_id,
    CASE WHEN actual.reopen_count > 0 AND actual.reopened_at IS NOT NULL THEN 'REOPENED' ELSE 'OPEN' END,
    p_actor_id, p_reason, '{}'::jsonb);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- El cierre formal también parte de un período cerrado en blando: la guarda
-- lo admite (SOFT_CLOSED → CLOSING) y `accounting_period_close_124` no
-- cambia.

-- Mes de inicio del ejercicio: fijo desde el primer asiento o el primer
-- período que deja de estar abierto; mientras tanto, cambiarlo recalcula el
-- ejercicio de los períodos existentes.
CREATE OR REPLACE FUNCTION accounting_settings_guard_138() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_SETTINGS_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'ACCOUNTING_TIMEZONE_INVALID'
      USING ERRCODE = 'P0001', DETAIL = 'Zona horaria desconocida: ' || NEW.timezone;
  END IF;
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'ACCOUNTING_SETTINGS_LOCKED' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.initialized_at IS NOT NULL AND (
       NEW.accounting_profile IS DISTINCT FROM OLD.accounting_profile
       OR NEW.template_edition IS DISTINCT FROM OLD.template_edition
       OR NEW.initialized_at IS DISTINCT FROM OLD.initialized_at
       OR NEW.initialized_by IS DISTINCT FROM OLD.initialized_by
     ) THEN
    RAISE EXCEPTION 'ACCOUNTING_SETTINGS_LOCKED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El perfil contable y la edición aplicada no cambian después de inicializar.';
  END IF;
  IF (NEW.base_currency IS DISTINCT FROM OLD.base_currency
      OR NEW.timezone IS DISTINCT FROM OLD.timezone
      OR NEW.fiscal_year_start_month IS DISTINCT FROM OLD.fiscal_year_start_month)
     AND (
       EXISTS (SELECT 1 FROM public.accounting_journal_entries WHERE tenant_id = OLD.tenant_id)
       OR (NEW.fiscal_year_start_month IS DISTINCT FROM OLD.fiscal_year_start_month AND EXISTS (
         SELECT 1 FROM public.accounting_periods WHERE tenant_id = OLD.tenant_id AND status <> 'OPEN'))
     ) THEN
    RAISE EXCEPTION 'ACCOUNTING_SETTINGS_LOCKED'
      USING ERRCODE = 'P0001',
            DETAIL = 'La moneda base, la zona horaria y el inicio del ejercicio no cambian cuando ya hay asientos o períodos cerrados.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- SECURITY DEFINER: el rol de la aplicación no actualiza períodos (124); este
-- recálculo, que la guarda del período solo admite desde aquí, sí.
CREATE OR REPLACE FUNCTION accounting_settings_fiscal_year_139() RETURNS trigger AS $$
BEGIN
  IF NEW.fiscal_year_start_month IS DISTINCT FROM OLD.fiscal_year_start_month THEN
    UPDATE public.accounting_periods
       SET fiscal_year = public.accounting_fiscal_year_139(NEW.fiscal_year_start_month, period_start)
     WHERE tenant_id = NEW.tenant_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_settings_fiscal_year_139 ON accounting_settings;
CREATE TRIGGER accounting_settings_fiscal_year_139
AFTER UPDATE ON accounting_settings
FOR EACH ROW EXECUTE FUNCTION accounting_settings_fiscal_year_139();

-- ---------------------------------------------------------------------------
-- 3. Vocabulario: asientos manuales y de apertura como hechos formales.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_128;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_139;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_operation_valid_139 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_SHORTAGE', 'CASHIER_OVERAGE',
  'OFFICER_SHORTAGE', 'OFFICER_OVERAGE', 'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD',
  'LOAN_DISBURSEMENT_CASH', 'LOAN_WORKOUT', 'PAYROLL_ACCRUAL',
  'LOAN_BRANCH_TRANSFER', 'LOAN_PAYMENT_RECLASSIFICATION',
  'CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT', 'LEGACY_CASH_REGULARIZATION',
  'MANUAL_JOURNAL', 'OPENING_BALANCE'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_128;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_139;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_operation_valid_139 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_CLOSURE', 'VAULT_CLOSURE',
  'CASHIER_SHORTAGE', 'CASHIER_OVERAGE', 'OFFICER_SHORTAGE', 'OFFICER_OVERAGE',
  'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD', 'LOAN_DISBURSEMENT_CASH',
  'LOAN_WORKOUT', 'PAYROLL_ACCRUAL', 'LOAN_BRANCH_TRANSFER', 'LOAN_PAYMENT_RECLASSIFICATION',
  'CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT', 'LEGACY_CASH_REGULARIZATION',
  'MANUAL_JOURNAL', 'OPENING_BALANCE'
));
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_128;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_139;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_source_valid_139 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization',
  'accounting_manual_entry'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_128;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_139;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_source_valid_139 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'cash_session_closure', 'cash_vault_day', 'cash_officer_custody',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization',
  'accounting_manual_entry'
));

-- ---------------------------------------------------------------------------
-- 4. Documento de asiento manual (y de apertura): el borrador vive aquí, no
--    en el diario.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_manual_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  entry_type varchar(20) NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'DRAFT',
  accounting_date date NOT NULL,
  description varchar(500) NOT NULL,
  currency char(3) NOT NULL,
  correlation_id uuid,
  idempotency_key uuid NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  posted_by uuid,
  posted_at timestamptz,
  journal_entry_id uuid,
  canceled_by uuid,
  canceled_at timestamptz,
  cancel_reason varchar(500),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT accounting_manual_entry_type_valid_139 CHECK (entry_type IN ('MANUAL', 'OPENING_BALANCE')),
  CONSTRAINT accounting_manual_entry_status_valid_139 CHECK (status IN ('DRAFT', 'POSTED', 'CANCELED')),
  CONSTRAINT accounting_manual_entry_currency_valid_139 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT accounting_manual_entry_description_valid_139 CHECK (length(btrim(description)) >= 3),
  -- Maker-checker: quien crea no asienta.
  CONSTRAINT accounting_manual_entry_shape_139 CHECK (
    (status = 'DRAFT' AND journal_entry_id IS NULL AND posted_by IS NULL AND posted_at IS NULL
       AND canceled_at IS NULL AND canceled_by IS NULL)
    OR (status = 'POSTED' AND journal_entry_id IS NOT NULL AND posted_by IS NOT NULL
       AND posted_at IS NOT NULL AND posted_by <> created_by AND canceled_at IS NULL)
    OR (status = 'CANCELED' AND journal_entry_id IS NULL AND posted_at IS NULL
       AND canceled_at IS NOT NULL AND canceled_by IS NOT NULL AND length(btrim(cancel_reason)) >= 3)
  ),
  CONSTRAINT accounting_manual_entry_branch_fk_139
    FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_manual_entry_journal_fk_139
    FOREIGN KEY (tenant_id, journal_entry_id)
    REFERENCES accounting_journal_entries (tenant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS accounting_manual_entry_one_journal_139
  ON accounting_manual_entries (tenant_id, journal_entry_id) WHERE journal_entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS accounting_manual_entries_status_139
  ON accounting_manual_entries (tenant_id, status, accounting_date);

CREATE TABLE IF NOT EXISTS accounting_manual_entry_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  manual_entry_id uuid NOT NULL,
  line_number integer NOT NULL,
  account_id uuid NOT NULL,
  debit numeric(18,2) NOT NULL DEFAULT 0,
  credit numeric(18,2) NOT NULL DEFAULT 0,
  currency char(3) NOT NULL,
  transaction_amount numeric(18,2) NOT NULL,
  exchange_rate numeric(18,8) NOT NULL DEFAULT 1,
  description varchar(500),
  branch_id uuid,
  client_id uuid,
  loan_id uuid,
  loan_product_id uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, manual_entry_id, line_number),
  CONSTRAINT accounting_manual_line_amounts_139 CHECK (
    debit >= 0 AND credit >= 0 AND ((debit > 0) <> (credit > 0))
  ),
  CONSTRAINT accounting_manual_line_fx_139 CHECK (
    exchange_rate = 1 AND transaction_amount = debit + credit
  ),
  CONSTRAINT accounting_manual_line_currency_valid_139 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT accounting_manual_line_entry_fk_139
    FOREIGN KEY (tenant_id, manual_entry_id)
    REFERENCES accounting_manual_entries (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_manual_line_account_fk_139
    FOREIGN KEY (tenant_id, account_id)
    REFERENCES accounting_chart_of_accounts (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_manual_line_branch_fk_139
    FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_manual_line_client_fk_139
    FOREIGN KEY (tenant_id, client_id) REFERENCES clients (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_manual_line_loan_fk_139
    FOREIGN KEY (tenant_id, loan_id) REFERENCES loans (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_manual_line_product_fk_139
    FOREIGN KEY (tenant_id, loan_product_id) REFERENCES loan_products (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS accounting_manual_lines_by_entry_139
  ON accounting_manual_entry_lines (tenant_id, manual_entry_id);

DO $$
DECLARE
  tabla text;
BEGIN
  FOREACH tabla IN ARRAY ARRAY['accounting_manual_entries', 'accounting_manual_entry_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tabla);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tabla);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tabla);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (tenant_id = (SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid))
         WITH CHECK (tenant_id = (SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid))',
      tabla);
  END LOOP;
END $$;
DROP POLICY IF EXISTS branch_scope_restriction_139 ON accounting_manual_entries;
CREATE POLICY branch_scope_restriction_139 ON accounting_manual_entries
  AS RESTRICTIVE
  USING (
    (SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
    OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
    OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[])
  )
  WITH CHECK (
    (SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
    OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
    OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[])
  );

/*
 * El documento: un borrador se edita; asentado o anulado ya no. Solo la
 * función de posteo lo pasa a POSTED. No se borra: se anula.
 */
CREATE OR REPLACE FUNCTION accounting_manual_entry_guard_139() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_CANNOT_BE_DELETED'
      USING ERRCODE = 'P0001', DETAIL = 'Un asiento manual no se borra: se anula (borrador) o se reversa (asentado).';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_IMMUTABLE'
        USING ERRCODE = 'P0001', DETAIL = 'Un asiento manual nace en borrador.';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.created_by <> OLD.created_by
     OR NEW.created_at <> OLD.created_at OR NEW.idempotency_key <> OLD.idempotency_key THEN
    RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Un asiento manual ' || OLD.status || ' no cambia: se corrige con un reverso.';
  END IF;
  IF NEW.status = 'POSTED' AND NOT accounting_stack_includes_124('accounting_post_manual_entry_139') THEN
    RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_POSTING_REQUIRED'
      USING ERRCODE = 'P0001', DETAIL = 'Un asiento manual solo se asienta por su función de posteo.';
  END IF;
  NEW.version := OLD.version + 1;
  NEW.updated_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_manual_entry_guard_139 ON accounting_manual_entries;
CREATE TRIGGER accounting_manual_entry_guard_139
BEFORE INSERT OR UPDATE OR DELETE ON accounting_manual_entries
FOR EACH ROW EXECUTE FUNCTION accounting_manual_entry_guard_139();

/*
 * Las líneas de un borrador: solo mientras el documento sea borrador (se
 * toma su fila, así una edición y un posteo simultáneos se ordenan), con
 * cuentas activas y posteables de la empresa, fuera de los subledgers (salvo
 * el banco en un saldo de apertura) y, en una apertura, solo de balance.
 */
CREATE OR REPLACE FUNCTION accounting_manual_line_guard_139() RETURNS trigger AS $$
DECLARE
  documento public.accounting_manual_entries%ROWTYPE;
  cuenta record;
  fila record;
BEGIN
  IF TG_OP = 'DELETE' THEN fila := OLD; ELSE fila := NEW; END IF;
  SELECT * INTO documento FROM public.accounting_manual_entries
   WHERE tenant_id = fila.tenant_id AND id = fila.manual_entry_id FOR UPDATE;
  IF documento.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF documento.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Las líneas de un asiento ' || documento.status || ' no cambian.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF NEW.manual_entry_id <> coalesce(OLD.manual_entry_id, NEW.manual_entry_id) THEN
    RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.currency <> documento.currency THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_CURRENCY_MISMATCH'
      USING ERRCODE = 'P0001', DETAIL = 'Las líneas usan la moneda del asiento (' || documento.currency || ').';
  END IF;
  SELECT code, is_active, allows_posting, controlled_by, account_type INTO cuenta
    FROM public.accounting_chart_of_accounts
   WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id;
  IF NOT cuenta.is_active THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_INACTIVE'
      USING ERRCODE = 'P0001', DETAIL = 'La cuenta ' || cuenta.code || ' está inactiva.';
  END IF;
  IF NOT cuenta.allows_posting THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_NOT_POSTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'La cuenta ' || cuenta.code || ' no admite líneas.';
  END IF;
  IF cuenta.controlled_by IS NOT NULL
     AND NOT (cuenta.controlled_by = 'BANK' AND documento.entry_type = 'OPENING_BALANCE') THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED'
      USING ERRCODE = 'P0001',
            DETAIL = 'La cuenta ' || cuenta.code || ' la administra el subledger ' || cuenta.controlled_by || '.';
  END IF;
  IF documento.entry_type = 'OPENING_BALANCE' AND cuenta.account_type NOT IN ('ASSET', 'LIABILITY', 'EQUITY') THEN
    RAISE EXCEPTION 'ACCOUNTING_OPENING_BALANCE_ACCOUNT_INVALID'
      USING ERRCODE = 'P0001',
            DETAIL = 'Un saldo de apertura solo usa cuentas de balance; ' || cuenta.code || ' es de resultados.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_manual_line_guard_139 ON accounting_manual_entry_lines;
CREATE TRIGGER accounting_manual_line_guard_139
BEFORE INSERT OR UPDATE OR DELETE ON accounting_manual_entry_lines
FOR EACH ROW EXECUTE FUNCTION accounting_manual_line_guard_139();

-- El documento es un origen formal: el hecho y el asiento lo prueban.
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
    ELSE false
  END;
END;
$$ LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 5. Asientos: número, tipo, módulo, correlación y quién asentó.
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS accounting_journal_entry_number_seq AS bigint;
ALTER TABLE accounting_journal_entries ADD COLUMN IF NOT EXISTS entry_number bigint;
ALTER TABLE accounting_journal_entries ADD COLUMN IF NOT EXISTS entry_type varchar(20);
ALTER TABLE accounting_journal_entries ADD COLUMN IF NOT EXISTS source_module varchar(20);
ALTER TABLE accounting_journal_entries ADD COLUMN IF NOT EXISTS correlation_id uuid;
ALTER TABLE accounting_journal_entries ADD COLUMN IF NOT EXISTS posted_by uuid;
ALTER TABLE accounting_journal_entries ADD COLUMN IF NOT EXISTS posted_at timestamptz;

CREATE OR REPLACE FUNCTION accounting_entry_type_139(
  p_entry_kind text, p_operation_type text, p_reversal_of uuid
) RETURNS varchar AS $$
  SELECT CASE
    WHEN p_entry_kind = 'CHECKPOINT' THEN 'CHECKPOINT'
    WHEN p_reversal_of IS NOT NULL THEN 'REVERSAL'
    WHEN p_operation_type = 'MANUAL_JOURNAL' THEN 'MANUAL'
    WHEN p_operation_type = 'OPENING_BALANCE' THEN 'OPENING_BALANCE'
    ELSE 'OPERATIONAL'
  END::varchar;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

CREATE OR REPLACE FUNCTION accounting_source_module_139(p_source_type text) RETURNS varchar AS $$
  SELECT CASE
    WHEN p_source_type = 'payment' THEN 'PAYMENTS'
    WHEN p_source_type LIKE 'loan\_%' THEN 'LOANS'
    WHEN p_source_type LIKE 'cash\_%' THEN 'CASH'
    WHEN p_source_type = 'payroll_period' THEN 'PAYROLL'
    WHEN p_source_type = 'accounting_manual_entry' THEN 'ACCOUNTING'
    ELSE 'OTHER'
  END::varchar;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

-- Relleno, en el orden en que se asentaron.
UPDATE accounting_journal_entries asiento
   SET entry_number = numerado.numero
  FROM (
    SELECT id, nextval('accounting_journal_entry_number_seq') AS numero
      FROM (SELECT id FROM accounting_journal_entries ORDER BY created_at, id) ordenado
  ) numerado
 WHERE asiento.id = numerado.id AND asiento.entry_number IS NULL;
UPDATE accounting_journal_entries
   SET entry_type = accounting_entry_type_139(entry_kind, operation_type, reversal_of_entry_id),
       source_module = accounting_source_module_139(source_type),
       posted_by = coalesce(posted_by, created_by),
       posted_at = coalesce(posted_at, created_at)
 WHERE entry_type IS NULL;
-- La correlación: cada original se correlaciona consigo mismo; su reverso, con él.
UPDATE accounting_journal_entries SET correlation_id = id
 WHERE correlation_id IS NULL AND reversal_of_entry_id IS NULL;
UPDATE accounting_journal_entries reverso
   SET correlation_id = original.correlation_id
  FROM accounting_journal_entries original
 WHERE reverso.correlation_id IS NULL AND reverso.reversal_of_entry_id IS NOT NULL
   AND original.tenant_id = reverso.tenant_id AND original.id = reverso.reversal_of_entry_id;

-- Ejecuta eventos de constraints diferidos de los UPDATE antes de los ALTER.
-- PostgreSQL no permite alterar una tabla mientras mantiene esos eventos pendientes.
SET CONSTRAINTS ALL IMMEDIATE;

ALTER TABLE accounting_journal_entries ALTER COLUMN entry_number SET NOT NULL;
ALTER TABLE accounting_journal_entries ALTER COLUMN entry_type SET NOT NULL;
ALTER TABLE accounting_journal_entries ALTER COLUMN source_module SET NOT NULL;
ALTER TABLE accounting_journal_entries ALTER COLUMN correlation_id SET NOT NULL;
ALTER TABLE accounting_journal_entries ALTER COLUMN posted_by SET NOT NULL;
ALTER TABLE accounting_journal_entries ALTER COLUMN posted_at SET NOT NULL;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_type_valid_139;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_type_valid_139 CHECK (
  entry_type IN ('OPERATIONAL', 'MANUAL', 'OPENING_BALANCE', 'REVERSAL', 'CHECKPOINT')
);
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_module_valid_139;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_module_valid_139 CHECK (
  source_module IN ('PAYMENTS', 'LOANS', 'CASH', 'PAYROLL', 'ACCOUNTING', 'OTHER')
);
CREATE UNIQUE INDEX IF NOT EXISTS accounting_entry_number_139
  ON accounting_journal_entries (tenant_id, entry_number);
CREATE INDEX IF NOT EXISTS accounting_entries_by_date_number_139
  ON accounting_journal_entries (tenant_id, operational_date, entry_number);
CREATE INDEX IF NOT EXISTS accounting_entries_by_correlation_139
  ON accounting_journal_entries (tenant_id, correlation_id);

/*
 * Los campos del diario los fija la base al asentar: número de la
 * secuencia, tipo y módulo desde el hecho, correlación (heredada del original
 * en un reverso) y quién/cuándo. Nada de lo que envíe quien escribe los
 * sustituye.
 */
CREATE OR REPLACE FUNCTION accounting_entry_ledger_fields_139() RETURNS trigger AS $$
DECLARE
  original_correlation uuid;
BEGIN
  NEW.entry_number := nextval('public.accounting_journal_entry_number_seq');
  NEW.entry_type := public.accounting_entry_type_139(NEW.entry_kind, NEW.operation_type, NEW.reversal_of_entry_id);
  NEW.source_module := public.accounting_source_module_139(NEW.source_type);
  NEW.posted_by := coalesce(NEW.posted_by, NEW.created_by);
  NEW.posted_at := CURRENT_TIMESTAMP;
  IF NEW.reversal_of_entry_id IS NOT NULL THEN
    SELECT correlation_id INTO original_correlation FROM public.accounting_journal_entries
     WHERE tenant_id = NEW.tenant_id AND id = NEW.reversal_of_entry_id;
    NEW.correlation_id := coalesce(original_correlation, NEW.correlation_id, NEW.id);
  ELSE
    NEW.correlation_id := coalesce(NEW.correlation_id, NEW.id);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_entry_ledger_fields_139 ON accounting_journal_entries;
CREATE TRIGGER accounting_entry_ledger_fields_139
BEFORE INSERT ON accounting_journal_entries
FOR EACH ROW EXECUTE FUNCTION accounting_entry_ledger_fields_139();

CREATE OR REPLACE FUNCTION accounting_entry_ledger_immutable_139() RETURNS trigger AS $$
BEGIN
  IF NEW.entry_number <> OLD.entry_number
     OR NEW.entry_type <> OLD.entry_type
     OR NEW.source_module <> OLD.source_module
     OR NEW.correlation_id <> OLD.correlation_id
     OR NEW.posted_by <> OLD.posted_by
     OR NEW.posted_at <> OLD.posted_at THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Número, tipo, origen, correlación y posteo de un asiento no cambian.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_entry_ledger_immutable_139 ON accounting_journal_entries;
CREATE TRIGGER accounting_entry_ledger_immutable_139
BEFORE UPDATE ON accounting_journal_entries
FOR EACH ROW EXECUTE FUNCTION accounting_entry_ledger_immutable_139();

/*
 * Qué período acepta qué asiento. OPEN/REOPENED, todos. SOFT_CLOSED, solo los
 * manuales y de apertura (y sus reversos, que llevan el mismo tipo de
 * operación). CLOSING y CLOSED, ninguno.
 */
CREATE OR REPLACE FUNCTION accounting_period_accepts_139(p_status text, p_operation_type text)
RETURNS boolean AS $$
  SELECT p_status IN ('OPEN', 'REOPENED')
      OR (p_status = 'SOFT_CLOSED' AND p_operation_type IN ('MANUAL_JOURNAL', 'OPENING_BALANCE'));
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

CREATE OR REPLACE FUNCTION accounting_entry_insert_guard_124() RETURNS trigger AS $$
DECLARE
  periodo public.accounting_periods%ROWTYPE;
  original record;
  evento record;
BEGIN
  SELECT * INTO periodo FROM public.accounting_periods WHERE tenant_id = NEW.tenant_id AND id = NEW.period_id;
  IF periodo.id IS NULL OR NOT public.accounting_period_accepts_139(periodo.status, NEW.operation_type) THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_CLOSED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El período contable del asiento está ' || coalesce(periodo.status, 'ausente') || '.';
  END IF;
  IF NOT accounting_source_exists_124(NEW.tenant_id, NEW.source_type, NEW.source_id) THEN
    RAISE EXCEPTION 'ACCOUNTING_SOURCE_NOT_FOUND'
      USING ERRCODE = 'P0001',
            DETAIL = 'El asiento ' || NEW.source_type || ' no tiene un hecho de negocio con ese identificador.';
  END IF;
  IF NEW.operational_date < periodo.period_start OR NEW.operational_date > periodo.period_end THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_PERIOD_MISMATCH'
      USING ERRCODE = 'P0001',
            DETAIL = 'La fecha operativa ' || NEW.operational_date || ' no pertenece al período ' || periodo.period_start || ' – ' || periodo.period_end || '.';
  END IF;
  IF NEW.status <> 'POSTED' OR NEW.reversed_by_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Un asiento nace POSTED y sin reverso.';
  END IF;
  IF NEW.reversal_of_entry_id IS NOT NULL THEN
    SELECT * INTO original FROM public.accounting_journal_entries
     WHERE tenant_id = NEW.tenant_id AND id = NEW.reversal_of_entry_id;
    IF original.id IS NULL OR original.status <> 'POSTED' OR original.entry_kind <> 'POSTING'
       OR original.amount <> NEW.amount OR original.currency <> NEW.currency THEN
      RAISE EXCEPTION 'ACCOUNTING_ENTRY_REVERSAL_INVALID'
        USING ERRCODE = 'P0001', DETAIL = 'El reverso tiene que apuntar a un asiento POSTED del mismo importe.';
    END IF;
    SELECT * INTO evento FROM public.accounting_events WHERE tenant_id = NEW.tenant_id AND id = NEW.event_id;
    IF evento.id IS NULL OR evento.reversal_of_event_id IS DISTINCT FROM original.event_id THEN
      RAISE EXCEPTION 'ACCOUNTING_ENTRY_REVERSAL_INVALID'
        USING ERRCODE = 'P0001', DETAIL = 'El hecho del reverso tiene que ser el reverso del hecho del original.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- El hecho contable acepta la misma política de períodos que su asiento.
CREATE OR REPLACE FUNCTION accounting_event_insert_guard_124() RETURNS trigger AS $$
DECLARE
  periodo record;
  traspaso public.cash_transfers%ROWTYPE;
BEGIN
  IF NEW.operation_type = 'LOAN_PAYMENT_RECLASSIFICATION' THEN
    RAISE EXCEPTION 'ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED'
      USING ERRCODE = 'P0001',
            DETAIL = 'La reclasificación de cobros anteriores a la 120 solo la escribió su migración.';
  END IF;
  IF NOT accounting_source_exists_124(NEW.tenant_id, NEW.source_type, NEW.source_id) THEN
    RAISE EXCEPTION 'ACCOUNTING_SOURCE_NOT_FOUND'
      USING ERRCODE = 'P0001',
            DETAIL = 'El hecho contable ' || NEW.source_type || ' no tiene un hecho de negocio con ese identificador.';
  END IF;
  -- 139: un asiento manual solo nace de su documento, por su función de posteo.
  IF NEW.source_type = 'accounting_manual_entry' AND NEW.reversal_of_event_id IS NULL
     AND NOT accounting_stack_includes_124('accounting_post_manual_entry_139') THEN
    RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_POSTING_REQUIRED'
      USING ERRCODE = 'P0001', DETAIL = 'Un asiento manual solo se asienta por su función de posteo.';
  END IF;
  IF (NEW.source_type = 'accounting_manual_entry') <> (NEW.operation_type IN ('MANUAL_JOURNAL', 'OPENING_BALANCE')) THEN
    RAISE EXCEPTION 'ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED'
      USING ERRCODE = 'P0001', DETAIL = 'Los asientos manuales y de apertura nacen solo de su documento.';
  END IF;

  IF NEW.source_type = 'cash_transfer' AND NEW.reversal_of_event_id IS NULL THEN
    SELECT * INTO traspaso FROM public.cash_transfers
     WHERE tenant_id = NEW.tenant_id AND id = NEW.source_id;
    IF NEW.operation_type NOT IN ('CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT') THEN
      RAISE EXCEPTION 'ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED'
        USING ERRCODE = 'P0001',
              DETAIL = 'Un traspaso solo produce su despacho y su recepción; ' || NEW.operation_type || ' no es un tramo suyo.';
    END IF;
    IF NEW.operation_type = 'CASH_TRANSFER_DISPATCH' THEN
      IF traspaso.dispatched_at IS NULL THEN
        RAISE EXCEPTION 'ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED'
          USING ERRCODE = 'P0001',
                DETAIL = 'El despacho no se contabiliza antes de despacharse el traspaso.';
      END IF;
      IF NOT cash_transfer_dispatch_evidence_130(NEW.tenant_id, NEW.source_id) THEN
        RAISE EXCEPTION 'ACCOUNTING_TRANSFER_EVIDENCE_MISSING'
          USING ERRCODE = 'P0001',
                DETAIL = 'El despacho no tiene registrada la salida física de efectivo de la custodia de origen.';
      END IF;
    END IF;
    IF NEW.operation_type = 'CASH_TRANSFER_RECEIPT' THEN
      IF traspaso.received_at IS NULL THEN
        RAISE EXCEPTION 'ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED'
          USING ERRCODE = 'P0001',
                DETAIL = 'La recepción no se contabiliza antes de recibirse el traspaso.';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.accounting_events despacho
         WHERE despacho.tenant_id = NEW.tenant_id AND despacho.source_type = 'cash_transfer'
           AND despacho.source_id = NEW.source_id AND despacho.reversal_of_event_id IS NULL
           AND despacho.operation_type = 'CASH_TRANSFER_DISPATCH' AND despacho.status <> 'CANCELED'
      ) THEN
        RAISE EXCEPTION 'ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED'
          USING ERRCODE = 'P0001',
                DETAIL = 'La recepción sale del tránsito: sin el despacho contabilizado no hay de dónde sacarla.';
      END IF;
    END IF;
  END IF;

  SELECT * INTO periodo FROM accounting_period_for_date_124(NEW.tenant_id, NEW.business_date);
  IF periodo.period_status IS NULL OR NOT public.accounting_period_accepts_139(periodo.period_status, NEW.operation_type) THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_CLOSED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El período contable de la fecha del hecho está ' || coalesce(periodo.period_status, 'ausente') || '.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 6. Líneas: débito/crédito, moneda, tipo de cambio, descripción y
--    dimensiones.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_journal_lines
  ADD COLUMN IF NOT EXISTS debit numeric(18,2)
    GENERATED ALWAYS AS (CASE WHEN direction = 'DEBIT' THEN amount ELSE 0 END) STORED;
ALTER TABLE accounting_journal_lines
  ADD COLUMN IF NOT EXISTS credit numeric(18,2)
    GENERATED ALWAYS AS (CASE WHEN direction = 'CREDIT' THEN amount ELSE 0 END) STORED;
ALTER TABLE accounting_journal_lines ADD COLUMN IF NOT EXISTS currency char(3);
ALTER TABLE accounting_journal_lines ADD COLUMN IF NOT EXISTS transaction_amount numeric(18,2);
ALTER TABLE accounting_journal_lines ADD COLUMN IF NOT EXISTS exchange_rate numeric(18,8);
ALTER TABLE accounting_journal_lines ADD COLUMN IF NOT EXISTS description varchar(500);
ALTER TABLE accounting_journal_lines ADD COLUMN IF NOT EXISTS client_id uuid;
ALTER TABLE accounting_journal_lines ADD COLUMN IF NOT EXISTS loan_id uuid;
ALTER TABLE accounting_journal_lines ADD COLUMN IF NOT EXISTS loan_product_id uuid;

-- Relleno administrativo de columnas nuevas: el contenido contable (cuenta,
-- dirección, importe, sucursal) no cambia. Las guardas de solo inserción se
-- suspenden solo para este UPDATE.
ALTER TABLE accounting_journal_lines DISABLE TRIGGER accounting_line_no_update_063;
UPDATE accounting_journal_lines linea
   SET currency = asiento.currency, transaction_amount = linea.amount, exchange_rate = 1
  FROM accounting_journal_entries asiento
 WHERE asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
   AND linea.currency IS NULL;
UPDATE accounting_journal_lines linea
   SET loan_id = origen.loan_id
  FROM accounting_journal_entries asiento
  JOIN LATERAL (
    SELECT CASE asiento.source_type
      WHEN 'payment' THEN (SELECT p.loan_id FROM payments p WHERE p.tenant_id = asiento.tenant_id AND p.id = asiento.source_id)
      WHEN 'loan_disbursement' THEN (SELECT d.loan_id FROM loan_disbursements d WHERE d.tenant_id = asiento.tenant_id AND d.id = asiento.source_id)
      WHEN 'loan_branch_transfer' THEN (SELECT t.loan_id FROM loan_branch_transfers t WHERE t.tenant_id = asiento.tenant_id AND t.id = asiento.source_id)
      ELSE NULL END AS loan_id
  ) origen ON true
 WHERE asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
   AND linea.loan_id IS NULL AND origen.loan_id IS NOT NULL;
UPDATE accounting_journal_lines linea
   SET client_id = prestamo.client_id, loan_product_id = prestamo.product_id
  FROM loans prestamo
 WHERE prestamo.tenant_id = linea.tenant_id AND prestamo.id = linea.loan_id
   AND linea.client_id IS NULL;
ALTER TABLE accounting_journal_lines ENABLE TRIGGER accounting_line_no_update_063;

ALTER TABLE accounting_journal_lines ALTER COLUMN currency SET NOT NULL;
ALTER TABLE accounting_journal_lines ALTER COLUMN transaction_amount SET NOT NULL;
ALTER TABLE accounting_journal_lines ALTER COLUMN exchange_rate SET NOT NULL;
ALTER TABLE accounting_journal_lines DROP CONSTRAINT IF EXISTS accounting_line_debit_xor_credit_139;
ALTER TABLE accounting_journal_lines ADD CONSTRAINT accounting_line_debit_xor_credit_139 CHECK (
  debit >= 0 AND credit >= 0 AND ((debit > 0) <> (credit > 0))
);
ALTER TABLE accounting_journal_lines DROP CONSTRAINT IF EXISTS accounting_line_fx_139;
ALTER TABLE accounting_journal_lines ADD CONSTRAINT accounting_line_fx_139 CHECK (
  currency ~ '^[A-Z]{3}$' AND exchange_rate = 1 AND transaction_amount = amount
);
ALTER TABLE accounting_journal_lines DROP CONSTRAINT IF EXISTS accounting_line_client_fk_139;
ALTER TABLE accounting_journal_lines ADD CONSTRAINT accounting_line_client_fk_139
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients (tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE accounting_journal_lines DROP CONSTRAINT IF EXISTS accounting_line_loan_fk_139;
ALTER TABLE accounting_journal_lines ADD CONSTRAINT accounting_line_loan_fk_139
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans (tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE accounting_journal_lines DROP CONSTRAINT IF EXISTS accounting_line_product_fk_139;
ALTER TABLE accounting_journal_lines ADD CONSTRAINT accounting_line_product_fk_139
  FOREIGN KEY (tenant_id, loan_product_id) REFERENCES loan_products (tenant_id, id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS accounting_lines_by_loan_139
  ON accounting_journal_lines (tenant_id, loan_id) WHERE loan_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS accounting_lines_by_client_139
  ON accounting_journal_lines (tenant_id, client_id) WHERE client_id IS NOT NULL;

/*
 * Al insertar una línea: moneda y tipo de cambio del asiento (una sola moneda
 * por asiento en esta fase), y dimensiones de préstamo derivadas del origen
 * cuando el hecho es de un préstamo.
 */
CREATE OR REPLACE FUNCTION accounting_line_ledger_fields_139() RETURNS trigger AS $$
DECLARE
  asiento record;
  prestamo record;
BEGIN
  SELECT currency, source_type, source_id INTO asiento FROM public.accounting_journal_entries
   WHERE tenant_id = NEW.tenant_id AND id = NEW.entry_id;
  NEW.currency := coalesce(NEW.currency, asiento.currency);
  IF NEW.currency <> asiento.currency THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_CURRENCY_MISMATCH'
      USING ERRCODE = 'P0001', DETAIL = 'Una línea usa la moneda de su asiento (' || asiento.currency || ').';
  END IF;
  NEW.transaction_amount := coalesce(NEW.transaction_amount, NEW.amount);
  NEW.exchange_rate := coalesce(NEW.exchange_rate, 1);
  IF NEW.loan_id IS NULL THEN
    NEW.loan_id := CASE asiento.source_type
      WHEN 'payment' THEN (SELECT p.loan_id FROM public.payments p WHERE p.tenant_id = NEW.tenant_id AND p.id = asiento.source_id)
      WHEN 'loan_disbursement' THEN (SELECT d.loan_id FROM public.loan_disbursements d WHERE d.tenant_id = NEW.tenant_id AND d.id = asiento.source_id)
      WHEN 'loan_branch_transfer' THEN (SELECT t.loan_id FROM public.loan_branch_transfers t WHERE t.tenant_id = NEW.tenant_id AND t.id = asiento.source_id)
      ELSE NULL END;
  END IF;
  IF NEW.loan_id IS NOT NULL AND (NEW.client_id IS NULL OR NEW.loan_product_id IS NULL) THEN
    SELECT client_id, product_id INTO prestamo FROM public.loans
     WHERE tenant_id = NEW.tenant_id AND id = NEW.loan_id;
    NEW.client_id := coalesce(NEW.client_id, prestamo.client_id);
    NEW.loan_product_id := coalesce(NEW.loan_product_id, prestamo.product_id);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_line_a_ledger_fields_139 ON accounting_journal_lines;
CREATE TRIGGER accounting_line_a_ledger_fields_139
BEFORE INSERT ON accounting_journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting_line_ledger_fields_139();

-- Las cuentas controladas: el banco admite su saldo de apertura, que no pasa
-- por ningún subledger; caja y cartera, nunca un asiento manual.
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
          'cash_legacy_regularization'))
       OR (cuenta.controlled_by = 'LOANS' AND origen NOT IN ('payment', 'loan_disbursement', 'loan_workout', 'loan_branch_transfer'))
       OR (cuenta.controlled_by = 'BANK' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'payment', 'loan_disbursement')
          AND NOT (origen = 'accounting_manual_entry' AND operacion = 'OPENING_BALANCE')) THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || cuenta.code || ' la administra el subledger '
                       || cuenta.controlled_by || ': solo sus hechos la mueven.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 7. Posteo de un asiento manual: una transacción, todo o nada.
-- ---------------------------------------------------------------------------
/*
 * Toma el documento (FOR UPDATE: dos posteos o una edición simultánea se
 * ordenan), comprueba maker-checker y cuadre, y crea hecho, asiento y líneas
 * por el mismo camino que cualquier hecho de negocio: las guardas de período,
 * origen, cuenta, subledger y cuadre al COMMIT se aplican igual. Idempotente:
 * un documento ya asentado devuelve su asiento.
 *
 * SECURITY INVOKER: con la RLS de la empresa y el alcance de sucursal de
 * quien asienta.
 */
CREATE OR REPLACE FUNCTION accounting_post_manual_entry_139(
  p_tenant_id uuid, p_manual_entry_id uuid, p_actor_id uuid
) RETURNS uuid AS $$
DECLARE
  documento public.accounting_manual_entries%ROWTYPE;
  total_debito numeric(18,2);
  total_credito numeric(18,2);
  lineas integer;
  operacion varchar(30);
  periodo record;
  evento_id uuid;
  asiento_id uuid;
  clave varchar(160);
BEGIN
  SELECT * INTO documento FROM public.accounting_manual_entries
   WHERE tenant_id = p_tenant_id AND id = p_manual_entry_id FOR UPDATE;
  IF documento.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF documento.status = 'POSTED' THEN
    RETURN documento.journal_entry_id;
  END IF;
  IF documento.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Un asiento manual ' || documento.status || ' no se asienta.';
  END IF;
  IF p_actor_id = documento.created_by THEN
    RAISE EXCEPTION 'ACCOUNTING_MANUAL_ENTRY_SELF_POSTING'
      USING ERRCODE = 'P0001', DETAIL = 'Quien crea un asiento manual no lo asienta: lo asienta otra persona.';
  END IF;
  SELECT coalesce(sum(debit), 0), coalesce(sum(credit), 0), count(*)
    INTO total_debito, total_credito, lineas
    FROM public.accounting_manual_entry_lines
   WHERE tenant_id = p_tenant_id AND manual_entry_id = p_manual_entry_id;
  IF lineas < 2 THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_REQUIRES_LINES'
      USING ERRCODE = 'P0001', DETAIL = 'Un asiento necesita al menos una línea de débito y una de crédito.';
  END IF;
  IF total_debito <> total_credito OR total_debito <= 0 THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_NOT_BALANCED'
      USING ERRCODE = 'P0001', DETAIL = 'Débitos ' || total_debito || ' y créditos ' || total_credito || '.';
  END IF;

  operacion := CASE documento.entry_type WHEN 'OPENING_BALANCE' THEN 'OPENING_BALANCE' ELSE 'MANUAL_JOURNAL' END;
  clave := operacion || ':accounting_manual_entry:' || documento.id;

  INSERT INTO public.accounting_events (
    tenant_id, branch_id, operation_type, source_type, source_id, business_date,
    currency, amount, description, status, idempotency_key, created_by
  ) VALUES (
    p_tenant_id, documento.branch_id, operacion, 'accounting_manual_entry', documento.id,
    documento.accounting_date, documento.currency, total_debito, documento.description,
    'PENDING', clave, p_actor_id
  ) RETURNING id INTO evento_id;

  SELECT * INTO periodo FROM public.accounting_period_for_date_124(p_tenant_id, documento.accounting_date);
  INSERT INTO public.accounting_journal_entries (
    tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency,
    operational_date, period_id, amount, description, idempotency_key, created_by,
    event_id, correlation_id, posted_by
  ) VALUES (
    p_tenant_id, documento.branch_id, 'POSTING', operacion, 'accounting_manual_entry', documento.id,
    documento.currency, documento.accounting_date, periodo.period_id, total_debito,
    documento.description, clave, documento.created_by, evento_id,
    documento.correlation_id, p_actor_id
  ) RETURNING id INTO asiento_id;

  INSERT INTO public.accounting_journal_lines (
    tenant_id, entry_id, account_id, direction, amount, branch_id, currency,
    transaction_amount, exchange_rate, description, client_id, loan_id, loan_product_id
  )
  SELECT p_tenant_id, asiento_id, linea.account_id,
         CASE WHEN linea.debit > 0 THEN 'DEBIT' ELSE 'CREDIT' END,
         linea.debit + linea.credit, coalesce(linea.branch_id, documento.branch_id), linea.currency,
         linea.transaction_amount, linea.exchange_rate, linea.description,
         linea.client_id, linea.loan_id, linea.loan_product_id
    FROM public.accounting_manual_entry_lines linea
   WHERE linea.tenant_id = p_tenant_id AND linea.manual_entry_id = p_manual_entry_id
   ORDER BY linea.line_number;

  UPDATE public.accounting_events
     SET status = 'POSTED', journal_entry_id = asiento_id, posted_at = CURRENT_TIMESTAMP
   WHERE tenant_id = p_tenant_id AND id = evento_id;
  UPDATE public.accounting_manual_entries
     SET status = 'POSTED', journal_entry_id = asiento_id, posted_by = p_actor_id,
         posted_at = CURRENT_TIMESTAMP
   WHERE tenant_id = p_tenant_id AND id = p_manual_entry_id;
  RETURN asiento_id;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 8. RLS forzada de vuelta.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_periods FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_events FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;

INSERT INTO schema_migrations(version, name)
VALUES (139, 'accounting_journal_periods') ON CONFLICT (version) DO NOTHING;
COMMIT;
