-- PrestaFlow 084: empleados y nómina.
--
-- ¿Por qué una tabla aparte de `users`?
--
-- `users` es **global**: no tiene `tenant_id` y la misma persona puede
-- trabajar para dos empresas a través de `memberships`. Un empleado, en
-- cambio, pertenece a una empresa concreta, tiene salario, contrato y
-- expediente laboral, y muy a menudo **no accede al sistema**: el conserje o
-- el mensajero cobran nómina y no tienen usuario. Al revés también pasa: el
-- contador externo tiene usuario y no está en nómina.
--
-- Por eso el vínculo es opcional y va en `employees.user_id`, único **por
-- empresa**: la misma persona puede ser empleada de dos empresas distintas y
-- son dos expedientes, no uno.
--
-- Todo lo que cobra —contratos, salarios, nómina— cuelga de `employee_id`,
-- nunca de `user_id`. Si mañana se le retira el acceso a alguien, su historia
-- laboral no se mueve.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- Empleados
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_code varchar(32) NOT NULL,
  -- 0..1 con usuario. `ON DELETE SET NULL`: quitarle el acceso a alguien no
  -- puede borrar su expediente laboral ni su historial de nómina.
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  first_name varchar(80) NOT NULL,
  last_name varchar(80) NOT NULL,
  document_type varchar(20) NOT NULL DEFAULT 'CEDULA',
  document_number varchar(40),
  issuing_country varchar(2),
  email varchar(254),
  phone varchar(40),
  address varchar(240),
  branch_id uuid REFERENCES branches(id) ON DELETE RESTRICT,
  department varchar(80),
  position varchar(80) NOT NULL,
  hired_on date NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  terminated_on date,
  termination_reason varchar(1000),
  contract_type varchar(30) NOT NULL DEFAULT 'INDEFINITE',
  contract_starts_on date,
  contract_ends_on date,
  -- Nunca punto flotante: el salario entra en cálculos autoritativos.
  base_salary numeric(14,2) NOT NULL DEFAULT 0,
  currency char(3) NOT NULL DEFAULT 'DOP',
  pay_frequency varchar(20) NOT NULL DEFAULT 'MONTHLY',
  bank_name varchar(120),
  bank_account_type varchar(20),
  bank_account_number varchar(60),
  notes varchar(2000),
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT employees_status_084 CHECK (
    status IN ('ACTIVE', 'INACTIVE', 'TERMINATED')
  ),
  -- Un empleado terminado tiene fecha y motivo; uno activo no los tiene. Sin
  -- esto, una baja a medias deja a alguien fuera de nómina sin dejar rastro
  -- de por qué.
  CONSTRAINT employees_termination_shape_084 CHECK (
    (status <> 'TERMINATED' AND terminated_on IS NULL)
    OR (
      status = 'TERMINATED'
      AND terminated_on IS NOT NULL
      AND length(btrim(COALESCE(termination_reason, ''))) >= 3
    )
  ),
  CONSTRAINT employees_contract_type_084 CHECK (
    contract_type IN ('INDEFINITE', 'FIXED_TERM', 'TEMPORARY', 'SERVICES', 'TRIAL')
  ),
  -- Un contrato a plazo necesita saber cuándo termina; uno indefinido no.
  CONSTRAINT employees_contract_dates_084 CHECK (
    contract_ends_on IS NULL
    OR contract_starts_on IS NULL
    OR contract_ends_on >= contract_starts_on
  ),
  CONSTRAINT employees_fixed_term_end_084 CHECK (
    contract_type <> 'FIXED_TERM' OR contract_ends_on IS NOT NULL
  ),
  CONSTRAINT employees_pay_frequency_084 CHECK (
    pay_frequency IN ('MONTHLY', 'BIWEEKLY', 'WEEKLY', 'FORTNIGHTLY')
  ),
  CONSTRAINT employees_base_salary_084 CHECK (base_salary >= 0),
  CONSTRAINT employees_currency_084 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT employees_hired_before_termination_084 CHECK (
    terminated_on IS NULL OR terminated_on >= hired_on
  ),
  UNIQUE (tenant_id, employee_code)
);

-- Un usuario no puede ser dos empleados de la misma empresa. Parcial: muchos
-- empleados sin usuario no chocan entre sí.
CREATE UNIQUE INDEX IF NOT EXISTS employees_tenant_user_084
  ON employees (tenant_id, user_id)
  WHERE user_id IS NOT NULL;

-- El documento identifica a la persona dentro de la empresa cuando existe.
CREATE UNIQUE INDEX IF NOT EXISTS employees_tenant_document_084
  ON employees (tenant_id, document_type, document_number)
  WHERE document_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS employees_tenant_status_084
  ON employees (tenant_id, status, last_name, first_name);
CREATE INDEX IF NOT EXISTS employees_tenant_branch_084
  ON employees (tenant_id, branch_id) WHERE branch_id IS NOT NULL;
-- Contratos por vencer: índice parcial, no crece con los indefinidos.
CREATE INDEX IF NOT EXISTS employees_contract_expiry_084
  ON employees (tenant_id, contract_ends_on)
  WHERE contract_ends_on IS NOT NULL AND status = 'ACTIVE';

COMMENT ON COLUMN employees.user_id IS
  'Vínculo opcional con la cuenta de acceso. Único por empresa. Nulo en quien '
  'cobra nómina sin usar el sistema.';
COMMENT ON COLUMN employees.bank_account_number IS
  'Dato sensible: solo se devuelve a quien tiene employees.salary.view.';


-- ---------------------------------------------------------------------------
-- Historial laboral
--
-- Lo que cambia con el tiempo: cargo, salario, sucursal, departamento,
-- contrato y estado. Se guarda el antes y el después con su motivo, porque
-- «¿desde cuándo gana esto?» es la pregunta que se hace siempre y la fila
-- actual de `employees` no la responde.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS employee_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  change_type varchar(30) NOT NULL,
  previous_value jsonb,
  new_value jsonb NOT NULL,
  effective_on date NOT NULL,
  reason varchar(1000) NOT NULL,
  changed_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT employee_history_type_084 CHECK (
    change_type IN (
      'HIRED', 'POSITION', 'SALARY', 'BRANCH', 'DEPARTMENT',
      'CONTRACT', 'STATUS', 'TERMINATED', 'REHIRED'
    )
  ),
  CONSTRAINT employee_history_reason_084 CHECK (
    length(btrim(reason)) >= 3
  )
);

CREATE INDEX IF NOT EXISTS employee_history_employee_084
  ON employee_history (tenant_id, employee_id, effective_on DESC, created_at DESC);

-- ---------------------------------------------------------------------------
-- Documentos del empleado
--
-- Mismo patrón que los documentos de préstamo: versionados, con huella de
-- integridad y **archivado en lugar de borrado**. Un contrato firmado que
-- desaparece no se puede reconstruir.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS employee_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES stored_files(id) ON DELETE RESTRICT,
  document_type varchar(40) NOT NULL,
  title varchar(180) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  integrity_sha256 char(64) NOT NULL,
  uploaded_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  is_archived boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  archived_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  archive_reason varchar(1000),
  CONSTRAINT employee_documents_integrity_084 CHECK (
    integrity_sha256 ~ '^[a-f0-9]{64}$'
  ),
  CONSTRAINT employee_documents_archive_084 CHECK (
    (is_archived = false AND archived_at IS NULL AND archived_by IS NULL
      AND archive_reason IS NULL)
    OR (is_archived = true AND archived_at IS NOT NULL AND archived_by IS NOT NULL
      AND length(btrim(archive_reason)) >= 3)
  ),
  UNIQUE (tenant_id, employee_id, document_type, version)
);

CREATE INDEX IF NOT EXISTS employee_documents_employee_084
  ON employee_documents (tenant_id, employee_id, created_at DESC)
  WHERE is_archived = false;

-- ---------------------------------------------------------------------------
-- Conceptos de nómina: **configurables, nunca cableados**
--
-- Aquí no hay ningún porcentaje dominicano escrito en el código. Ni TSS, ni
-- AFP, ni ISR. La razón no es pereza: esas tasas cambian por ley, difieren
-- por tipo de contrato y no son las mismas en otro país. Un número cableado
-- se convierte en un error silencioso el día que cambia, y en una migración
-- de datos el día que la empresa opera fuera del país.
--
-- Cada empresa define sus conceptos con su fórmula. El sistema aporta el
-- mecanismo —fijo, porcentaje de la base, porcentaje del bruto, por hora— y
-- la empresa aporta los valores.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payroll_concepts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code varchar(40) NOT NULL,
  name varchar(120) NOT NULL,
  kind varchar(20) NOT NULL,
  calculation varchar(30) NOT NULL,
  -- Importe fijo, porcentaje o tarifa por hora, según `calculation`.
  value numeric(14,4) NOT NULL DEFAULT 0,
  -- Tope opcional: muchas cotizaciones dejan de aplicarse pasado un salario.
  cap_amount numeric(14,2),
  applies_by_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 100,
  notes varchar(1000),
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT payroll_concepts_kind_084 CHECK (kind IN ('EARNING', 'DEDUCTION')),
  CONSTRAINT payroll_concepts_calculation_084 CHECK (
    calculation IN (
      'FIXED', 'PERCENT_OF_BASE', 'PERCENT_OF_GROSS', 'PER_HOUR', 'MANUAL'
    )
  ),
  CONSTRAINT payroll_concepts_value_084 CHECK (value >= 0),
  CONSTRAINT payroll_concepts_cap_084 CHECK (
    cap_amount IS NULL OR cap_amount >= 0
  ),
  UNIQUE (tenant_id, code)
);

CREATE INDEX IF NOT EXISTS payroll_concepts_tenant_active_084
  ON payroll_concepts (tenant_id, kind, sort_order)
  WHERE is_active = true;

-- ---------------------------------------------------------------------------
-- Adelantos y préstamos al empleado
--
-- Se descuentan por nómina en cuotas. Deliberadamente **separados de la
-- cartera de préstamos a clientes**: no son un producto financiero, no
-- generan interés ni mora, y mezclarlos contaminaría los indicadores de
-- cartera con dinero que no es cartera.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS employee_advances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  granted_on date NOT NULL,
  amount numeric(14,2) NOT NULL,
  currency char(3) NOT NULL,
  installments integer NOT NULL DEFAULT 1,
  installment_amount numeric(14,2) NOT NULL,
  outstanding numeric(14,2) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE',
  reason varchar(1000) NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT employee_advances_status_084 CHECK (
    status IN ('ACTIVE', 'SETTLED', 'CANCELED')
  ),
  CONSTRAINT employee_advances_amounts_084 CHECK (
    amount > 0 AND installment_amount > 0
    AND installments >= 1
    AND outstanding >= 0 AND outstanding <= amount
  ),
  CONSTRAINT employee_advances_reason_084 CHECK (length(btrim(reason)) >= 3),
  CONSTRAINT employee_advances_currency_084 CHECK (currency ~ '^[A-Z]{3}$')
);

CREATE INDEX IF NOT EXISTS employee_advances_pending_084
  ON employee_advances (tenant_id, employee_id)
  WHERE status = 'ACTIVE' AND outstanding > 0;

-- ---------------------------------------------------------------------------
-- Períodos de nómina
--
-- El estado manda sobre lo que se puede tocar. `CLOSED` es final: una nómina
-- cerrada ya se pagó y ya se declaró, así que no se edita nunca. Corregirla
-- se hace **anulando** —queda el rastro— y creando otra, igual que un pago
-- confirmado no se edita sino que se reversa.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payroll_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code varchar(32) NOT NULL,
  name varchar(120) NOT NULL,
  branch_id uuid REFERENCES branches(id) ON DELETE RESTRICT,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  pay_date date NOT NULL,
  pay_frequency varchar(20) NOT NULL,
  currency char(3) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'DRAFT',
  employee_count integer NOT NULL DEFAULT 0,
  total_gross numeric(16,2) NOT NULL DEFAULT 0,
  total_deductions numeric(16,2) NOT NULL DEFAULT 0,
  total_net numeric(16,2) NOT NULL DEFAULT 0,
  calculated_at timestamptz,
  calculated_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  approved_at timestamptz,
  approved_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  closed_at timestamptz,
  closed_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  canceled_at timestamptz,
  canceled_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  cancel_reason varchar(1000),
  notes varchar(2000),
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT payroll_periods_status_084 CHECK (
    status IN ('DRAFT', 'CALCULATED', 'IN_REVIEW', 'APPROVED', 'CLOSED', 'CANCELED')
  ),
  CONSTRAINT payroll_periods_dates_084 CHECK (ends_on >= starts_on),
  CONSTRAINT payroll_periods_pay_date_084 CHECK (pay_date >= starts_on),
  CONSTRAINT payroll_periods_frequency_084 CHECK (
    pay_frequency IN ('MONTHLY', 'BIWEEKLY', 'WEEKLY', 'FORTNIGHTLY')
  ),
  CONSTRAINT payroll_periods_currency_084 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT payroll_periods_totals_084 CHECK (
    total_gross >= 0 AND total_deductions >= 0 AND employee_count >= 0
  ),
  -- Cada marca de estado exige su firma y su momento. Sin esto se puede
  -- llegar a `APPROVED` sin que conste quién aprobó.
  CONSTRAINT payroll_periods_calculated_shape_084 CHECK (
    (calculated_at IS NULL) = (calculated_by IS NULL)
  ),
  CONSTRAINT payroll_periods_reviewed_shape_084 CHECK (
    (reviewed_at IS NULL) = (reviewed_by IS NULL)
  ),
  CONSTRAINT payroll_periods_approved_shape_084 CHECK (
    (approved_at IS NULL) = (approved_by IS NULL)
  ),
  CONSTRAINT payroll_periods_closed_shape_084 CHECK (
    (closed_at IS NULL) = (closed_by IS NULL)
  ),
  -- Anular exige motivo: es la única salida de una nómina ya calculada y
  -- tiene que quedar explicado por qué.
  CONSTRAINT payroll_periods_cancel_shape_084 CHECK (
    (status <> 'CANCELED' AND canceled_at IS NULL AND canceled_by IS NULL)
    OR (
      status = 'CANCELED'
      AND canceled_at IS NOT NULL AND canceled_by IS NOT NULL
      AND length(btrim(COALESCE(cancel_reason, ''))) >= 3
    )
  ),
  -- Estados avanzados exigen las firmas anteriores: no se cierra lo que no
  -- se aprobó, ni se aprueba lo que no se calculó.
  CONSTRAINT payroll_periods_progression_084 CHECK (
    (status <> 'APPROVED' OR (calculated_at IS NOT NULL AND approved_at IS NOT NULL))
    AND (status <> 'CLOSED' OR (approved_at IS NOT NULL AND closed_at IS NOT NULL))
  ),
  UNIQUE (tenant_id, code)
);

-- Dos nóminas abiertas del mismo alcance y período se pisan entre sí.
CREATE UNIQUE INDEX IF NOT EXISTS payroll_periods_open_range_084
  ON payroll_periods (
    tenant_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid),
    starts_on, ends_on
  )
  WHERE status NOT IN ('CANCELED');

CREATE INDEX IF NOT EXISTS payroll_periods_tenant_status_084
  ON payroll_periods (tenant_id, status, pay_date DESC);

-- ---------------------------------------------------------------------------
-- Renglón de nómina: un empleado dentro de un período
--
-- **Guarda una copia de lo que valía el empleado al calcular.** Ese es el
-- punto entero de esta tabla: si en marzo se sube el sueldo, la nómina de
-- febrero —ya cerrada y ya pagada— no puede cambiar sola. `employee_snapshot`
-- conserva cargo, sucursal, contrato y datos bancarios tal como estaban, y
-- `base_salary_snapshot` el sueldo que se usó de verdad.
--
-- Sin esto, reimprimir un volante de hace seis meses devolvería cifras que
-- nunca se pagaron.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payroll_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  period_id uuid NOT NULL REFERENCES payroll_periods(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  employee_snapshot jsonb NOT NULL,
  base_salary_snapshot numeric(14,2) NOT NULL,
  currency char(3) NOT NULL,
  worked_days numeric(6,2),
  overtime_hours numeric(8,2) NOT NULL DEFAULT 0,
  gross_amount numeric(14,2) NOT NULL DEFAULT 0,
  deductions_amount numeric(14,2) NOT NULL DEFAULT 0,
  net_amount numeric(14,2) NOT NULL DEFAULT 0,
  notes varchar(1000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT payroll_items_amounts_084 CHECK (
    base_salary_snapshot >= 0
    AND gross_amount >= 0
    AND deductions_amount >= 0
    AND overtime_hours >= 0
  ),
  -- El neto es exactamente bruto menos deducciones. Si alguna vez deja de
  -- serlo, el volante y la transferencia dirían cosas distintas.
  CONSTRAINT payroll_items_net_084 CHECK (
    net_amount = gross_amount - deductions_amount
  ),
  CONSTRAINT payroll_items_currency_084 CHECK (currency ~ '^[A-Z]{3}$'),
  -- Un empleado aparece una sola vez por período.
  UNIQUE (tenant_id, period_id, employee_id)
);

CREATE INDEX IF NOT EXISTS payroll_items_period_084
  ON payroll_items (tenant_id, period_id);
CREATE INDEX IF NOT EXISTS payroll_items_employee_084
  ON payroll_items (tenant_id, employee_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Los conceptos aplicados a ese renglón
--
-- También con copia: el nombre y la fórmula del concepto se guardan tal como
-- estaban. Renombrar «Bono de transporte» el año que viene no puede reescribir
-- los volantes de este año.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payroll_item_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES payroll_items(id) ON DELETE CASCADE,
  concept_id uuid REFERENCES payroll_concepts(id) ON DELETE RESTRICT,
  advance_id uuid REFERENCES employee_advances(id) ON DELETE RESTRICT,
  kind varchar(20) NOT NULL,
  code varchar(40) NOT NULL,
  label varchar(120) NOT NULL,
  calculation varchar(30) NOT NULL,
  rate numeric(14,4),
  amount numeric(14,2) NOT NULL,
  source varchar(20) NOT NULL DEFAULT 'RULE',
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT payroll_item_lines_kind_084 CHECK (kind IN ('EARNING', 'DEDUCTION')),
  CONSTRAINT payroll_item_lines_amount_084 CHECK (amount >= 0),
  CONSTRAINT payroll_item_lines_source_084 CHECK (
    source IN ('RULE', 'MANUAL', 'ADVANCE', 'OVERTIME', 'BASE')
  ),
  -- Una línea de adelanto tiene que apuntar al adelanto que descuenta; si no,
  -- el saldo del empleado y la nómina dejan de cuadrar.
  CONSTRAINT payroll_item_lines_advance_084 CHECK (
    (source <> 'ADVANCE' AND advance_id IS NULL)
    OR (source = 'ADVANCE' AND advance_id IS NOT NULL AND kind = 'DEDUCTION')
  )
);

CREATE INDEX IF NOT EXISTS payroll_item_lines_item_084
  ON payroll_item_lines (tenant_id, item_id, kind, sort_order);
CREATE INDEX IF NOT EXISTS payroll_item_lines_advance_084_idx
  ON payroll_item_lines (tenant_id, advance_id)
  WHERE advance_id IS NOT NULL;


-- ---------------------------------------------------------------------------
-- Aislamiento por empresa y marcas de tiempo
--
-- `FORCE ROW LEVEL SECURITY` alcanza también al dueño de la tabla: ni una
-- consulta con el rol de la aplicación puede ver la nómina de otra empresa,
-- que en este módulo significa los sueldos de otra empresa.
-- ---------------------------------------------------------------------------
DO $$
DECLARE protected_table text;
BEGIN
  FOREACH protected_table IN ARRAY ARRAY[
    'employees', 'employee_history', 'employee_documents',
    'payroll_concepts', 'employee_advances',
    'payroll_periods', 'payroll_items', 'payroll_item_lines'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', protected_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', protected_table);
    -- PostgreSQL no admite `CREATE POLICY IF NOT EXISTS`: se retira primero,
    -- dentro de la misma transacción, así que no hay ventana sin protección.
    EXECUTE format(
      'DROP POLICY IF EXISTS tenant_isolation ON %I', protected_table
    );
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      protected_table);
  END LOOP;
END $$;

DO $$
DECLARE stamped_table text;
BEGIN
  FOREACH stamped_table IN ARRAY ARRAY[
    'employees', 'payroll_concepts', 'employee_advances',
    'payroll_periods', 'payroll_items'
  ] LOOP
    EXECUTE format(
      'DROP TRIGGER IF EXISTS %I ON %I',
      stamped_table || '_updated_at', stamped_table
    );
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I
       FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      stamped_table || '_updated_at', stamped_table
    );
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Una nómina cerrada no se toca.
--
-- La regla vive en la base, no solo en la API: cualquier camino que intente
-- reescribir un renglón o una línea de un período `CLOSED` se detiene aquí.
-- Es la misma decisión que con los pagos confirmados —se reversa, no se
-- edita— y la base es el único sitio donde no se puede rodear.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION payroll_reject_closed_write_084()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE affected_period uuid;
        period_status text;
BEGIN
  IF TG_TABLE_NAME = 'payroll_items' THEN
    affected_period := COALESCE(NEW.period_id, OLD.period_id);
  ELSE
    SELECT item.period_id INTO affected_period
      FROM payroll_items AS item
     WHERE item.id = COALESCE(NEW.item_id, OLD.item_id);
  END IF;
  SELECT status INTO period_status
    FROM payroll_periods WHERE id = affected_period;
  IF period_status = 'CLOSED' THEN
    RAISE EXCEPTION
      'La nomina esta cerrada y no admite cambios. Anulala y crea otra.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$function$;

DROP TRIGGER IF EXISTS payroll_items_closed_guard_084 ON payroll_items;
CREATE TRIGGER payroll_items_closed_guard_084
BEFORE INSERT OR UPDATE OR DELETE ON payroll_items
FOR EACH ROW EXECUTE FUNCTION payroll_reject_closed_write_084();

DROP TRIGGER IF EXISTS payroll_item_lines_closed_guard_084 ON payroll_item_lines;
CREATE TRIGGER payroll_item_lines_closed_guard_084
BEFORE INSERT OR UPDATE OR DELETE ON payroll_item_lines
FOR EACH ROW EXECUTE FUNCTION payroll_reject_closed_write_084();

INSERT INTO schema_migrations (version, name)
VALUES (84, 'employees_payroll')
ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name;

COMMIT;
