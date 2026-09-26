-- AlgoCrédito 140: el mayor integrado con la cartera de préstamos.
--
-- Préstamos, cuotas y pagos siguen siendo el subledger operacional y la
-- autoridad de lo que el cliente debe. Contabilidad no recalcula esa deuda:
-- recibe hechos canónicos del dominio y asienta su efecto.
--
--   1. Reparto con dimensión. Cada componente de un hecho contable lleva el
--      préstamo al que pertenece, el rol de cuenta que mueve y su lado. El rol
--      lo decide la base (`accounting_component_role_140`): el capital es
--      siempre cartera, nunca ingreso, en cualquier hecho.
--
--   2. Posición por préstamo. Lo reconocido y todavía no cobrado (interés,
--      mora y cargos por cobrar), la provisión, las comisiones diferidas y la
--      capitalización por realizar se derivan de los componentes vivos
--      (`loan_accounting_position_140`). Nunca es un campo editable y nunca
--      puede quedar negativo: la base lo comprueba en cada componente, con la
--      fila del préstamo bloqueada.
--
--   3. Ajustes de devengo (`loan_accounting_adjustments`). El motor compara lo
--      que el subledger dice hoy con la posición y asienta la diferencia: el
--      devengo de interés y mora, el reconocimiento de cargos, la amortización
--      de comisiones diferidas, la realización de lo capitalizado y la
--      provisión. La base exige que cada ajuste parta de la posición real
--      (una ejecución concurrente o repetida no vuelve a asentar lo mismo) y,
--      al COMMIT, que su hecho mueva exactamente su importe.
--
--   4. Castigo (`loan_charge_offs`): solicitud y aplicación por personas
--      distintas; la provisión se usa antes que el gasto. Un préstamo
--      castigado ya no devenga ni se provisiona; lo que cobre después es
--      recuperación.
--
--   5. Políticas por empresa, versionadas: base de reconocimiento, método de
--      devengo, suspensión (sin días por defecto: ninguna regla regulatoria se
--      impone a una empresa que no la adopta), tratamiento contable de cada
--      clase de cargo y provisión por tramos de atraso (sin tramos por
--      defecto).
--
--   6. Plantilla RD_LENDING_SME 2026.2: la 2026.1 más las cuentas de
--      comisiones diferidas, capitalización por realizar y cobros por cuenta
--      de terceros, y la asignación de roles semánticos a cuentas. Las
--      empresas existentes pasan a 2026.2 sin perder nada propio.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE accounting_settings NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_chart_of_accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_account_roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_event_components NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_events NO FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 1. Plantilla 2026.2 y roles por plantilla.
-- ---------------------------------------------------------------------------
INSERT INTO accounting_chart_templates (
  profile, edition, name, description,
  default_framework, default_framework_edition, default_base_currency
) VALUES (
  'RD_LENDING_SME', '2026.2',
  'Prestamistas y financieras (PYME) — República Dominicana',
  'Catálogo estándar de AlgoCrédito para prestamistas y financieras no sujetas al catálogo '
  || 'regulatorio de la Superintendencia de Bancos. No es un catálogo exigido por ley a toda '
  || 'empresa dominicana: es el punto de partida que la empresa puede ampliar con sus propias cuentas. '
  || 'La edición 2026.2 añade comisiones diferidas, capitalización por realizar, cobros por cuenta '
  || 'de terceros y la asignación de roles de cuenta del devengo de cartera.',
  'IFRS_FOR_SMES', '2015', 'DOP'
) ON CONFLICT (profile, edition) DO NOTHING;

INSERT INTO accounting_chart_template_accounts (
  profile, edition, code, parent_code, level, name, account_type, normal_balance,
  allows_posting, controlled_by, currency_restriction, legacy_name, description
)
SELECT profile, '2026.2', code, parent_code, level, name, account_type, normal_balance,
       allows_posting, controlled_by, currency_restriction, legacy_name, description
  FROM accounting_chart_template_accounts
 WHERE profile = 'RD_LENDING_SME' AND edition = '2026.1'
 ORDER BY level, code
ON CONFLICT (profile, edition, code) DO NOTHING;

INSERT INTO accounting_chart_template_accounts (
  profile, edition, code, parent_code, level, name, account_type, normal_balance,
  allows_posting, controlled_by, currency_restriction, legacy_name, description
) VALUES
  ('RD_LENDING_SME', '2026.2', '1295', '12', 3, 'Comisiones diferidas por amortizar',
   'ASSET', 'CREDIT', true, NULL, NULL, NULL,
   'Contracuenta de la cartera: comisiones cobradas al originar que forman parte del rendimiento '
   || 'del préstamo y se reconocen como interés por el método de interés efectivo.'),
  ('RD_LENDING_SME', '2026.2', '1296', '12', 3, 'Intereses y cargos capitalizados por realizar',
   'ASSET', 'CREDIT', true, NULL, NULL, NULL,
   'Contracuenta de la cartera: lo capitalizado en una reestructuración que nunca se reconoció '
   || 'como ingreso. Se realiza a medida que el préstamo resultante cobra su capital.'),
  ('RD_LENDING_SME', '2026.2', '2910', '29', 3, 'Cobros por cuenta de terceros',
   'LIABILITY', 'CREDIT', true, NULL, NULL, NULL,
   'Seguros y otros cargos que la empresa cobra al cliente para entregarlos a un tercero.')
ON CONFLICT (profile, edition, code) DO NOTHING;

CREATE TABLE IF NOT EXISTS accounting_chart_template_roles (
  profile varchar(30) NOT NULL,
  edition varchar(20) NOT NULL,
  role_code varchar(40) NOT NULL,
  account_code varchar(20) NOT NULL,
  PRIMARY KEY (profile, edition, role_code),
  CONSTRAINT accounting_template_role_account_fk_140
    FOREIGN KEY (profile, edition, account_code)
    REFERENCES accounting_chart_template_accounts (profile, edition, code) ON DELETE RESTRICT
);
DROP TRIGGER IF EXISTS accounting_chart_template_role_immutable_140 ON accounting_chart_template_roles;
CREATE TRIGGER accounting_chart_template_role_immutable_140
BEFORE UPDATE OR DELETE ON accounting_chart_template_roles
FOR EACH ROW EXECUTE FUNCTION accounting_chart_template_immutable_138();

-- ---------------------------------------------------------------------------
-- 2. Vocabulario de roles y compatibilidad rol ↔ clase de cuenta.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_account_roles DROP CONSTRAINT IF EXISTS accounting_role_code_valid_128;
ALTER TABLE accounting_account_roles DROP CONSTRAINT IF EXISTS accounting_role_code_valid_140;
ALTER TABLE accounting_account_roles ADD CONSTRAINT accounting_role_code_valid_140 CHECK (role_code IN (
  'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_INCOME', 'LATE_FEE_INCOME', 'OTHER_CHARGE_INCOME',
  'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL', 'PAYMENT_CARD_CONTROL',
  'WORKOUT_CAPITALIZATION', 'WORKOUT_PRINCIPAL_WRITEDOWN',
  'PAYROLL_EXPENSE', 'PAYROLL_NET_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE', 'EMPLOYEE_ADVANCES_RECEIVABLE',
  'VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL', 'OFFICER_CASH_CONTROL',
  'CASH_IN_TRANSIT_CONTROL', 'LEGACY_CASH_OPENING',
  'INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE', 'LOAN_FEE_INCOME',
  'LOAN_FEE_DEFERRED_INCOME', 'LOAN_FEE_PASS_THROUGH_PAYABLE', 'LOAN_FEE_TAX_PAYABLE',
  'LOAN_FEE_COST_RECOVERY', 'CREDIT_LOSS_EXPENSE', 'CREDIT_LOSS_ALLOWANCE',
  'CHARGE_OFF_LOSS_EXPENSE', 'CHARGED_OFF_RECOVERY_INCOME'
));

/*
 * Qué clase de cuenta puede representar cada rol. Un rol de cartera o de
 * cobro es un activo; un ingreso, un ingreso; la provisión, las comisiones
 * diferidas y lo capitalizado por realizar, una contracuenta del activo (o un
 * pasivo); un gasto, un gasto. Es lo que impide, desde la base, que el
 * capital cobrado termine en un ingreso o el desembolsado en un gasto.
 */
CREATE OR REPLACE FUNCTION accounting_role_account_compatible_140(
  p_role text, p_account_type text, p_normal_balance text
) RETURNS boolean AS $$
  SELECT CASE
    WHEN p_role IN (
      'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE',
      'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL', 'PAYMENT_CARD_CONTROL',
      'VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL', 'OFFICER_CASH_CONTROL',
      'CASH_IN_TRANSIT_CONTROL', 'LEGACY_CASH_OPENING', 'EMPLOYEE_ADVANCES_RECEIVABLE'
    ) THEN p_account_type = 'ASSET' AND p_normal_balance = 'DEBIT'
    WHEN p_role IN ('CREDIT_LOSS_ALLOWANCE') THEN p_account_type = 'ASSET' AND p_normal_balance = 'CREDIT'
    WHEN p_role IN ('LOAN_FEE_DEFERRED_INCOME', 'WORKOUT_CAPITALIZATION')
      THEN (p_account_type = 'ASSET' AND p_normal_balance = 'CREDIT') OR p_account_type = 'LIABILITY'
    WHEN p_role IN (
      'INTEREST_INCOME', 'LATE_FEE_INCOME', 'OTHER_CHARGE_INCOME', 'LOAN_FEE_INCOME',
      'CHARGED_OFF_RECOVERY_INCOME'
    ) THEN p_account_type = 'INCOME'
    WHEN p_role IN (
      'CREDIT_LOSS_EXPENSE', 'CHARGE_OFF_LOSS_EXPENSE', 'WORKOUT_PRINCIPAL_WRITEDOWN',
      'PAYROLL_EXPENSE', 'LOAN_FEE_COST_RECOVERY'
    ) THEN p_account_type = 'EXPENSE'
    WHEN p_role IN (
      'LOAN_FEE_PASS_THROUGH_PAYABLE', 'LOAN_FEE_TAX_PAYABLE', 'PAYROLL_NET_PAYABLE',
      'PAYROLL_DEDUCTIONS_PAYABLE'
    ) THEN p_account_type = 'LIABILITY'
    ELSE false
  END;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

-- Solo lo que se asigna desde ahora: una asignación anterior incompatible no
-- se reescribe (la conciliación la señala).
CREATE OR REPLACE FUNCTION accounting_role_class_guard_140() RETURNS trigger AS $$
DECLARE
  cuenta record;
BEGIN
  SELECT code, account_type, normal_balance INTO cuenta FROM public.accounting_chart_of_accounts
   WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id;
  IF NOT public.accounting_role_account_compatible_140(NEW.role_code, cuenta.account_type, cuenta.normal_balance) THEN
    RAISE EXCEPTION 'ACCOUNTING_ROLE_ACCOUNT_CLASS_MISMATCH'
      USING ERRCODE = 'P0001',
            DETAIL = 'La cuenta ' || cuenta.code || ' (' || cuenta.account_type || ', naturaleza '
                     || cuenta.normal_balance || ') no puede representar el rol ' || NEW.role_code || '.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_role_class_guard_140 ON accounting_account_roles;
CREATE TRIGGER accounting_role_class_guard_140
BEFORE INSERT ON accounting_account_roles
FOR EACH ROW EXECUTE FUNCTION accounting_role_class_guard_140();

-- El desembolso siempre debita un activo: el principal entregado es cartera,
-- nunca gasto. Y sale de un activo (caja o banco).
CREATE OR REPLACE FUNCTION accounting_mapping_class_guard_140() RETURNS trigger AS $$
DECLARE
  debito record;
  credito record;
BEGIN
  IF NEW.operation_type NOT IN ('LOAN_DISBURSEMENT', 'LOAN_DISBURSEMENT_CASH', 'LOAN_PAYMENT', 'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD') THEN
    RETURN NEW;
  END IF;
  SELECT code, account_type INTO debito FROM public.accounting_chart_of_accounts
   WHERE tenant_id = NEW.tenant_id AND id = NEW.debit_account_id;
  SELECT code, account_type INTO credito FROM public.accounting_chart_of_accounts
   WHERE tenant_id = NEW.tenant_id AND id = NEW.credit_account_id;
  IF debito.account_type <> 'ASSET' OR credito.account_type <> 'ASSET' THEN
    RAISE EXCEPTION 'ACCOUNTING_MAPPING_ACCOUNT_CLASS_MISMATCH'
      USING ERRCODE = 'P0001',
            DETAIL = NEW.operation_type || ' mueve cartera contra caja o banco: débito '
                     || debito.code || ' y crédito ' || credito.code || ' tienen que ser activos.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_mapping_class_guard_140 ON accounting_operation_mappings;
CREATE TRIGGER accounting_mapping_class_guard_140
BEFORE INSERT ON accounting_operation_mappings
FOR EACH ROW EXECUTE FUNCTION accounting_mapping_class_guard_140();

INSERT INTO accounting_chart_template_roles (profile, edition, role_code, account_code) VALUES
  ('RD_LENDING_SME', '2026.2', 'LOAN_PRINCIPAL_RECEIVABLE', '1200'),
  ('RD_LENDING_SME', '2026.2', 'INTEREST_RECEIVABLE', '1210'),
  ('RD_LENDING_SME', '2026.2', 'LATE_FEE_RECEIVABLE', '1220'),
  ('RD_LENDING_SME', '2026.2', 'LOAN_FEE_RECEIVABLE', '1230'),
  ('RD_LENDING_SME', '2026.2', 'CREDIT_LOSS_ALLOWANCE', '1290'),
  ('RD_LENDING_SME', '2026.2', 'LOAN_FEE_DEFERRED_INCOME', '1295'),
  ('RD_LENDING_SME', '2026.2', 'WORKOUT_CAPITALIZATION', '1296'),
  ('RD_LENDING_SME', '2026.2', 'INTEREST_INCOME', '4100'),
  ('RD_LENDING_SME', '2026.2', 'LATE_FEE_INCOME', '4200'),
  ('RD_LENDING_SME', '2026.2', 'OTHER_CHARGE_INCOME', '4300'),
  ('RD_LENDING_SME', '2026.2', 'LOAN_FEE_INCOME', '4300'),
  ('RD_LENDING_SME', '2026.2', 'CHARGED_OFF_RECOVERY_INCOME', '4400'),
  ('RD_LENDING_SME', '2026.2', 'CREDIT_LOSS_EXPENSE', '5100'),
  ('RD_LENDING_SME', '2026.2', 'CHARGE_OFF_LOSS_EXPENSE', '5110'),
  ('RD_LENDING_SME', '2026.2', 'LOAN_FEE_COST_RECOVERY', '5400'),
  ('RD_LENDING_SME', '2026.2', 'LOAN_FEE_TAX_PAYABLE', '2200'),
  ('RD_LENDING_SME', '2026.2', 'LOAN_FEE_PASS_THROUGH_PAYABLE', '2910'),
  ('RD_LENDING_SME', '2026.2', 'PAYMENT_CASH_CONTROL', '1105'),
  ('RD_LENDING_SME', '2026.2', 'PAYMENT_BANK_CONTROL', '1120'),
  ('RD_LENDING_SME', '2026.2', 'VAULT_CASH_CONTROL', '1100'),
  ('RD_LENDING_SME', '2026.2', 'CASHIER_CASH_CONTROL', '1105'),
  ('RD_LENDING_SME', '2026.2', 'OFFICER_CASH_CONTROL', '1108'),
  ('RD_LENDING_SME', '2026.2', 'CASH_IN_TRANSIT_CONTROL', '1110'),
  ('RD_LENDING_SME', '2026.2', 'LEGACY_CASH_OPENING', '1195')
ON CONFLICT (profile, edition, role_code) DO NOTHING;

/*
 * Asigna a la empresa, en su moneda base y para todas las sucursales, los
 * roles que su edición de plantilla declara y que todavía no tiene. Nunca
 * cambia un rol ya asignado. Si la cuenta de la plantilla no existe o la
 * empresa usa ese código con otra clase, el rol queda sin asignar (y el hecho
 * que lo necesite, visible en la cola de "sin cuenta").
 */
CREATE OR REPLACE FUNCTION accounting_apply_template_roles_140(p_tenant_id uuid, p_actor_id uuid)
RETURNS integer AS $$
DECLARE
  ajuste record;
  rol record;
  cuenta record;
  creados integer := 0;
BEGIN
  SELECT * INTO ajuste FROM public.accounting_settings WHERE tenant_id = p_tenant_id;
  IF ajuste.tenant_id IS NULL OR ajuste.template_edition IS NULL THEN
    RETURN 0;
  END IF;
  FOR rol IN
    SELECT * FROM public.accounting_chart_template_roles
     WHERE profile = ajuste.accounting_profile AND edition = ajuste.template_edition
     ORDER BY role_code
  LOOP
    IF EXISTS (
      SELECT 1 FROM public.accounting_account_roles
       WHERE tenant_id = p_tenant_id AND role_code = rol.role_code AND currency = ajuste.base_currency
         AND branch_id IS NULL AND status = 'ACTIVE'
    ) THEN
      CONTINUE;
    END IF;
    SELECT id, code, account_type, normal_balance, allows_posting, is_active INTO cuenta
      FROM public.accounting_chart_of_accounts
     WHERE tenant_id = p_tenant_id AND code = rol.account_code;
    IF cuenta.id IS NULL OR NOT cuenta.allows_posting OR NOT cuenta.is_active
       OR NOT public.accounting_role_account_compatible_140(rol.role_code, cuenta.account_type, cuenta.normal_balance) THEN
      RAISE NOTICE 'Empresa %: el rol % no se asigna (la cuenta % no existe o no es compatible).',
        p_tenant_id, rol.role_code, rol.account_code;
      CONTINUE;
    END IF;
    INSERT INTO public.accounting_account_roles (
      tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by
    ) VALUES (
      p_tenant_id, NULL, rol.role_code, ajuste.base_currency, cuenta.id,
      'Rol asignado por la plantilla ' || ajuste.accounting_profile || ' ' || ajuste.template_edition || '.',
      p_actor_id
    );
    creados := creados + 1;
  END LOOP;
  RETURN creados;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- La inicialización siembra también los roles de su plantilla.
CREATE OR REPLACE FUNCTION accounting_initialize_138(
  p_tenant_id uuid,
  p_actor_id uuid,
  p_profile varchar,
  p_base_currency char(3),
  p_timezone varchar,
  p_fiscal_year_start_month smallint,
  p_framework varchar,
  p_framework_edition varchar
) RETURNS integer AS $$
DECLARE
  plantilla record;
  ajuste record;
  creadas integer;
BEGIN
  SELECT * INTO ajuste FROM public.accounting_settings WHERE tenant_id = p_tenant_id;
  IF ajuste.tenant_id IS NULL THEN
    SELECT * INTO plantilla FROM public.accounting_chart_templates
     WHERE profile = p_profile AND status = 'ACTIVE'
     ORDER BY edition DESC LIMIT 1;
    IF plantilla.profile IS NULL THEN
      RAISE EXCEPTION 'ACCOUNTING_PROFILE_NOT_AVAILABLE'
        USING ERRCODE = 'P0001', DETAIL = 'El perfil ' || p_profile || ' no tiene plantilla disponible.';
    END IF;
    INSERT INTO public.accounting_settings (
      tenant_id, accounting_profile, template_edition, base_currency,
      fiscal_year_start_month, accounting_framework, accounting_framework_edition,
      timezone, initialized_at, initialized_by, updated_by
    ) VALUES (
      p_tenant_id, plantilla.profile, plantilla.edition,
      coalesce(p_base_currency, plantilla.default_base_currency),
      coalesce(p_fiscal_year_start_month, 1),
      coalesce(p_framework, plantilla.default_framework),
      coalesce(p_framework_edition, plantilla.default_framework_edition),
      p_timezone, CURRENT_TIMESTAMP, p_actor_id, p_actor_id
    );
  ELSIF ajuste.initialized_at IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_SETTINGS_LOCKED'
      USING ERRCODE = 'P0001', DETAIL = 'Configuración contable sin inicializar de origen desconocido.';
  END IF;
  creadas := public.accounting_apply_chart_template_138(p_tenant_id, p_actor_id);
  PERFORM public.accounting_apply_template_roles_140(p_tenant_id, p_actor_id);
  RETURN creadas;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- La edición aplicada solo cambia por la actualización formal a una edición
-- posterior del mismo perfil.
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
       OR NEW.initialized_at IS DISTINCT FROM OLD.initialized_at
       OR NEW.initialized_by IS DISTINCT FROM OLD.initialized_by
       OR (NEW.template_edition IS DISTINCT FROM OLD.template_edition AND NOT (
         accounting_stack_includes_124('accounting_upgrade_template_edition_140')
         AND NEW.template_edition > OLD.template_edition
         AND EXISTS (SELECT 1 FROM public.accounting_chart_templates
                      WHERE profile = NEW.accounting_profile AND edition = NEW.template_edition)
       ))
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

/*
 * Pasa una empresa a la edición más reciente de su perfil: añade las cuentas
 * nuevas (sin tocar lo propio) y asigna los roles que falten. Idempotente.
 */
CREATE OR REPLACE FUNCTION accounting_upgrade_template_edition_140(p_tenant_id uuid, p_actor_id uuid)
RETURNS varchar AS $$
DECLARE
  ajuste record;
  ultima varchar(20);
BEGIN
  SELECT * INTO ajuste FROM public.accounting_settings WHERE tenant_id = p_tenant_id FOR UPDATE;
  IF ajuste.tenant_id IS NULL OR ajuste.template_edition IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT max(edition) INTO ultima FROM public.accounting_chart_templates
   WHERE profile = ajuste.accounting_profile AND status = 'ACTIVE';
  IF ultima IS NOT NULL AND ultima > ajuste.template_edition THEN
    UPDATE public.accounting_settings
       SET template_edition = ultima, updated_by = p_actor_id, updated_at = CURRENT_TIMESTAMP
     WHERE tenant_id = p_tenant_id;
  END IF;
  PERFORM public.accounting_apply_chart_template_138(p_tenant_id, p_actor_id);
  PERFORM public.accounting_apply_template_roles_140(p_tenant_id, p_actor_id);
  RETURN coalesce(ultima, ajuste.template_edition);
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 3. Vocabulario de hechos: devengo, reconocimiento, provisión y castigo.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_139;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_140;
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
  'LOAN_CHARGE_OFF'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_139;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_140;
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
  'LOAN_CHARGE_OFF'
));
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_139;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_140;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization',
  'accounting_manual_entry', 'loan_accounting_adjustment', 'loan_charge_off'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_139;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_140;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_source_valid_140 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'cash_session_closure', 'cash_vault_day', 'cash_officer_custody',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization',
  'accounting_manual_entry', 'loan_accounting_adjustment', 'loan_charge_off'
));

-- ---------------------------------------------------------------------------
-- 4. Políticas contables de cartera, versionadas por empresa.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_loan_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  version integer NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'ACTIVE',
  -- ACCRUAL reconoce interés, mora y cargos al devengarse; CASH, al cobrarse.
  recognition_basis varchar(10) NOT NULL,
  -- DAILY reparte el interés de cada cuota por días dentro de su período;
  -- DUE_DATE lo reconoce entero al vencer la cuota.
  interest_accrual_method varchar(10) NOT NULL,
  -- Días de atraso a partir de los cuales el préstamo deja de devengar
  -- interés y mora. NULL: no se suspende (no hay regla regulatoria impuesta).
  accrual_suspension_days integer,
  change_reason varchar(500) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  superseded_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, version),
  CONSTRAINT accounting_loan_policy_status_valid_140 CHECK (status IN ('ACTIVE', 'SUPERSEDED')),
  CONSTRAINT accounting_loan_policy_basis_valid_140 CHECK (recognition_basis IN ('ACCRUAL', 'CASH')),
  CONSTRAINT accounting_loan_policy_method_valid_140 CHECK (interest_accrual_method IN ('DAILY', 'DUE_DATE')),
  CONSTRAINT accounting_loan_policy_suspension_valid_140 CHECK (
    accrual_suspension_days IS NULL OR accrual_suspension_days BETWEEN 1 AND 3650
  ),
  CONSTRAINT accounting_loan_policy_reason_valid_140 CHECK (length(btrim(change_reason)) >= 3),
  CONSTRAINT accounting_loan_policy_shape_140 CHECK (
    (status = 'ACTIVE' AND superseded_at IS NULL) OR (status = 'SUPERSEDED' AND superseded_at IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS accounting_loan_policy_one_active_140
  ON accounting_loan_policies (tenant_id) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS accounting_fee_treatment_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  policy_id uuid NOT NULL,
  category varchar(20) NOT NULL,
  treatment varchar(20) NOT NULL,
  UNIQUE (tenant_id, policy_id, category),
  CONSTRAINT accounting_fee_rule_policy_fk_140
    FOREIGN KEY (tenant_id, policy_id) REFERENCES accounting_loan_policies (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_fee_rule_category_valid_140 CHECK (category IN (
    'ORIGINATION_FEE', 'SERVICE_FEE', 'LEGAL_FEE', 'INSURANCE', 'TAX', 'OTHER'
  )),
  CONSTRAINT accounting_fee_rule_treatment_valid_140 CHECK (treatment IN (
    'IMMEDIATE_INCOME', 'EFFECTIVE_INTEREST', 'RECEIVABLE', 'PASS_THROUGH', 'TAX'
  ))
);

CREATE TABLE IF NOT EXISTS accounting_credit_loss_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  version integer NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'ACTIVE',
  -- PRINCIPAL provisiona el capital vivo; PRINCIPAL_AND_ACCRUED, también lo
  -- reconocido por cobrar (interés, mora, cargos).
  exposure_base varchar(24) NOT NULL,
  change_reason varchar(500) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  superseded_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, version),
  CONSTRAINT accounting_credit_loss_status_valid_140 CHECK (status IN ('ACTIVE', 'SUPERSEDED')),
  CONSTRAINT accounting_credit_loss_base_valid_140 CHECK (exposure_base IN ('PRINCIPAL', 'PRINCIPAL_AND_ACCRUED')),
  CONSTRAINT accounting_credit_loss_reason_valid_140 CHECK (length(btrim(change_reason)) >= 3),
  CONSTRAINT accounting_credit_loss_shape_140 CHECK (
    (status = 'ACTIVE' AND superseded_at IS NULL) OR (status = 'SUPERSEDED' AND superseded_at IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS accounting_credit_loss_one_active_140
  ON accounting_credit_loss_policies (tenant_id) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS accounting_credit_loss_buckets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  policy_id uuid NOT NULL,
  min_days_past_due integer NOT NULL,
  rate_percent numeric(7,4) NOT NULL,
  UNIQUE (tenant_id, policy_id, min_days_past_due),
  CONSTRAINT accounting_credit_loss_bucket_policy_fk_140
    FOREIGN KEY (tenant_id, policy_id) REFERENCES accounting_credit_loss_policies (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_credit_loss_bucket_days_valid_140 CHECK (min_days_past_due BETWEEN 0 AND 36500),
  CONSTRAINT accounting_credit_loss_bucket_rate_valid_140 CHECK (rate_percent >= 0 AND rate_percent <= 100)
);

/*
 * Una política no se edita: se publica la versión siguiente y la anterior
 * queda SUPERSEDED. Sus reglas y tramos solo se escriben en la transacción
 * que crea la versión.
 */
CREATE OR REPLACE FUNCTION accounting_policy_guard_140() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_POLICY_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Una política contable no se borra: se publica otra versión.';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'ACCOUNTING_POLICY_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'ACTIVE' AND NEW.status = 'SUPERSEDED'
     AND (to_jsonb(NEW) - 'status' - 'superseded_at') = (to_jsonb(OLD) - 'status' - 'superseded_at') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ACCOUNTING_POLICY_IMMUTABLE'
    USING ERRCODE = 'P0001', DETAIL = 'Una política contable no se edita: se publica otra versión.';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_loan_policy_guard_140 ON accounting_loan_policies;
CREATE TRIGGER accounting_loan_policy_guard_140
BEFORE INSERT OR UPDATE OR DELETE ON accounting_loan_policies
FOR EACH ROW EXECUTE FUNCTION accounting_policy_guard_140();
DROP TRIGGER IF EXISTS accounting_credit_loss_policy_guard_140 ON accounting_credit_loss_policies;
CREATE TRIGGER accounting_credit_loss_policy_guard_140
BEFORE INSERT OR UPDATE OR DELETE ON accounting_credit_loss_policies
FOR EACH ROW EXECUTE FUNCTION accounting_policy_guard_140();

CREATE OR REPLACE FUNCTION accounting_policy_rule_guard_140() RETURNS trigger AS $$
DECLARE
  creada timestamptz;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'ACCOUNTING_POLICY_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Las reglas de una política publicada no cambian.';
  END IF;
  IF TG_TABLE_NAME = 'accounting_fee_treatment_rules' THEN
    SELECT created_at INTO creada FROM public.accounting_loan_policies
     WHERE tenant_id = NEW.tenant_id AND id = NEW.policy_id;
  ELSE
    SELECT created_at INTO creada FROM public.accounting_credit_loss_policies
     WHERE tenant_id = NEW.tenant_id AND id = NEW.policy_id;
  END IF;
  -- CURRENT_TIMESTAMP es el inicio de la transacción: solo la que publicó la
  -- versión le escribe reglas.
  IF creada IS DISTINCT FROM CURRENT_TIMESTAMP THEN
    RAISE EXCEPTION 'ACCOUNTING_POLICY_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Las reglas se escriben al publicar la versión, no después.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_fee_rule_guard_140 ON accounting_fee_treatment_rules;
CREATE TRIGGER accounting_fee_rule_guard_140
BEFORE INSERT OR UPDATE OR DELETE ON accounting_fee_treatment_rules
FOR EACH ROW EXECUTE FUNCTION accounting_policy_rule_guard_140();
DROP TRIGGER IF EXISTS accounting_credit_loss_bucket_guard_140 ON accounting_credit_loss_buckets;
CREATE TRIGGER accounting_credit_loss_bucket_guard_140
BEFORE INSERT OR UPDATE OR DELETE ON accounting_credit_loss_buckets
FOR EACH ROW EXECUTE FUNCTION accounting_policy_rule_guard_140();

-- ---------------------------------------------------------------------------
-- 5. Castigos.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS loan_charge_offs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  loan_id uuid NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'REQUESTED',
  request_reason varchar(1000) NOT NULL,
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by uuid,
  decided_at timestamptz,
  decision_reason varchar(1000),
  operational_date date,
  principal_amount numeric(18,2),
  interest_amount numeric(18,2),
  late_fee_amount numeric(18,2),
  fee_amount numeric(18,2),
  deferred_fee_amount numeric(18,2),
  capitalization_amount numeric(18,2),
  allowance_used numeric(18,2),
  loss_amount numeric(18,2),
  event_id uuid,
  UNIQUE (tenant_id, id),
  CONSTRAINT loan_charge_off_loan_fk_140
    FOREIGN KEY (tenant_id, loan_id) REFERENCES loans (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loan_charge_off_event_fk_140
    FOREIGN KEY (tenant_id, event_id) REFERENCES accounting_events (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loan_charge_off_status_valid_140 CHECK (status IN ('REQUESTED', 'APPLIED', 'REJECTED')),
  CONSTRAINT loan_charge_off_reason_valid_140 CHECK (length(btrim(request_reason)) >= 3),
  -- Maker-checker: quien solicita no aplica ni rechaza.
  CONSTRAINT loan_charge_off_shape_140 CHECK (
    (status = 'REQUESTED' AND decided_by IS NULL AND decided_at IS NULL AND event_id IS NULL)
    OR (status = 'REJECTED' AND decided_by IS NOT NULL AND decided_by <> requested_by
        AND decided_at IS NOT NULL AND length(btrim(decision_reason)) >= 3 AND event_id IS NULL)
    OR (status = 'APPLIED' AND decided_by IS NOT NULL AND decided_by <> requested_by
        AND decided_at IS NOT NULL AND length(btrim(decision_reason)) >= 3 AND event_id IS NOT NULL
        AND operational_date IS NOT NULL
        AND principal_amount >= 0 AND interest_amount >= 0 AND late_fee_amount >= 0 AND fee_amount >= 0
        AND deferred_fee_amount >= 0 AND capitalization_amount >= 0
        AND allowance_used >= 0 AND loss_amount >= 0
        AND allowance_used + loss_amount + deferred_fee_amount + capitalization_amount
            = principal_amount + interest_amount + late_fee_amount + fee_amount
        AND principal_amount + interest_amount + late_fee_amount + fee_amount > 0)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS loan_charge_off_one_live_140
  ON loan_charge_offs (tenant_id, loan_id) WHERE status IN ('REQUESTED', 'APPLIED');

CREATE OR REPLACE FUNCTION loan_is_charged_off_140(p_tenant_id uuid, p_loan_id uuid)
RETURNS boolean AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.loan_charge_offs
     WHERE tenant_id = p_tenant_id AND loan_id = p_loan_id AND status = 'APPLIED'
  );
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

CREATE OR REPLACE FUNCTION loan_charge_off_guard_140() RETURNS trigger AS $$
DECLARE
  prestamo record;
  evento record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'LOAN_CHARGE_OFF_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Un castigo no se borra.';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'REQUESTED' THEN
      RAISE EXCEPTION 'LOAN_CHARGE_OFF_IMMUTABLE'
        USING ERRCODE = 'P0001', DETAIL = 'Un castigo nace como solicitud.';
    END IF;
    SELECT status::text AS status INTO prestamo FROM public.loans
     WHERE tenant_id = NEW.tenant_id AND id = NEW.loan_id FOR UPDATE;
    IF prestamo.status IS NULL OR prestamo.status NOT IN ('DISBURSED', 'ACTIVE', 'DEFAULTED') THEN
      RAISE EXCEPTION 'LOAN_CHARGE_OFF_NOT_ALLOWED'
        USING ERRCODE = 'P0001',
              DETAIL = 'Solo se castiga un préstamo desembolsado con saldo (está ' || coalesce(prestamo.status, 'ausente') || ').';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'REQUESTED'
     OR NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.loan_id <> OLD.loan_id
     OR NEW.requested_by <> OLD.requested_by OR NEW.requested_at <> OLD.requested_at
     OR NEW.request_reason <> OLD.request_reason THEN
    RAISE EXCEPTION 'LOAN_CHARGE_OFF_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Un castigo decidido no cambia.';
  END IF;
  IF NEW.status = 'APPLIED' THEN
    SELECT operation_type, source_type, source_id, status INTO evento FROM public.accounting_events
     WHERE tenant_id = NEW.tenant_id AND id = NEW.event_id;
    IF evento.operation_type IS DISTINCT FROM 'LOAN_CHARGE_OFF' OR evento.source_type <> 'loan_charge_off'
       OR evento.source_id <> NEW.id OR evento.status NOT IN ('POSTED', 'UNMAPPED', 'PENDING') THEN
      RAISE EXCEPTION 'LOAN_CHARGE_OFF_EVENT_INVALID'
        USING ERRCODE = 'P0001', DETAIL = 'El castigo se aplica con su propio hecho contable.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS loan_charge_off_guard_140 ON loan_charge_offs;
CREATE TRIGGER loan_charge_off_guard_140
BEFORE INSERT OR UPDATE OR DELETE ON loan_charge_offs
FOR EACH ROW EXECUTE FUNCTION loan_charge_off_guard_140();

-- ---------------------------------------------------------------------------
-- 6. Componentes con préstamo, rol y lado.
-- ---------------------------------------------------------------------------
/*
 * El catálogo de componentes: qué rol mueve cada uno, de qué lado por
 * defecto y si su lado puede invertirse (solo los ajustes del motor, que
 * reconocen o deshacen). Es la única definición: el motor de Node la replica
 * y una prueba contra la base comprueba que coinciden.
 */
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
      ('CAPITALIZATION_TRANSFERRED', 'WORKOUT_CAPITALIZATION', 'DEBIT', false)
    ) AS r (component, role_code, direction, reversible)
   WHERE r.component = p_component;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

ALTER TABLE accounting_event_components ADD COLUMN IF NOT EXISTS loan_id uuid;
ALTER TABLE accounting_event_components ADD COLUMN IF NOT EXISTS role_code varchar(40);
ALTER TABLE accounting_event_components ADD COLUMN IF NOT EXISTS direction varchar(6);

-- Relleno administrativo: rol y lado de siempre, y el préstamo de los hechos
-- que lo tienen sin ambigüedad (cobro y traslado). El reparto no cambia.
ALTER TABLE accounting_event_components DISABLE TRIGGER accounting_component_guard_120;
UPDATE accounting_event_components componente
   SET role_code = (SELECT catalogo.role_code FROM accounting_component_role_140(componente.component) catalogo),
       direction = (SELECT catalogo.direction FROM accounting_component_role_140(componente.component) catalogo)
 WHERE componente.role_code IS NULL;
UPDATE accounting_event_components componente
   SET loan_id = coalesce(
         (SELECT pago.loan_id FROM payments pago
           WHERE evento.source_type = 'payment' AND pago.tenant_id = evento.tenant_id AND pago.id = evento.source_id),
         (SELECT traslado.loan_id FROM loan_branch_transfers traslado
           WHERE evento.source_type = 'loan_branch_transfer' AND traslado.tenant_id = evento.tenant_id
             AND traslado.id = evento.source_id))
  FROM accounting_events evento
 WHERE evento.tenant_id = componente.tenant_id AND evento.id = componente.event_id
   AND componente.loan_id IS NULL AND evento.source_type IN ('payment', 'loan_branch_transfer');
ALTER TABLE accounting_event_components ENABLE TRIGGER accounting_component_guard_120;

ALTER TABLE accounting_event_components ALTER COLUMN role_code SET NOT NULL;
ALTER TABLE accounting_event_components ALTER COLUMN direction SET NOT NULL;
ALTER TABLE accounting_event_components DROP CONSTRAINT IF EXISTS accounting_component_valid_128;
ALTER TABLE accounting_event_components DROP CONSTRAINT IF EXISTS accounting_component_valid_140;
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
  'WORKOUT_INTEREST_CAPITALIZED', 'WORKOUT_FEE_CAPITALIZED', 'CAPITALIZATION_TRANSFERRED'
));
ALTER TABLE accounting_event_components DROP CONSTRAINT IF EXISTS accounting_component_direction_valid_140;
ALTER TABLE accounting_event_components ADD CONSTRAINT accounting_component_direction_valid_140 CHECK (
  direction IN ('DEBIT', 'CREDIT')
);
ALTER TABLE accounting_event_components DROP CONSTRAINT IF EXISTS accounting_component_loan_fk_140;
ALTER TABLE accounting_event_components ADD CONSTRAINT accounting_component_loan_fk_140
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans (tenant_id, id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS accounting_components_by_loan_role_140
  ON accounting_event_components (tenant_id, loan_id, role_code) WHERE loan_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS accounting_components_by_event_140
  ON accounting_event_components (tenant_id, event_id);

/*
 * Posición de un préstamo en un rol: los componentes de sus hechos vivos,
 * con signo deudor. Un hecho reversado o anulado deja de contar (su reverso
 * compensa en el mayor); uno sin cuenta todavía cuenta, porque el hecho ya
 * ocurrió y la cola lo asentará con la misma identidad.
 */
CREATE OR REPLACE FUNCTION loan_accounting_position_140(p_tenant_id uuid, p_loan_id uuid, p_role text)
RETURNS numeric AS $$
  SELECT coalesce(sum(CASE WHEN componente.direction = 'DEBIT' THEN componente.amount ELSE -componente.amount END), 0)
    FROM public.accounting_event_components componente
    JOIN public.accounting_events evento
      ON evento.tenant_id = componente.tenant_id AND evento.id = componente.event_id
   WHERE componente.tenant_id = p_tenant_id AND componente.loan_id = p_loan_id
     AND componente.role_code = p_role
     AND evento.status IN ('PENDING', 'UNMAPPED', 'READY', 'POSTED');
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

/* Lo acumulado por un componente (deudor positivo) en los hechos vivos del préstamo. */
CREATE OR REPLACE FUNCTION loan_accounting_component_total_140(p_tenant_id uuid, p_loan_id uuid, p_component text)
RETURNS numeric AS $$
  SELECT coalesce(sum(CASE WHEN componente.direction = 'DEBIT' THEN componente.amount ELSE -componente.amount END), 0)
    FROM public.accounting_event_components componente
    JOIN public.accounting_events evento
      ON evento.tenant_id = componente.tenant_id AND evento.id = componente.event_id
   WHERE componente.tenant_id = p_tenant_id AND componente.loan_id = p_loan_id
     AND componente.component = p_component
     AND evento.status IN ('PENDING', 'UNMAPPED', 'READY', 'POSTED');
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

/*
 * La posición de cada clase de ajuste, con signo positivo:
 *   INTEREST_ACCRUAL / LATE_FEE_ACCRUAL / FEE_RECOGNITION  lo reconocido por cobrar;
 *   FEE_AMORTIZATION           lo que salió de las comisiones diferidas
 *                              (amortizado, o dado de baja con un castigo);
 *   CAPITALIZATION_REALIZATION lo que salió de lo capitalizado por realizar
 *                              (realizado, trasladado o dado de baja);
 *   CREDIT_LOSS_PROVISION      la provisión (saldo acreedor).
 * Las dos salidas son el saldo del rol más lo reconocido en él.
 */
CREATE OR REPLACE FUNCTION loan_accounting_kind_position_140(p_tenant_id uuid, p_loan_id uuid, p_kind text)
RETURNS numeric AS $$
  SELECT CASE p_kind
    WHEN 'INTEREST_ACCRUAL' THEN public.loan_accounting_position_140(p_tenant_id, p_loan_id, 'INTEREST_RECEIVABLE')
    WHEN 'LATE_FEE_ACCRUAL' THEN public.loan_accounting_position_140(p_tenant_id, p_loan_id, 'LATE_FEE_RECEIVABLE')
    WHEN 'FEE_RECOGNITION' THEN public.loan_accounting_position_140(p_tenant_id, p_loan_id, 'LOAN_FEE_RECEIVABLE')
    WHEN 'FEE_AMORTIZATION' THEN public.loan_accounting_position_140(p_tenant_id, p_loan_id, 'LOAN_FEE_DEFERRED_INCOME')
      - public.loan_accounting_component_total_140(p_tenant_id, p_loan_id, 'FEE_RECOGNIZED_DEFERRED')
    WHEN 'CAPITALIZATION_REALIZATION' THEN public.loan_accounting_position_140(p_tenant_id, p_loan_id, 'WORKOUT_CAPITALIZATION')
      - public.loan_accounting_component_total_140(p_tenant_id, p_loan_id, 'CAPITALIZATION')
    WHEN 'CREDIT_LOSS_PROVISION' THEN -public.loan_accounting_position_140(p_tenant_id, p_loan_id, 'CREDIT_LOSS_ALLOWANCE')
  END;
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

/*
 * Un componente nuevo: el hecho sigue abierto (124); rol y lado salen del
 * catálogo (solo un ajuste del motor invierte su lado); un préstamo castigado
 * solo recibe su castigo y cobros de recuperación.
 */
CREATE OR REPLACE FUNCTION accounting_component_insert_guard_124() RETURNS trigger AS $$
DECLARE
  estado varchar(20);
  origen varchar(60);
  catalogo record;
BEGIN
  SELECT status, source_type INTO estado, origen FROM public.accounting_events
   WHERE tenant_id = NEW.tenant_id AND id = NEW.event_id;
  IF estado IS NULL OR estado NOT IN ('PENDING', 'UNMAPPED', 'READY') THEN
    RAISE EXCEPTION 'ACCOUNTING_COMPONENT_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'El reparto de un hecho asentado o terminal no cambia.';
  END IF;
  SELECT * INTO catalogo FROM public.accounting_component_role_140(NEW.component);
  IF catalogo.role_code IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_COMPONENT_INVALID' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.role_code IS NOT NULL AND NEW.role_code <> catalogo.role_code THEN
    RAISE EXCEPTION 'ACCOUNTING_COMPONENT_ROLE_MISMATCH'
      USING ERRCODE = 'P0001',
            DETAIL = 'El componente ' || NEW.component || ' mueve ' || catalogo.role_code || ', no ' || NEW.role_code || '.';
  END IF;
  NEW.role_code := catalogo.role_code;
  NEW.direction := coalesce(NEW.direction, catalogo.direction);
  IF NEW.direction <> catalogo.direction
     AND NOT (catalogo.reversible AND origen = 'loan_accounting_adjustment') THEN
    RAISE EXCEPTION 'ACCOUNTING_COMPONENT_ROLE_MISMATCH'
      USING ERRCODE = 'P0001',
            DETAIL = 'El componente ' || NEW.component || ' va siempre al ' || catalogo.direction || '.';
  END IF;
  IF NEW.loan_id IS NOT NULL THEN
    -- La fila del préstamo ordena los hechos concurrentes sobre su posición.
    PERFORM 1 FROM public.loans WHERE tenant_id = NEW.tenant_id AND id = NEW.loan_id FOR UPDATE;
    IF origen NOT IN ('loan_charge_off') AND NEW.component <> 'RECOVERY'
       AND public.loan_is_charged_off_140(NEW.tenant_id, NEW.loan_id) THEN
      RAISE EXCEPTION 'LOAN_CHARGED_OFF'
        USING ERRCODE = 'P0001',
              DETAIL = 'El préstamo está castigado: lo que cobre es recuperación y ya no devenga ni se provisiona.';
    END IF;
  END IF;
  IF NEW.component = 'RECOVERY' AND (NEW.loan_id IS NULL OR NOT public.loan_is_charged_off_140(NEW.tenant_id, NEW.loan_id)) THEN
    RAISE EXCEPTION 'ACCOUNTING_COMPONENT_INVALID'
      USING ERRCODE = 'P0001', DETAIL = 'Solo el cobro de un préstamo castigado es recuperación.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

/*
 * Lo reconocido por cobrar, la provisión, las comisiones diferidas y lo
 * capitalizado por realizar de un préstamo nunca quedan negativos: un cobro
 * no liquida más de lo reconocido, una amortización no pasa de lo diferido,
 * un castigo no usa más provisión de la que hay.
 */
CREATE OR REPLACE FUNCTION accounting_component_position_guard_140() RETURNS trigger AS $$
DECLARE
  posicion numeric;
BEGIN
  IF NEW.loan_id IS NULL OR NEW.role_code NOT IN (
       'INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE',
       'CREDIT_LOSS_ALLOWANCE', 'LOAN_FEE_DEFERRED_INCOME', 'WORKOUT_CAPITALIZATION') THEN
    RETURN NULL;
  END IF;
  posicion := public.loan_accounting_position_140(NEW.tenant_id, NEW.loan_id, NEW.role_code);
  IF NEW.role_code IN ('CREDIT_LOSS_ALLOWANCE', 'LOAN_FEE_DEFERRED_INCOME', 'WORKOUT_CAPITALIZATION') THEN
    posicion := -posicion;
  END IF;
  IF posicion < 0 THEN
    RAISE EXCEPTION 'LOAN_ACCOUNTING_POSITION_NEGATIVE'
      USING ERRCODE = 'P0001',
            DETAIL = 'El préstamo quedaría con ' || NEW.role_code || ' en ' || posicion || '.';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS accounting_component_position_guard_140 ON accounting_event_components;
CREATE TRIGGER accounting_component_position_guard_140
AFTER INSERT ON accounting_event_components
FOR EACH ROW EXECUTE FUNCTION accounting_component_position_guard_140();

-- ---------------------------------------------------------------------------
-- 7. Ajustes de devengo, reconocimiento y provisión.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS loan_accounting_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  loan_id uuid NOT NULL,
  kind varchar(30) NOT NULL,
  operational_date date NOT NULL,
  position_before numeric(18,2) NOT NULL,
  target numeric(18,2) NOT NULL,
  amount numeric(18,2) NOT NULL,
  -- Qué lo disparó y bajo qué clave: la clave hace que un reintento de la
  -- misma ejecución no cree un segundo ajuste.
  trigger_type varchar(20) NOT NULL,
  run_key varchar(160) NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, loan_id, kind, run_key),
  CONSTRAINT loan_accounting_adjustment_loan_fk_140
    FOREIGN KEY (tenant_id, loan_id) REFERENCES loans (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loan_accounting_adjustment_kind_valid_140 CHECK (kind IN (
    'INTEREST_ACCRUAL', 'LATE_FEE_ACCRUAL', 'FEE_RECOGNITION', 'FEE_AMORTIZATION',
    'CAPITALIZATION_REALIZATION', 'CREDIT_LOSS_PROVISION'
  )),
  CONSTRAINT loan_accounting_adjustment_trigger_valid_140 CHECK (trigger_type IN (
    'BATCH', 'PAYMENT', 'PAYMENT_VOID', 'DISBURSEMENT', 'DISBURSEMENT_REVERSAL', 'WAIVER',
    'WORKOUT', 'RATE_CHANGE', 'CHARGE_OFF', 'PROVISION', 'MANUAL'
  )),
  CONSTRAINT loan_accounting_adjustment_amount_valid_140 CHECK (
    target >= 0 AND position_before >= 0 AND amount = target - position_before AND amount <> 0
  )
);
CREATE INDEX IF NOT EXISTS loan_accounting_adjustments_by_loan_140
  ON loan_accounting_adjustments (tenant_id, loan_id, kind, created_at);
CREATE INDEX IF NOT EXISTS loan_accounting_adjustments_by_date_140
  ON loan_accounting_adjustments (tenant_id, operational_date);

/*
 * Un ajuste parte de la posición real del préstamo, calculada aquí con su
 * fila bloqueada: dos ejecuciones concurrentes se ordenan y la segunda, que
 * calculó sobre una posición vieja, se rechaza en vez de asentar dos veces.
 */
CREATE OR REPLACE FUNCTION loan_accounting_adjustment_guard_140() RETURNS trigger AS $$
DECLARE
  posicion numeric;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'LOAN_ACCOUNTING_ADJUSTMENT_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Un ajuste de devengo no cambia ni se borra: lo corrige el siguiente.';
  END IF;
  PERFORM 1 FROM public.loans WHERE tenant_id = NEW.tenant_id AND id = NEW.loan_id FOR UPDATE;
  IF public.loan_is_charged_off_140(NEW.tenant_id, NEW.loan_id) THEN
    RAISE EXCEPTION 'LOAN_CHARGED_OFF'
      USING ERRCODE = 'P0001', DETAIL = 'Un préstamo castigado ya no devenga ni se provisiona.';
  END IF;
  posicion := public.loan_accounting_kind_position_140(NEW.tenant_id, NEW.loan_id, NEW.kind);
  IF posicion <> NEW.position_before THEN
    RAISE EXCEPTION 'LOAN_ACCOUNTING_POSITION_STALE'
      USING ERRCODE = 'P0001',
            DETAIL = 'La posición ' || NEW.kind || ' es ' || posicion || ', no ' || NEW.position_before || ': vuelva a calcular.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS loan_accounting_adjustment_guard_140 ON loan_accounting_adjustments;
CREATE TRIGGER loan_accounting_adjustment_guard_140
BEFORE INSERT OR UPDATE OR DELETE ON loan_accounting_adjustments
FOR EACH ROW EXECUTE FUNCTION loan_accounting_adjustment_guard_140();

/* Cuánto mueve de su posición el hecho vivo de un ajuste. */
CREATE OR REPLACE FUNCTION loan_accounting_adjustment_effect_140(p_tenant_id uuid, p_adjustment_id uuid)
RETURNS numeric AS $$
  SELECT coalesce(sum(
           CASE WHEN componente.direction = 'DEBIT' THEN componente.amount ELSE -componente.amount END
           * CASE ajuste.kind WHEN 'CREDIT_LOSS_PROVISION' THEN -1 ELSE 1 END
         ), 0)
    FROM public.loan_accounting_adjustments ajuste
    JOIN public.accounting_events evento
      ON evento.tenant_id = ajuste.tenant_id AND evento.source_type = 'loan_accounting_adjustment'
     AND evento.source_id = ajuste.id AND evento.reversal_of_event_id IS NULL
     AND evento.status IN ('PENDING', 'UNMAPPED', 'READY', 'POSTED')
    JOIN public.accounting_event_components componente
      ON componente.tenant_id = evento.tenant_id AND componente.event_id = evento.id
     AND componente.loan_id = ajuste.loan_id
   WHERE ajuste.tenant_id = p_tenant_id AND ajuste.id = p_adjustment_id
     AND (
       (ajuste.kind = 'INTEREST_ACCRUAL' AND componente.role_code = 'INTEREST_RECEIVABLE')
       OR (ajuste.kind = 'LATE_FEE_ACCRUAL' AND componente.role_code = 'LATE_FEE_RECEIVABLE')
       OR (ajuste.kind = 'FEE_RECOGNITION' AND componente.role_code = 'LOAN_FEE_RECEIVABLE')
       OR (ajuste.kind = 'FEE_AMORTIZATION' AND componente.component = 'FEE_AMORTIZED_DEFERRED')
       OR (ajuste.kind = 'CAPITALIZATION_REALIZATION' AND componente.component = 'CAPITALIZATION_REALIZED')
       OR (ajuste.kind = 'CREDIT_LOSS_PROVISION' AND componente.role_code = 'CREDIT_LOSS_ALLOWANCE')
     );
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

-- Al COMMIT: cada ajuste tiene su hecho, y el hecho mueve exactamente su importe.
CREATE OR REPLACE FUNCTION loan_accounting_adjustment_effect_check_140() RETURNS trigger AS $$
DECLARE
  efecto numeric;
BEGIN
  efecto := public.loan_accounting_adjustment_effect_140(NEW.tenant_id, NEW.id);
  IF efecto <> NEW.amount THEN
    RAISE EXCEPTION 'LOAN_ACCOUNTING_ADJUSTMENT_UNBALANCED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El ajuste ' || NEW.kind || ' de ' || NEW.amount || ' tiene un hecho que mueve ' || efecto || '.';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS loan_accounting_adjustment_effect_140 ON loan_accounting_adjustments;
CREATE CONSTRAINT TRIGGER loan_accounting_adjustment_effect_140
AFTER INSERT ON loan_accounting_adjustments
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION loan_accounting_adjustment_effect_check_140();

-- ---------------------------------------------------------------------------
-- 8. Orígenes nuevos: el ajuste y el castigo prueban su hecho.
-- ---------------------------------------------------------------------------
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
    ELSE false
  END;
END;
$$ LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp;

-- La cartera (cuenta controlada por Préstamos) también la mueve el castigo.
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
       OR (cuenta.controlled_by = 'LOANS' AND origen NOT IN (
          'payment', 'loan_disbursement', 'loan_workout', 'loan_branch_transfer', 'loan_charge_off'))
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

-- Las dimensiones de préstamo también se derivan de un ajuste o un castigo.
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
      WHEN 'loan_accounting_adjustment' THEN (SELECT a.loan_id FROM public.loan_accounting_adjustments a WHERE a.tenant_id = NEW.tenant_id AND a.id = asiento.source_id)
      WHEN 'loan_charge_off' THEN (SELECT c.loan_id FROM public.loan_charge_offs c WHERE c.tenant_id = NEW.tenant_id AND c.id = asiento.source_id)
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

-- ---------------------------------------------------------------------------
-- 9. RLS de las tablas nuevas.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  tabla text;
BEGIN
  FOREACH tabla IN ARRAY ARRAY[
    'accounting_loan_policies', 'accounting_fee_treatment_rules',
    'accounting_credit_loss_policies', 'accounting_credit_loss_buckets',
    'loan_charge_offs', 'loan_accounting_adjustments'
  ] LOOP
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

-- ---------------------------------------------------------------------------
-- 9b. El cierre concilia la cartera sin los préstamos castigados: su capital
--     salió del mayor con el castigo aunque el cliente lo siga debiendo.
-- ---------------------------------------------------------------------------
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
  ),
  evaluados AS (
    SELECT hecho.*, evento.id AS event_id, evento.status AS event_status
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
       AND NOT (evento.status = 'CANCELED' AND evento.journal_entry_id IS NULL)
  )
  SELECT count(*), (array_agg(source_type || ':' || source_id::text ORDER BY source_type, source_id))[1:5] INTO n, muestra
    FROM evaluados
   WHERE (event_id IS NULL AND event_required) OR (event_id IS NOT NULL AND NOT (event_status = ANY(expected)));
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

-- ---------------------------------------------------------------------------
-- 10. Empresas existentes: edición 2026.2 y sus roles.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  empresa record;
  edicion varchar;
BEGIN
  FOR empresa IN
    SELECT ajuste.tenant_id,
           coalesce(ajuste.initialized_by, (
             SELECT cuenta.created_by FROM accounting_chart_of_accounts cuenta
              WHERE cuenta.tenant_id = ajuste.tenant_id ORDER BY cuenta.created_at, cuenta.id LIMIT 1
           )) AS initialized_by
      FROM accounting_settings ajuste
     WHERE ajuste.initialized_at IS NOT NULL AND ajuste.template_edition IS NOT NULL
     ORDER BY ajuste.tenant_id
  LOOP
    edicion := accounting_upgrade_template_edition_140(empresa.tenant_id, empresa.initialized_by);
    RAISE NOTICE 'Empresa %: plantilla %.', empresa.tenant_id, edicion;
  END LOOP;
END $$;

ALTER TABLE accounting_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_chart_of_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_account_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_event_components FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_events FORCE ROW LEVEL SECURITY;

INSERT INTO schema_migrations(version, name)
VALUES (140, 'loan_ledger_integration') ON CONFLICT (version) DO NOTHING;
COMMIT;
