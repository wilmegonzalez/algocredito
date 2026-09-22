-- AlgoCrédito 127: la integridad del origen de un hecho contable no depende
-- del `search_path` de quien escribe, y un hecho de negocio tiene un solo
-- hecho contable vivo.
--
-- Dos defectos de la auditoría adversarial posterior a la 124:
--
--   H5-A  `accounting_source_exists_124` y las guardas de inserción leían las
--         tablas de negocio sin calificar y sin `search_path` propio. En
--         PostgreSQL, `pg_temp` se recorre ANTES que el resto cuando no
--         aparece en el `search_path`, así que el rol de la aplicación podía
--         crear `pg_temp.payments` con una fila inventada y hacer que la
--         guarda diera por bueno un origen inexistente. Aquí cada función
--         contable fija `search_path = pg_catalog, public, pg_temp` —con
--         `pg_temp` en último lugar— y las guardas nombran cada tabla de
--         negocio como `public.<tabla>`. Ninguna pasa a SECURITY DEFINER: el
--         rol de la aplicación ya lee esas tablas bajo su propia RLS, y la
--         comprobación tiene que seguir viendo solo su empresa.
--
--   H5-B  Nada impedía un segundo hecho contable sobre un hecho de negocio ya
--         contabilizado: bastaba otra `idempotency_key`. El índice de la
--         idempotencia solo cubría (tipo de operación, origen), así que un
--         segundo hecho con otro tipo de operación entraba, se asentaba y
--         ningún bloqueador lo veía. La regla real del modelo, leída de los
--         datos y del flujo, es: por cada hecho de negocio hay como mucho un
--         hecho contable vivo, más —solo para los cobros anteriores a la
--         120— su reclasificación formal de la 124. El reverso no cuenta:
--         lleva `reversal_of_event_id` y comparte origen con su original.
--
-- La migración ABORTA si ya existen duplicados: no los corrige ni los
-- esconde. Resolverlos es una decisión contable (revertir o cancelar el
-- hecho sobrante), no algo que un relleno pueda decidir.
--
-- No toca datos, ni asientos, ni saldos.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. H5-B: ¿hay ya más de un hecho contable vivo por hecho de negocio?
--    La RLS forzada esconde las filas al migrador, así que se recorre empresa
--    por empresa con `app.tenant_id`, sin alcance de sucursal.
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
      SELECT 1
        FROM public.accounting_events
       WHERE tenant_id = empresa.id
         AND reversal_of_event_id IS NULL
       GROUP BY source_type, source_id,
                (operation_type = 'LOAN_PAYMENT_RECLASSIFICATION')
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
    RAISE EXCEPTION 'MIGRACION 127 ABORTADA: % hecho(s) de negocio con más de un hecho contable vivo (empresas %). Revierte o cancela el hecho contable sobrante y vuelve a aplicar la migración; esta migración no corrige datos.',
      total, array_to_string(muestra, ', ');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. H5-B: un hecho contable vivo por hecho de negocio.
--
--    Índice uno: el hecho contable del propio hecho de negocio (cobro,
--    desembolso, traslado, movimiento de caja, nómina…).
--    Índice dos: la reclasificación histórica de la 124, que convive con el
--    hecho del cobro pero tampoco se repite (y que desde aquí ya no puede
--    volver a nacer: la guarda de inserción la rechaza).
--    Los reversos quedan fuera de ambos: `accounting_event_one_reversal_120`
--    ya garantiza uno por hecho revertido.
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS accounting_event_one_live_per_source_127;
CREATE UNIQUE INDEX accounting_event_one_live_per_source_127
  ON public.accounting_events (tenant_id, source_type, source_id)
  WHERE reversal_of_event_id IS NULL
    AND operation_type <> 'LOAN_PAYMENT_RECLASSIFICATION';

DROP INDEX IF EXISTS accounting_event_one_reclassification_per_source_127;
CREATE UNIQUE INDEX accounting_event_one_reclassification_per_source_127
  ON public.accounting_events (tenant_id, source_type, source_id)
  WHERE reversal_of_event_id IS NULL
    AND operation_type = 'LOAN_PAYMENT_RECLASSIFICATION';

-- ---------------------------------------------------------------------------
-- 3. H5-A: el origen real de un hecho contable, sin `pg_temp` de por medio.
--    Misma firma, mismo resultado y mismo alcance (SECURITY INVOKER: la
--    comprobación ve lo que ve la empresa que escribe, bajo su RLS).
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
    ELSE false
  END;
END;
$$ LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 4. H5-A: las guardas del camino de escritura nombran sus tablas.
--    Mismo comportamiento que la 124; cambia solo de dónde leen.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_event_insert_guard_124() RETURNS trigger AS $$
DECLARE
  periodo record;
BEGIN
  -- La reclasificación de los cobros anteriores a la 120 es un hecho
  -- histórico: lo escribió el relleno de la 124 y nada la vuelve a crear. Sin
  -- esto quedaba libre un hueco por cobro para inventar un hecho contable de
  -- más sobre un cobro ya contabilizado.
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
  SELECT * INTO periodo FROM accounting_period_for_date_124(NEW.tenant_id, NEW.business_date);
  IF periodo.period_status IS NULL OR periodo.period_status NOT IN ('OPEN', 'REOPENED') THEN
    RAISE EXCEPTION 'ACCOUNTING_PERIOD_CLOSED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El período contable de la fecha del hecho está ' || coalesce(periodo.period_status, 'ausente') || '.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

CREATE OR REPLACE FUNCTION accounting_component_insert_guard_124() RETURNS trigger AS $$
DECLARE
  estado varchar(20);
BEGIN
  SELECT status INTO estado FROM public.accounting_events WHERE tenant_id = NEW.tenant_id AND id = NEW.event_id;
  IF estado IS NULL OR estado NOT IN ('PENDING', 'UNMAPPED', 'READY') THEN
    RAISE EXCEPTION 'ACCOUNTING_COMPONENT_IMMUTABLE'
      USING ERRCODE = 'P0001', DETAIL = 'El reparto de un hecho asentado o terminal no cambia.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

CREATE OR REPLACE FUNCTION accounting_entry_insert_guard_124() RETURNS trigger AS $$
DECLARE
  periodo public.accounting_periods%ROWTYPE;
  original record;
  evento record;
BEGIN
  SELECT * INTO periodo FROM public.accounting_periods WHERE tenant_id = NEW.tenant_id AND id = NEW.period_id;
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
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 5. H5-A: ninguna función contable hereda el `search_path` de quien la
--    llama. Las de la 124 que ya lo fijaban lo hacían sin nombrar `pg_temp`,
--    que por eso se seguía recorriendo primero; aquí queda en último lugar en
--    todas, incluidas las SECURITY DEFINER del flujo de períodos.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  funcion record;
BEGIN
  FOR funcion IN
    SELECT p.oid::regprocedure AS firma
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname LIKE 'accounting\_%'
     ORDER BY 1
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, public, pg_temp', funcion.firma);
  END LOOP;
END $$;

INSERT INTO schema_migrations(version, name)
VALUES (127, 'accounting_source_integrity')
ON CONFLICT (version) DO NOTHING;

COMMIT;
