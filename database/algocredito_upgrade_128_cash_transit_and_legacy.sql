-- AlgoCrédito 128: el efectivo en tránsito es una posición contable, y el
-- efectivo histórico sin respaldo físico se regulariza por un trámite formal.
--
-- Dos pendientes medios de la auditoría de Contabilidad:
--
--   M-transit  Un traspaso despachado y todavía no recibido ya salió de la
--              custodia de origen —la bóveda, la caja o el libro del oficial
--              bajan al despachar—, pero el hecho contable nacía en la
--              recepción. Entre los dos momentos el mayor decía más que el
--              conteo físico y la conciliación lo llamaba descuadre; un
--              despacho el 31 y una recepción el 1 bloqueaban el cierre del
--              mes aunque el dinero estuviera localizado. Desde aquí el
--              despacho lleva el efectivo a una posición de tránsito
--              (`CASH_TRANSFER_DISPATCH`) y la recepción lo saca del tránsito
--              hacia la custodia de destino (`CASH_TRANSFER_RECEIPT`). El
--              efecto neto sobre las cuentas es el mismo de siempre; lo que
--              cambia es que el tramo intermedio existe y se puede señalar.
--
--   M-legacy   Los cobros en efectivo anteriores al módulo de Caja
--              (`cash_link_status = 'LEGACY_UNLINKED'`) dejaron saldo en la
--              cuenta de control de caja sin jornada, movimiento ni billetes
--              que lo respalden: no hubo caja por la que pasaran. Ese saldo
--              producía un descuadre permanente que bloqueaba el cierre y no
--              tenía forma de resolverse. Desde aquí existe un trámite
--              administrativo —`cash_legacy_regularizations`— que reconoce
--              ese importe como saldo histórico en su propia cuenta, con
--              actor, motivo y fecha. No inventa billetes, jornadas ni
--              movimientos, no toca un solo cobro ni asiento histórico y no
--              se ejecuta solo: mientras quede saldo histórico sin
--              regularizar, el período sigue sin poder cerrarse.
--
-- No modifica datos financieros existentes.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Vocabulario.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_account_roles DROP CONSTRAINT IF EXISTS accounting_role_code_valid_122;
ALTER TABLE accounting_account_roles DROP CONSTRAINT IF EXISTS accounting_role_code_valid_128;
ALTER TABLE accounting_account_roles ADD CONSTRAINT accounting_role_code_valid_128 CHECK (role_code IN (
  'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_INCOME', 'LATE_FEE_INCOME', 'OTHER_CHARGE_INCOME',
  'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL', 'PAYMENT_CARD_CONTROL',
  'WORKOUT_CAPITALIZATION', 'WORKOUT_PRINCIPAL_WRITEDOWN',
  'PAYROLL_EXPENSE', 'PAYROLL_NET_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE',
  'EMPLOYEE_ADVANCES_RECEIVABLE', 'VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL',
  'OFFICER_CASH_CONTROL', 'CASH_IN_TRANSIT_CONTROL', 'LEGACY_CASH_OPENING'
));

ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_124;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_source_valid_128;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_source_valid_128 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_124;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_source_valid_128;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_source_valid_128 CHECK (source_type IN (
  'payment', 'loan_disbursement', 'cash_movement', 'cash_vault_movement',
  'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference',
  'cash_session_closure', 'cash_vault_day', 'cash_officer_custody',
  'loan_workout', 'payroll_period', 'loan_branch_transfer', 'cash_legacy_regularization'
));

ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_124;
ALTER TABLE accounting_events DROP CONSTRAINT IF EXISTS accounting_event_operation_valid_128;
ALTER TABLE accounting_events ADD CONSTRAINT accounting_event_operation_valid_128 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_SHORTAGE', 'CASHIER_OVERAGE',
  'OFFICER_SHORTAGE', 'OFFICER_OVERAGE', 'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD',
  'LOAN_DISBURSEMENT_CASH', 'LOAN_WORKOUT', 'PAYROLL_ACCRUAL',
  'LOAN_BRANCH_TRANSFER', 'LOAN_PAYMENT_RECLASSIFICATION',
  'CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT', 'LEGACY_CASH_REGULARIZATION'
));
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_124;
ALTER TABLE accounting_journal_entries DROP CONSTRAINT IF EXISTS accounting_entry_operation_valid_128;
ALTER TABLE accounting_journal_entries ADD CONSTRAINT accounting_entry_operation_valid_128 CHECK (operation_type IN (
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT', 'LOAN_DISBURSEMENT',
  'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER', 'OVERAGE', 'SHORTAGE',
  'BANK_DEPOSIT', 'BANK_WITHDRAWAL', 'CASHIER_CLOSURE', 'VAULT_CLOSURE',
  'CASHIER_SHORTAGE', 'CASHIER_OVERAGE', 'OFFICER_SHORTAGE', 'OFFICER_OVERAGE',
  'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD', 'LOAN_DISBURSEMENT_CASH',
  'LOAN_WORKOUT', 'PAYROLL_ACCRUAL', 'LOAN_BRANCH_TRANSFER', 'LOAN_PAYMENT_RECLASSIFICATION',
  'CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT', 'LEGACY_CASH_REGULARIZATION'
));

-- Componentes: el crédito de cada tramo del traspaso y del saldo histórico.
ALTER TABLE accounting_event_components DROP CONSTRAINT IF EXISTS accounting_component_valid_121;
ALTER TABLE accounting_event_components DROP CONSTRAINT IF EXISTS accounting_component_valid_128;
ALTER TABLE accounting_event_components ADD CONSTRAINT accounting_component_valid_128 CHECK (component IN (
  'PRINCIPAL', 'INTEREST', 'LATE_FEE', 'CHARGES', 'OTHER',
  'PRINCIPAL_INCREASE', 'CAPITALIZATION', 'PRINCIPAL_DECREASE', 'WRITEDOWN',
  'GROSS_EARNINGS', 'NET_PAYABLE', 'DEDUCTIONS_WITHHELD', 'ADVANCE_RECOVERY',
  'VAULT_CASH_IN', 'VAULT_CASH_OUT', 'CASHIER_CASH_IN', 'CASHIER_CASH_OUT',
  'OFFICER_CASH_IN', 'OFFICER_CASH_OUT', 'TRANSIT_CASH_IN', 'TRANSIT_CASH_OUT',
  'LEGACY_CASH_IN'
));

-- ---------------------------------------------------------------------------
-- 2. El expediente de la regularización histórica (M-legacy).
--    Una fila por empresa, sucursal, moneda y trámite: importe reconocido,
--    actor, motivo y fecha. Inmutable: corregir es otra fila.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cash_legacy_regularizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL,
  custody varchar(10) NOT NULL,
  amount numeric(18,2) NOT NULL,
  reason varchar(500) NOT NULL,
  operational_date date NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(20) NOT NULL DEFAULT 'POSTED',
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  CONSTRAINT cash_legacy_amount_positive_128 CHECK (amount > 0),
  CONSTRAINT cash_legacy_currency_valid_128 CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT cash_legacy_custody_valid_128 CHECK (custody IN ('VAULT', 'CASHIER', 'OFFICER')),
  CONSTRAINT cash_legacy_status_valid_128 CHECK (status IN ('POSTED')),
  CONSTRAINT cash_legacy_reason_valid_128 CHECK (length(btrim(reason)) >= 10)
);
CREATE INDEX IF NOT EXISTS cash_legacy_by_scope_128
  ON cash_legacy_regularizations (tenant_id, branch_id, currency, custody);

ALTER TABLE cash_legacy_regularizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_legacy_regularizations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cash_legacy_regularizations;
CREATE POLICY tenant_isolation ON cash_legacy_regularizations
  USING (tenant_id = (NULLIF(current_setting('app.tenant_id', true), ''))::uuid)
  WITH CHECK (tenant_id = (NULLIF(current_setting('app.tenant_id', true), ''))::uuid);
-- El alcance por sucursal es RESTRICTIVA, como en el resto de Caja: una
-- política permisiva se combinaría con OR y dejaría ver filas de otra empresa
-- en cuanto el alcance por sucursal estuviera abierto.
DROP POLICY IF EXISTS branch_scope_restriction_128 ON cash_legacy_regularizations;
CREATE POLICY branch_scope_restriction_128 ON cash_legacy_regularizations
  AS RESTRICTIVE
  USING (branch_scope_allows_043(branch_id))
  WITH CHECK (branch_scope_allows_043(branch_id));

CREATE OR REPLACE FUNCTION cash_legacy_regularization_guard_128() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_LEGACY_REGULARIZATION_CANNOT_BE_DELETED'
      USING ERRCODE = 'P0001', DETAIL = 'El reconocimiento de un saldo histórico no se borra.';
  END IF;
  RAISE EXCEPTION 'CASH_LEGACY_REGULARIZATION_IMMUTABLE'
    USING ERRCODE = 'P0001', DETAIL = 'El reconocimiento de un saldo histórico no se edita; corregirlo es otra fila.';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS cash_legacy_regularization_guard_128 ON cash_legacy_regularizations;
CREATE TRIGGER cash_legacy_regularization_guard_128
BEFORE UPDATE OR DELETE ON cash_legacy_regularizations
FOR EACH ROW EXECUTE FUNCTION cash_legacy_regularization_guard_128();

-- ---------------------------------------------------------------------------
-- 3. Cuentas y roles técnicos nuevos, empresa por empresa (RLS forzada).
--    Solo para las empresas que ya tienen plan de cuentas: el alta de una
--    empresa nueva las siembra desde el código.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  empresa record;
  actor uuid;
  transito uuid;
  historico uuid;
  moneda text;
BEGIN
  FOR empresa IN SELECT id, currency FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    IF NOT EXISTS (SELECT 1 FROM public.accounting_chart_of_accounts WHERE tenant_id = empresa.id) THEN
      CONTINUE;
    END IF;
    SELECT created_by INTO actor FROM public.accounting_chart_of_accounts
     WHERE tenant_id = empresa.id ORDER BY created_at LIMIT 1;
    moneda := empresa.currency;

    INSERT INTO public.accounting_chart_of_accounts
      (tenant_id, code, name, account_type, normal_balance, description, created_by, controlled_by)
    SELECT empresa.id, '1110', 'Efectivo en tránsito entre custodias', 'ASSET', 'DEBIT',
           'Efectivo despachado y todavía no recibido. Lo mueven solo los traspasos.', actor, 'CASH'
     WHERE NOT EXISTS (SELECT 1 FROM public.accounting_chart_of_accounts
                        WHERE tenant_id = empresa.id AND code = '1110');
    INSERT INTO public.accounting_chart_of_accounts
      (tenant_id, code, name, account_type, normal_balance, description, created_by, controlled_by)
    SELECT empresa.id, '1195', 'Efectivo histórico sin respaldo físico', 'ASSET', 'DEBIT',
           'Saldo de cobros en efectivo anteriores al módulo de Caja, reconocido por su trámite de regularización.', actor, 'CASH'
     WHERE NOT EXISTS (SELECT 1 FROM public.accounting_chart_of_accounts
                        WHERE tenant_id = empresa.id AND code = '1195');

    SELECT id INTO transito FROM public.accounting_chart_of_accounts WHERE tenant_id = empresa.id AND code = '1110';
    SELECT id INTO historico FROM public.accounting_chart_of_accounts WHERE tenant_id = empresa.id AND code = '1195';

    INSERT INTO public.accounting_account_roles
      (tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by)
    SELECT empresa.id, NULL, 'CASH_IN_TRANSIT_CONTROL', moneda, transito,
           'Rol técnico instalado por la migración 128.', actor
     WHERE transito IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.accounting_account_roles
                        WHERE tenant_id = empresa.id AND role_code = 'CASH_IN_TRANSIT_CONTROL'
                          AND currency = moneda AND status = 'ACTIVE');
    INSERT INTO public.accounting_account_roles
      (tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by)
    SELECT empresa.id, NULL, 'LEGACY_CASH_OPENING', moneda, historico,
           'Rol técnico instalado por la migración 128.', actor
     WHERE historico IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.accounting_account_roles
                        WHERE tenant_id = empresa.id AND role_code = 'LEGACY_CASH_OPENING'
                          AND currency = moneda AND status = 'ACTIVE');
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);
END $$;

-- ---------------------------------------------------------------------------
-- 4. El origen del nuevo hecho y la cuenta que puede mover.
--    Se mantiene el endurecimiento de la 127: `search_path` propio con
--    `pg_temp` al final y tablas nombradas.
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
    ELSE false
  END;
END;
$$ LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp;

CREATE OR REPLACE FUNCTION accounting_line_guard_124() RETURNS trigger AS $$
DECLARE
  cuenta record;
  origen varchar(60);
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
    SELECT source_type INTO origen
      FROM public.accounting_journal_entries
     WHERE tenant_id = NEW.tenant_id AND id = NEW.entry_id;
    IF (cuenta.controlled_by = 'CASH' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'cash_fund_delivery', 'cash_transfer',
          'cash_reconciliation_difference', 'payment', 'loan_disbursement',
          'cash_legacy_regularization'))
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
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 5. Unicidad por tramo (127 + 128).
--
--    La 127 dejó un hecho contable vivo por hecho de negocio, con la
--    reclasificación histórica como única convivencia. Un traspaso tiene
--    ahora dos momentos económicos —el despacho al tránsito y la recepción
--    desde el tránsito—, así que la unicidad pasa a ser por tramo. Los tramos
--    están enumerados: nada más puede duplicarse.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_event_leg_128(p_operation_type text) RETURNS text AS $$
  SELECT CASE p_operation_type
    WHEN 'LOAN_PAYMENT_RECLASSIFICATION' THEN 'RECLASSIFICATION'
    WHEN 'CASH_TRANSFER_DISPATCH' THEN 'DISPATCH'
    ELSE 'MAIN'
  END;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

DO $$
DECLARE
  empresa record;
  grupos integer;
  total integer := 0;
  muestra text[] := ARRAY[]::text[];
BEGIN
  FOR empresa IN SELECT id FROM public.organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    SELECT count(*) INTO grupos FROM (
      SELECT 1
        FROM public.accounting_events
       WHERE tenant_id = empresa.id AND reversal_of_event_id IS NULL
       GROUP BY source_type, source_id, accounting_event_leg_128(operation_type)
      HAVING count(*) > 1
    ) repetidos;
    IF grupos > 0 THEN
      total := total + grupos;
      IF coalesce(array_length(muestra, 1), 0) < 5 THEN
        muestra := muestra || (empresa.id::text || ': ' || grupos);
      END IF;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);
  IF total > 0 THEN
    RAISE EXCEPTION 'MIGRACION 128 ABORTADA: % tramo(s) con más de un hecho contable vivo (empresas %). Revierte o cancela el sobrante y vuelve a aplicar la migración; esta migración no corrige datos.',
      total, array_to_string(muestra, ', ');
  END IF;
END $$;

DROP INDEX IF EXISTS accounting_event_one_live_per_source_128;
CREATE UNIQUE INDEX accounting_event_one_live_per_source_128
  ON public.accounting_events (tenant_id, source_type, source_id, accounting_event_leg_128(operation_type))
  WHERE reversal_of_event_id IS NULL;
DROP INDEX IF EXISTS accounting_event_one_live_per_source_127;
DROP INDEX IF EXISTS accounting_event_one_reclassification_per_source_127;

-- ---------------------------------------------------------------------------
-- 6. Lo que impide cerrar: además de lo de la 124, el saldo histórico sin
--    reconocer (M-legacy) y el tránsito que no cuadra con los traspasos en
--    curso (M-transit). Un traspaso despachado y no recibido, con su tránsito
--    bien documentado, deja de impedir el cierre.
-- ---------------------------------------------------------------------------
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
      SELECT DISTINCT rol.account_id
        FROM accounting_account_roles rol
       WHERE rol.tenant_id = p_tenant_id AND rol.status = 'ACTIVE'
         AND rol.role_code IN ('VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL', 'OFFICER_CASH_CONTROL')
    ),
    historico AS (
      SELECT linea.branch_id, asiento.currency,
             sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END) AS importe
        FROM accounting_journal_lines linea
        JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
        JOIN payments pago ON pago.tenant_id = asiento.tenant_id AND pago.id = asiento.source_id
       WHERE linea.tenant_id = p_tenant_id AND asiento.entry_kind = 'POSTING'
         AND asiento.source_type = 'payment' AND pago.method = 'CASH'
         AND pago.cash_session_id IS NULL
         AND pago.cash_link_status IN ('LEGACY_UNLINKED', 'DIRECT_OWNER', 'DIRECT_BYPASS')
         AND linea.account_id IN (SELECT account_id FROM control)
       GROUP BY linea.branch_id, asiento.currency
    ),
    reconocido AS (
      SELECT branch_id, currency, sum(amount) AS importe
        FROM cash_legacy_regularizations
       WHERE tenant_id = p_tenant_id AND status = 'POSTED'
       GROUP BY branch_id, currency
    ),
    pendiente AS (
      SELECT h.branch_id, h.currency, h.importe - coalesce(r.importe, 0) AS saldo
        FROM historico h
        LEFT JOIN reconocido r ON r.branch_id = h.branch_id AND r.currency = h.currency
    )
    SELECT count(*), (array_agg((SELECT name FROM branches WHERE id = p.branch_id) || ' ' || p.currency
                                || ': ' || p.saldo::numeric(18,2)::text ORDER BY p.branch_id))[1:5]
      INTO n, muestra
      FROM pendiente p WHERE p.saldo <> 0;
    bloqueadores := bloqueadores || accounting_blocker_124('PENDING_LEGACY_CASH', n, muestra);

    -- 128 (M-transit). El efectivo despachado y todavía no recibido vive en
    -- la cuenta de tránsito: el mayor tiene que decir exactamente lo que los
    -- traspasos en curso dicen. Un traspaso perdido, devuelto sin cerrar su
    -- tránsito o contabilizado dos veces aparece aquí, y ese sí bloquea.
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
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 7. Los traspasos que ya estaban en camino cuando llegó esta migración.
--    El efectivo salió de su custodia y nadie lo ha recibido: su tramo de
--    despacho se escribe ahora, con el mismo importe y la misma sucursal de
--    origen. Sin cuenta para alguno de los dos roles queda en la cola, como
--    cualquier hecho sin mapear.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_post_transit_128(p_transfer_id uuid, p_actor_id uuid)
RETURNS varchar AS $$
DECLARE
  traspaso public.cash_transfers%ROWTYPE;
  rol_origen text;
  componente text;
  cuenta_origen uuid;
  cuenta_transito uuid;
  periodo record;
  fecha date;
  evento_id uuid;
  asiento_id uuid;
  pendiente_id uuid;
  faltan text[] := ARRAY[]::text[];
  descripcion text;
BEGIN
  SELECT * INTO traspaso FROM public.cash_transfers WHERE id = p_transfer_id;
  IF traspaso.id IS NULL THEN RETURN 'MISSING'; END IF;
  SELECT CASE traspaso.transfer_type
           WHEN 'OFFICER_TO_CASHIER' THEN 'OFFICER_CASH_CONTROL'
           WHEN 'OFFICER_TO_VAULT' THEN 'OFFICER_CASH_CONTROL'
           WHEN 'CASHIER_TO_OFFICER' THEN 'CASHIER_CASH_CONTROL'
           ELSE 'VAULT_CASH_CONTROL'
         END,
         CASE traspaso.transfer_type
           WHEN 'OFFICER_TO_CASHIER' THEN 'OFFICER_CASH_OUT'
           WHEN 'OFFICER_TO_VAULT' THEN 'OFFICER_CASH_OUT'
           WHEN 'CASHIER_TO_OFFICER' THEN 'CASHIER_CASH_OUT'
           ELSE 'VAULT_CASH_OUT'
         END
    INTO rol_origen, componente;
  cuenta_origen := accounting_role_account_124(traspaso.tenant_id, traspaso.source_branch_id, rol_origen, traspaso.currency);
  cuenta_transito := accounting_role_account_124(traspaso.tenant_id, traspaso.source_branch_id, 'CASH_IN_TRANSIT_CONTROL', traspaso.currency);
  IF cuenta_origen IS NULL THEN faltan := faltan || rol_origen; END IF;
  IF cuenta_transito IS NULL THEN faltan := faltan || 'CASH_IN_TRANSIT_CONTROL'; END IF;

  fecha := traspaso.operational_date;
  IF EXISTS (
    SELECT 1 FROM public.accounting_periods p
     WHERE p.tenant_id = traspaso.tenant_id AND p.period_start = date_trunc('month', fecha)::date
       AND p.status NOT IN ('OPEN', 'REOPENED')
  ) THEN
    fecha := CURRENT_DATE;
  END IF;

  INSERT INTO public.accounting_events
    (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount,
     description, status, idempotency_key, control_role, created_by)
  VALUES (traspaso.tenant_id, traspaso.source_branch_id, 'CASH_TRANSFER_DISPATCH', 'cash_transfer', traspaso.id,
          fecha, traspaso.currency, traspaso.amount,
          'Despacho de la transferencia ' || traspaso.transfer_code || ' al tránsito (128).',
          'PENDING', 'CASH_TRANSFER_DISPATCH:cash_transfer:' || traspaso.id::text, NULL, p_actor_id)
  RETURNING id INTO evento_id;
  INSERT INTO public.accounting_event_components (tenant_id, event_id, component, amount, branch_id)
  VALUES (traspaso.tenant_id, evento_id, 'TRANSIT_CASH_IN', traspaso.amount, traspaso.source_branch_id),
         (traspaso.tenant_id, evento_id, componente, traspaso.amount, traspaso.source_branch_id);

  IF array_length(faltan, 1) > 0 THEN
    descripcion := left('Despacho de la transferencia ' || traspaso.transfer_code
                        || ' al tránsito. Sin cuenta para: ' || array_to_string(faltan, ', ') || '.', 500);
    INSERT INTO public.accounting_unmapped_operations
      (tenant_id, branch_id, operation_type, source_type, source_id, currency, amount, operational_date, description, event_id)
    VALUES (traspaso.tenant_id, traspaso.source_branch_id, 'CASH_TRANSFER_DISPATCH', 'cash_transfer', traspaso.id,
            traspaso.currency, traspaso.amount, fecha, descripcion, evento_id)
    ON CONFLICT (tenant_id, source_type, source_id, operation_type)
      DO UPDATE SET event_id = coalesce(public.accounting_unmapped_operations.event_id, EXCLUDED.event_id)
    RETURNING id INTO pendiente_id;
    UPDATE public.accounting_events
       SET status = 'UNMAPPED', unmapped_operation_id = coalesce(pendiente_id, unmapped_operation_id)
     WHERE id = evento_id;
    RETURN 'UNMAPPED';
  END IF;

  SELECT * INTO periodo FROM accounting_period_for_date_124(traspaso.tenant_id, fecha);
  INSERT INTO public.accounting_journal_entries
    (tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date,
     period_id, amount, description, idempotency_key, created_by, event_id)
  VALUES (traspaso.tenant_id, traspaso.source_branch_id, 'POSTING', 'CASH_TRANSFER_DISPATCH', 'cash_transfer',
          traspaso.id, traspaso.currency, fecha, periodo.period_id, traspaso.amount,
          'Despacho de la transferencia ' || traspaso.transfer_code || ' al tránsito (128).',
          'CASH_TRANSFER_DISPATCH:cash_transfer:' || traspaso.id::text, p_actor_id, evento_id)
  RETURNING id INTO asiento_id;
  INSERT INTO public.accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
  VALUES (traspaso.tenant_id, asiento_id, cuenta_transito, 'DEBIT', traspaso.amount, traspaso.source_branch_id),
         (traspaso.tenant_id, asiento_id, cuenta_origen, 'CREDIT', traspaso.amount, traspaso.source_branch_id);
  UPDATE public.accounting_events
     SET status = 'POSTED', journal_entry_id = asiento_id, posted_at = CURRENT_TIMESTAMP
   WHERE id = evento_id;
  RETURN 'POSTED';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DO $$
DECLARE
  empresa record;
  traspaso record;
  actor uuid;
  despachados integer := 0;
BEGIN
  FOR empresa IN SELECT id FROM public.organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    SELECT coalesce(
      (SELECT user_id FROM public.memberships WHERE tenant_id = empresa.id AND role = 'OWNER' ORDER BY created_at LIMIT 1),
      (SELECT user_id FROM public.memberships WHERE tenant_id = empresa.id ORDER BY created_at LIMIT 1),
      (SELECT created_by FROM public.accounting_chart_of_accounts WHERE tenant_id = empresa.id ORDER BY created_at LIMIT 1)
    ) INTO actor;
    IF actor IS NULL THEN CONTINUE; END IF;
    FOR traspaso IN
      SELECT t.id FROM public.cash_transfers t
       WHERE t.tenant_id = empresa.id
         AND t.dispatched_at IS NOT NULL AND t.received_at IS NULL AND t.reversed_at IS NULL
         AND t.status IN ('DISPATCHED', 'REJECTED')
         AND NOT EXISTS (
           SELECT 1 FROM public.accounting_events e
            WHERE e.tenant_id = t.tenant_id
              AND e.idempotency_key = 'CASH_TRANSFER_DISPATCH:cash_transfer:' || t.id::text)
       ORDER BY t.dispatched_at
    LOOP
      PERFORM accounting_post_transit_128(traspaso.id, actor);
      despachados := despachados + 1;
    END LOOP;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);
  RAISE NOTICE 'Migración 128: % traspaso(s) en camino con su tramo de despacho.', despachados;
END $$;
DROP FUNCTION accounting_post_transit_128(uuid, uuid);

INSERT INTO schema_migrations(version, name)
VALUES (128, 'cash_transit_and_legacy')
ON CONFLICT (version) DO NOTHING;

COMMIT;
