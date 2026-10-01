-- AlgoCrédito 143: estados financieros sobre el mayor.
--
-- Los estados salen solo de líneas de asientos asentados (entry_kind POSTING,
-- estado POSTED o REVERSED: un reverso es otro asiento). Aquí no se guarda
-- ningún saldo: solo la estructura de presentación, configurable por empresa.
--
--   * Líneas de reporte por estado (situación, resultados, flujo de efectivo)
--     con clave semántica propia, nunca un código de cuenta.
--   * Mapeo cuenta → línea por nodo del árbol: una cuenta hereda la línea de su
--     antecesor mapeado más cercano, así una subcuenta nueva entra sola.
--   * Flujo de efectivo: qué es efectivo y equivalentes (por cuenta o por rol)
--     y reglas de clasificación OPERATING / INVESTING / FINANCING por cuenta,
--     rol, clase o tipo de operación: no solo por número de cuenta.
--
-- Solo agrega objetos; la historia 001-142 es inmutable.
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE IF NOT EXISTS accounting_report_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  statement varchar(20) NOT NULL,
  line_key varchar(40) NOT NULL,
  label varchar(160) NOT NULL,
  section varchar(12) NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  -- NULL: sembrada por AlgoCrédito desde el árbol de la empresa.
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, statement, line_key),
  UNIQUE (tenant_id, id, statement),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_report_line_values_143 CHECK (
    line_key ~ '^[A-Z][A-Z0-9_]{1,39}$' AND length(btrim(label)) > 0
    AND ((statement = 'BALANCE_SHEET' AND section IN ('ASSET', 'LIABILITY', 'EQUITY'))
      OR (statement = 'INCOME_STATEMENT' AND section IN ('INCOME', 'EXPENSE'))
      OR (statement = 'CASH_FLOW' AND section IN ('OPERATING', 'INVESTING', 'FINANCING'))))
);

CREATE TABLE IF NOT EXISTS accounting_report_account_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  statement varchar(20) NOT NULL,
  account_id uuid NOT NULL,
  report_line_id uuid NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, statement, account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, report_line_id, statement)
    REFERENCES accounting_report_lines(tenant_id, id, statement) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_report_mapping_statement_143 CHECK (statement IN ('BALANCE_SHEET', 'INCOME_STATEMENT'))
);

-- La clase de la cuenta decide la sección: una contracuenta de activo (provisión,
-- depreciación) sigue siendo activo y resta dentro de su sección.
CREATE OR REPLACE FUNCTION accounting_report_mapping_guard_143() RETURNS trigger AS $$
DECLARE clase text; seccion text;
BEGIN
  SELECT account_type INTO clase FROM accounting_chart_of_accounts
   WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id;
  SELECT section INTO seccion FROM accounting_report_lines
   WHERE tenant_id = NEW.tenant_id AND id = NEW.report_line_id;
  IF clase IS NULL OR seccion IS NULL OR clase <> seccion THEN
    RAISE EXCEPTION 'ACCOUNTING_REPORT_MAPPING_INVALID' USING ERRCODE = 'P0001',
      DETAIL = 'La cuenta de clase ' || coalesce(clase, '?') || ' no pertenece a la sección ' || coalesce(seccion, '?') || '.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER accounting_report_mapping_guard_143 BEFORE INSERT OR UPDATE ON accounting_report_account_mappings
  FOR EACH ROW EXECUTE FUNCTION accounting_report_mapping_guard_143();

-- Una línea no cambia de estado ni de sección: los mapeos dependen de ello.
CREATE OR REPLACE FUNCTION accounting_report_line_guard_143() RETURNS trigger AS $$
BEGIN
  IF NEW.statement IS DISTINCT FROM OLD.statement OR NEW.section IS DISTINCT FROM OLD.section
     OR NEW.line_key IS DISTINCT FROM OLD.line_key OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'ACCOUNTING_REPORT_LINE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE OR REPLACE TRIGGER accounting_report_line_guard_143 BEFORE UPDATE ON accounting_report_lines
  FOR EACH ROW EXECUTE FUNCTION accounting_report_line_guard_143();

-- Efectivo y equivalentes: por cuenta (con su subárbol) o por rol semántico.
CREATE TABLE IF NOT EXISTS accounting_cash_equivalents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid,
  role_code varchar(40),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_cash_equivalent_shape_143 CHECK ((account_id IS NULL) <> (role_code IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS accounting_cash_equivalent_account_143
  ON accounting_cash_equivalents(tenant_id, account_id) WHERE account_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS accounting_cash_equivalent_role_143
  ON accounting_cash_equivalents(tenant_id, role_code) WHERE role_code IS NOT NULL;

-- Clasificación de la contrapartida de un movimiento de efectivo. Gana la regla
-- más específica: tipo de operación + cuenta, cuenta, rol, tipo de operación,
-- clase de cuenta. Lo que ninguna regla clasifica se muestra sin clasificar.
CREATE TABLE IF NOT EXISTS accounting_cash_flow_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  report_line_id uuid NOT NULL,
  statement varchar(20) NOT NULL DEFAULT 'CASH_FLOW',
  account_id uuid,
  role_code varchar(40),
  operation_type varchar(40),
  account_type varchar(20),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, report_line_id, statement)
    REFERENCES accounting_report_lines(tenant_id, id, statement) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounting_chart_of_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_cash_flow_rule_shape_143 CHECK (
    statement = 'CASH_FLOW'
    AND (account_id IS NOT NULL OR role_code IS NOT NULL OR operation_type IS NOT NULL OR account_type IS NOT NULL)
    AND (account_type IS NULL OR account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'))
    AND (role_code IS NULL OR (account_id IS NULL AND account_type IS NULL))
    AND (account_type IS NULL OR account_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS accounting_cash_flow_rule_criteria_143 ON accounting_cash_flow_rules(
  tenant_id, coalesce(account_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(role_code, ''),
  coalesce(operation_type, ''), coalesce(account_type, ''));

DO $$ DECLARE relation_name text; BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'accounting_report_lines', 'accounting_report_account_mappings', 'accounting_cash_equivalents',
    'accounting_cash_flow_rules'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', relation_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))', relation_name);
  END LOOP;
END $$;

-- Estructura de partida, sembrada desde el árbol de la empresa (no desde
-- códigos fijos): una línea por cada agrupador de segundo nivel de las clases
-- de balance y de resultados, mapeada a ese agrupador; el flujo de efectivo con
-- reglas por rol semántico, clase de cuenta y tipo de operación. Idempotente:
-- lo que la empresa ya configuró no se toca.
CREATE OR REPLACE FUNCTION accounting_seed_report_mappings_143(p_tenant_id uuid) RETURNS void AS $$
DECLARE grupo record; linea uuid; regla record;
BEGIN
  IF EXISTS (SELECT 1 FROM accounting_report_lines WHERE tenant_id = p_tenant_id) THEN
    RETURN;
  END IF;
  FOR grupo IN
    SELECT hijo.id, hijo.code, hijo.name, hijo.account_type,
           row_number() OVER (PARTITION BY hijo.account_type ORDER BY hijo.code) AS orden
      FROM accounting_chart_of_accounts hijo
      JOIN accounting_chart_of_accounts raiz ON raiz.tenant_id = hijo.tenant_id AND raiz.id = hijo.parent_id
     WHERE hijo.tenant_id = p_tenant_id AND raiz.parent_id IS NULL
  LOOP
    INSERT INTO accounting_report_lines (tenant_id, statement, line_key, label, section, sort_order)
    VALUES (p_tenant_id,
            CASE WHEN grupo.account_type IN ('ASSET', 'LIABILITY', 'EQUITY') THEN 'BALANCE_SHEET' ELSE 'INCOME_STATEMENT' END,
            'SEED_' || grupo.code, grupo.name, grupo.account_type, grupo.orden * 10)
    RETURNING id INTO linea;
    INSERT INTO accounting_report_account_mappings (tenant_id, statement, account_id, report_line_id)
    VALUES (p_tenant_id,
            CASE WHEN grupo.account_type IN ('ASSET', 'LIABILITY', 'EQUITY') THEN 'BALANCE_SHEET' ELSE 'INCOME_STATEMENT' END,
            grupo.id, linea);
  END LOOP;
  -- Cuentas colgadas directamente de una raíz, si las hubiera: su propia línea.
  FOR grupo IN
    SELECT raiz.id, raiz.code, raiz.name, raiz.account_type
      FROM accounting_chart_of_accounts raiz
     WHERE raiz.tenant_id = p_tenant_id AND raiz.parent_id IS NULL
  LOOP
    INSERT INTO accounting_report_lines (tenant_id, statement, line_key, label, section, sort_order)
    VALUES (p_tenant_id,
            CASE WHEN grupo.account_type IN ('ASSET', 'LIABILITY', 'EQUITY') THEN 'BALANCE_SHEET' ELSE 'INCOME_STATEMENT' END,
            'SEED_ROOT_' || grupo.account_type, 'Otras cuentas de ' || lower(grupo.name), grupo.account_type, 9990)
    RETURNING id INTO linea;
    INSERT INTO accounting_report_account_mappings (tenant_id, statement, account_id, report_line_id)
    VALUES (p_tenant_id,
            CASE WHEN grupo.account_type IN ('ASSET', 'LIABILITY', 'EQUITY') THEN 'BALANCE_SHEET' ELSE 'INCOME_STATEMENT' END,
            grupo.id, linea);
  END LOOP;

  INSERT INTO accounting_report_lines (tenant_id, statement, line_key, label, section, sort_order) VALUES
    (p_tenant_id, 'CASH_FLOW', 'OPERATING_LOANS', 'Desembolsos y cobros de capital de préstamos', 'OPERATING', 10),
    (p_tenant_id, 'CASH_FLOW', 'OPERATING_INCOME', 'Cobros de intereses, mora, comisiones y otros ingresos', 'OPERATING', 20),
    (p_tenant_id, 'CASH_FLOW', 'OPERATING_EXPENSES', 'Pagos a proveedores, personal y otros gastos', 'OPERATING', 30),
    (p_tenant_id, 'CASH_FLOW', 'OPERATING_THIRD_PARTIES', 'Cobros y pagos por cuenta de terceros e impuestos', 'OPERATING', 40),
    (p_tenant_id, 'CASH_FLOW', 'INVESTING_ASSETS', 'Adquisición y venta de activos', 'INVESTING', 10),
    (p_tenant_id, 'CASH_FLOW', 'FINANCING_DEBT', 'Financiamientos recibidos y pagados', 'FINANCING', 10),
    (p_tenant_id, 'CASH_FLOW', 'FINANCING_EQUITY', 'Aportes y distribuciones de capital', 'FINANCING', 20);

  FOR regla IN SELECT * FROM (VALUES
      ('OPERATING_LOANS', 'LOAN_PRINCIPAL_RECEIVABLE', NULL, NULL),
      ('OPERATING_INCOME', 'INTEREST_RECEIVABLE', NULL, NULL),
      ('OPERATING_INCOME', 'LATE_FEE_RECEIVABLE', NULL, NULL),
      ('OPERATING_INCOME', 'LOAN_FEE_RECEIVABLE', NULL, NULL),
      ('OPERATING_THIRD_PARTIES', 'LOAN_FEE_TAX_PAYABLE', NULL, NULL),
      ('OPERATING_THIRD_PARTIES', 'LOAN_FEE_PASS_THROUGH_PAYABLE', NULL, NULL),
      ('OPERATING_EXPENSES', 'PAYROLL_NET_PAYABLE', NULL, NULL),
      ('OPERATING_EXPENSES', NULL, 'OPERATIONAL_EXPENSE_PAYMENT', NULL),
      ('OPERATING_EXPENSES', NULL, 'PAYROLL_PAYMENT', NULL),
      ('OPERATING_INCOME', NULL, NULL, 'INCOME'),
      ('OPERATING_EXPENSES', NULL, NULL, 'EXPENSE'),
      ('FINANCING_EQUITY', NULL, NULL, 'EQUITY')
    ) AS v(line_key, role_code, operation_type, account_type)
  LOOP
    INSERT INTO accounting_cash_flow_rules (tenant_id, report_line_id, role_code, operation_type, account_type)
    SELECT p_tenant_id, l.id, regla.role_code, regla.operation_type, regla.account_type
      FROM accounting_report_lines l
     WHERE l.tenant_id = p_tenant_id AND l.statement = 'CASH_FLOW' AND l.line_key = regla.line_key;
  END LOOP;

  INSERT INTO accounting_cash_equivalents (tenant_id, role_code)
  SELECT p_tenant_id, v.role_code FROM (VALUES
    ('VAULT_CASH_CONTROL'), ('CASHIER_CASH_CONTROL'), ('OFFICER_CASH_CONTROL'), ('PAYMENT_CASH_CONTROL'),
    ('PAYMENT_BANK_CONTROL'), ('CASH_IN_TRANSIT_CONTROL'), ('LEGACY_CASH_OPENING')) AS v(role_code)
  ON CONFLICT DO NOTHING;
  -- El agrupador que contiene esas cuentas (salvo la raíz de la clase) también
  -- es efectivo y equivalentes: una caja o banco nuevo bajo él entra solo.
  INSERT INTO accounting_cash_equivalents (tenant_id, account_id)
  SELECT DISTINCT p_tenant_id, padre.id
    FROM accounting_account_roles rol
    JOIN accounting_chart_of_accounts cuenta ON cuenta.tenant_id = rol.tenant_id AND cuenta.id = rol.account_id
    JOIN accounting_chart_of_accounts padre ON padre.tenant_id = cuenta.tenant_id AND padre.id = cuenta.parent_id
   WHERE rol.tenant_id = p_tenant_id AND rol.status = 'ACTIVE' AND padre.parent_id IS NOT NULL
     AND rol.role_code IN ('VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL', 'OFFICER_CASH_CONTROL',
                           'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL')
  ON CONFLICT DO NOTHING;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- Se recorre `organizations` y se fija la empresa antes de leer su
-- configuración: con RLS forzada, un rol sin BYPASSRLS no vería ninguna fila de
-- `accounting_settings` sin tenant y la siembra no ocurriría.
DO $$ DECLARE empresa uuid; BEGIN
  FOR empresa IN SELECT id FROM organizations ORDER BY created_at, id LOOP
    PERFORM set_config('app.tenant_id', empresa::text, true);
    IF EXISTS (SELECT 1 FROM accounting_settings WHERE tenant_id = empresa AND initialized_at IS NOT NULL) THEN
      PERFORM accounting_seed_report_mappings_143(empresa);
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

INSERT INTO schema_migrations(version, name) VALUES (143, 'financial_reporting') ON CONFLICT (version) DO NOTHING;
COMMIT;
