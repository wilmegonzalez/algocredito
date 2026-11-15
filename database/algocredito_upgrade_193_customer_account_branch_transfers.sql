-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
-- 193: transferencias entre cuentas de distintas sucursales de la misma empresa (autorización expresa del propietario).
-- Sin cuentas puente (ACC-INV-023): Dr pasivo de depósitos de la sucursal de origen / Cr pasivo de la sucursal de destino.
-- Solo se reemplazan dos guardas de 169, conservando el resto de sus reglas; 169 y los datos existentes no cambian.
-- Los triggers existentes siguen ligados a estas funciones; no hay columnas ni tablas nuevas.
CREATE OR REPLACE FUNCTION customer_account_transfer_guard_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  o record; d record; po record; pd record; h record; today date; used numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE'; END IF;
  SELECT (CURRENT_TIMESTAMP AT TIME ZONE g.timezone)::date INTO today FROM public.organizations g WHERE g.id = NEW.tenant_id;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.tenant_id, NEW.origin_account_id, NEW.destination_account_id, NEW.origin_client_id,
        NEW.destination_client_id, NEW.branch_id, NEW.currency, NEW.amount, NEW.concept, NEW.requires_approval,
        NEW.approval_threshold, NEW.hold_id, NEW.expires_at, NEW.requested_by, NEW.requested_at,
        NEW.idempotency_key, NEW.request_fingerprint)
       IS DISTINCT FROM
       (OLD.id, OLD.tenant_id, OLD.origin_account_id, OLD.destination_account_id, OLD.origin_client_id,
        OLD.destination_client_id, OLD.branch_id, OLD.currency, OLD.amount, OLD.concept, OLD.requires_approval,
        OLD.approval_threshold, OLD.hold_id, OLD.expires_at, OLD.requested_by, OLD.requested_at,
        OLD.idempotency_key, OLD.request_fingerprint) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE';
    END IF;
    IF NEW.version <> OLD.version + 1 OR NOT (
         (OLD.status = 'PENDING' AND NEW.status IN ('APPROVED','REJECTED','CANCELLED','EXPIRED'))
      OR (OLD.status = 'APPROVED' AND NEW.status IN ('EXECUTED','CANCELLED','EXPIRED'))
      OR (OLD.status = 'PROCESSING' AND NEW.status = 'EXECUTED')) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_TRANSITION_INVALID';
    END IF;
    IF NEW.status = 'EXPIRED' THEN
      IF OLD.expires_at > CURRENT_TIMESTAMP OR NEW.closed_by IS NOT NULL THEN
        RAISE EXCEPTION 'ACCOUNT_TRANSFER_NOT_EXPIRED';
      END IF;
      NEW.closed_at := CURRENT_TIMESTAMP;
    ELSIF OLD.requires_approval AND OLD.expires_at <= CURRENT_TIMESTAMP THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_EXPIRED';
    END IF;
    IF NEW.status IN ('APPROVED','REJECTED') THEN
      IF NEW.decided_by IS NULL OR NEW.decided_by = NEW.requested_by THEN
        RAISE EXCEPTION 'ACCOUNT_TRANSFER_SELF_APPROVAL';
      END IF;
      NEW.decided_at := CURRENT_TIMESTAMP;
      PERFORM public.customer_account_transfer_actor_check_169(NEW.tenant_id, NEW.origin_account_id,
        NEW.destination_account_id, NEW.decided_by, NEW.status = 'APPROVED');
    ELSIF (NEW.decided_by, NEW.decided_at, NEW.decision_reason) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_reason) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE';
    END IF;
    IF NEW.status = 'CANCELLED' THEN
      NEW.closed_at := CURRENT_TIMESTAMP;
      PERFORM public.customer_account_transfer_actor_check_169(NEW.tenant_id, NEW.origin_account_id,
        NEW.destination_account_id, NEW.closed_by, false);
    ELSIF NEW.status <> 'EXPIRED' AND (NEW.closed_by, NEW.closed_at, NEW.close_reason)
          IS DISTINCT FROM (OLD.closed_by, OLD.closed_at, OLD.close_reason) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_IMMUTABLE';
    END IF;
    IF NEW.status <> 'EXECUTED' THEN RETURN NEW; END IF;
    -- Ejecutar: con aprobación ejecuta quien aprobó (nunca quien solicitó); sin ella, quien la registra.
    IF NEW.executed_by IS DISTINCT FROM (CASE WHEN OLD.requires_approval THEN NEW.decided_by ELSE NEW.requested_by END) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_SELF_APPROVAL';
    END IF;
    IF NEW.operational_date IS DISTINCT FROM today THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_DATE_INVALID'; END IF;
    NEW.executed_at := CURRENT_TIMESTAMP;
    -- Ambas cuentas en orden de UUID: los límites diarios se suman serializados.
    PERFORM 1 FROM public.customer_accounts a WHERE a.tenant_id = NEW.tenant_id
      AND a.id IN (NEW.origin_account_id, NEW.destination_account_id) ORDER BY a.id FOR UPDATE;
  ELSE
    IF NEW.status NOT IN ('PENDING','PROCESSING') OR NEW.version <> 1 OR NEW.decided_by IS NOT NULL
       OR NEW.decided_at IS NOT NULL OR NEW.closed_by IS NOT NULL OR NEW.closed_at IS NOT NULL
       OR NEW.executed_by IS NOT NULL OR NEW.accounting_event_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_TRANSITION_INVALID';
    END IF;
    NEW.requested_at := CURRENT_TIMESTAMP;
    IF NEW.requires_approval AND NEW.expires_at <= NEW.requested_at THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_TRANSITION_INVALID';
    END IF;
  END IF;
  -- Reglas que valen al solicitar y al ejecutar.
  SELECT a.currency, a.branch_id INTO o FROM public.customer_accounts a
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.origin_account_id;
  SELECT a.currency, a.branch_id INTO d FROM public.customer_accounts a
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.destination_account_id;
  IF o.currency IS NULL OR d.currency IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF o.currency <> NEW.currency OR d.currency <> NEW.currency THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_CURRENCY_MISMATCH';
  END IF;
  -- 193: la transferencia es de la sucursal de la cuenta de origen (branch_id); la de destino puede ser otra de la misma empresa.
  -- La sucursal de destino no se guarda aparte: es la de su cuenta, y cada línea del asiento lleva la de su cuenta.
  IF o.branch_id <> NEW.branch_id THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_BRANCH_MISMATCH';
  END IF;
  -- Entre sucursales, inicialmente solo entre cuentas del mismo titular (la misma sucursal conserva las reglas de 169).
  IF o.branch_id IS DISTINCT FROM d.branch_id AND NEW.origin_client_id IS DISTINCT FROM NEW.destination_client_id THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_BRANCH_HOLDER_MISMATCH';
  END IF;
  IF NOT public.customer_account_transfer_holder_169(NEW.tenant_id, NEW.origin_account_id, NEW.origin_client_id)
     OR NOT public.customer_account_transfer_holder_169(NEW.tenant_id, NEW.destination_account_id, NEW.destination_client_id) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_HOLDER_INVALID';
  END IF;
  SELECT * INTO po FROM public.customer_account_transfer_policy_169(NEW.tenant_id, NEW.origin_account_id);
  SELECT * INTO pd FROM public.customer_account_transfer_policy_169(NEW.tenant_id, NEW.destination_account_id);
  IF NOT coalesce(po.enabled, false) OR NOT coalesce(pd.enabled, false) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_NOT_ENABLED';
  END IF;
  IF po.per_operation IS NOT NULL AND NEW.amount > po.per_operation THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_LIMIT_EXCEEDED';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.requires_approval <> (po.threshold IS NOT NULL AND NEW.amount >= po.threshold)
       OR NEW.approval_threshold IS DISTINCT FROM (CASE WHEN NEW.requires_approval THEN po.threshold END) THEN
      RAISE EXCEPTION 'ACCOUNT_TRANSFER_APPROVAL_REQUIRED';
    END IF;
    IF NEW.requires_approval THEN
      SELECT * INTO h FROM public.customer_account_holds WHERE tenant_id = NEW.tenant_id AND id = NEW.hold_id;
      IF h.id IS NULL OR h.kind <> 'OPERATIONAL' OR h.status <> 'ACTIVE' OR h.account_id <> NEW.origin_account_id
         OR h.amount <> NEW.amount OR h.source_type <> 'customer_account_transfer' OR h.source_id IS DISTINCT FROM NEW.id
         OR h.expires_at IS DISTINCT FROM NEW.expires_at THEN
        RAISE EXCEPTION 'ACCOUNT_TRANSFER_RESERVE_REQUIRED';
      END IF;
    END IF;
    PERFORM public.customer_account_transfer_actor_check_169(NEW.tenant_id, NEW.origin_account_id,
      NEW.destination_account_id, NEW.requested_by, true);
  ELSE
    PERFORM public.customer_account_transfer_actor_check_169(NEW.tenant_id, NEW.origin_account_id,
      NEW.destination_account_id, NEW.executed_by, true);
    IF po.per_day IS NOT NULL THEN
      SELECT coalesce(sum(t.amount), 0) INTO used FROM public.customer_account_transfers t
       WHERE t.tenant_id = NEW.tenant_id AND t.origin_account_id = NEW.origin_account_id AND t.status = 'EXECUTED'
         AND t.operational_date = today AND t.id <> NEW.id;
      IF used + NEW.amount > po.per_day THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_DAILY_LIMIT_EXCEEDED'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION customer_account_transfer_complete_169() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE t record; dm record; cm record; ev record; ln record; dest_branch uuid;
BEGIN
  SELECT * INTO t FROM public.customer_account_transfers WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  IF t.status = 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_TRANSFER_INCOMPLETE'; END IF;
  IF t.status IN ('REJECTED','CANCELLED','EXPIRED') AND t.hold_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.customer_account_holds WHERE tenant_id = t.tenant_id AND id = t.hold_id AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_RESERVE_NOT_RELEASED';
  END IF;
  IF t.status <> 'EXECUTED' THEN RETURN NULL; END IF;
  SELECT * INTO dm FROM public.customer_account_movements WHERE tenant_id = t.tenant_id AND id = t.debit_movement_id;
  SELECT * INTO cm FROM public.customer_account_movements WHERE tenant_id = t.tenant_id AND id = t.credit_movement_id;
  SELECT * INTO ev FROM public.accounting_events WHERE tenant_id = t.tenant_id AND id = t.accounting_event_id;
  IF dm.id IS NULL OR dm.account_id <> t.origin_account_id OR dm.movement_type <> 'TRANSFER_OUT' OR dm.direction <> 'DEBIT'
     OR dm.amount <> t.amount OR dm.currency <> t.currency OR dm.accounting_event_id IS DISTINCT FROM t.accounting_event_id
     OR dm.source_type <> 'customer_account_transfer' OR dm.source_id IS DISTINCT FROM t.id OR dm.reversal_of IS NOT NULL
     OR dm.created_by <> t.executed_by OR dm.operational_date <> t.operational_date
     OR dm.consumed_hold_id IS DISTINCT FROM t.hold_id THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_SUBLEDGER_MISMATCH';
  END IF;
  IF cm.id IS NULL OR cm.account_id <> t.destination_account_id OR cm.movement_type <> 'TRANSFER_IN' OR cm.direction <> 'CREDIT'
     OR cm.amount <> t.amount OR cm.currency <> t.currency OR cm.accounting_event_id IS DISTINCT FROM t.accounting_event_id
     OR cm.source_type <> 'customer_account_transfer' OR cm.source_id IS DISTINCT FROM t.id OR cm.reversal_of IS NOT NULL
     OR cm.created_by <> t.executed_by OR cm.operational_date <> t.operational_date OR cm.consumed_hold_id IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_SUBLEDGER_MISMATCH';
  END IF;
  IF ev.id IS NULL OR ev.operation_type <> 'CUSTOMER_ACCOUNT_TRANSFER' OR ev.source_type <> 'customer_account_transfer'
     OR ev.source_id IS DISTINCT FROM t.id OR ev.amount <> t.amount OR ev.currency <> t.currency
     OR ev.business_date <> t.operational_date OR ev.reversal_of_event_id IS NOT NULL
     OR ev.status NOT IN ('POSTED','REVERSED') OR ev.journal_entry_id IS DISTINCT FROM t.journal_entry_id THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_ACCOUNTING_MISMATCH';
  END IF;
  -- Pasivo a pasivo, nada más: dos líneas de cuentas de depósitos de clientes, una a cada lado.
  -- 193: el débito va en la sucursal de la cuenta de origen (la de la transferencia) y el crédito en la de la cuenta de destino.
  SELECT a.branch_id INTO dest_branch FROM public.customer_accounts a
   WHERE a.tenant_id = t.tenant_id AND a.id = t.destination_account_id;
  SELECT count(*) AS lines,
         count(*) FILTER (WHERE NOT public.account_liability_controlled_165(l.tenant_id, l.account_id)) AS foreign_lines,
         coalesce(sum(l.amount) FILTER (WHERE l.direction = 'DEBIT' AND l.branch_id = t.branch_id), 0) AS debits,
         coalesce(sum(l.amount) FILTER (WHERE l.direction = 'CREDIT' AND l.branch_id = dest_branch), 0) AS credits
    INTO ln FROM public.accounting_journal_lines l WHERE l.tenant_id = t.tenant_id AND l.entry_id = t.journal_entry_id;
  IF ln.lines <> 2 OR ln.foreign_lines <> 0 OR ln.debits <> t.amount OR ln.credits <> t.amount THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_ACCOUNTING_MISMATCH';
  END IF;
  IF t.hold_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.customer_account_holds h
       WHERE h.tenant_id = t.tenant_id AND h.id = t.hold_id AND h.status = 'CONSUMED' AND h.consumed_movement_id = dm.id) THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_RESERVE_REQUIRED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_transfer_vouchers v
                  WHERE v.tenant_id = t.tenant_id AND v.transfer_id = t.id AND v.document_type = 'ACCOUNT_TRANSFER') THEN
    RAISE EXCEPTION 'ACCOUNT_TRANSFER_VOUCHER_REQUIRED';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION account_branch_transfers_contract_193() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  PERFORM public.bank_documents_contract_192();
  IF position('o.branch_id <> NEW.branch_id' IN pg_get_functiondef('public.customer_account_transfer_guard_169()'::regprocedure)) = 0
     OR position('d.branch_id <> NEW.branch_id' IN pg_get_functiondef('public.customer_account_transfer_guard_169()'::regprocedure)) > 0
     OR position('ACCOUNT_TRANSFER_BRANCH_HOLDER_MISMATCH' IN pg_get_functiondef('public.customer_account_transfer_guard_169()'::regprocedure)) = 0
     OR position('dest_branch' IN pg_get_functiondef('public.customer_account_transfer_complete_169()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'ACCOUNT_BRANCH_TRANSFER_CONTRACT';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('customer_account_transfer_guard_169','customer_account_transfer_complete_169')
        AND NOT tgisinternal AND tgenabled = 'O') <> 2 THEN
    RAISE EXCEPTION 'ACCOUNT_BRANCH_TRANSFER_CONTRACT';
  END IF;
END $$;

INSERT INTO schema_migrations(version,name) VALUES(193,'Customer account transfers between branches') ON CONFLICT(version) DO NOTHING;
COMMIT;
