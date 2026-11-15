-- migration-window: maintenance
--194: autorización explícita2026-11-14; distintos titulares entre sucursales de la misma institución.
-- Solo se retira la condición de titular único entre sucursales. Motor, importes, límites,
-- reservas, aprobaciones, RLS y contabilización193 no se modifican. Sin tablas/columnas nuevas.
\set ON_ERROR_STOP on
BEGIN;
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
  --194: la misma política entre titulares se aplica dentro y entre sucursales; RLS exige alcance sobre ambas cuentas.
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

CREATE OR REPLACE FUNCTION account_holder_branch_transfers_contract_194() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
 PERFORM public.bank_documents_contract_192();
 IF position('ACCOUNT_TRANSFER_BRANCH_HOLDER_MISMATCH' IN pg_get_functiondef('public.customer_account_transfer_guard_169()'::regprocedure))>0
 OR position('o.branch_id <> NEW.branch_id' IN pg_get_functiondef('public.customer_account_transfer_guard_169()'::regprocedure))=0
 OR position('ACCOUNT_TRANSFER_CURRENCY_MISMATCH' IN pg_get_functiondef('public.customer_account_transfer_guard_169()'::regprocedure))=0
 OR position('ACCOUNT_TRANSFER_HOLDER_INVALID' IN pg_get_functiondef('public.customer_account_transfer_guard_169()'::regprocedure))=0
 OR position('dest_branch' IN pg_get_functiondef('public.customer_account_transfer_complete_169()'::regprocedure))=0 THEN
  RAISE EXCEPTION 'ACCOUNT_HOLDER_BRANCH_TRANSFER_CONTRACT';
 END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('customer_account_transfer_guard_169','customer_account_transfer_complete_169') AND NOT tgisinternal AND tgenabled='O')<>2 THEN
  RAISE EXCEPTION 'ACCOUNT_HOLDER_BRANCH_TRANSFER_CONTRACT';
 END IF;
END $$;
INSERT INTO schema_migrations(version,name) VALUES(194,'Customer account holder transfers between branches') ON CONFLICT(version) DO NOTHING;
COMMIT;
