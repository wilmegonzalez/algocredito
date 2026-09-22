-- AlgoCrédito 129: el reconocimiento de saldo histórico y los tramos de un
-- traspaso los demuestra la base, no quien escribe.
--
-- La auditoría adversarial del schema 128 dejó dos bloqueadores. Los dos se
-- alcanzan con SQL directo del rol de la aplicación, y los dos tenían su
-- invariante solo en el servicio.
--
--   C1  `cash_legacy_regularizations` admitía un INSERT sin que nadie
--       comprobara que existiera saldo histórico elegible en esa empresa,
--       sucursal, moneda y custodia. Con una fila inventada y su asiento
--       `Dr efectivo histórico / Cr control de la custodia` se podía tapar un
--       faltante físico real: la conciliación volvía a cuadrar y ningún
--       bloqueador lo veía, porque `PENDING_LEGACY_CASH` partía del histórico
--       y comparaba contra lo reconocido —una regularización sin histórico no
--       tenía fila desde la que aparecer—.
--
--   H1  Un hecho contable insertado a mano ocupaba el cupo de un tramo de un
--       traspaso (`MAIN`, `DISPATCH`) y el índice de unicidad impedía después
--       crear el legítimo. Cancelarlo no liberaba el cupo, porque el índice no
--       miraba el estado: el traspaso se quedaba sin poder recibirse nunca.
--
-- No cambia reglas de negocio ni contabilidad fuera de esas dos invariantes.
-- No toca cobros, asientos ni datos históricos.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. C1: el saldo histórico elegible lo calcula la base.
--
--    Mismo predicado que usa el producto: cobros en efectivo sin jornada, en
--    los estados de enlace que la 128 reconoce como históricos, y solo lo que
--    esos cobros dejaron en la cuenta de control de la custodia indicada. De
--    ahí se resta lo ya reconocido. Sin pendiente no hay regularización, y el
--    importe no lo decide quien escribe: tiene que ser exactamente el
--    pendiente.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_legacy_pending_129(
  p_tenant_id uuid, p_branch_id uuid, p_currency text, p_custody text
) RETURNS numeric AS $$
DECLARE
  rol text;
  historico numeric(18,2);
  reconocido numeric(18,2);
BEGIN
  rol := CASE p_custody
           WHEN 'VAULT' THEN 'VAULT_CASH_CONTROL'
           WHEN 'CASHIER' THEN 'CASHIER_CASH_CONTROL'
           WHEN 'OFFICER' THEN 'OFFICER_CASH_CONTROL'
         END;
  IF rol IS NULL THEN RETURN 0; END IF;
  SELECT coalesce(sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END), 0)
    INTO historico
    FROM public.accounting_journal_lines linea
    JOIN public.accounting_journal_entries asiento
      ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
    JOIN public.payments pago ON pago.tenant_id = asiento.tenant_id AND pago.id = asiento.source_id
   WHERE linea.tenant_id = p_tenant_id AND linea.branch_id = p_branch_id
     AND asiento.currency = p_currency AND asiento.entry_kind = 'POSTING'
     AND asiento.source_type = 'payment' AND pago.method = 'CASH'
     AND pago.cash_session_id IS NULL
     AND pago.cash_link_status IN ('LEGACY_UNLINKED', 'DIRECT_OWNER', 'DIRECT_BYPASS')
     AND linea.account_id IN (
       SELECT rolcuenta.account_id FROM public.accounting_account_roles rolcuenta
        WHERE rolcuenta.tenant_id = p_tenant_id AND rolcuenta.role_code = rol AND rolcuenta.status = 'ACTIVE'
     );
  SELECT coalesce(sum(amount), 0) INTO reconocido
    FROM public.cash_legacy_regularizations
   WHERE tenant_id = p_tenant_id AND branch_id = p_branch_id
     AND currency = p_currency AND custody = p_custody AND status = 'POSTED';
  RETURN historico - reconocido;
END;
$$ LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp;

CREATE OR REPLACE FUNCTION cash_legacy_regularization_insert_guard_129() RETURNS trigger AS $$
DECLARE
  pendiente numeric(18,2);
BEGIN
  -- Dos intentos a la vez sobre el mismo alcance se ponen en fila: el segundo
  -- recalcula con el primero ya escrito y se encuentra sin pendiente.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(NEW.tenant_id::text || ':' || NEW.branch_id::text || ':'
                     || NEW.currency || ':' || NEW.custody, 129)
  );
  pendiente := cash_legacy_pending_129(NEW.tenant_id, NEW.branch_id, NEW.currency, NEW.custody);
  IF pendiente = 0 THEN
    RAISE EXCEPTION 'CASH_LEGACY_NOTHING_TO_REGULARIZE'
      USING ERRCODE = 'P0001',
            DETAIL = 'Esta sucursal, moneda y custodia no tienen efectivo de cobros sin jornada pendiente de reconocer.';
  END IF;
  IF pendiente < 0 THEN
    RAISE EXCEPTION 'CASH_LEGACY_OVER_REGULARIZED'
      USING ERRCODE = 'P0001',
            DETAIL = 'Ya se reconoció más de lo que los cobros históricos explican.';
  END IF;
  IF NEW.amount <> pendiente THEN
    RAISE EXCEPTION 'CASH_LEGACY_AMOUNT_MISMATCH'
      USING ERRCODE = 'P0001',
            DETAIL = 'El importe no es el efectivo histórico pendiente de reconocer: ' || pendiente::text || '.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS cash_legacy_regularization_insert_guard_129 ON cash_legacy_regularizations;
CREATE TRIGGER cash_legacy_regularization_insert_guard_129
BEFORE INSERT ON cash_legacy_regularizations
FOR EACH ROW EXECUTE FUNCTION cash_legacy_regularization_insert_guard_129();

-- ---------------------------------------------------------------------------
-- 2. H1: los tramos de un traspaso siguen su propio hecho de negocio.
--
--    Sobre un `cash_transfer` solo nacen los dos tramos económicos reales, en
--    su orden y una sola vez: el despacho cuando el traspaso ya salió, y la
--    recepción cuando ya entró y su despacho existe. Ningún otro tipo de
--    operación puede reservar un cupo. Los reversos formales conservan el tipo
--    del hecho que revierten y quedan fuera de la regla: los reconoce su
--    `reversal_of_event_id`, y el resto de guardas ya comprueba su enlace.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_event_insert_guard_124() RETURNS trigger AS $$
DECLARE
  periodo record;
  traspaso public.cash_transfers%ROWTYPE;
BEGIN
  -- La reclasificación de los cobros anteriores a la 120 es un hecho
  -- histórico: lo escribió el relleno de la 124 y nada la vuelve a crear.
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

  -- 129 (H1): los tramos de un traspaso, contra el estado real del traspaso.
  IF NEW.source_type = 'cash_transfer' AND NEW.reversal_of_event_id IS NULL THEN
    SELECT * INTO traspaso FROM public.cash_transfers
     WHERE tenant_id = NEW.tenant_id AND id = NEW.source_id;
    IF NEW.operation_type NOT IN ('CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT') THEN
      RAISE EXCEPTION 'ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED'
        USING ERRCODE = 'P0001',
              DETAIL = 'Un traspaso solo produce su despacho y su recepción; ' || NEW.operation_type || ' no es un tramo suyo.';
    END IF;
    IF NEW.operation_type = 'CASH_TRANSFER_DISPATCH' AND traspaso.dispatched_at IS NULL THEN
      RAISE EXCEPTION 'ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED'
        USING ERRCODE = 'P0001',
              DETAIL = 'El despacho no se contabiliza antes de despacharse el traspaso.';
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
  IF periodo.period_status IS NULL OR periodo.period_status NOT IN ('OPEN', 'REOPENED') THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_CLOSED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El período contable de la fecha del hecho está ' || coalesce(periodo.period_status, 'ausente') || '.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 3. H1: un hecho cancelado deja libre su cupo.
--
--    La unicidad por tramo de la 128 no miraba el estado, así que un hecho
--    terminal que nunca movió una cuenta se quedaba con el cupo para siempre.
--    Un hecho CANCELED no tuvo efecto económico —la máquina de estados no le
--    permite asiento— y por eso sale del índice; el resto (PENDING, UNMAPPED,
--    READY, POSTED, REVERSED, NO_GL_EFFECT) lo conserva, que es lo que impide
--    dos efectos para el mismo tramo.
-- ---------------------------------------------------------------------------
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
      SELECT 1 FROM public.accounting_events
       WHERE tenant_id = empresa.id AND reversal_of_event_id IS NULL AND status <> 'CANCELED'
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
    RAISE EXCEPTION 'MIGRACION 129 ABORTADA: % tramo(s) con más de un hecho contable vivo (empresas %). Revierte o cancela el sobrante y vuelve a aplicar la migración; esta migración no corrige datos.',
      total, array_to_string(muestra, ', ');
  END IF;
END $$;

DROP INDEX IF EXISTS accounting_event_one_live_per_source_129;
CREATE UNIQUE INDEX accounting_event_one_live_per_source_129
  ON public.accounting_events (tenant_id, source_type, source_id, accounting_event_leg_128(operation_type))
  WHERE reversal_of_event_id IS NULL AND status <> 'CANCELED';
DROP INDEX IF EXISTS accounting_event_one_live_per_source_128;

-- ---------------------------------------------------------------------------
-- 4. C1: el bloqueador mira las dos direcciones.
--    Histórico sin reconocer y reconocido sin histórico (o de más) impiden
--    cerrar por igual: una regularización sobrante ya no puede desaparecer de
--    la cuenta por no existir una fila histórica desde la que unirla.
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

INSERT INTO schema_migrations(version, name)
VALUES (129, 'legacy_and_leg_guards')
ON CONFLICT (version) DO NOTHING;

COMMIT;
