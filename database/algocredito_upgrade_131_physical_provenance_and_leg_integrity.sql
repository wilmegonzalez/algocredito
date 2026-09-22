-- AlgoCrédito 131: el hecho físico no cambia de dueño, cada tramo responde por
-- sí mismo y un asiento y su hecho contable son la misma cosa.
--
-- Las auditorías de las últimas tres migraciones encontraron siempre la misma
-- forma de defecto: una invariante escrita sobre un dato que el propio runtime
-- podía mover después, o comprobada sobre un agregado donde dos errores se
-- tapan. Esta migración no corrige los dos últimos exploits: cierra las clases.
--
--   1. PROCEDENCIA. `cash_vault_movements` dejaba cambiar `source_type` y
--      `source_id` después del INSERT. Una salida de efectivo ya registrada
--      —la de un faltante— podía ser adoptada por un traspaso inventado y
--      servirle de evidencia. Aquí la procedencia de un movimiento físico es
--      tan inmutable como su importe, y un movimiento de traspaso nace atado a
--      su traspaso o no nace.
--
--   2. CICLO DE VIDA DE LA EVIDENCIA. La evidencia se comprobaba al contabilizar
--      y nunca más. Aquí no puede invalidarse mientras su tramo siga vivo, y si
--      alguna quedara inconsistente de antes, el período no cierra.
--
--   3. COBERTURA POR TRAMO. `MISSING_ACCOUNTING_EVENTS` daba por cubierto un
--      traspaso con encontrarle cualquier hecho contable aceptable. Aquí los
--      tramos obligatorios se derivan del estado real del traspaso y se exigen
--      uno a uno.
--
--   4. TRÁNSITO POR TRASPASO. El descuadre se medía por moneda, así que el
--      exceso de un traspaso tapaba el defecto de otro. Aquí se mide traspaso
--      por traspaso y después se agrega para informar.
--
--   5. HECHO ↔ ASIENTO. Los dos lados del vínculo se escribían por separado y
--      nadie comprobaba que coincidieran, así que un asiento vivo podía colgar
--      de un hecho anulado. Aquí la base lo comprueba al COMMIT.
--
--   6. ESTADOS IMPOSIBLES. Combinaciones que el producto nunca escribe pero la
--      base admitía, y funciones del dominio de traspasos sin `search_path`
--      fijo.
--
-- No cambia reglas de negocio ni contabilidad fuera de esas invariantes. No
-- toca cobros, traspasos, movimientos ni asientos históricos: si alguno los
-- violara, la migración aborta con diagnóstico y no repara nada.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 0. Nada se impone sobre datos que ya la violen.
--
--    Empresa por empresa, porque la RLS forzada esconde las filas al migrador.
--    Cada comprobación cuenta y guarda muestra; al final, si hay algo, aborta.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  empresa record;
  n integer;
  hallazgos text[] := ARRAY[]::text[];
  total integer := 0;
BEGIN
  FOR empresa IN SELECT id FROM public.organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);

    -- Procedencia incompleta.
    SELECT count(*) INTO n FROM public.cash_vault_movements
     WHERE tenant_id = empresa.id AND source_type = 'CASH_TRANSFER' AND source_id IS NULL;
    IF n > 0 THEN total := total + n;
      hallazgos := hallazgos || (n::text || ' movimiento(s) de bóveda de traspaso sin traspaso (empresa ' || empresa.id::text || ')');
    END IF;

    -- Evidencia anulada bajo un tramo todavía vivo.
    SELECT count(*) INTO n
      FROM public.accounting_events evento
      JOIN public.cash_vault_movements movimiento
        ON movimiento.tenant_id = evento.tenant_id AND movimiento.source_type = 'CASH_TRANSFER'
       AND movimiento.source_id = evento.source_id AND movimiento.direction = 'OUTFLOW'
     WHERE evento.tenant_id = empresa.id AND evento.source_type = 'cash_transfer'
       AND evento.operation_type = 'CASH_TRANSFER_DISPATCH' AND evento.reversal_of_event_id IS NULL
       AND evento.status = 'POSTED' AND movimiento.status <> 'POSTED';
    IF n > 0 THEN total := total + n;
      hallazgos := hallazgos || (n::text || ' despacho(s) contabilizados cuya salida física fue anulada (empresa ' || empresa.id::text || ')');
    END IF;

    -- Vínculo hecho ↔ asiento roto en cualquiera de los dos sentidos.
    SELECT count(*) INTO n FROM public.accounting_journal_entries asiento
     WHERE asiento.tenant_id = empresa.id AND asiento.event_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.accounting_events evento
          WHERE evento.tenant_id = asiento.tenant_id AND evento.id = asiento.event_id
            AND evento.journal_entry_id = asiento.id);
    IF n > 0 THEN total := total + n;
      hallazgos := hallazgos || (n::text || ' asiento(s) sin su hecho contable apuntando de vuelta (empresa ' || empresa.id::text || ')');
    END IF;
    SELECT count(*) INTO n FROM public.accounting_events evento
     WHERE evento.tenant_id = empresa.id AND evento.journal_entry_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.accounting_journal_entries asiento
          WHERE asiento.tenant_id = evento.tenant_id AND asiento.id = evento.journal_entry_id
            AND asiento.event_id = evento.id);
    IF n > 0 THEN total := total + n;
      hallazgos := hallazgos || (n::text || ' hecho(s) contables sin su asiento apuntando de vuelta (empresa ' || empresa.id::text || ')');
    END IF;
    SELECT count(*) INTO n FROM public.accounting_events evento
     WHERE evento.tenant_id = empresa.id AND evento.status = 'POSTED' AND evento.journal_entry_id IS NULL;
    IF n > 0 THEN total := total + n;
      hallazgos := hallazgos || (n::text || ' hecho(s) asentados sin asiento (empresa ' || empresa.id::text || ')');
    END IF;
    SELECT count(*) INTO n FROM public.accounting_events evento
     WHERE evento.tenant_id = empresa.id AND evento.status = 'CANCELED'
       AND EXISTS (SELECT 1 FROM public.accounting_journal_entries asiento
                    WHERE asiento.tenant_id = evento.tenant_id AND asiento.event_id = evento.id
                      AND asiento.status <> 'REVERSED');
    IF n > 0 THEN total := total + n;
      hallazgos := hallazgos || (n::text || ' hecho(s) anulados con asiento vivo (empresa ' || empresa.id::text || ')');
    END IF;

    -- Cobros con jornada declarada y sin jornada.
    SELECT count(*) INTO n FROM public.payments
     WHERE tenant_id = empresa.id AND cash_link_status IN ('SESSION_LINKED', 'LATE_ADJUSTMENT')
       AND cash_session_id IS NULL;
    IF n > 0 THEN total := total + n;
      hallazgos := hallazgos || (n::text || ' cobro(s) enlazados a una jornada que no existe (empresa ' || empresa.id::text || ')');
    END IF;
    SELECT count(*) INTO n FROM public.payments
     WHERE tenant_id = empresa.id AND cash_link_status IN ('DIRECT_OWNER', 'DIRECT_BYPASS', 'LEGACY_UNLINKED')
       AND cash_session_id IS NOT NULL;
    IF n > 0 THEN total := total + n;
      hallazgos := hallazgos || (n::text || ' cobro(s) sin jornada que apuntan a una (empresa ' || empresa.id::text || ')');
    END IF;

    -- Un asiento no puede pertenecer a dos hechos contables.
    SELECT count(*) INTO n FROM (
      SELECT 1 FROM public.accounting_journal_entries
       WHERE tenant_id = empresa.id AND event_id IS NOT NULL
       GROUP BY tenant_id, event_id HAVING count(*) > 1) repetidos;
    IF n > 0 THEN total := total + n;
      hallazgos := hallazgos || (n::text || ' hecho(s) contables con más de un asiento (empresa ' || empresa.id::text || ')');
    END IF;
  END LOOP;

  IF total > 0 THEN
    RAISE EXCEPTION 'MIGRATION_131_PRECONDITIONS_NOT_MET'
      USING ERRCODE = 'P0001',
            DETAIL = array_to_string(hallazgos[1:10], ' | '),
            HINT = 'Corrige estos casos por el trámite de negocio que corresponda y vuelve a aplicar la 131. La migración no repara datos.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. La procedencia de un movimiento físico es parte de su identidad.
--
--    El producto siempre escribe `source_type`/`source_id` en el INSERT: el
--    despacho de un traspaso crea su retiro ya atado al traspaso. Nada los
--    asigna después, así que fijarlos no cambia ningún flujo; lo que impide es
--    que una salida ya registrada cambie de dueño.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_vault_movement_guard_113() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_VAULT_MOVEMENT_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.vault_id <> OLD.vault_id
     OR NEW.currency <> OLD.currency
     OR NEW.movement_type <> OLD.movement_type
     OR NEW.direction <> OLD.direction
     OR NEW.amount <> OLD.amount
     OR NEW.operational_date <> OLD.operational_date
     OR NEW.created_by <> OLD.created_by
     OR NEW.created_at <> OLD.created_at
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.related_custody_id IS DISTINCT FROM OLD.related_custody_id
     OR NEW.original_movement_id IS DISTINCT FROM OLD.original_movement_id
     -- 131: de qué hecho de negocio salió este movimiento no se reescribe.
     OR NEW.source_type IS DISTINCT FROM OLD.source_type
     OR NEW.source_id IS DISTINCT FROM OLD.source_id THEN
    RAISE EXCEPTION 'CASH_VAULT_MOVEMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status <> NEW.status THEN
    IF OLD.status <> 'POSTED' OR NEW.status <> 'REVERSED' THEN
      RAISE EXCEPTION 'CASH_VAULT_MOVEMENT_INVALID_TRANSITION'
        USING ERRCODE = 'P0001';
    END IF;
    -- 131 (clase 2): una salida que sostiene un tramo de despacho vivo no se
    -- anula por su cuenta. Deshacer el traspaso es el trámite formal, que
    -- reversa el hecho contable y devuelve el efectivo con su propio
    -- movimiento de entrada.
    IF OLD.source_type = 'CASH_TRANSFER' AND OLD.source_id IS NOT NULL AND OLD.direction = 'OUTFLOW'
       AND EXISTS (
         SELECT 1 FROM public.accounting_events evento
          WHERE evento.tenant_id = OLD.tenant_id AND evento.source_type = 'cash_transfer'
            AND evento.source_id = OLD.source_id AND evento.reversal_of_event_id IS NULL
            AND evento.operation_type = 'CASH_TRANSFER_DISPATCH' AND evento.status = 'POSTED') THEN
      RAISE EXCEPTION 'CASH_VAULT_MOVEMENT_BACKS_POSTED_DISPATCH'
        USING ERRCODE = 'P0001',
              DETAIL = 'Esta salida respalda un despacho ya contabilizado: deshazlo por el trámite del traspaso.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- Un movimiento de traspaso nace atado a su traspaso, o no nace.
ALTER TABLE cash_vault_movements DROP CONSTRAINT IF EXISTS cash_vault_movement_transfer_source_131;
ALTER TABLE cash_vault_movements ADD CONSTRAINT cash_vault_movement_transfer_source_131
  CHECK (source_type IS DISTINCT FROM 'CASH_TRANSFER' OR source_id IS NOT NULL);

-- Y ese traspaso tiene que ser suyo: misma empresa, misma sucursal, misma
-- bóveda de ese extremo y misma moneda. Se comprueba al escribirlo, que es
-- cuando el dato todavía puede corregirse.
CREATE OR REPLACE FUNCTION cash_vault_movement_transfer_link_131() RETURNS trigger AS $$
DECLARE
  traspaso public.cash_transfers%ROWTYPE;
BEGIN
  IF NEW.source_type IS DISTINCT FROM 'CASH_TRANSFER' OR NEW.source_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO traspaso FROM public.cash_transfers
   WHERE tenant_id = NEW.tenant_id AND id = NEW.source_id;
  IF traspaso.id IS NULL THEN
    RAISE EXCEPTION 'CASH_VAULT_MOVEMENT_TRANSFER_NOT_FOUND'
      USING ERRCODE = 'P0001',
            DETAIL = 'El movimiento dice venir de un traspaso que no existe en esta empresa.';
  END IF;
  IF NEW.currency <> traspaso.currency THEN
    RAISE EXCEPTION 'CASH_VAULT_MOVEMENT_TRANSFER_MISMATCH'
      USING ERRCODE = 'P0001', DETAIL = 'La moneda del movimiento no es la del traspaso.';
  END IF;
  -- La salida pertenece al extremo que despacha; la entrada, al que recibe o al
  -- que lo recupera si se devuelve.
  IF NEW.direction = 'OUTFLOW' THEN
    IF traspaso.source_vault_id IS DISTINCT FROM NEW.vault_id
       OR traspaso.source_branch_id <> NEW.branch_id THEN
      RAISE EXCEPTION 'CASH_VAULT_MOVEMENT_TRANSFER_MISMATCH'
        USING ERRCODE = 'P0001',
              DETAIL = 'La salida no sale de la bóveda de origen de ese traspaso.';
    END IF;
  ELSE
    IF NOT (
      (traspaso.destination_vault_id IS NOT DISTINCT FROM NEW.vault_id AND traspaso.destination_branch_id = NEW.branch_id)
      OR (traspaso.source_vault_id IS NOT DISTINCT FROM NEW.vault_id AND traspaso.source_branch_id = NEW.branch_id)
    ) THEN
      RAISE EXCEPTION 'CASH_VAULT_MOVEMENT_TRANSFER_MISMATCH'
        USING ERRCODE = 'P0001',
              DETAIL = 'La entrada no entra en la bóveda de destino ni vuelve a la de origen de ese traspaso.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
DROP TRIGGER IF EXISTS cash_vault_movement_transfer_link_131 ON cash_vault_movements;
CREATE TRIGGER cash_vault_movement_transfer_link_131
BEFORE INSERT ON cash_vault_movements
FOR EACH ROW EXECUTE FUNCTION cash_vault_movement_transfer_link_131();

-- El libro de caja del cajero tiene exactamente la misma forma de defecto: su
-- guarda enumera la identidad económica del movimiento pero no de qué hecho de
-- negocio salió. Aquí se cierra igual, para no dejar el mismo agujero en el
-- libro de al lado.
CREATE OR REPLACE FUNCTION cash_movement_guard_113() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_MOVEMENT_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id
     OR NEW.branch_id <> OLD.branch_id
     OR NEW.cash_session_id <> OLD.cash_session_id
     OR NEW.movement_type <> OLD.movement_type
     OR NEW.direction <> OLD.direction
     OR NEW.amount <> OLD.amount
     OR NEW.currency <> OLD.currency
     OR NEW.operational_date <> OLD.operational_date
     OR NEW.created_by <> OLD.created_by
     OR NEW.created_at <> OLD.created_at
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.original_movement_id IS DISTINCT FROM OLD.original_movement_id
     -- 131: de qué hecho de negocio salió este movimiento no se reescribe.
     OR NEW.source_type IS DISTINCT FROM OLD.source_type
     OR NEW.source_id IS DISTINCT FROM OLD.source_id THEN
    RAISE EXCEPTION 'CASH_MOVEMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status <> NEW.status THEN
    IF OLD.status <> 'POSTED' OR NEW.status <> 'REVERSED' THEN
      RAISE EXCEPTION 'CASH_MOVEMENT_INVALID_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- Los otros dos libros que sirven de evidencia —los billetes del oficial y los
-- del cajero— ya tienen la garantía equivalente: procedencia obligatoria por
-- NOT NULL y una guarda que rechaza cualquier UPDATE o DELETE. Aquí solo se
-- comprueba que siga siendo así, para que un cambio futuro no abra por ahí la
-- puerta que esta migración cierra en la bóveda.
DO $$
DECLARE
  faltan text[] := ARRAY[]::text[];
  tabla text;
BEGIN
  FOREACH tabla IN ARRAY ARRAY['cash_officer_denomination_movements', 'cash_denomination_movements'] LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = tabla
         AND column_name IN ('source_type', 'source_id') AND is_nullable = 'YES'
    ) THEN
      faltan := faltan || (tabla || ': procedencia opcional');
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger disparador
       JOIN pg_class relacion ON relacion.oid = disparador.tgrelid
       WHERE relacion.relname = tabla AND NOT disparador.tgisinternal
         AND disparador.tgtype & 28 <> 0
    ) THEN
      faltan := faltan || (tabla || ': sin guarda de escritura');
    END IF;
  END LOOP;
  IF array_length(faltan, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'MIGRATION_131_EVIDENCE_BOOK_UNPROTECTED'
      USING ERRCODE = 'P0001', DETAIL = array_to_string(faltan, ' | ');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Un hecho contable y su asiento son la misma cosa, vistos desde los dos
--    lados.
--
--    El motor escribe primero el asiento y después marca el hecho como
--    asentado, las dos cosas dentro de la misma transacción. Por eso la
--    comprobación es diferida: no impone un orden, exige que al COMMIT los dos
--    lados digan lo mismo. Sin esto, un asiento con líneas vivas podía quedar
--    colgado de un hecho anulado y la cobertura leerlo como «sin efecto».
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_event_entry_pairing_131() RETURNS trigger AS $$
DECLARE
  evento public.accounting_events%ROWTYPE;
  asiento public.accounting_journal_entries%ROWTYPE;
  id_evento uuid;
BEGIN
  -- La fila que disparó la comprobación puede ser un hecho o un asiento.
  IF TG_TABLE_NAME = 'accounting_events' THEN
    id_evento := NEW.id;
    SELECT * INTO evento FROM public.accounting_events
     WHERE tenant_id = NEW.tenant_id AND id = id_evento;
    IF evento.id IS NULL THEN RETURN NULL; END IF;
  ELSE
    IF NEW.event_id IS NULL THEN RETURN NULL; END IF;
    id_evento := NEW.event_id;
    SELECT * INTO evento FROM public.accounting_events
     WHERE tenant_id = NEW.tenant_id AND id = id_evento;
    IF evento.id IS NULL THEN
      RAISE EXCEPTION 'ACCOUNTING_ENTRY_EVENT_NOT_FOUND'
        USING ERRCODE = 'P0001',
              DETAIL = 'El asiento dice pertenecer a un hecho contable que no existe.';
    END IF;
  END IF;

  -- Hacia adelante: si el hecho dice tener asiento, ese asiento tiene que
  -- existir y reconocerlo.
  IF evento.journal_entry_id IS NOT NULL THEN
    SELECT * INTO asiento FROM public.accounting_journal_entries
     WHERE tenant_id = evento.tenant_id AND id = evento.journal_entry_id;
    IF asiento.id IS NULL OR asiento.event_id IS DISTINCT FROM evento.id THEN
      RAISE EXCEPTION 'ACCOUNTING_EVENT_ENTRY_MISMATCH'
        USING ERRCODE = 'P0001',
              DETAIL = 'El hecho contable y su asiento no se reconocen mutuamente.';
    END IF;
  END IF;

  -- Hacia atrás: ningún asiento puede colgar de un hecho que no lo reconozca.
  IF EXISTS (
    SELECT 1 FROM public.accounting_journal_entries otro
     WHERE otro.tenant_id = evento.tenant_id AND otro.event_id = evento.id
       AND evento.journal_entry_id IS DISTINCT FROM otro.id
  ) THEN
    RAISE EXCEPTION 'ACCOUNTING_EVENT_ENTRY_MISMATCH'
      USING ERRCODE = 'P0001',
            DETAIL = 'Hay un asiento que dice pertenecer a este hecho contable y el hecho no lo reconoce.';
  END IF;

  -- Un hecho asentado tiene su asiento; uno anulado no conserva ninguno vivo.
  IF evento.status = 'POSTED' AND evento.journal_entry_id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_EVENT_POSTED_WITHOUT_ENTRY'
      USING ERRCODE = 'P0001',
            DETAIL = 'Un hecho contable asentado tiene que decir cuál es su asiento.';
  END IF;
  IF evento.status = 'CANCELED' AND EXISTS (
    SELECT 1 FROM public.accounting_journal_entries otro
     WHERE otro.tenant_id = evento.tenant_id AND otro.event_id = evento.id
       AND otro.status <> 'REVERSED'
  ) THEN
    RAISE EXCEPTION 'ACCOUNTING_EVENT_CANCELED_WITH_ENTRY'
      USING ERRCODE = 'P0001',
            DETAIL = 'Un hecho anulado no conserva un asiento vivo: anular es antes de asentar, deshacer es reversar.';
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- Los disparadores diferidos se ejecutan en orden de nombre, y este tiene que
-- ser el último: si el asiento además está descuadrado, sin líneas o con una
-- cuenta que no corresponde, el error que ve quien escribe debe seguir siendo
-- ese, no el del emparejamiento. De ahí el prefijo.
DROP TRIGGER IF EXISTS accounting_event_entry_pairing_131 ON accounting_events;
DROP TRIGGER IF EXISTS zz_accounting_event_entry_pairing_131 ON accounting_events;
CREATE CONSTRAINT TRIGGER zz_accounting_event_entry_pairing_131
AFTER INSERT OR UPDATE ON accounting_events
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION accounting_event_entry_pairing_131();

DROP TRIGGER IF EXISTS accounting_entry_event_pairing_131 ON accounting_journal_entries;
DROP TRIGGER IF EXISTS zz_accounting_entry_event_pairing_131 ON accounting_journal_entries;
CREATE CONSTRAINT TRIGGER zz_accounting_entry_event_pairing_131
AFTER INSERT OR UPDATE ON accounting_journal_entries
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION accounting_event_entry_pairing_131();

-- Que un asiento no cambie de hecho contable, y que un hecho no cambie de
-- asiento, ya lo imponen `accounting_entry_update_guard_124` y
-- `accounting_event_guard_121` desde sus propias migraciones. Aquí solo se
-- comprueba que sigan haciéndolo, para no duplicar la regla ni cambiar el error
-- que el producto ya conoce.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'accounting_entry_update_guard_124'
      AND prosrc LIKE '%NEW.event_id IS DISTINCT FROM OLD.event_id%')
  OR NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'accounting_event_guard_121'
      AND prosrc LIKE '%NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id%') THEN
    RAISE EXCEPTION 'MIGRATION_131_LINK_GUARD_MISSING'
      USING ERRCODE = 'P0001',
            DETAIL = 'El vínculo entre hecho contable y asiento dejó de ser inmutable en una migración anterior.';
  END IF;
END $$;

-- Un asiento pertenece a un solo hecho contable.
CREATE UNIQUE INDEX IF NOT EXISTS accounting_entry_one_event_131
  ON public.accounting_journal_entries (tenant_id, event_id)
  WHERE event_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Estados que el producto nunca escribe y la base admitía.
-- ---------------------------------------------------------------------------
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_cash_link_session_131;
ALTER TABLE payments ADD CONSTRAINT payments_cash_link_session_131
  CHECK (cash_link_status NOT IN ('SESSION_LINKED', 'LATE_ADJUSTMENT') OR cash_session_id IS NOT NULL);
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_cash_link_direct_131;
ALTER TABLE payments ADD CONSTRAINT payments_cash_link_direct_131
  CHECK (cash_link_status NOT IN ('DIRECT_OWNER', 'DIRECT_BYPASS', 'LEGACY_UNLINKED') OR cash_session_id IS NULL);

-- ---------------------------------------------------------------------------
-- 4. Los tramos que un traspaso debe tener, derivados de su estado real.
--
--    No se inventan estados: se leen las marcas que escribe el workflow.
--    `dispatched_at` dice que el efectivo salió; `received_at`, que entró;
--    `reversed_at`, que el traspaso se deshizo —devuelto a su origen tras un
--    rechazo, o revertido entero después de recibido—.
--
--    El tramo se identifica por `accounting_event_leg_128`, no por el tipo de
--    operación, para que los traspasos anteriores a la 128 —que solo tienen su
--    tramo principal, con el tipo de su época— se sigan leyendo bien.
--
--    Devuelve una fila por tramo obligatorio, con lo que ese tramo tiene que
--    aportar al tránsito: el despacho lo sube, la recepción lo baja, y un
--    traspaso deshecho no deja nada.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_transfer_required_legs_131(p_tenant_id uuid, p_transfer_id uuid)
RETURNS TABLE (leg text, transit_sign integer, must_be_reversed boolean) AS $$
DECLARE
  traspaso public.cash_transfers%ROWTYPE;
  hubo_despacho boolean;
BEGIN
  SELECT * INTO traspaso FROM public.cash_transfers
   WHERE tenant_id = p_tenant_id AND id = p_transfer_id;
  IF traspaso.id IS NULL THEN RETURN; END IF;

  -- Un traspaso anterior a la 128 no tuvo tramo de despacho: su efectivo entró
  -- al mayor de una vez, al recibirse, y la 128 no reescribió su historia. Se
  -- reconoce por su forma, sin depender de fechas: ya está recibido, tiene su
  -- tramo principal y nunca existió un hecho de despacho para él. Cualquier
  -- otro traspaso que haya salido debe su despacho.
  hubo_despacho := traspaso.dispatched_at IS NOT NULL AND NOT (
    traspaso.received_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.accounting_events evento
                 WHERE evento.tenant_id = p_tenant_id AND evento.source_type = 'cash_transfer'
                   AND evento.source_id = p_transfer_id
                   AND accounting_event_leg_128(evento.operation_type) = 'MAIN')
    AND NOT EXISTS (SELECT 1 FROM public.accounting_events evento
                     WHERE evento.tenant_id = p_tenant_id AND evento.source_type = 'cash_transfer'
                       AND evento.source_id = p_transfer_id
                       AND accounting_event_leg_128(evento.operation_type) = 'DISPATCH'));

  IF hubo_despacho THEN
    leg := 'DISPATCH';
    transit_sign := 1;
    must_be_reversed := traspaso.reversed_at IS NOT NULL;
    RETURN NEXT;
  END IF;

  IF traspaso.received_at IS NOT NULL THEN
    leg := 'MAIN';
    transit_sign := CASE WHEN hubo_despacho THEN -1 ELSE 0 END;
    must_be_reversed := traspaso.reversed_at IS NOT NULL;
    RETURN NEXT;
  END IF;
  RETURN;
END;
$$ LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp;

-- El estado contable real de un tramo: su hecho vivo, si lo hay, y si ese
-- hecho quedó formalmente reversado.
CREATE OR REPLACE FUNCTION cash_transfer_leg_state_131(p_tenant_id uuid, p_transfer_id uuid, p_leg text)
RETURNS TABLE (event_id uuid, event_status text, reversed boolean) AS $$
  SELECT evento.id, evento.status::text,
         EXISTS (SELECT 1 FROM public.accounting_events reverso
                  WHERE reverso.tenant_id = evento.tenant_id
                    AND reverso.reversal_of_event_id = evento.id)
    FROM public.accounting_events evento
   WHERE evento.tenant_id = p_tenant_id AND evento.source_type = 'cash_transfer'
     AND evento.source_id = p_transfer_id AND evento.reversal_of_event_id IS NULL
     AND evento.status <> 'CANCELED'
     AND accounting_event_leg_128(evento.operation_type) = p_leg
   LIMIT 1;
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

-- El tránsito que un traspaso concreto dejó en el mayor, por sus propios
-- asientos: los de sus tramos y los de sus reversos.
CREATE OR REPLACE FUNCTION cash_transfer_transit_balance_131(p_tenant_id uuid, p_transfer_id uuid)
RETURNS numeric AS $$
  SELECT coalesce(sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END), 0)::numeric(18,2)
    FROM public.accounting_journal_lines linea
    JOIN public.accounting_journal_entries asiento
      ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
   WHERE linea.tenant_id = p_tenant_id AND asiento.entry_kind = 'POSTING'
     AND asiento.source_type = 'cash_transfer' AND asiento.source_id = p_transfer_id
     AND linea.account_id IN (
       SELECT rol.account_id FROM public.accounting_account_roles rol
        WHERE rol.tenant_id = p_tenant_id AND rol.role_code = 'CASH_IN_TRANSIT_CONTROL'
          AND rol.status = 'ACTIVE');
$$ LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp;

-- Lo que ese tránsito debería valer según los tramos que el traspaso exige y
-- el estado en que están.
CREATE OR REPLACE FUNCTION cash_transfer_expected_transit_131(p_tenant_id uuid, p_transfer_id uuid)
RETURNS numeric AS $$
DECLARE
  traspaso public.cash_transfers%ROWTYPE;
  tramo record;
  esperado numeric(18,2) := 0;
BEGIN
  SELECT * INTO traspaso FROM public.cash_transfers
   WHERE tenant_id = p_tenant_id AND id = p_transfer_id;
  IF traspaso.id IS NULL THEN RETURN 0; END IF;
  -- Deshecho por completo: el tránsito de ese traspaso vuelve a cero.
  IF traspaso.reversed_at IS NOT NULL THEN RETURN 0; END IF;
  FOR tramo IN SELECT * FROM cash_transfer_required_legs_131(p_tenant_id, p_transfer_id) LOOP
    esperado := esperado + (tramo.transit_sign * traspaso.amount);
  END LOOP;
  RETURN esperado;
END;
$$ LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 5. El preflight del cierre, con las invariantes nuevas.
--
--    Se conservan todos los bloqueadores anteriores y se añaden los que faltan:
--    tramos obligatorios por traspaso, tramos sobrantes, evidencia física que
--    dejó de sostener su despacho, vínculo hecho ↔ asiento roto y tránsito
--    medido traspaso por traspaso antes de agregarse por moneda.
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
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 6. `search_path` seguro en todo el dominio de traspasos.
--
--    La 127 fijó `pg_temp` al final en las funciones de contabilidad, pero las
--    guardas de traspaso son anteriores y quedaron fuera: una de ellas lee
--    `memberships` sin calificar, así que una tabla temporal podía suplantarla.
--    Se barre el dominio entero, no solo las dos conocidas.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_transfer_no_cashier_to_cashier_060() RETURNS trigger AS $$
DECLARE
  sender_type varchar(20);
  receiver_type varchar(20);
BEGIN
  IF NEW.sender_user_id IS NULL OR NEW.receiver_user_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.is_extraordinary THEN
    RETURN NEW;
  END IF;

  SELECT operational_type INTO sender_type FROM public.memberships
  WHERE tenant_id = NEW.tenant_id AND user_id = NEW.sender_user_id;
  SELECT operational_type INTO receiver_type FROM public.memberships
  WHERE tenant_id = NEW.tenant_id AND user_id = NEW.receiver_user_id;

  IF sender_type = 'CASHIER' AND receiver_type = 'CASHIER' THEN
    RAISE EXCEPTION 'CASH_TRANSFER_CASHIER_TO_CASHIER_DENIED'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DO $$
DECLARE
  funcion record;
  arregladas integer := 0;
BEGIN
  FOR funcion IN
    SELECT p.oid::regprocedure AS firma
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_language l ON l.oid = p.prolang
     WHERE n.nspname = 'public' AND l.lanname IN ('plpgsql', 'sql')
       AND (p.proname LIKE 'cash\_transfer%' OR p.proname LIKE 'cash\_vault\_movement%'
            OR p.proname LIKE 'cash\_denomination%' OR p.proname LIKE 'cash\_officer\_denomination%')
       AND NOT EXISTS (
         SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS ajuste
          WHERE ajuste ~ '^search_path=' AND ajuste ~ 'pg_temp\s*$')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, public, pg_temp', funcion.firma);
    arregladas := arregladas + 1;
  END LOOP;
  RAISE NOTICE '131: % función(es) del dominio de traspasos con search_path fijado.', arregladas;
END $$;

INSERT INTO schema_migrations(version, name)
VALUES (131, 'physical_provenance_and_leg_integrity')
ON CONFLICT (version) DO NOTHING;

COMMIT;
