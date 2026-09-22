-- AlgoCrédito 124: correcciones de la auditoría adversarial de Contabilidad.
--
-- La auditoría final (schema 123) demostró que el mayor todavía podía quedar
-- incorrecto por flujos legítimos y que varias guardas de la 120–122 podían
-- saltarse desde el rol de la aplicación. Esta migración cierra cada uno:
--
--   H4/M8 Períodos. La guarda del período confiaba en un GUC
--         (`app.accounting_period_workflow`) que cualquier sesión puede fijar.
--         Ahora el estado solo cambia dentro de `accounting_period_transition_124`
--         (interna, SECURITY DEFINER), que a su vez solo admite ser llamada
--         desde `accounting_period_close_124` y `accounting_period_reopen_124`;
--         la guarda inspecciona la pila de llamadas (PG_CONTEXT), no un GUC.
--         El cierre calcula sus bloqueadores en la base
--         (`accounting_period_blockers_124`) para toda la empresa: no acepta
--         un preflight enviado por el cliente ni depende de la sucursal del
--         solicitante (H1). El rastro (`accounting_period_transitions`) solo
--         admite inserciones desde ese flujo.
--   H5    Todo hecho contable prueba su hecho de negocio: `source_type` y
--         `source_id` tienen que existir en su tabla (`accounting_source_exists_124`)
--         al insertar el evento y el asiento. Un evento sin origen es un
--         bloqueador del cierre (`ORPHAN_ACCOUNTING_EVENTS`).
--   H2    El traslado de un préstamo entre sucursales es un hecho contable
--         (`LOAN_BRANCH_TRANSFER`, origen `loan_branch_transfer`): la cartera
--         baja en la sucursal origen y sube en la de destino por el capital
--         vivo; total de la empresa igual, sin P&L. Los traslados anteriores
--         reciben su evento.
--   H6    Los cobros asentados antes de la 120 acreditaron el importe entero
--         a la cartera; el interés, la mora y los cargos nunca llegaron al
--         mayor. Cada uno recibe un evento formal de reclasificación
--         (`LOAN_PAYMENT_RECLASSIFICATION`, mismo origen `payment`) que mueve
--         solo la parte no capital desde la cartera a sus ingresos. El asiento
--         histórico no se toca. Sin cuenta para algún rol, el evento queda
--         UNMAPPED en la cola y el cierre sigue bloqueado.
--   H3    La diferencia de custodia del oficial compensa también su libro de
--         billetes (`cash_officer_denomination_movements`, origen
--         `DIFFERENCE_COMPENSATION`); el expediente conoce su custodia.
--   M1    Todo evento nuevo toma la fila de su período (bloqueo) y solo entra
--         si el período admite asientos, aunque vaya a quedar UNMAPPED: nada
--         se cuela entre el preflight y el COMMIT del cierre.
--   M5    Un asiento POSTED no cambia `created_at`, `event_id`,
--         `reversal_of_entry_id` ni su estado fuera del reverso formal
--         (`accounting_entry_mark_reversed_124`).
--   M6    La fecha operativa del asiento pertenece al rango de su período.
--   M7    Roles de cuenta y mapeos son filas inmutables: solo se retiran
--         (ACTIVE → INACTIVE con actor y momento); un cambio es una fila nueva.
--
-- Datos: los rellenos recorren `organizations` fijando `app.tenant_id`
-- (RLS forzada intacta); no hay ALTER TABLE después de tocar datos.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Vocabulario: orígenes y tipos nuevos.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_121;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_124;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_source_valid_124 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'loan_workout', 'payroll_period', 'loan_branch_transfer'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_121;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_124;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_source_valid_124 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'cash_session_closure', 'cash_vault_day', 'cash_officer_custody',
  'loan_workout', 'payroll_period', 'loan_branch_transfer'
));
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_121;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_124;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_operation_valid_124 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_SHORTAGE', 'CASHIER_OVERAGE',
  'OFFICER_SHORTAGE', 'OFFICER_OVERAGE', 'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD',
  'LOAN_DISBURSEMENT_CASH', 'LOAN_WORKOUT', 'PAYROLL_ACCRUAL',
  'LOAN_BRANCH_TRANSFER', 'LOAN_PAYMENT_RECLASSIFICATION'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_121;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_124;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_operation_valid_124 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_CLOSURE', 'VAULT_CLOSURE',
  'CASHIER_SHORTAGE', 'CASHIER_OVERAGE', 'OFFICER_SHORTAGE', 'OFFICER_OVERAGE',
  'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD', 'LOAN_DISBURSEMENT_CASH',
  'LOAN_WORKOUT', 'PAYROLL_ACCRUAL', 'LOAN_BRANCH_TRANSFER', 'LOAN_PAYMENT_RECLASSIFICATION'
));
-- El libro de billetes del oficial admite el compensatorio de una diferencia.
ALTER TABLE cash_officer_denomination_movements DROP CONSTRAINT IF EXISTS cash_officer_denomination_source_118;
ALTER TABLE cash_officer_denomination_movements DROP CONSTRAINT IF EXISTS cash_officer_denomination_source_124;
ALTER TABLE cash_officer_denomination_movements ADD CONSTRAINT cash_officer_denomination_source_124 CHECK (source_type IN (
  'OFFICER_ALLOCATION', 'FUND_DELIVERY', 'FUND_RETURN', 'CASH_TRANSFER',
  'CASH_TRANSFER_RETURN', 'OFFICER_RETURN', 'DIFFERENCE_COMPENSATION'
));
-- El expediente de una diferencia de custodia conoce su custodia.
ALTER TABLE cash_reconciliation_differences ADD COLUMN IF NOT EXISTS custody_id uuid;
ALTER TABLE cash_reconciliation_differences DROP CONSTRAINT IF EXISTS cash_difference_custody_fk_124;
ALTER TABLE cash_reconciliation_differences ADD CONSTRAINT cash_difference_custody_fk_124
  FOREIGN KEY (tenant_id, custody_id) REFERENCES cash_officer_custodies (tenant_id, id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- 2. Origen real de cada hecho (H5).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_source_exists_124(p_tenant_id uuid, p_source_type text, p_source_id uuid)
RETURNS boolean AS $$
BEGIN
  IF p_source_id IS NULL THEN RETURN false; END IF;
  RETURN CASE p_source_type
    WHEN 'payment' THEN EXISTS (SELECT 1 FROM payments WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_disbursement' THEN EXISTS (SELECT 1 FROM loan_disbursements WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_workout' THEN EXISTS (SELECT 1 FROM loan_workouts WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'loan_branch_transfer' THEN EXISTS (SELECT 1 FROM loan_branch_transfers WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_movement' THEN EXISTS (SELECT 1 FROM cash_movements WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_vault_movement' THEN EXISTS (SELECT 1 FROM cash_vault_movements WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_fund_delivery' THEN EXISTS (SELECT 1 FROM cash_fund_deliveries WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_transfer' THEN EXISTS (SELECT 1 FROM cash_transfers WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_reconciliation_difference' THEN EXISTS (SELECT 1 FROM cash_reconciliation_differences WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'payroll_period' THEN EXISTS (SELECT 1 FROM payroll_periods WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_session_closure' THEN EXISTS (SELECT 1 FROM cash_session_closures WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_vault_day' THEN EXISTS (SELECT 1 FROM cash_vault_days WHERE tenant_id = p_tenant_id AND id = p_source_id)
    WHEN 'cash_officer_custody' THEN EXISTS (SELECT 1 FROM cash_officer_custodies WHERE tenant_id = p_tenant_id AND id = p_source_id)
    ELSE false
  END;
END;
$$ LANGUAGE plpgsql STABLE;

-- ---------------------------------------------------------------------------
-- 3. Períodos: fila por fecha, transición interna, cierre y reapertura (H4,
--    M8, H1, M1). Las funciones son SECURITY DEFINER: en producción el rol
--    de la aplicación no tiene UPDATE sobre `accounting_periods` ni INSERT
--    sobre el rastro (migrate.sh los retira); aquí el dueño del esquema hace
--    el cambio. La guarda exige que la pila de llamadas incluya la función de
--    transición; una función del mismo nombre en `pg_temp` aparece calificada
--    en la pila y no cuenta.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_stack_includes_124(p_function text) RETURNS boolean AS $$
DECLARE
  pila text;
BEGIN
  GET DIAGNOSTICS pila = PG_CONTEXT;
  RETURN pila ~ ('(^|\n)PL/pgSQL function ' || p_function || '\(');
END;
$$ LANGUAGE plpgsql;

-- Fila del período de una fecha, creada abierta si no existe y bloqueada
-- (FOR UPDATE por el ON CONFLICT DO UPDATE) hasta el final de la transacción.
CREATE OR REPLACE FUNCTION accounting_period_for_date_124(p_tenant_id uuid, p_date date)
RETURNS TABLE (period_id uuid, period_status varchar, starts_on date, ends_on date) AS $$
BEGIN
  RETURN QUERY
  INSERT INTO accounting_periods (tenant_id, period_start, period_end, status)
  VALUES (
    p_tenant_id,
    date_trunc('month', p_date)::date,
    (date_trunc('month', p_date) + interval '1 month' - interval '1 day')::date,
    'OPEN'
  )
  ON CONFLICT (tenant_id, period_start) DO UPDATE SET period_start = EXCLUDED.period_start
  RETURNING accounting_periods.id, accounting_periods.status, accounting_periods.period_start, accounting_periods.period_end;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;

DROP FUNCTION IF EXISTS accounting_period_transition_122(uuid, uuid, varchar, uuid, varchar, jsonb);

-- Transición técnica. Solo la invocan el cierre y la reapertura formales.
CREATE OR REPLACE FUNCTION accounting_period_transition_124(
  p_tenant_id uuid,
  p_period_id uuid,
  p_next_status varchar,
  p_actor_id uuid,
  p_reason varchar,
  p_preflight jsonb DEFAULT '{}'::jsonb
) RETURNS varchar AS $$
DECLARE
  actual accounting_periods%ROWTYPE;
BEGIN
  IF NOT (accounting_stack_includes_124('accounting_period_close_124')
          OR accounting_stack_includes_124('accounting_period_reopen_124')) THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED'
      USING ERRCODE = 'P0001',
            DETAIL = 'La transición técnica solo la invocan el cierre y la reapertura formales.';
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
  ELSIF p_next_status = 'REOPENED' THEN
    UPDATE accounting_periods
       SET status = 'REOPENED', reopened_at = CURRENT_TIMESTAMP, reopened_by = p_actor_id,
           reopened_reason = p_reason, reopen_count = reopen_count + 1,
           closed_by = NULL, closed_at = NULL, closed_reason = NULL,
           closing_started_at = NULL, closing_started_by = NULL
     WHERE tenant_id = p_tenant_id AND id = p_period_id;
  ELSE
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_INVALID_TRANSITION' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO accounting_period_transitions
    (tenant_id, period_id, previous_status, next_status, actor_id, reason, preflight)
  VALUES (p_tenant_id, p_period_id, actual.status, p_next_status, p_actor_id, p_reason, coalesce(p_preflight, '{}'::jsonb));
  RETURN p_next_status;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;

-- La guarda del período: identidad inmutable, transiciones cerradas y ningún
-- cambio de estado fuera de la función de transición (pila de llamadas).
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
  IF NEW.status = OLD.status THEN
    IF NEW.closed_at IS DISTINCT FROM OLD.closed_at
       OR NEW.closed_by IS DISTINCT FROM OLD.closed_by
       OR NEW.closed_reason IS DISTINCT FROM OLD.closed_reason
       OR NEW.reopened_at IS DISTINCT FROM OLD.reopened_at
       OR NEW.reopened_by IS DISTINCT FROM OLD.reopened_by
       OR NEW.reopened_reason IS DISTINCT FROM OLD.reopened_reason
       OR NEW.reopen_count <> OLD.reopen_count
       OR NEW.closing_started_at IS DISTINCT FROM OLD.closing_started_at
       OR NEW.closing_started_by IS DISTINCT FROM OLD.closing_started_by THEN
      RAISE EXCEPTION 'ACCOUNTING_PERIOD_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT accounting_stack_includes_124('accounting_period_transition_124') THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El estado de un período solo cambia por el cierre o la reapertura formales, con actor y motivo.';
  END IF;
  IF NOT (
       (OLD.status IN ('OPEN', 'REOPENED') AND NEW.status = 'CLOSING')
    OR (OLD.status = 'CLOSING' AND NEW.status IN ('CLOSED', 'OPEN', 'REOPENED'))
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
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_period_guard_122 ON accounting_periods;
DROP TRIGGER IF EXISTS accounting_period_guard_124 ON accounting_periods;
CREATE TRIGGER accounting_period_guard_124
BEFORE UPDATE OR DELETE ON accounting_periods
FOR EACH ROW EXECUTE FUNCTION accounting_period_guard_124();
DROP FUNCTION IF EXISTS accounting_period_guard_122();

-- El rastro: se escribe solo desde la transición; nunca se edita ni se borra.
CREATE OR REPLACE FUNCTION accounting_period_transition_guard_124() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_TRANSITION_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF NOT accounting_stack_includes_124('accounting_period_transition_124') THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED'
      USING ERRCODE = 'P0001', DETAIL = 'El rastro del período lo escribe solo la transición formal.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_period_transition_guard_122 ON accounting_period_transitions;
DROP TRIGGER IF EXISTS accounting_period_transition_guard_124 ON accounting_period_transitions;
CREATE TRIGGER accounting_period_transition_guard_124
BEFORE INSERT OR UPDATE OR DELETE ON accounting_period_transitions
FOR EACH ROW EXECUTE FUNCTION accounting_period_transition_guard_124();
DROP FUNCTION IF EXISTS accounting_period_transition_guard_122();

-- Un bloqueador del cierre: código, cantidad y muestra de identificadores.
CREATE OR REPLACE FUNCTION accounting_blocker_124(p_code text, p_count integer, p_sample text[])
RETURNS jsonb AS $$
  SELECT CASE WHEN coalesce(p_count, 0) > 0
    THEN jsonb_build_array(jsonb_build_object('code', p_code, 'count', p_count, 'sample', to_jsonb(coalesce(p_sample, ARRAY[]::text[]))))
    ELSE '[]'::jsonb END;
$$ LANGUAGE sql IMMUTABLE;

-- Lo que impide cerrar un período, calculado por la base para TODA la
-- empresa (H1): el alcance por sucursal del solicitante se suspende dentro
-- de la función y se restablece al salir.
CREATE OR REPLACE FUNCTION accounting_period_blockers_124(p_tenant_id uuid, p_period_id uuid)
RETURNS jsonb AS $$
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
    SELECT 'cash_transfer', traspaso.id,
           CASE WHEN traspaso.status IN ('RECEIVED', 'RECONCILED') THEN ARRAY['POSTED', 'UNMAPPED'] ELSE ARRAY['REVERSED', 'CANCELED'] END,
           (traspaso.status IN ('RECEIVED', 'RECONCILED'))
      FROM cash_transfers traspaso
     WHERE traspaso.tenant_id = p_tenant_id AND traspaso.status IN ('RECEIVED', 'RECONCILED', 'REVERSED') AND traspaso.operational_date BETWEEN desde AND hasta
    UNION ALL
    SELECT 'cash_reconciliation_difference', diferencia.id, ARRAY['POSTED', 'UNMAPPED'], true
      FROM cash_reconciliation_differences diferencia
     WHERE diferencia.tenant_id = p_tenant_id AND diferencia.status = 'CLOSED'
       AND (diferencia.compensation_movement_id IS NOT NULL OR diferencia.compensation_vault_movement_id IS NOT NULL OR diferencia.custody_kind = 'OFFICER')
       AND diferencia.operational_date BETWEEN desde AND hasta
  ),
  evaluados AS (
    SELECT hecho.*, evento.id AS event_id, evento.status AS event_status
      FROM hechos hecho
      LEFT JOIN accounting_events evento
        ON evento.tenant_id = p_tenant_id AND evento.source_type = hecho.source_type
       AND evento.source_id = hecho.source_id AND evento.reversal_of_event_id IS NULL
       AND evento.operation_type <> 'LOAN_PAYMENT_RECLASSIFICATION'
  )
  SELECT count(*), (array_agg(source_type || ':' || source_id::text ORDER BY source_type, source_id))[1:5] INTO n, muestra
    FROM evaluados
   WHERE (event_id IS NULL AND event_required) OR (event_id IS NOT NULL AND NOT (event_status = ANY(expected)));
  bloqueadores := bloqueadores || accounting_blocker_124('MISSING_ACCOUNTING_EVENTS', n, muestra);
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
                        AND prestamo.currency = cuenta.currency AND prestamo.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')), 0) AS subledger,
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
  END IF;

  PERFORM set_config('app.branch_scope_enabled', coalesce(alcance_previo, ''), true);
  RETURN bloqueadores;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;

-- Cierre formal: bloquea la fila, calcula los bloqueadores para toda la
-- empresa y solo entonces pasa por CLOSING a CLOSED. Con bloqueadores no
-- cambia nada y los devuelve.
CREATE OR REPLACE FUNCTION accounting_period_close_124(
  p_tenant_id uuid, p_period_id uuid, p_actor_id uuid, p_reason varchar
) RETURNS jsonb AS $$
DECLARE
  actual accounting_periods%ROWTYPE;
  bloqueadores jsonb;
BEGIN
  SELECT * INTO actual FROM accounting_periods
   WHERE tenant_id = p_tenant_id AND id = p_period_id FOR UPDATE;
  IF actual.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF actual.status = 'CLOSED' THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_ALREADY_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  IF actual.status = 'CLOSING' THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_CLOSING' USING ERRCODE = 'P0001';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_REASON_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  bloqueadores := accounting_period_blockers_124(p_tenant_id, p_period_id);
  IF jsonb_array_length(bloqueadores) > 0 THEN
    RETURN jsonb_build_object('closed', false, 'status', actual.status, 'blockers', bloqueadores);
  END IF;
  PERFORM accounting_period_transition_124(p_tenant_id, p_period_id, 'CLOSING', p_actor_id, p_reason, '{}'::jsonb);
  PERFORM accounting_period_transition_124(
    p_tenant_id, p_period_id, 'CLOSED', p_actor_id, p_reason,
    jsonb_build_object('blockers', '[]'::jsonb, 'checkedAt', to_jsonb(clock_timestamp()))
  );
  RETURN jsonb_build_object('closed', true, 'status', 'CLOSED', 'blockers', '[]'::jsonb);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;

-- Reapertura formal: solo desde CLOSED, con motivo.
CREATE OR REPLACE FUNCTION accounting_period_reopen_124(
  p_tenant_id uuid, p_period_id uuid, p_actor_id uuid, p_reason varchar
) RETURNS varchar AS $$
DECLARE
  actual accounting_periods%ROWTYPE;
BEGIN
  SELECT * INTO actual FROM accounting_periods
   WHERE tenant_id = p_tenant_id AND id = p_period_id FOR UPDATE;
  IF actual.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF actual.status <> 'CLOSED' THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_NOT_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_REOPEN_REASON_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  RETURN accounting_period_transition_124(p_tenant_id, p_period_id, 'REOPENED', p_actor_id, p_reason, '{}'::jsonb);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;

REVOKE ALL ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 4. Eventos: origen real y período que admite el hecho (H5, M1); los
--    componentes solo se escriben mientras el hecho no está asentado.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_event_insert_guard_124() RETURNS trigger AS $$
DECLARE
  periodo record;
BEGIN
  IF NOT accounting_source_exists_124(NEW.tenant_id, NEW.source_type, NEW.source_id) THEN
    RAISE EXCEPTION 'ACCOUNTING_SOURCE_NOT_FOUND'
      USING ERRCODE = 'P0001',
            DETAIL = 'El hecho contable ' || NEW.source_type || ' no tiene un hecho de negocio con ese identificador.';
  END IF;
  SELECT * INTO periodo FROM accounting_period_for_date_124(NEW.tenant_id, NEW.business_date);
  IF periodo.period_status IS NULL OR periodo.period_status NOT IN ('OPEN', 'REOPENED') THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_CLOSED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El período contable de la fecha del hecho está ' || coalesce(periodo.period_status, 'ausente') || '.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_event_insert_guard_124 ON accounting_events;
CREATE TRIGGER accounting_event_insert_guard_124
BEFORE INSERT ON accounting_events
FOR EACH ROW EXECUTE FUNCTION accounting_event_insert_guard_124();

CREATE OR REPLACE FUNCTION accounting_component_insert_guard_124() RETURNS trigger AS $$
DECLARE
  estado varchar(20);
BEGIN
  SELECT status INTO estado FROM accounting_events WHERE tenant_id = NEW.tenant_id AND id = NEW.event_id;
  IF estado IS NULL OR estado NOT IN ('PENDING', 'UNMAPPED', 'READY') THEN
    RAISE EXCEPTION 'ACCOUNTING_COMPONENT_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'El reparto de un hecho asentado o terminal no cambia.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_component_insert_guard_124 ON accounting_event_components;
CREATE TRIGGER accounting_component_insert_guard_124
BEFORE INSERT ON accounting_event_components
FOR EACH ROW EXECUTE FUNCTION accounting_component_insert_guard_124();

-- ---------------------------------------------------------------------------
-- 5. Asientos: origen real, período abierto y fecha dentro del período al
--    insertar (H5, M6); inmutabilidad completa una vez POSTED y reverso solo
--    por el flujo formal (M5).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_entry_insert_guard_124() RETURNS trigger AS $$
DECLARE
  periodo accounting_periods%ROWTYPE;
  original record;
  evento record;
BEGIN
  SELECT * INTO periodo FROM accounting_periods WHERE tenant_id = NEW.tenant_id AND id = NEW.period_id;
  IF periodo.id IS NULL OR periodo.status NOT IN ('OPEN', 'REOPENED') THEN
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
  -- Un reverso nace enlazado a su original y a un hecho de reverso del mismo
  -- hecho, por el mismo importe.
  IF NEW.reversal_of_entry_id IS NOT NULL THEN
    SELECT * INTO original FROM accounting_journal_entries
     WHERE tenant_id = NEW.tenant_id AND id = NEW.reversal_of_entry_id;
    IF original.id IS NULL OR original.status <> 'POSTED' OR original.entry_kind <> 'POSTING'
       OR original.amount <> NEW.amount OR original.currency <> NEW.currency THEN
      RAISE EXCEPTION 'ACCOUNTING_ENTRY_REVERSAL_INVALID'
        USING ERRCODE = 'P0001', DETAIL = 'El reverso tiene que apuntar a un asiento POSTED del mismo importe.';
    END IF;
    SELECT * INTO evento FROM accounting_events WHERE tenant_id = NEW.tenant_id AND id = NEW.event_id;
    IF evento.id IS NULL OR evento.reversal_of_event_id IS DISTINCT FROM original.event_id THEN
      RAISE EXCEPTION 'ACCOUNTING_ENTRY_REVERSAL_INVALID'
        USING ERRCODE = 'P0001', DETAIL = 'El hecho del reverso tiene que ser el reverso del hecho del original.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_entry_period_open_122 ON accounting_journal_entries;
DROP TRIGGER IF EXISTS accounting_entry_insert_guard_124 ON accounting_journal_entries;
CREATE TRIGGER accounting_entry_insert_guard_124
BEFORE INSERT ON accounting_journal_entries
FOR EACH ROW EXECUTE FUNCTION accounting_entry_insert_guard_124();
DROP FUNCTION IF EXISTS accounting_entry_period_open_122();

-- El reverso formal: marca el original REVERSED con su reverso enlazado.
CREATE OR REPLACE FUNCTION accounting_entry_mark_reversed_124(
  p_tenant_id uuid, p_entry_id uuid, p_reversal_entry_id uuid
) RETURNS uuid AS $$
DECLARE
  original accounting_journal_entries%ROWTYPE;
  reverso accounting_journal_entries%ROWTYPE;
BEGIN
  SELECT * INTO original FROM accounting_journal_entries
   WHERE tenant_id = p_tenant_id AND id = p_entry_id FOR UPDATE;
  SELECT * INTO reverso FROM accounting_journal_entries
   WHERE tenant_id = p_tenant_id AND id = p_reversal_entry_id;
  IF original.id IS NULL OR reverso.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF original.status <> 'POSTED' THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_ALREADY_REVERSED' USING ERRCODE = 'P0001';
  END IF;
  IF reverso.reversal_of_entry_id IS DISTINCT FROM original.id OR reverso.status <> 'POSTED'
     OR reverso.amount <> original.amount THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_REVERSAL_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  UPDATE accounting_journal_entries
     SET status = 'REVERSED', reversed_by_entry_id = p_reversal_entry_id
   WHERE tenant_id = p_tenant_id AND id = p_entry_id;
  RETURN p_entry_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;

CREATE OR REPLACE FUNCTION accounting_entry_update_guard_124() RETURNS trigger AS $$
BEGIN
  IF NEW.created_at <> OLD.created_at
     OR NEW.event_id IS DISTINCT FROM OLD.event_id
     OR NEW.reversal_of_entry_id IS DISTINCT FROM OLD.reversal_of_entry_id
     OR NEW.exported_at IS DISTINCT FROM OLD.exported_at AND OLD.exported_at IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_ENTRY_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'El momento, el hecho y el enlace de reverso de un asiento no cambian.';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.reversed_by_entry_id IS DISTINCT FROM OLD.reversed_by_entry_id THEN
    IF NOT accounting_stack_includes_124('accounting_entry_mark_reversed_124') THEN
      RAISE EXCEPTION 'ACCOUNTING_ENTRY_REVERSAL_REQUIRED'
        USING ERRCODE = 'P0001', DETAIL = 'Un asiento solo pasa a REVERSED por el reverso formal.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_entry_update_guard_124 ON accounting_journal_entries;
CREATE TRIGGER accounting_entry_update_guard_124
BEFORE UPDATE ON accounting_journal_entries
FOR EACH ROW EXECUTE FUNCTION accounting_entry_update_guard_124();

-- ---------------------------------------------------------------------------
-- 6. Cuentas controladas: la cartera también la mueve un traslado (H2).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_line_guard_124() RETURNS trigger AS $$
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
       OR (cuenta.controlled_by = 'LOANS' AND origen NOT IN ('payment', 'loan_disbursement', 'loan_workout', 'loan_branch_transfer'))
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
DROP TRIGGER IF EXISTS accounting_line_guard_121 ON accounting_journal_lines;
DROP TRIGGER IF EXISTS accounting_line_guard_124 ON accounting_journal_lines;
CREATE TRIGGER accounting_line_guard_124
BEFORE INSERT ON accounting_journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting_line_guard_124();
DROP FUNCTION IF EXISTS accounting_line_guard_121();

-- ---------------------------------------------------------------------------
-- 7. Roles y mapeos: filas inmutables, solo se retiran con actor (M7).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_configuration_guard_124() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_CONFIGURATION_CANNOT_BE_DELETED'
      USING ERRCODE = 'P0001', DETAIL = 'Los roles y mapeos se retiran, no se borran.';
  END IF;
  IF NOT (OLD.status = 'ACTIVE' AND NEW.status = 'INACTIVE'
          AND NEW.disabled_by IS NOT NULL AND NEW.disabled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'ACCOUNTING_CONFIGURATION_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'Un rol o mapeo solo pasa de ACTIVE a INACTIVE con actor y momento; un cambio es una fila nueva.';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.currency <> OLD.currency OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at <> OLD.created_at OR NEW.change_reason IS DISTINCT FROM OLD.change_reason
     OR (TG_TABLE_NAME = 'accounting_account_roles'
         AND (to_jsonb(NEW) ->> 'account_id' IS DISTINCT FROM to_jsonb(OLD) ->> 'account_id'
              OR to_jsonb(NEW) ->> 'role_code' IS DISTINCT FROM to_jsonb(OLD) ->> 'role_code'))
     OR (TG_TABLE_NAME = 'accounting_operation_mappings'
         AND (to_jsonb(NEW) ->> 'debit_account_id' IS DISTINCT FROM to_jsonb(OLD) ->> 'debit_account_id'
              OR to_jsonb(NEW) ->> 'credit_account_id' IS DISTINCT FROM to_jsonb(OLD) ->> 'credit_account_id'
              OR to_jsonb(NEW) ->> 'operation_type' IS DISTINCT FROM to_jsonb(OLD) ->> 'operation_type')) THEN
    RAISE EXCEPTION 'ACCOUNTING_CONFIGURATION_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'La cuenta, el rol, el tipo y el alcance de una fila de configuración no cambian.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_role_configuration_guard_124 ON accounting_account_roles;
CREATE TRIGGER accounting_role_configuration_guard_124
BEFORE UPDATE OR DELETE ON accounting_account_roles
FOR EACH ROW EXECUTE FUNCTION accounting_configuration_guard_124();
DROP TRIGGER IF EXISTS accounting_mapping_configuration_guard_124 ON accounting_operation_mappings;
CREATE TRIGGER accounting_mapping_configuration_guard_124
BEFORE UPDATE OR DELETE ON accounting_operation_mappings
FOR EACH ROW EXECUTE FUNCTION accounting_configuration_guard_124();

-- ---------------------------------------------------------------------------
-- 8. Datos, empresa por empresa (RLS forzada intacta).
--    a. Reclasificación de cobros pre-120 (H6).
--    b. Traslados de préstamo existentes (H2).
--    c. Expedientes de custodia del oficial: su custodia (H3).
-- ---------------------------------------------------------------------------
-- Resuelve la cuenta de un rol como lo hace la aplicación (sucursal exacta
-- antes que general; solo cuentas activas y posteables).
CREATE OR REPLACE FUNCTION accounting_role_account_124(p_tenant_id uuid, p_branch_id uuid, p_role text, p_currency text)
RETURNS uuid AS $$
  SELECT rol.account_id
    FROM accounting_account_roles rol
    JOIN accounting_chart_of_accounts cuenta ON cuenta.tenant_id = rol.tenant_id AND cuenta.id = rol.account_id
   WHERE rol.tenant_id = p_tenant_id AND (rol.branch_id = p_branch_id OR rol.branch_id IS NULL)
     AND rol.role_code = p_role AND rol.currency = p_currency AND rol.status = 'ACTIVE'
     AND cuenta.is_active AND cuenta.allows_posting
   ORDER BY (rol.branch_id IS NOT NULL) DESC
   LIMIT 1;
$$ LANGUAGE sql STABLE;

-- Asienta un hecho por sus componentes (débitos y créditos por rol) o lo
-- deja UNMAPPED en la cola. Mismo reparto que `postFromComponents` de la
-- aplicación; solo para los rellenos de esta migración.
CREATE OR REPLACE FUNCTION accounting_post_backfill_124(p_event_id uuid, p_actor_id uuid)
RETURNS varchar AS $$
DECLARE
  evento accounting_events%ROWTYPE;
  componente record;
  plan record;
  cuenta uuid;
  faltan text[] := ARRAY[]::text[];
  periodo record;
  asiento_id uuid;
  pendiente_id uuid;
  descripcion text;
BEGIN
  SELECT * INTO evento FROM accounting_events WHERE id = p_event_id FOR UPDATE;
  IF evento.status NOT IN ('PENDING', 'UNMAPPED') THEN
    RETURN evento.status;
  END IF;
  CREATE TEMP TABLE IF NOT EXISTS lineas_backfill_124 (account_id uuid, direction text, amount numeric(18,2), branch_id uuid) ON COMMIT DROP;
  DELETE FROM lineas_backfill_124;
  FOR componente IN
    SELECT c.component, c.amount, coalesce(c.branch_id, evento.branch_id) AS branch_id
      FROM accounting_event_components c WHERE c.tenant_id = evento.tenant_id AND c.event_id = evento.id
  LOOP
    SELECT * INTO plan FROM (VALUES
      ('PRINCIPAL', 'LOAN_PRINCIPAL_RECEIVABLE', 'CREDIT'), ('INTEREST', 'INTEREST_INCOME', 'CREDIT'),
      ('LATE_FEE', 'LATE_FEE_INCOME', 'CREDIT'), ('CHARGES', 'OTHER_CHARGE_INCOME', 'CREDIT'),
      ('OTHER', 'OTHER_CHARGE_INCOME', 'CREDIT'),
      ('PRINCIPAL_INCREASE', 'LOAN_PRINCIPAL_RECEIVABLE', 'DEBIT'), ('CAPITALIZATION', 'WORKOUT_CAPITALIZATION', 'CREDIT'),
      ('PRINCIPAL_DECREASE', 'LOAN_PRINCIPAL_RECEIVABLE', 'CREDIT'), ('WRITEDOWN', 'WORKOUT_PRINCIPAL_WRITEDOWN', 'DEBIT')
    ) AS p (component, role_code, direction) WHERE p.component = componente.component;
    IF plan.role_code IS NULL THEN
      RAISE EXCEPTION 'ACCOUNTING_BACKFILL_COMPONENT_UNSUPPORTED: %', componente.component;
    END IF;
    cuenta := accounting_role_account_124(evento.tenant_id, componente.branch_id, plan.role_code, evento.currency);
    IF cuenta IS NULL THEN
      IF NOT (plan.role_code = ANY (faltan)) THEN faltan := faltan || plan.role_code; END IF;
      CONTINUE;
    END IF;
    INSERT INTO lineas_backfill_124 (account_id, direction, amount, branch_id)
    VALUES (cuenta, plan.direction, componente.amount, componente.branch_id);
  END LOOP;
  IF array_length(faltan, 1) > 0 THEN
    descripcion := left(evento.description || ' Sin cuenta para: ' || array_to_string(faltan, ', ') || '.', 500);
    INSERT INTO accounting_unmapped_operations
      (tenant_id, branch_id, operation_type, source_type, source_id, currency, amount, operational_date, description, event_id)
    VALUES (evento.tenant_id, evento.branch_id, evento.operation_type, evento.source_type, evento.source_id,
            evento.currency, evento.amount, evento.business_date, descripcion, evento.id)
    ON CONFLICT (tenant_id, source_type, source_id, operation_type) DO UPDATE SET event_id = coalesce(accounting_unmapped_operations.event_id, EXCLUDED.event_id)
    RETURNING id INTO pendiente_id;
    UPDATE accounting_events SET status = 'UNMAPPED', unmapped_operation_id = coalesce(pendiente_id, unmapped_operation_id)
     WHERE id = evento.id AND status IN ('PENDING', 'UNMAPPED');
    RETURN 'UNMAPPED';
  END IF;
  SELECT * INTO periodo FROM accounting_period_for_date_124(evento.tenant_id, evento.business_date);
  INSERT INTO accounting_journal_entries
    (tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date,
     period_id, amount, description, idempotency_key, created_by, event_id)
  VALUES (evento.tenant_id, evento.branch_id, 'POSTING', evento.operation_type, evento.source_type, evento.source_id,
          evento.currency, evento.business_date, periodo.period_id, evento.amount, evento.description, evento.idempotency_key,
          p_actor_id, evento.id)
  RETURNING id INTO asiento_id;
  INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
  SELECT evento.tenant_id, asiento_id, account_id, direction, sum(amount), branch_id
    FROM lineas_backfill_124 GROUP BY account_id, direction, branch_id;
  UPDATE accounting_events SET status = 'POSTED', journal_entry_id = asiento_id, posted_at = CURRENT_TIMESTAMP
   WHERE id = evento.id;
  UPDATE accounting_unmapped_operations
     SET status = 'RESOLVED', resolved_entry_id = asiento_id, resolved_by = p_actor_id, resolved_at = CURRENT_TIMESTAMP
   WHERE tenant_id = evento.tenant_id AND event_id = evento.id AND status = 'PENDING';
  RETURN 'POSTED';
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
  empresa record;
  actor uuid;
  fila record;
  fecha date;
  evento_id uuid;
  no_capital numeric(18,2);
  reclasificados integer := 0;
  traslados integer := 0;
  custodias integer := 0;
  n integer;
BEGIN
  FOR empresa IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    SELECT coalesce(
      (SELECT user_id FROM memberships WHERE tenant_id = empresa.id AND role = 'OWNER' ORDER BY created_at LIMIT 1),
      (SELECT user_id FROM memberships WHERE tenant_id = empresa.id ORDER BY created_at LIMIT 1),
      (SELECT created_by FROM accounting_chart_of_accounts WHERE tenant_id = empresa.id ORDER BY created_at LIMIT 1)
    ) INTO actor;

    -- a. Cobros cuyo asiento acreditó a la cartera más que el capital cobrado
    --    y no reconoció ningún ingreso: reclasificación por la parte no capital.
    FOR fila IN
      SELECT asiento.id AS entry_id, asiento.source_id AS payment_id, asiento.operational_date, asiento.currency,
             asiento.branch_id AS entry_branch_id, prestamo.servicing_branch_id AS loan_branch_id,
             reparto.principal, reparto.interest, reparto.late_fee, reparto.charges, reparto.other,
             cartera.acreditado, cartera.branch_id AS receivable_branch_id
        FROM accounting_journal_entries asiento
        JOIN payments pago ON pago.tenant_id = asiento.tenant_id AND pago.id = asiento.source_id
        JOIN loans prestamo ON prestamo.tenant_id = pago.tenant_id AND prestamo.id = pago.loan_id
        JOIN LATERAL (
          SELECT coalesce(sum(a.principal_amount), 0) AS principal, coalesce(sum(a.interest_amount), 0) AS interest,
                 coalesce(sum(a.late_fee_amount), 0) AS late_fee, coalesce(sum(a.charges_amount), 0) AS charges,
                 coalesce(sum(a.other_amount), 0) AS other
            FROM payment_allocations a WHERE a.tenant_id = pago.tenant_id AND a.payment_id = pago.id
        ) reparto ON true
        JOIN LATERAL (
          SELECT coalesce(sum(linea.amount), 0) AS acreditado, min(linea.branch_id::text)::uuid AS branch_id
            FROM accounting_journal_lines linea
            JOIN accounting_chart_of_accounts cuenta ON cuenta.tenant_id = linea.tenant_id AND cuenta.id = linea.account_id
           WHERE linea.tenant_id = asiento.tenant_id AND linea.entry_id = asiento.id
             AND linea.direction = 'CREDIT' AND cuenta.controlled_by = 'LOANS'
        ) cartera ON true
       WHERE asiento.tenant_id = empresa.id AND asiento.entry_kind = 'POSTING' AND asiento.status = 'POSTED'
         AND asiento.source_type = 'payment' AND asiento.reversal_of_entry_id IS NULL
         AND asiento.operation_type <> 'LOAN_PAYMENT_RECLASSIFICATION'
         AND pago.status = 'CONFIRMED'
         AND cartera.acreditado = asiento.amount
         AND cartera.acreditado - reparto.principal > 0
         AND NOT EXISTS (
           SELECT 1 FROM accounting_journal_lines linea
             JOIN accounting_chart_of_accounts cuenta ON cuenta.tenant_id = linea.tenant_id AND cuenta.id = linea.account_id
            WHERE linea.tenant_id = asiento.tenant_id AND linea.entry_id = asiento.id AND cuenta.account_type = 'INCOME')
         AND NOT EXISTS (
           SELECT 1 FROM accounting_events existente
            WHERE existente.tenant_id = asiento.tenant_id
              AND existente.idempotency_key = 'LOAN_PAYMENT_RECLASSIFICATION:payment:' || asiento.source_id::text)
    LOOP
      no_capital := fila.interest + fila.late_fee + fila.charges + fila.other;
      IF no_capital <> fila.acreditado - fila.principal THEN
        RAISE NOTICE 'Migración 124: cobro % con reparto que no cuadra con su asiento (no capital % frente a %); se deja para revisión manual.',
          fila.payment_id, no_capital, fila.acreditado - fila.principal;
        CONTINUE;
      END IF;
      -- Fecha del hecho: la original si su período admite asientos; si no, hoy.
      fecha := fila.operational_date;
      IF EXISTS (
        SELECT 1 FROM accounting_periods p
         WHERE p.tenant_id = empresa.id AND p.period_start = date_trunc('month', fecha)::date AND p.status NOT IN ('OPEN', 'REOPENED')
      ) THEN
        fecha := CURRENT_DATE;
      END IF;
      INSERT INTO accounting_events
        (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description,
         status, idempotency_key, control_role, created_by)
      VALUES (empresa.id, fila.entry_branch_id, 'LOAN_PAYMENT_RECLASSIFICATION', 'payment', fila.payment_id, fecha,
              fila.currency, no_capital,
              'Reclasificación (124) del cobro asentado antes de la 120: interés, mora y cargos salen de la cartera.',
              'PENDING', 'LOAN_PAYMENT_RECLASSIFICATION:payment:' || fila.payment_id::text, NULL, actor)
      RETURNING id INTO evento_id;
      -- Las líneas van a la sucursal donde el asiento histórico acreditó la
      -- cartera: la corrección deshace el exceso donde se registró.
      INSERT INTO accounting_event_components (tenant_id, event_id, component, amount, branch_id)
      SELECT empresa.id, evento_id, c.component, c.amount, coalesce(fila.receivable_branch_id, fila.loan_branch_id)
        FROM (VALUES ('PRINCIPAL_INCREASE', no_capital), ('INTEREST', fila.interest), ('LATE_FEE', fila.late_fee),
                     ('CHARGES', fila.charges), ('OTHER', fila.other)) AS c (component, amount)
       WHERE c.amount > 0;
      PERFORM accounting_post_backfill_124(evento_id, actor);
      reclasificados := reclasificados + 1;
    END LOOP;

    -- b. Traslados de préstamo sin hecho contable: capital vivo a la fecha del
    --    traslado, de la sucursal anterior a la nueva. Sin capital vivo: sin
    --    efecto en el mayor.
    FOR fila IN
      SELECT traslado.id, traslado.loan_id, traslado.previous_branch_id, traslado.new_branch_id, traslado.effective_date,
             traslado.created_at, traslado.transferred_by, prestamo.currency,
             CASE WHEN EXISTS (SELECT 1 FROM loan_disbursements d WHERE d.tenant_id = prestamo.tenant_id AND d.loan_id = prestamo.id
                                  AND d.status = 'CONFIRMED' AND coalesce(d.disbursed_at, traslado.created_at) <= traslado.created_at)
                  THEN greatest(prestamo.principal - coalesce((
                       SELECT sum(a.principal_amount) FROM payment_allocations a
                         JOIN payments pago ON pago.tenant_id = a.tenant_id AND pago.id = a.payment_id
                        WHERE pago.tenant_id = prestamo.tenant_id AND pago.loan_id = prestamo.id AND pago.status = 'CONFIRMED'
                          AND pago.created_at <= traslado.created_at), 0), 0)
                  ELSE 0 END AS capital_vivo
        FROM loan_branch_transfers traslado
        JOIN loans prestamo ON prestamo.tenant_id = traslado.tenant_id AND prestamo.id = traslado.loan_id
       WHERE traslado.tenant_id = empresa.id
         AND NOT EXISTS (
           SELECT 1 FROM accounting_events existente
            WHERE existente.tenant_id = traslado.tenant_id
              AND existente.idempotency_key = 'LOAN_BRANCH_TRANSFER:loan_branch_transfer:' || traslado.id::text)
    LOOP
      fecha := fila.effective_date;
      IF EXISTS (
        SELECT 1 FROM accounting_periods p
         WHERE p.tenant_id = empresa.id AND p.period_start = date_trunc('month', fecha)::date AND p.status NOT IN ('OPEN', 'REOPENED')
      ) THEN
        fecha := CURRENT_DATE;
      END IF;
      INSERT INTO accounting_events
        (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description,
         status, idempotency_key, control_role, created_by)
      VALUES (empresa.id, fila.new_branch_id, 'LOAN_BRANCH_TRANSFER', 'loan_branch_transfer', fila.id, fecha,
              fila.currency, fila.capital_vivo, 'Traslado de préstamo entre sucursales (relleno 124).',
              'PENDING', 'LOAN_BRANCH_TRANSFER:loan_branch_transfer:' || fila.id::text, NULL,
              coalesce(fila.transferred_by, actor))
      RETURNING id INTO evento_id;
      IF fila.capital_vivo = 0 THEN
        UPDATE accounting_events SET status = 'NO_GL_EFFECT' WHERE id = evento_id;
      ELSE
        INSERT INTO accounting_event_components (tenant_id, event_id, component, amount, branch_id) VALUES
          (empresa.id, evento_id, 'PRINCIPAL_DECREASE', fila.capital_vivo, fila.previous_branch_id),
          (empresa.id, evento_id, 'PRINCIPAL_INCREASE', fila.capital_vivo, fila.new_branch_id);
        PERFORM accounting_post_backfill_124(evento_id, coalesce(fila.transferred_by, actor));
      END IF;
      traslados := traslados + 1;
    END LOOP;

    -- c. Expedientes de custodia del oficial sin custodia enlazada: la custodia
    --    de ese oficial, bóveda y fecha si es única.
    UPDATE cash_reconciliation_differences diferencia
       SET custody_id = candidata.id
      FROM (
        SELECT d.id AS difference_id, (
                 SELECT c.id FROM cash_officer_custodies c
                  WHERE c.tenant_id = d.tenant_id AND c.vault_id = d.vault_id
                    AND c.officer_user_id = d.responsible_user_id AND c.operational_date = d.operational_date
               ) AS id
          FROM cash_reconciliation_differences d
         WHERE d.tenant_id = empresa.id AND d.origin = 'OFFICER_CLOSURE' AND d.custody_id IS NULL
           AND (SELECT count(*) FROM cash_officer_custodies c
                 WHERE c.tenant_id = d.tenant_id AND c.vault_id = d.vault_id
                   AND c.officer_user_id = d.responsible_user_id AND c.operational_date = d.operational_date) = 1
      ) candidata
     WHERE diferencia.tenant_id = empresa.id AND diferencia.id = candidata.difference_id;
    GET DIAGNOSTICS n = ROW_COUNT;
    custodias := custodias + n;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);
  RAISE NOTICE 'Migración 124: % cobros reclasificados, % traslados con hecho, % expedientes de custodia enlazados.', reclasificados, traslados, custodias;
END $$;
DROP FUNCTION accounting_post_backfill_124(uuid, uuid);

INSERT INTO schema_migrations(version,name)
VALUES(124,'accounting_audit_fixes') ON CONFLICT(version) DO NOTHING;
COMMIT;
