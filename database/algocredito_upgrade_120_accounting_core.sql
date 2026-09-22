-- AlgoCrédito 120: núcleo contable.
--
-- La auditoría contable encontró que el motor de la 063 asentaba cada hecho
-- con exactamente dos líneas y sin ninguna entidad que representara el hecho
-- contable en sí: un cobro de 110 con 100 de capital, 8 de interés y 2 de
-- mora se asentaba entero contra la cartera, ningún ingreso llegaba nunca al
-- libro mayor, y la base admitía marcar un asiento REVERSED sin reverso,
-- crear un asiento POSTING sin líneas o un asiento "manual" contra la cuenta
-- de caja por SQL directo. Esta migración pone el núcleo que faltaba:
--
--   1. accounting_events: el hecho contable, durable e idempotente, con su
--      estado (PENDING, UNMAPPED, READY, POSTED, REVERSED), sus componentes
--      (capital, interés, mora, cargos) y sus vínculos con el asiento y con
--      su reverso. Un hecho de negocio produce a lo sumo un asiento efectivo
--      por mucho que se reintente.
--   2. Asientos multilínea: mínimo dos líneas, débitos = créditos = importe,
--      cuentas activas y posteables. La base lo comprueba al confirmar.
--   3. Roles de cuenta (accounting_account_roles): qué cuenta representa la
--      cartera, el ingreso por interés, el ingreso por mora, el ingreso por
--      cargos y el medio de cobro (caja, banco, tarjeta). El reparto real del
--      cobro decide las líneas; contabilidad no recalcula nada.
--   4. Guardas: un POSTED solo pasa a REVERSED con su reverso enlazado; ningún
--      asiento POSTING queda sin líneas; el origen de un asiento es uno de los
--      hechos formales del sistema (nada de 'manual'); las cuentas
--      controladas por un subledger (caja, cartera, banco) solo reciben
--      líneas de los hechos de ese subledger; una cuenta con historia no
--      cambia de código, tipo ni naturaleza; una cuenta inactiva no recibe
--      líneas ni mapeos; una cuenta usada por un mapeo o rol activo no se
--      desactiva.
--
-- No modifica ningún asiento existente: los hechos ya asentados reciben su
-- fila de evento con el estado que ya tenían, y los pendientes de la cola de
-- "sin cuenta" reciben la suya en UNMAPPED. Las cuentas de ingreso nuevas se
-- siembran con ON CONFLICT DO NOTHING, igual que hizo el alta original con
-- las demás; el contable puede cambiarlas desde los roles.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 0. La migración convierte datos de todas las empresas.
--
-- Las tablas contables tienen FORCE ROW LEVEL SECURITY, que alcanza también
-- al dueño: sin `app.tenant_id` el migrador ve cero filas y un UPDATE o un
-- INSERT ... SELECT terminan "bien" sin hacer nada (así se quedó sin instalar
-- el mapeo por origen y método de la 118 en las empresas existentes). Mientras
-- dura esta transacción se suspende FORCE en las tablas que se convierten;
-- al final se restablece. Solo el dueño puede hacerlo, y solo aquí.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_chart_of_accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_operation_mappings NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_entries NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_unmapped_operations NO FORCE ROW LEVEL SECURITY;

-- Mapeos de la 118 que la RLS forzada dejó sin instalar: misma regla, mismas
-- cuentas, y solo donde falten.
INSERT INTO accounting_operation_mappings (
  tenant_id, branch_id, operation_type, currency,
  debit_account_id, credit_account_id, change_reason, created_by
)
SELECT
  nuevo.tenant_id, NULL, nuevo.operation_type, nuevo.currency,
  nuevo.debit_account_id, nuevo.credit_account_id,
  'Mapeo por defecto de la 118 instalado por la migración 120.',
  nuevo.created_by
FROM (
  SELECT
    plan.tenant_id,
    moneda.currency,
    regla.operation_type,
    (SELECT id FROM accounting_chart_of_accounts c
      WHERE c.tenant_id = plan.tenant_id AND c.code = regla.debit_code) AS debit_account_id,
    (SELECT id FROM accounting_chart_of_accounts c
      WHERE c.tenant_id = plan.tenant_id AND c.code = regla.credit_code) AS credit_account_id,
    (SELECT created_by FROM accounting_chart_of_accounts c
      WHERE c.tenant_id = plan.tenant_id ORDER BY c.created_at LIMIT 1) AS created_by
  FROM (SELECT DISTINCT tenant_id FROM accounting_chart_of_accounts) AS plan
  CROSS JOIN (VALUES
    ('CASHIER_SHORTAGE',       '5900', '1105'),
    ('CASHIER_OVERAGE',        '1105', '4900'),
    ('OFFICER_SHORTAGE',       '5900', '1108'),
    ('OFFICER_OVERAGE',        '1108', '4900'),
    ('LOAN_PAYMENT_BANK',      '1120', '1200'),
    ('LOAN_DISBURSEMENT_CASH', '1200', '1105')
  ) AS regla(operation_type, debit_code, credit_code)
  CROSS JOIN LATERAL (
    SELECT DISTINCT b.currency FROM branches b WHERE b.tenant_id = plan.tenant_id
    UNION
    SELECT o.currency FROM organizations o WHERE o.id = plan.tenant_id
  ) AS moneda
) AS nuevo
WHERE nuevo.debit_account_id IS NOT NULL
  AND nuevo.credit_account_id IS NOT NULL
  AND nuevo.created_by IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM accounting_operation_mappings m
     WHERE m.tenant_id = nuevo.tenant_id AND m.branch_id IS NULL
       AND m.operation_type = nuevo.operation_type AND m.currency = nuevo.currency
  );

-- ---------------------------------------------------------------------------
-- 1. Plan de cuentas: posteo, control por subledger y cuentas de ingreso.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_chart_of_accounts
  ADD COLUMN IF NOT EXISTS allows_posting boolean NOT NULL DEFAULT true;
ALTER TABLE accounting_chart_of_accounts
  ADD COLUMN IF NOT EXISTS controlled_by varchar(20);
ALTER TABLE accounting_chart_of_accounts
  DROP CONSTRAINT IF EXISTS accounting_account_controlled_by_valid_120;
ALTER TABLE accounting_chart_of_accounts
  ADD CONSTRAINT accounting_account_controlled_by_valid_120 CHECK (
    controlled_by IS NULL OR controlled_by IN ('CASH', 'LOANS', 'BANK')
  );

-- Las cuentas sembradas por el alta quedan bajo el subledger que las mueve.
UPDATE accounting_chart_of_accounts
   SET controlled_by = CASE code
         WHEN '1100' THEN 'CASH'
         WHEN '1105' THEN 'CASH'
         WHEN '1108' THEN 'CASH'
         WHEN '1120' THEN 'BANK'
         WHEN '1200' THEN 'LOANS'
       END
 WHERE code IN ('1100', '1105', '1108', '1120', '1200')
   AND controlled_by IS NULL;

-- Cuentas de ingreso del reparto de cobros, para toda empresa que ya tiene
-- plan. Mismo criterio que el alta: si el código ya existe, no se toca.
INSERT INTO accounting_chart_of_accounts (
  tenant_id, code, name, account_type, normal_balance, description, created_by
)
SELECT plan.tenant_id, cuenta.code, cuenta.name, 'INCOME', 'CREDIT',
       cuenta.description, plan.created_by
  FROM (
    SELECT tenant_id, min(created_by::text)::uuid AS created_by
      FROM accounting_chart_of_accounts
     GROUP BY tenant_id
  ) plan
 CROSS JOIN (VALUES
   ('4100', 'Ingresos por intereses',
    'Interés de los préstamos, reconocido al cobrarse.'),
   ('4200', 'Ingresos por mora',
    'Penalidad por atraso cobrada sobre cuotas vencidas.'),
   ('4300', 'Ingresos por cargos y comisiones',
    'Cargos del producto incluidos en las cuotas, reconocidos al cobrarse.')
 ) AS cuenta(code, name, description)
    ON CONFLICT (tenant_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Roles de cuenta: qué cuenta representa cada componente del reparto y
--    cada medio de cobro. Sucursal concreta antes que "todas".
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_account_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid,
  role_code varchar(40) NOT NULL,
  currency char(3) NOT NULL,
  account_id uuid NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'ACTIVE',
  change_reason varchar(500) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  disabled_by uuid,
  disabled_at timestamptz,
  UNIQUE (tenant_id, id),
  CONSTRAINT accounting_role_code_valid_120 CHECK (role_code IN (
    'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_INCOME', 'LATE_FEE_INCOME',
    'OTHER_CHARGE_INCOME', 'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL',
    'PAYMENT_CARD_CONTROL'
  )),
  CONSTRAINT accounting_role_currency_valid_120 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT accounting_role_status_valid_120 CHECK (status IN ('ACTIVE', 'INACTIVE')),
  CONSTRAINT accounting_role_account_fk_120
    FOREIGN KEY (tenant_id, account_id)
    REFERENCES accounting_chart_of_accounts (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_role_branch_fk_120
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches (tenant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS accounting_role_one_active_120
  ON accounting_account_roles (
    tenant_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid),
    role_code, currency
  ) WHERE status = 'ACTIVE';
ALTER TABLE accounting_account_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting_account_roles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS accounting_account_roles_tenant_120 ON accounting_account_roles;
CREATE POLICY accounting_account_roles_tenant_120
  ON accounting_account_roles
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

ALTER TABLE accounting_account_roles NO FORCE ROW LEVEL SECURITY;

-- Roles por defecto para las empresas con plan, sobre las cuentas del alta.
-- La tarjeta no tiene rol por defecto: su cuenta de compensación la decide el
-- contable, y hasta entonces los cobros con tarjeta quedan sin cuenta.
INSERT INTO accounting_account_roles (
  tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by
)
SELECT cuenta.tenant_id, NULL, rol.role_code, organization.currency, cuenta.id,
       'Rol instalado por la migración 120 sobre la cuenta por defecto.',
       cuenta.created_by
  FROM (VALUES
    ('LOAN_PRINCIPAL_RECEIVABLE', '1200'),
    ('INTEREST_INCOME', '4100'),
    ('LATE_FEE_INCOME', '4200'),
    ('OTHER_CHARGE_INCOME', '4300'),
    ('PAYMENT_CASH_CONTROL', '1105'),
    ('PAYMENT_BANK_CONTROL', '1120')
  ) AS rol(role_code, code)
  JOIN accounting_chart_of_accounts cuenta ON cuenta.code = rol.code
  JOIN organizations organization ON organization.id = cuenta.tenant_id
 WHERE NOT EXISTS (
   SELECT 1 FROM accounting_account_roles existente
    WHERE existente.tenant_id = cuenta.tenant_id
      AND existente.role_code = rol.role_code
      AND existente.currency = organization.currency
      AND existente.branch_id IS NULL
      AND existente.status = 'ACTIVE'
 );

-- ---------------------------------------------------------------------------
-- 3. El hecho contable, durable.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  operation_type varchar(30) NOT NULL,
  source_type varchar(40) NOT NULL,
  source_id uuid NOT NULL,
  business_date date NOT NULL,
  currency char(3) NOT NULL,
  amount numeric(18,2) NOT NULL,
  description varchar(500) NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'PENDING',
  idempotency_key varchar(160) NOT NULL,
  control_role varchar(40),
  journal_entry_id uuid,
  unmapped_operation_id uuid,
  reversal_of_event_id uuid,
  reversed_by_event_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  posted_at timestamptz,
  reversed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT accounting_event_status_valid_120 CHECK (
    status IN ('PENDING', 'UNMAPPED', 'READY', 'POSTED', 'REVERSED')
  ),
  CONSTRAINT accounting_event_amount_positive_120 CHECK (amount > 0),
  CONSTRAINT accounting_event_currency_valid_120 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT accounting_event_operation_valid_120 CHECK (operation_type IN (
    'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
    'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
    'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
    'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_SHORTAGE', 'CASHIER_OVERAGE',
    'OFFICER_SHORTAGE', 'OFFICER_OVERAGE', 'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD',
    'LOAN_DISBURSEMENT_CASH'
  )),
  CONSTRAINT accounting_event_source_valid_120 CHECK (source_type IN (
    'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
    'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference'
  )),
  CONSTRAINT accounting_event_control_role_valid_120 CHECK (
    control_role IS NULL OR control_role IN (
      'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL', 'PAYMENT_CARD_CONTROL'
    )
  ),
  CONSTRAINT accounting_event_shape_120 CHECK (
    (status IN ('PENDING', 'READY') AND journal_entry_id IS NULL)
    OR (status = 'UNMAPPED' AND journal_entry_id IS NULL)
    OR (status = 'POSTED' AND journal_entry_id IS NOT NULL
        AND posted_at IS NOT NULL AND reversed_by_event_id IS NULL)
    OR (status = 'REVERSED' AND journal_entry_id IS NOT NULL
        AND posted_at IS NOT NULL AND reversed_by_event_id IS NOT NULL
        AND reversed_at IS NOT NULL)
  ),
  -- Evento y asiento se apuntan mutuamente; ambas claves son diferibles (NO
  -- ACTION, que a diferencia de RESTRICT admite diferirse) para que una
  -- limpieza administrativa pueda soltar el ciclo dentro de una transacción.
  -- En operación normal se comprueban al instante.
  CONSTRAINT accounting_event_entry_fk_120
    FOREIGN KEY (tenant_id, journal_entry_id)
    REFERENCES accounting_journal_entries (tenant_id, id) ON DELETE NO ACTION
    DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT accounting_event_branch_fk_120
    FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_event_reversal_of_fk_120
    FOREIGN KEY (tenant_id, reversal_of_event_id)
    REFERENCES accounting_events (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_event_reversed_by_fk_120
    FOREIGN KEY (tenant_id, reversed_by_event_id)
    REFERENCES accounting_events (tenant_id, id) ON DELETE RESTRICT
);
ALTER TABLE accounting_events
  DROP CONSTRAINT IF EXISTS accounting_event_entry_fk_120;
ALTER TABLE accounting_events
  ADD CONSTRAINT accounting_event_entry_fk_120
    FOREIGN KEY (tenant_id, journal_entry_id)
    REFERENCES accounting_journal_entries (tenant_id, id) ON DELETE NO ACTION
    DEFERRABLE INITIALLY IMMEDIATE;
CREATE UNIQUE INDEX IF NOT EXISTS accounting_event_one_entry_120
  ON accounting_events (tenant_id, journal_entry_id) WHERE journal_entry_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS accounting_event_one_reversal_120
  ON accounting_events (tenant_id, reversal_of_event_id) WHERE reversal_of_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS accounting_events_source_120
  ON accounting_events (tenant_id, source_type, source_id);
CREATE INDEX IF NOT EXISTS accounting_events_status_120
  ON accounting_events (tenant_id, status, business_date);
ALTER TABLE accounting_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS accounting_events_tenant_120 ON accounting_events;
CREATE POLICY accounting_events_tenant_120
  ON accounting_events
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

ALTER TABLE accounting_events NO FORCE ROW LEVEL SECURITY;

-- Componentes del hecho: el reparto real (capital, interés, mora, cargos),
-- guardado con el evento para que un reintento o una resolución posterior
-- asiente exactamente lo mismo.
CREATE TABLE IF NOT EXISTS accounting_event_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  event_id uuid NOT NULL,
  component varchar(30) NOT NULL,
  amount numeric(18,2) NOT NULL,
  UNIQUE (tenant_id, event_id, component),
  CONSTRAINT accounting_component_valid_120 CHECK (component IN (
    'PRINCIPAL', 'INTEREST', 'LATE_FEE', 'CHARGES', 'OTHER'
  )),
  CONSTRAINT accounting_component_amount_positive_120 CHECK (amount > 0),
  CONSTRAINT accounting_component_event_fk_120
    FOREIGN KEY (tenant_id, event_id)
    REFERENCES accounting_events (tenant_id, id) ON DELETE RESTRICT
);
ALTER TABLE accounting_event_components ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting_event_components FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS accounting_event_components_tenant_120 ON accounting_event_components;
CREATE POLICY accounting_event_components_tenant_120
  ON accounting_event_components
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

-- ---------------------------------------------------------------------------
-- 4. Asientos: vínculo con el evento, origen formal, reverso con forma.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_journal_entries
  ADD COLUMN IF NOT EXISTS event_id uuid;
ALTER TABLE accounting_journal_entries
  DROP CONSTRAINT IF EXISTS accounting_entry_event_fk_120;
ALTER TABLE accounting_journal_entries
  ADD CONSTRAINT accounting_entry_event_fk_120
    FOREIGN KEY (tenant_id, event_id)
    REFERENCES accounting_events (tenant_id, id) ON DELETE NO ACTION
    DEFERRABLE INITIALLY IMMEDIATE;
CREATE UNIQUE INDEX IF NOT EXISTS accounting_entry_one_per_event_120
  ON accounting_journal_entries (tenant_id, event_id) WHERE event_id IS NOT NULL;

ALTER TABLE accounting_unmapped_operations
  ADD COLUMN IF NOT EXISTS event_id uuid;
ALTER TABLE accounting_unmapped_operations
  DROP CONSTRAINT IF EXISTS accounting_unmapped_event_fk_120;
ALTER TABLE accounting_unmapped_operations
  ADD CONSTRAINT accounting_unmapped_event_fk_120
    FOREIGN KEY (tenant_id, event_id)
    REFERENCES accounting_events (tenant_id, id) ON DELETE RESTRICT;

-- Cada hecho ya asentado recibe su evento con el estado que ya tenía. Los
-- checkpoints (cierres) no son hechos contables: no mueven cuentas y siguen
-- sin evento. Se ejecuta una sola vez: la segunda pasada no encuentra
-- asientos POSTING sin evento.
INSERT INTO accounting_events (
  id, tenant_id, branch_id, operation_type, source_type, source_id,
  business_date, currency, amount, description, status, idempotency_key,
  journal_entry_id, created_by, created_at, posted_at,
  reversed_at, updated_at
)
SELECT gen_random_uuid(), entry.tenant_id, entry.branch_id, entry.operation_type,
       entry.source_type, entry.source_id, entry.operational_date, entry.currency,
       entry.amount, entry.description, 'POSTED', entry.idempotency_key,
       entry.id, entry.created_by, entry.created_at, entry.created_at,
       NULL, entry.created_at
  FROM accounting_journal_entries entry
 WHERE entry.entry_kind = 'POSTING'
   AND entry.event_id IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM accounting_events evento
      WHERE evento.tenant_id = entry.tenant_id AND evento.journal_entry_id = entry.id
   );

UPDATE accounting_journal_entries entry
   SET event_id = evento.id
  FROM accounting_events evento
 WHERE evento.tenant_id = entry.tenant_id
   AND evento.journal_entry_id = entry.id
   AND entry.event_id IS NULL;

-- Vínculos de reverso entre eventos, copiados de los asientos.
UPDATE accounting_events reverso
   SET reversal_of_event_id = original.id
  FROM accounting_journal_entries entry
  JOIN accounting_events original
    ON original.tenant_id = entry.tenant_id
   AND original.journal_entry_id = entry.reversal_of_entry_id
 WHERE entry.tenant_id = reverso.tenant_id
   AND entry.id = reverso.journal_entry_id
   AND entry.reversal_of_entry_id IS NOT NULL
   AND reverso.reversal_of_event_id IS NULL;

UPDATE accounting_events original
   SET reversed_by_event_id = reverso.id
  FROM accounting_events reverso
 WHERE reverso.tenant_id = original.tenant_id
   AND reverso.reversal_of_event_id = original.id
   AND original.reversed_by_event_id IS NULL;

-- Con los vínculos puestos, el original reversado toma su estado. Un asiento
-- marcado REVERSED sin reverso (imposible por el motor, posible por SQL antes
-- de esta migración) queda como evento POSTED apuntando a un asiento REVERSED:
-- la verificación 120 lo delata en vez de maquillarlo.
UPDATE accounting_events
   SET status = 'REVERSED', reversed_at = coalesce(reversed_at, updated_at)
 WHERE status = 'POSTED' AND reversed_by_event_id IS NOT NULL;

-- Pendientes de la cola "sin cuenta": un evento UNMAPPED por cada uno.
INSERT INTO accounting_events (
  tenant_id, branch_id, operation_type, source_type, source_id, business_date,
  currency, amount, description, status, idempotency_key,
  unmapped_operation_id, created_by, created_at, updated_at
)
SELECT pendiente.tenant_id, pendiente.branch_id, pendiente.operation_type,
       pendiente.source_type, pendiente.source_id, pendiente.operational_date,
       pendiente.currency, pendiente.amount, pendiente.description, 'UNMAPPED',
       pendiente.operation_type || ':' || pendiente.source_type || ':' || pendiente.source_id,
       pendiente.id,
       coalesce(
         (SELECT created_by FROM accounting_chart_of_accounts
           WHERE tenant_id = pendiente.tenant_id ORDER BY created_at LIMIT 1),
         (SELECT user_id FROM memberships
           WHERE tenant_id = pendiente.tenant_id AND role = 'OWNER'
           ORDER BY created_at LIMIT 1),
         (SELECT user_id FROM memberships
           WHERE tenant_id = pendiente.tenant_id ORDER BY created_at LIMIT 1)
       ),
       pendiente.created_at, pendiente.created_at
  FROM accounting_unmapped_operations pendiente
 WHERE pendiente.status = 'PENDING'
   AND pendiente.event_id IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM accounting_events evento
      WHERE evento.tenant_id = pendiente.tenant_id
        AND evento.idempotency_key =
            pendiente.operation_type || ':' || pendiente.source_type || ':' || pendiente.source_id
   );

UPDATE accounting_unmapped_operations pendiente
   SET event_id = evento.id
  FROM accounting_events evento
 WHERE evento.tenant_id = pendiente.tenant_id
   AND pendiente.event_id IS NULL
   AND (
     evento.unmapped_operation_id = pendiente.id
     OR (pendiente.status = 'RESOLVED' AND evento.journal_entry_id = pendiente.resolved_entry_id)
   );

-- Un evento es un hecho: identidad e importe inmutables; el estado solo
-- avanza (PENDING → UNMAPPED/READY/POSTED; UNMAPPED → POSTED; POSTED →
-- REVERSED); nunca se borra. Los componentes tampoco se editan.
CREATE OR REPLACE FUNCTION accounting_event_guard_120() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_EVENT_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.operation_type <> OLD.operation_type
     OR NEW.source_type <> OLD.source_type
     OR NEW.source_id <> OLD.source_id
     OR NEW.business_date <> OLD.business_date
     OR NEW.currency <> OLD.currency
     OR NEW.amount <> OLD.amount
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.control_role IS DISTINCT FROM OLD.control_role
     OR NEW.created_by <> OLD.created_by
     OR NEW.created_at <> OLD.created_at
     OR NEW.reversal_of_event_id IS DISTINCT FROM OLD.reversal_of_event_id THEN
    RAISE EXCEPTION 'ACCOUNTING_EVENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.journal_entry_id IS NOT NULL
     AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'ACCOUNTING_EVENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status <> NEW.status THEN
    IF OLD.status = 'REVERSED'
       OR (OLD.status = 'POSTED' AND NEW.status <> 'REVERSED')
       OR (OLD.status = 'UNMAPPED' AND NEW.status NOT IN ('READY', 'POSTED'))
       OR (OLD.status = 'READY' AND NEW.status NOT IN ('POSTED', 'UNMAPPED'))
       OR (OLD.status = 'PENDING' AND NEW.status NOT IN ('UNMAPPED', 'READY', 'POSTED')) THEN
      RAISE EXCEPTION 'ACCOUNTING_EVENT_INVALID_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  NEW.updated_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_event_guard_120 ON accounting_events;
CREATE TRIGGER accounting_event_guard_120
BEFORE UPDATE OR DELETE ON accounting_events
FOR EACH ROW EXECUTE FUNCTION accounting_event_guard_120();

CREATE OR REPLACE FUNCTION accounting_component_guard_120() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_COMPONENT_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'ACCOUNTING_COMPONENT_IMMUTABLE' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_component_guard_120 ON accounting_event_components;
CREATE TRIGGER accounting_component_guard_120
BEFORE UPDATE OR DELETE ON accounting_event_components
FOR EACH ROW EXECUTE FUNCTION accounting_component_guard_120();

-- Desde aquí todo asiento POSTING nace de un evento y todo origen es formal.
ALTER TABLE accounting_journal_entries
  DROP CONSTRAINT IF EXISTS accounting_entry_event_required_120;
ALTER TABLE accounting_journal_entries
  ADD CONSTRAINT accounting_entry_event_required_120 CHECK (
    entry_kind = 'CHECKPOINT' OR event_id IS NOT NULL
  );
ALTER TABLE accounting_journal_entries
  DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_120;
ALTER TABLE accounting_journal_entries
  ADD CONSTRAINT accounting_entry_source_valid_120 CHECK (source_type IN (
    'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
    'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
    'cash_session_closure', 'cash_vault_day', 'cash_officer_custody'
  ));
ALTER TABLE accounting_journal_entries
  DROP CONSTRAINT IF EXISTS accounting_entry_reversal_shape_120;
ALTER TABLE accounting_journal_entries
  ADD CONSTRAINT accounting_entry_reversal_shape_120 CHECK (
    (status = 'POSTED' AND reversed_by_entry_id IS NULL)
    OR (status = 'REVERSED' AND reversed_by_entry_id IS NOT NULL)
  );

-- POSTED → REVERSED solo con el reverso ya insertado y apuntando al original.
-- reversal_of_entry_id se fija una vez y no cambia.
CREATE OR REPLACE FUNCTION accounting_entry_reversal_guard_120() RETURNS trigger AS $$
BEGIN
  IF OLD.reversal_of_entry_id IS NOT NULL
     AND NEW.reversal_of_entry_id IS DISTINCT FROM OLD.reversal_of_entry_id THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status = 'REVERSED' AND OLD.status <> 'REVERSED' THEN
    IF NEW.reversed_by_entry_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM accounting_journal_entries reverso
       WHERE reverso.tenant_id = NEW.tenant_id
         AND reverso.id = NEW.reversed_by_entry_id
         AND reverso.reversal_of_entry_id = OLD.id
         AND reverso.status = 'POSTED'
    ) THEN
      RAISE EXCEPTION 'ACCOUNTING_ENTRY_REVERSAL_REQUIRED'
        USING ERRCODE = 'P0001',
              DETAIL = 'Un asiento solo pasa a REVERSED con su asiento de reverso enlazado.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_entry_reversal_guard_120 ON accounting_journal_entries;
CREATE TRIGGER accounting_entry_reversal_guard_120
BEFORE UPDATE ON accounting_journal_entries
FOR EACH ROW EXECUTE FUNCTION accounting_entry_reversal_guard_120();

-- ---------------------------------------------------------------------------
-- 5. Líneas: multilínea balanceada, cuentas activas y posteables, cuentas
--    controladas solo desde su subledger.
-- ---------------------------------------------------------------------------
-- Al confirmar la transacción: todo POSTING tiene al menos dos líneas y
-- débitos = créditos = importe del asiento; un CHECKPOINT no tiene líneas.
-- Sustituye a accounting_entry_balanced_063 (exactamente dos líneas).
CREATE OR REPLACE FUNCTION accounting_entry_balanced_120() RETURNS trigger AS $$
DECLARE
  target_entry_id uuid;
  target_tenant_id uuid;
  debit_total numeric(18,2);
  credit_total numeric(18,2);
  expected_amount numeric(18,2);
  expected_kind varchar(10);
  line_count integer;
BEGIN
  IF TG_TABLE_NAME = 'accounting_journal_entries' THEN
    target_entry_id := NEW.id;
    target_tenant_id := NEW.tenant_id;
  ELSE
    target_entry_id := coalesce(NEW.entry_id, OLD.entry_id);
    target_tenant_id := coalesce(NEW.tenant_id, OLD.tenant_id);
  END IF;
  SELECT entry.amount, entry.entry_kind INTO expected_amount, expected_kind
    FROM accounting_journal_entries AS entry
   WHERE entry.tenant_id = target_tenant_id AND entry.id = target_entry_id;
  IF expected_kind IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(amount) FILTER (WHERE direction = 'DEBIT'), 0),
         coalesce(sum(amount) FILTER (WHERE direction = 'CREDIT'), 0),
         count(*)
    INTO debit_total, credit_total, line_count
    FROM accounting_journal_lines
   WHERE tenant_id = target_tenant_id AND entry_id = target_entry_id;
  IF expected_kind = 'CHECKPOINT' THEN
    IF line_count > 0 THEN
      RAISE EXCEPTION 'ACCOUNTING_CHECKPOINT_CANNOT_HAVE_LINES' USING ERRCODE = 'P0001';
    END IF;
    RETURN NULL;
  END IF;
  IF line_count < 2 THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_REQUIRES_LINES'
      USING ERRCODE = 'P0001',
            DETAIL = 'Un asiento necesita al menos una línea de débito y una de crédito.';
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
DROP FUNCTION IF EXISTS accounting_entry_balanced_063();
DROP TRIGGER IF EXISTS accounting_entry_balanced_120 ON accounting_journal_lines;
CREATE CONSTRAINT TRIGGER accounting_entry_balanced_120
AFTER INSERT OR UPDATE OR DELETE ON accounting_journal_lines
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION accounting_entry_balanced_120();
-- El mismo control desde el asiento: un POSTING insertado sin líneas ya no
-- se confirma (el disparador de líneas nunca se dispara si no hay líneas).
DROP TRIGGER IF EXISTS accounting_entry_has_lines_120 ON accounting_journal_entries;
CREATE CONSTRAINT TRIGGER accounting_entry_has_lines_120
AFTER INSERT ON accounting_journal_entries
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION accounting_entry_balanced_120();

-- Qué hechos pueden tocar una cuenta controlada por un subledger.
CREATE OR REPLACE FUNCTION accounting_line_guard_120() RETURNS trigger AS $$
DECLARE
  cuenta record;
  origen varchar(40);
BEGIN
  SELECT is_active, allows_posting, controlled_by, code INTO cuenta
    FROM accounting_chart_of_accounts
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
    SELECT source_type INTO origen
      FROM accounting_journal_entries
     WHERE tenant_id = NEW.tenant_id AND id = NEW.entry_id;
    IF (cuenta.controlled_by = 'CASH' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'cash_fund_delivery', 'cash_transfer',
          'cash_reconciliation_difference', 'payment', 'loan_disbursement'))
       OR (cuenta.controlled_by = 'LOANS' AND origen NOT IN ('payment', 'loan_disbursement'))
       OR (cuenta.controlled_by = 'BANK' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'payment', 'loan_disbursement')) THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || cuenta.code || ' la administra el subledger '
                       || cuenta.controlled_by || ': solo sus hechos la mueven.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_line_guard_120 ON accounting_journal_lines;
CREATE TRIGGER accounting_line_guard_120
BEFORE INSERT ON accounting_journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting_line_guard_120();

-- ---------------------------------------------------------------------------
-- 6. Plan de cuentas: la historia no se reinterpreta.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_account_guard_120() RETURNS trigger AS $$
DECLARE
  con_historia boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM accounting_journal_lines
     WHERE tenant_id = OLD.tenant_id AND account_id = OLD.id
  ) INTO con_historia;
  IF TG_OP = 'DELETE' THEN
    IF con_historia THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF con_historia AND (
       NEW.code <> OLD.code
       OR NEW.account_type <> OLD.account_type
       OR NEW.normal_balance <> OLD.normal_balance
     ) THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_HISTORY_LOCKED'
      USING ERRCODE = 'P0001',
            DETAIL = 'La cuenta ' || OLD.code || ' tiene asientos: su código, tipo y '
                     || 'naturaleza ya no cambian.';
  END IF;
  IF NEW.controlled_by IS DISTINCT FROM OLD.controlled_by AND con_historia THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_HISTORY_LOCKED' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.is_active AND NOT NEW.is_active AND (
       EXISTS (
         SELECT 1 FROM accounting_operation_mappings
          WHERE tenant_id = OLD.tenant_id AND status = 'ACTIVE'
            AND (debit_account_id = OLD.id OR credit_account_id = OLD.id)
       )
       OR EXISTS (
         SELECT 1 FROM accounting_account_roles
          WHERE tenant_id = OLD.tenant_id AND status = 'ACTIVE' AND account_id = OLD.id
       )
     ) THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_IN_USE'
      USING ERRCODE = 'P0001',
            DETAIL = 'La cuenta ' || OLD.code || ' la usa un mapeo o un rol activo.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_account_guard_120 ON accounting_chart_of_accounts;
CREATE TRIGGER accounting_account_guard_120
BEFORE UPDATE OR DELETE ON accounting_chart_of_accounts
FOR EACH ROW EXECUTE FUNCTION accounting_account_guard_120();

-- Un mapeo o un rol nuevo no puede apuntar a una cuenta inactiva o no
-- posteable.
CREATE OR REPLACE FUNCTION accounting_mapping_account_guard_120() RETURNS trigger AS $$
DECLARE
  cuentas uuid[];
  cuenta record;
BEGIN
  IF TG_TABLE_NAME = 'accounting_account_roles' THEN
    cuentas := ARRAY[NEW.account_id];
  ELSE
    cuentas := ARRAY[NEW.debit_account_id, NEW.credit_account_id];
  END IF;
  FOR cuenta IN
    SELECT code, is_active, allows_posting FROM accounting_chart_of_accounts
     WHERE tenant_id = NEW.tenant_id AND id = ANY(cuentas)
  LOOP
    IF NOT cuenta.is_active THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_INACTIVE'
        USING ERRCODE = 'P0001', DETAIL = 'La cuenta ' || cuenta.code || ' está inactiva.';
    END IF;
    IF NOT cuenta.allows_posting THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_NOT_POSTABLE'
        USING ERRCODE = 'P0001', DETAIL = 'La cuenta ' || cuenta.code || ' no admite líneas.';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_mapping_account_guard_120 ON accounting_operation_mappings;
CREATE TRIGGER accounting_mapping_account_guard_120
BEFORE INSERT ON accounting_operation_mappings
FOR EACH ROW EXECUTE FUNCTION accounting_mapping_account_guard_120();
DROP TRIGGER IF EXISTS accounting_role_account_guard_120 ON accounting_account_roles;
CREATE TRIGGER accounting_role_account_guard_120
BEFORE INSERT ON accounting_account_roles
FOR EACH ROW EXECUTE FUNCTION accounting_mapping_account_guard_120();

-- ---------------------------------------------------------------------------
-- 7. RLS forzada de vuelta en todas las tablas convertidas.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_chart_of_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_operation_mappings FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_unmapped_operations FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_account_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_events FORCE ROW LEVEL SECURITY;

INSERT INTO schema_migrations(version,name)
VALUES(120,'accounting_core') ON CONFLICT(version) DO NOTHING;
COMMIT;
