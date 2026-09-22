-- AlgoCrédito 121: hechos de negocio con contrapartida contable.
--
-- La fase 2 de contabilidad cierra los caminos por los que un hecho financiero
-- real podía alterar un subledger y quedar invisible para el libro mayor:
--
--   1. Reestructuraciones y refinanciaciones (`loan_workouts`): sustituían un
--      préstamo por otro sin ningún hecho contable. Desde aquí cada workout
--      aplicado produce un evento LOAN_WORKOUT con el cambio neto de cartera
--      (capital nuevo menos capital vivo del préstamo sustituido) y sus
--      componentes: PRINCIPAL_INCREASE/CAPITALIZATION cuando la cartera sube,
--      PRINCIPAL_DECREASE/WRITEDOWN cuando baja. Si no cambia, el evento queda
--      NO_GL_EFFECT: documentado, sin asiento inútil.
--   2. El desembolso interno que crea un workout no es una salida de dinero.
--      `loan_disbursements.origin` distingue REAL_DISBURSEMENT de
--      WORKOUT_RESTRUCTURE_INTERNAL, y un interno no puede llevar caja ni
--      contabilizarse como salida de caja o banco.
--   3. Nómina: la aprobación reconoce la obligación (PAYROLL_ACCRUAL, con
--      GROSS_EARNINGS, NET_PAYABLE, DEDUCTIONS_WITHHELD y ADVANCE_RECOVERY).
--      No hay roles por defecto: sin cuentas asignadas el hecho queda UNMAPPED
--      y visible, nunca inventado. El pago de la nómina no se modela porque el
--      módulo no registra por qué medio se pagó.
--   4. Un hecho anulado antes de asentarse (un cobro UNMAPPED que se anula)
--      pasa a CANCELED en vez de quedarse esperando en la cola para asentar
--      un cobro que ya no existe.
--   5. Los roles de cuenta admiten los nuevos: WORKOUT_CAPITALIZATION,
--      WORKOUT_PRINCIPAL_WRITEDOWN, PAYROLL_EXPENSE, PAYROLL_NET_PAYABLE,
--      PAYROLL_DEDUCTIONS_PAYABLE, EMPLOYEE_ADVANCES_RECEIVABLE. Ninguno se
--      siembra con una cuenta: la decide el contable.
--
-- Los workouts ya aplicados y las nóminas ya aprobadas reciben su evento con
-- el mismo criterio (NO_GL_EFFECT o UNMAPPED), para que ningún hecho
-- histórico siga invisible. No se reescribe ningún asiento.
--
-- Convierte datos de todas las empresas: las tablas con FORCE ROW LEVEL
-- SECURITY se suspenden mientras dura la transacción y se restablecen al
-- final (patrón de la 120).
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 0. RLS forzada suspendida en las tablas que se leen o convierten.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_event_components NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_unmapped_operations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_chart_of_accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE loan_disbursements NO FORCE ROW LEVEL SECURITY;
ALTER TABLE loan_workouts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE loans NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payments NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_allocations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payroll_periods NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payroll_items NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payroll_item_lines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE branches NO FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 1. Vocabulario: estados, tipos de operación, orígenes, roles, componentes.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_status_valid_120;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_status_valid_121;
ALTER TABLE accounting_events ALTER COLUMN status TYPE varchar(20);
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_status_valid_121 CHECK (
  status IN ('PENDING', 'UNMAPPED', 'READY', 'POSTED', 'REVERSED', 'CANCELED', 'NO_GL_EFFECT')
);
-- Un hecho sin efecto en el mayor tiene importe cero; solo él.
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_amount_positive_120;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_amount_valid_121;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_amount_valid_121 CHECK (amount >= 0);
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_shape_120;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_shape_121;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_shape_121 CHECK (
  (status IN ('PENDING', 'READY') AND journal_entry_id IS NULL)
  OR (status = 'UNMAPPED' AND journal_entry_id IS NULL)
  OR (status = 'POSTED' AND journal_entry_id IS NOT NULL AND amount > 0
      AND posted_at IS NOT NULL AND reversed_by_event_id IS NULL)
  OR (status = 'REVERSED' AND journal_entry_id IS NOT NULL AND amount > 0
      AND posted_at IS NOT NULL AND reversed_by_event_id IS NOT NULL
      AND reversed_at IS NOT NULL)
  OR (status = 'CANCELED' AND journal_entry_id IS NULL AND posted_at IS NULL
      AND reversed_by_event_id IS NULL)
  OR (status = 'NO_GL_EFFECT' AND journal_entry_id IS NULL AND amount = 0
      AND reversed_by_event_id IS NULL)
);
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_120;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_121;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_operation_valid_121 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_SHORTAGE', 'CASHIER_OVERAGE',
  'OFFICER_SHORTAGE', 'OFFICER_OVERAGE', 'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD',
  'LOAN_DISBURSEMENT_CASH', 'LOAN_WORKOUT', 'PAYROLL_ACCRUAL'
));
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_120;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_121;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_source_valid_121 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'loan_workout', 'payroll_period'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_120;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_121;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_source_valid_121 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'cash_session_closure', 'cash_vault_day', 'cash_officer_custody',
  'loan_workout', 'payroll_period'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_118;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_121;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_operation_valid_121 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_CLOSURE', 'VAULT_CLOSURE',
  'CASHIER_SHORTAGE', 'CASHIER_OVERAGE', 'OFFICER_SHORTAGE', 'OFFICER_OVERAGE',
  'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD', 'LOAN_DISBURSEMENT_CASH',
  'LOAN_WORKOUT', 'PAYROLL_ACCRUAL'
));
ALTER TABLE accounting_account_roles DROP CONSTRAINT IF EXISTS accounting_role_code_valid_120;
ALTER TABLE accounting_account_roles DROP CONSTRAINT IF EXISTS accounting_role_code_valid_121;
ALTER TABLE accounting_account_roles ADD CONSTRAINT accounting_role_code_valid_121 CHECK (role_code IN (
  'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_INCOME', 'LATE_FEE_INCOME',
  'OTHER_CHARGE_INCOME', 'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL',
  'PAYMENT_CARD_CONTROL',
  'WORKOUT_CAPITALIZATION', 'WORKOUT_PRINCIPAL_WRITEDOWN',
  'PAYROLL_EXPENSE', 'PAYROLL_NET_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE',
  'EMPLOYEE_ADVANCES_RECEIVABLE'
));
ALTER TABLE accounting_event_components DROP CONSTRAINT IF EXISTS accounting_component_valid_120;
ALTER TABLE accounting_event_components DROP CONSTRAINT IF EXISTS accounting_component_valid_121;
ALTER TABLE accounting_event_components ADD CONSTRAINT accounting_component_valid_121 CHECK (component IN (
  'PRINCIPAL', 'INTEREST', 'LATE_FEE', 'CHARGES', 'OTHER',
  'PRINCIPAL_INCREASE', 'CAPITALIZATION', 'PRINCIPAL_DECREASE', 'WRITEDOWN',
  'GROSS_EARNINGS', 'NET_PAYABLE', 'DEDUCTIONS_WITHHELD', 'ADVANCE_RECOVERY'
));
-- La cola de "sin cuenta" conoce la anulación: una pendiente cuyo hecho se
-- anuló antes de asentarse se cierra sin asiento.
ALTER TABLE accounting_unmapped_operations DROP CONSTRAINT IF EXISTS accounting_unmapped_status_valid_063;
ALTER TABLE accounting_unmapped_operations DROP CONSTRAINT IF EXISTS accounting_unmapped_status_valid_121;
ALTER TABLE accounting_unmapped_operations ADD CONSTRAINT accounting_unmapped_status_valid_121 CHECK (
  status IN ('PENDING', 'RESOLVED', 'CANCELED')
);
ALTER TABLE accounting_unmapped_operations DROP CONSTRAINT IF EXISTS accounting_unmapped_resolved_fields_063;
ALTER TABLE accounting_unmapped_operations DROP CONSTRAINT IF EXISTS accounting_unmapped_resolved_fields_121;
ALTER TABLE accounting_unmapped_operations ADD CONSTRAINT accounting_unmapped_resolved_fields_121 CHECK (
  (status = 'PENDING' AND resolved_entry_id IS NULL AND resolved_by IS NULL AND resolved_at IS NULL)
  OR (status = 'RESOLVED' AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL)
  OR (status = 'CANCELED' AND resolved_entry_id IS NULL AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL)
);

-- ---------------------------------------------------------------------------
-- 2. Desembolsos: origen real o interno de un workout.
-- ---------------------------------------------------------------------------
ALTER TABLE loan_disbursements ADD COLUMN IF NOT EXISTS origin varchar(40) NOT NULL DEFAULT 'REAL_DISBURSEMENT';
ALTER TABLE loan_disbursements DROP CONSTRAINT IF EXISTS loan_disbursements_origin_valid_121;
ALTER TABLE loan_disbursements ADD CONSTRAINT loan_disbursements_origin_valid_121 CHECK (
  origin IN ('REAL_DISBURSEMENT', 'WORKOUT_RESTRUCTURE_INTERNAL')
);
ALTER TABLE loan_disbursements DROP CONSTRAINT IF EXISTS loan_disbursements_method_valid_116;
ALTER TABLE loan_disbursements DROP CONSTRAINT IF EXISTS loan_disbursements_method_valid_121;
ALTER TABLE loan_disbursements ADD CONSTRAINT loan_disbursements_method_valid_121 CHECK (
  method IN ('CASH', 'TRANSFER', 'CHECK', 'INTERNAL')
);
-- Los desembolsos que crearon los workouts aplicados hasta hoy: ninguno
-- entregó dinero. Reciben su origen, el método INTERNAL y el importe del
-- préstamo resultante.
UPDATE loan_disbursements AS desembolso
   SET origin = 'WORKOUT_RESTRUCTURE_INTERNAL',
       method = 'INTERNAL',
       amount = coalesce(desembolso.amount, prestamo.principal),
       currency = coalesce(desembolso.currency, prestamo.currency),
       branch_id = coalesce(desembolso.branch_id, prestamo.servicing_branch_id)
  FROM loans AS prestamo
 WHERE prestamo.tenant_id = desembolso.tenant_id
   AND prestamo.id = desembolso.loan_id
   AND desembolso.origin = 'REAL_DISBURSEMENT'
   AND (
     prestamo.workout_id IS NOT NULL
     OR desembolso.metadata ? 'workoutId'
   );
-- El UPDATE anterior deja pendiente el disparador diferido de la 116
-- (`loan_disbursement_cash_complete_116`); con eventos pendientes PostgreSQL
-- no admite ALTER TABLE sobre la tabla. Se ejecutan ahora, y desde aquí toda
-- comprobación diferida de la transacción corre al instante.
SET CONSTRAINTS ALL IMMEDIATE;
-- Un interno es INTERNAL y no toca caja; un real nunca es INTERNAL.
ALTER TABLE loan_disbursements DROP CONSTRAINT IF EXISTS loan_disbursements_origin_shape_121;
ALTER TABLE loan_disbursements ADD CONSTRAINT loan_disbursements_origin_shape_121 CHECK (
  (origin = 'WORKOUT_RESTRUCTURE_INTERNAL' AND method = 'INTERNAL'
   AND cash_session_id IS NULL AND cash_register_id IS NULL AND cash_movement_id IS NULL)
  OR (origin = 'REAL_DISBURSEMENT' AND method <> 'INTERNAL')
);

-- ---------------------------------------------------------------------------
-- 3. Guardas del evento: transiciones nuevas (CANCELED, NO_GL_EFFECT).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_event_guard_121() RETURNS trigger AS $$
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
    IF OLD.status IN ('REVERSED', 'CANCELED', 'NO_GL_EFFECT')
       OR (OLD.status = 'POSTED' AND NEW.status <> 'REVERSED')
       OR (OLD.status = 'UNMAPPED' AND NEW.status NOT IN ('READY', 'POSTED', 'CANCELED'))
       OR (OLD.status = 'READY' AND NEW.status NOT IN ('POSTED', 'UNMAPPED', 'CANCELED'))
       OR (OLD.status = 'PENDING' AND NEW.status NOT IN ('UNMAPPED', 'READY', 'POSTED', 'CANCELED', 'NO_GL_EFFECT')) THEN
      RAISE EXCEPTION 'ACCOUNTING_EVENT_INVALID_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  NEW.updated_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_event_guard_120 ON accounting_events;
DROP TRIGGER IF EXISTS accounting_event_guard_121 ON accounting_events;
CREATE TRIGGER accounting_event_guard_121
BEFORE UPDATE OR DELETE ON accounting_events
FOR EACH ROW EXECUTE FUNCTION accounting_event_guard_121();

-- ---------------------------------------------------------------------------
-- 4. Cuentas controladas: la cartera también la mueve un workout.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_line_guard_121() RETURNS trigger AS $$
DECLARE
  cuenta record;
  origen varchar(60);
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
       OR (cuenta.controlled_by = 'LOANS' AND origen NOT IN ('payment', 'loan_disbursement', 'loan_workout'))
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
DROP TRIGGER IF EXISTS accounting_line_guard_121 ON accounting_journal_lines;
CREATE TRIGGER accounting_line_guard_121
BEFORE INSERT ON accounting_journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting_line_guard_121();

-- ---------------------------------------------------------------------------
-- 5. Workouts ya aplicados: su hecho contable.
--
-- Cambio neto de cartera = capital del préstamo resultante − capital vivo del
-- sustituido (capital − capital cobrado en pagos confirmados). Cero →
-- NO_GL_EFFECT. Distinto de cero → UNMAPPED con sus componentes, porque los
-- roles WORKOUT_* no tienen cuenta por defecto: el contable los asigna y la
-- cola los asienta con el mismo reparto.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE workout_backfill_121 ON COMMIT DROP AS
SELECT
  workout.tenant_id,
  workout.id AS workout_id,
  workout.workout_type,
  workout.applied_by,
  workout.applied_at,
  resultante.servicing_branch_id AS branch_id,
  resultante.currency,
  (resultante.disbursement_date)::date AS business_date,
  resultante.principal AS new_principal,
  (
    origen.principal - coalesce((
      SELECT sum(reparto.principal_amount)
        FROM payment_allocations AS reparto
        JOIN payments AS pago
          ON pago.tenant_id = reparto.tenant_id AND pago.id = reparto.payment_id
       WHERE pago.tenant_id = origen.tenant_id
         AND pago.loan_id = origen.id
         AND pago.status = 'CONFIRMED'
    ), 0)
  ) AS old_outstanding
FROM loan_workouts AS workout
JOIN loans AS origen
  ON origen.tenant_id = workout.tenant_id AND origen.id = workout.source_loan_id
JOIN loans AS resultante
  ON resultante.tenant_id = workout.tenant_id AND resultante.id = workout.resulting_loan_id
WHERE workout.status = 'APPLIED'
  AND workout.resulting_loan_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM accounting_events evento
     WHERE evento.tenant_id = workout.tenant_id
       AND evento.idempotency_key = 'LOAN_WORKOUT:loan_workout:' || workout.id
  );

INSERT INTO accounting_events (
  tenant_id, branch_id, operation_type, source_type, source_id, business_date,
  currency, amount, description, status, idempotency_key, control_role,
  created_by, created_at, updated_at
)
SELECT
  b.tenant_id, b.branch_id, 'LOAN_WORKOUT', 'loan_workout', b.workout_id,
  coalesce(b.business_date, b.applied_at::date),
  b.currency, abs(b.new_principal - b.old_outstanding),
  CASE WHEN b.workout_type = 'REFINANCING' THEN 'Refinanciamiento ' ELSE 'Reestructuración ' END
    || b.workout_id || ': cartera ' || b.old_outstanding || ' → ' || b.new_principal || '.',
  CASE WHEN b.new_principal = b.old_outstanding THEN 'NO_GL_EFFECT' ELSE 'PENDING' END,
  'LOAN_WORKOUT:loan_workout:' || b.workout_id,
  NULL,
  coalesce(
    b.applied_by,
    (SELECT user_id FROM memberships WHERE tenant_id = b.tenant_id AND role = 'OWNER' ORDER BY created_at LIMIT 1),
    (SELECT user_id FROM memberships WHERE tenant_id = b.tenant_id ORDER BY created_at LIMIT 1)
  ),
  coalesce(b.applied_at, CURRENT_TIMESTAMP), coalesce(b.applied_at, CURRENT_TIMESTAMP)
FROM workout_backfill_121 AS b
ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;

INSERT INTO accounting_event_components (tenant_id, event_id, component, amount)
SELECT evento.tenant_id, evento.id, componente.nombre, abs(b.new_principal - b.old_outstanding)
  FROM workout_backfill_121 AS b
  JOIN accounting_events AS evento
    ON evento.tenant_id = b.tenant_id
   AND evento.idempotency_key = 'LOAN_WORKOUT:loan_workout:' || b.workout_id
  CROSS JOIN LATERAL (
    SELECT unnest(CASE
      WHEN b.new_principal > b.old_outstanding THEN ARRAY['PRINCIPAL_INCREASE', 'CAPITALIZATION']
      ELSE ARRAY['PRINCIPAL_DECREASE', 'WRITEDOWN']
    END) AS nombre
  ) AS componente
 WHERE b.new_principal <> b.old_outstanding
ON CONFLICT (tenant_id, event_id, component) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 6. Nóminas ya aprobadas o cerradas: su devengo.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE payroll_backfill_121 ON COMMIT DROP AS
SELECT
  periodo.tenant_id,
  periodo.id AS period_id,
  coalesce(
    periodo.branch_id,
    (SELECT id FROM branches WHERE tenant_id = periodo.tenant_id AND is_main ORDER BY created_at LIMIT 1),
    (SELECT id FROM branches WHERE tenant_id = periodo.tenant_id ORDER BY created_at LIMIT 1)
  ) AS branch_id,
  periodo.currency,
  periodo.pay_date AS business_date,
  periodo.code,
  periodo.approved_by,
  periodo.approved_at,
  coalesce((SELECT sum(item.gross_amount) FROM payroll_items item WHERE item.tenant_id = periodo.tenant_id AND item.period_id = periodo.id), 0) AS gross,
  coalesce((SELECT sum(item.net_amount) FROM payroll_items item WHERE item.tenant_id = periodo.tenant_id AND item.period_id = periodo.id), 0) AS net,
  coalesce((
    SELECT sum(linea.amount) FROM payroll_item_lines linea
      JOIN payroll_items item ON item.tenant_id = linea.tenant_id AND item.id = linea.item_id
     WHERE item.tenant_id = periodo.tenant_id AND item.period_id = periodo.id
       AND linea.kind = 'DEDUCTION' AND linea.advance_id IS NOT NULL
  ), 0) AS advances
FROM payroll_periods AS periodo
WHERE periodo.status IN ('APPROVED', 'CLOSED')
  AND NOT EXISTS (
    SELECT 1 FROM accounting_events evento
     WHERE evento.tenant_id = periodo.tenant_id
       AND evento.idempotency_key = 'PAYROLL_ACCRUAL:payroll_period:' || periodo.id
  );

INSERT INTO accounting_events (
  tenant_id, branch_id, operation_type, source_type, source_id, business_date,
  currency, amount, description, status, idempotency_key, control_role,
  created_by, created_at, updated_at
)
SELECT
  b.tenant_id, b.branch_id, 'PAYROLL_ACCRUAL', 'payroll_period', b.period_id,
  b.business_date, b.currency, b.gross,
  'Devengo de la nómina ' || b.code || '.',
  CASE WHEN b.gross = 0 THEN 'NO_GL_EFFECT' ELSE 'PENDING' END,
  'PAYROLL_ACCRUAL:payroll_period:' || b.period_id,
  NULL,
  coalesce(
    b.approved_by,
    (SELECT user_id FROM memberships WHERE tenant_id = b.tenant_id AND role = 'OWNER' ORDER BY created_at LIMIT 1),
    (SELECT user_id FROM memberships WHERE tenant_id = b.tenant_id ORDER BY created_at LIMIT 1)
  ),
  coalesce(b.approved_at, CURRENT_TIMESTAMP), coalesce(b.approved_at, CURRENT_TIMESTAMP)
FROM payroll_backfill_121 AS b
WHERE b.branch_id IS NOT NULL
ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;

INSERT INTO accounting_event_components (tenant_id, event_id, component, amount)
SELECT evento.tenant_id, evento.id, componente.nombre, componente.importe
  FROM payroll_backfill_121 AS b
  JOIN accounting_events AS evento
    ON evento.tenant_id = b.tenant_id
   AND evento.idempotency_key = 'PAYROLL_ACCRUAL:payroll_period:' || b.period_id
  CROSS JOIN LATERAL (VALUES
    ('GROSS_EARNINGS', b.gross),
    ('NET_PAYABLE', b.net),
    ('DEDUCTIONS_WITHHELD', b.gross - b.net - b.advances),
    ('ADVANCE_RECOVERY', b.advances)
  ) AS componente (nombre, importe)
 WHERE b.gross > 0 AND componente.importe > 0
ON CONFLICT (tenant_id, event_id, component) DO NOTHING;

-- Los PENDING del backfill pasan a UNMAPPED con su pendiente en la cola: el
-- contable los ve y los resuelve cuando asigne los roles.
INSERT INTO accounting_unmapped_operations (
  tenant_id, branch_id, operation_type, source_type, source_id, currency,
  amount, operational_date, description, event_id, created_at
)
SELECT evento.tenant_id, evento.branch_id, evento.operation_type, evento.source_type,
       evento.source_id, evento.currency, evento.amount, evento.business_date,
       left(evento.description || ' Sin cuenta para: '
         || CASE evento.operation_type
              WHEN 'LOAN_WORKOUT' THEN
                CASE WHEN EXISTS (SELECT 1 FROM accounting_event_components c WHERE c.tenant_id = evento.tenant_id AND c.event_id = evento.id AND c.component = 'CAPITALIZATION')
                     THEN 'WORKOUT_CAPITALIZATION' ELSE 'WORKOUT_PRINCIPAL_WRITEDOWN' END
              ELSE 'PAYROLL_EXPENSE, PAYROLL_NET_PAYABLE'
            END || '.', 500),
       evento.id, evento.created_at
  FROM accounting_events AS evento
 WHERE evento.status = 'PENDING'
   AND evento.operation_type IN ('LOAN_WORKOUT', 'PAYROLL_ACCRUAL')
ON CONFLICT (tenant_id, source_type, source_id, operation_type) DO NOTHING;

UPDATE accounting_events AS evento
   SET status = 'UNMAPPED',
       unmapped_operation_id = pendiente.id
  FROM accounting_unmapped_operations AS pendiente
 WHERE pendiente.tenant_id = evento.tenant_id
   AND pendiente.event_id = evento.id
   AND evento.status = 'PENDING'
   AND evento.operation_type IN ('LOAN_WORKOUT', 'PAYROLL_ACCRUAL');

-- ---------------------------------------------------------------------------
-- 7. RLS forzada de vuelta.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_events FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_event_components FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_unmapped_operations FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_chart_of_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE loan_disbursements FORCE ROW LEVEL SECURITY;
ALTER TABLE loan_workouts FORCE ROW LEVEL SECURITY;
ALTER TABLE loans FORCE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_allocations FORCE ROW LEVEL SECURITY;
ALTER TABLE payroll_periods FORCE ROW LEVEL SECURITY;
ALTER TABLE payroll_items FORCE ROW LEVEL SECURITY;
ALTER TABLE payroll_item_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE branches FORCE ROW LEVEL SECURITY;

INSERT INTO schema_migrations(version,name)
VALUES(121,'accounting_business_events') ON CONFLICT(version) DO NOTHING;
COMMIT;
