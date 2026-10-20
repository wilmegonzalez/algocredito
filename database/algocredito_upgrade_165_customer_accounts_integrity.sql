-- migration-window: maintenance
-- Fase2C.1: alcance financiero autorizado por propietario, 2026-10-19.
-- Solo Cuentas, sus movimientos físicos y pasivo. Sin reescritura de historia.
\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE cash_movements DROP CONSTRAINT IF EXISTS cash_movements_type_valid_116;
ALTER TABLE cash_movements ADD CONSTRAINT cash_movements_type_valid_116 CHECK (movement_type IN (
  'ADDITIONAL_FUND', 'WITHDRAWAL', 'AUTHORIZED_EXPENSE', 'DEPOSIT', 'FORMAL_ADJUSTMENT', 'LOAN_DISBURSEMENT', 'OTHER',
  'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_ACCOUNT_WITHDRAWAL', 'ACCOUNT_DEPOSIT_REVERSAL', 'ACCOUNT_WITHDRAWAL_REVERSAL'));
ALTER TABLE cash_movements DROP CONSTRAINT IF EXISTS cash_movements_source_valid_118;
ALTER TABLE cash_movements ADD CONSTRAINT cash_movements_source_valid_118 CHECK (source_type IS NULL OR source_type IN (
  'loan_disbursement', 'loan_disbursement_reversal', 'cash_reconciliation_difference', 'cash_transfer_return',
  'customer_account_deposit', 'customer_account_withdrawal', 'account_cash_reversal'));
ALTER TABLE cash_denomination_movements DROP CONSTRAINT IF EXISTS cash_denomination_movements_source_valid_118;
ALTER TABLE cash_denomination_movements ADD CONSTRAINT cash_denomination_movements_source_valid_118 CHECK (source_type IN (
  'FUND_DELIVERY', 'PAYMENT_RECEIVED', 'PAYMENT_CHANGE', 'PAYMENT_VOID', 'CASH_MOVEMENT', 'CASH_MOVEMENT_REVERSAL',
  'CLOSURE_ADJUSTMENT', 'LOAN_DISBURSEMENT', 'LOAN_DISBURSEMENT_REVERSAL', 'CASH_TRANSFER', 'CASH_TRANSFER_RETURN',
  'DIFFERENCE_COMPENSATION', 'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_DEPOSIT_CHANGE', 'CUSTOMER_ACCOUNT_WITHDRAWAL', 'ACCOUNT_CASH_REVERSAL'));

CREATE TABLE IF NOT EXISTS customer_account_operations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES organizations(id),
 account_id uuid NOT NULL, client_id uuid NOT NULL, kind varchar(30) NOT NULL
 CHECK(kind IN ('DEPOSIT_APPROVAL','DEPOSIT_REVERSAL','WITHDRAWAL_REVERSAL')),
 original_deposit_id uuid, original_withdrawal_id uuid,
 amount numeric(18,2) NOT NULL CHECK(amount>0), currency char(3) NOT NULL,
 status varchar(25) NOT NULL DEFAULT 'PENDING'
 CHECK(status IN ('PENDING','APPROVED','REJECTED','CANCELLED','EXPIRED','EXECUTED','REVIEW_REQUIRED')),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 1000),
 evidence text NOT NULL CHECK(length(btrim(evidence)) BETWEEN 10 AND 2000),
 hold_id uuid, expires_at timestamptz NOT NULL,
 requested_by uuid NOT NULL REFERENCES users(id), requested_at timestamptz NOT NULL DEFAULT now(),
 decided_by uuid REFERENCES users(id), decided_at timestamptz, decision_reason text,
 executed_by uuid REFERENCES users(id), executed_at timestamptz, cash_confirmed boolean NOT NULL DEFAULT false,
 execution_evidence text, execution_key uuid, execution_fingerprint char(64),
 deposit_id uuid, cash_movement_id uuid, accounting_event_id uuid, account_movement_id uuid,
 cash_sequence_code varchar(50), operational_date date,
 closed_by uuid REFERENCES users(id), close_reason text,
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 idempotency_key uuid NOT NULL, request_fingerprint char(64) NOT NULL,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,idempotency_key), UNIQUE(tenant_id,execution_key),
 UNIQUE(tenant_id,cash_movement_id), UNIQUE(tenant_id,accounting_event_id), UNIQUE(tenant_id,account_movement_id),
 FOREIGN KEY(tenant_id,account_id) REFERENCES customer_accounts(tenant_id,id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES clients(tenant_id,id),
 FOREIGN KEY(tenant_id,hold_id) REFERENCES customer_account_holds(tenant_id,id),
 FOREIGN KEY(tenant_id,original_deposit_id) REFERENCES customer_account_deposits(tenant_id,id),
 FOREIGN KEY(tenant_id,original_withdrawal_id) REFERENCES customer_account_withdrawals(tenant_id,id),
 FOREIGN KEY(tenant_id,deposit_id) REFERENCES customer_account_deposits(tenant_id,id),
 FOREIGN KEY(tenant_id,cash_movement_id) REFERENCES cash_movements(tenant_id,id),
 FOREIGN KEY(tenant_id,accounting_event_id) REFERENCES accounting_events(tenant_id,id),
 FOREIGN KEY(tenant_id,account_movement_id) REFERENCES customer_account_movements(tenant_id,id),
 CHECK((kind='DEPOSIT_APPROVAL' AND original_deposit_id IS NULL AND original_withdrawal_id IS NULL)
 OR (kind='DEPOSIT_REVERSAL' AND original_deposit_id IS NOT NULL AND original_withdrawal_id IS NULL)
 OR (kind='WITHDRAWAL_REVERSAL' AND original_withdrawal_id IS NOT NULL AND original_deposit_id IS NULL)),
 CHECK(status NOT IN ('APPROVED','EXECUTED') OR (decided_by IS NOT NULL AND decided_by<>requested_by AND decided_at IS NOT NULL)),
 CHECK(status<>'EXECUTED' OR (executed_by IS NOT NULL AND executed_by<>decided_by AND cash_confirmed
 AND length(btrim(execution_evidence))>=10 AND execution_key IS NOT NULL AND execution_fingerprint IS NOT NULL)),
 CHECK(kind='DEPOSIT_REVERSAL' OR hold_id IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS account_operation_deposit_reversal_live_165 ON customer_account_operations(tenant_id,original_deposit_id)
 WHERE original_deposit_id IS NOT NULL AND status IN ('PENDING','APPROVED','EXECUTED');
CREATE UNIQUE INDEX IF NOT EXISTS account_operation_withdrawal_reversal_live_165 ON customer_account_operations(tenant_id,original_withdrawal_id)
 WHERE original_withdrawal_id IS NOT NULL AND status IN ('PENDING','APPROVED','EXECUTED');
CREATE INDEX IF NOT EXISTS account_operations_expiry_165 ON customer_account_operations(tenant_id,expires_at,id)
 WHERE status IN ('PENDING','APPROVED');
CREATE TABLE IF NOT EXISTS customer_account_operation_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,operation_id uuid NOT NULL,
 previous_status varchar(25),status varchar(25) NOT NULL,actor_id uuid REFERENCES users(id),
 reason text,recorded_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,operation_id) REFERENCES customer_account_operations(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS customer_account_operation_vouchers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,operation_id uuid NOT NULL,
 voucher_number varchar(32) NOT NULL,snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
 snapshot_sha256 char(64) NOT NULL,issued_by uuid NOT NULL REFERENCES users(id),issued_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),UNIQUE(tenant_id,operation_id),UNIQUE(tenant_id,voucher_number),
 FOREIGN KEY(tenant_id,operation_id) REFERENCES customer_account_operations(tenant_id,id)
);

-- A role remains controlled after retirement. No fixed chart account codes.
CREATE OR REPLACE FUNCTION account_liability_controlled_165(p_tenant uuid,p_account uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.accounting_account_roles WHERE tenant_id=p_tenant AND account_id=p_account
 AND role_code='CUSTOMER_DEPOSITS_LIABILITY')
$$;

-- Existing CASH/LOANS/BANK branches preserved verbatim.
CREATE OR REPLACE FUNCTION accounting_line_guard_124() RETURNS trigger AS $$
DECLARE
  cuenta record;
  origen varchar(60);
  operacion varchar(30);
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
  IF public.account_liability_controlled_165(NEW.tenant_id,NEW.account_id) THEN
    SELECT source_type, operation_type INTO origen, operacion FROM public.accounting_journal_entries
      WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id;
    IF origen IS DISTINCT FROM 'cash_movement' OR operacion NOT IN ('CUSTOMER_ACCOUNT_DEPOSIT','CUSTOMER_ACCOUNT_WITHDRAWAL') THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED';
    END IF;
  END IF;
  IF cuenta.controlled_by IS NOT NULL THEN
    SELECT source_type, operation_type INTO origen, operacion
      FROM public.accounting_journal_entries
     WHERE tenant_id = NEW.tenant_id AND id = NEW.entry_id;
    IF (cuenta.controlled_by = 'CASH' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'cash_fund_delivery', 'cash_transfer',
          'cash_reconciliation_difference', 'payment', 'loan_disbursement',
          'cash_legacy_regularization', 'operational_expense_payment', 'accounting_adoption'))
       OR (cuenta.controlled_by = 'LOANS' AND origen NOT IN (
          'payment', 'loan_disbursement', 'loan_workout', 'loan_branch_transfer', 'loan_charge_off', 'accounting_adoption'))
       OR (cuenta.controlled_by = 'BANK' AND origen NOT IN (
          'cash_vault_movement', 'cash_movement', 'payment', 'loan_disbursement',
          'operational_expense', 'operational_expense_payment', 'payroll_payment', 'accounting_adoption')
          AND NOT (origen = 'accounting_manual_entry' AND operacion = 'OPENING_BALANCE')) THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || cuenta.code || ' la administra el subledger '
                       || cuenta.controlled_by || ': solo sus hechos la mueven.';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM accounting_bank_accounts b
             WHERE b.tenant_id=NEW.tenant_id AND b.gl_account_id=NEW.account_id) THEN
    IF origen IS NULL THEN
      SELECT source_type,operation_type INTO origen,operacion FROM accounting_journal_entries
       WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id;
    END IF;
    IF origen NOT IN ('cash_vault_movement','cash_movement','payment','loan_disbursement',
                     'operational_expense','operational_expense_payment','payroll_payment','accounting_adoption')
       AND NOT (origen='accounting_manual_entry' AND operacion='OPENING_BALANCE') THEN
      RAISE EXCEPTION 'ACCOUNTING_BANK_ACCOUNT_CONTROLLED' USING ERRCODE='P0001';
    END IF;
    IF origen='cash_movement' AND EXISTS (
      SELECT 1 FROM cash_movements m JOIN accounting_bank_accounts b
        ON b.tenant_id=m.tenant_id AND b.id=m.bank_account_id
      WHERE m.tenant_id=NEW.tenant_id AND m.id=(SELECT source_id FROM accounting_journal_entries
        WHERE tenant_id=NEW.tenant_id AND id=NEW.entry_id)
        AND b.gl_account_id<>NEW.account_id) THEN
      RAISE EXCEPTION 'ACCOUNTING_BANK_SOURCE_MISMATCH' USING ERRCODE='P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- Deferred provenance: text supplied by an API/SQL caller is not evidence.
CREATE OR REPLACE FUNCTION account_liability_entry_valid_165(p_tenant uuid,p_entry uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.accounting_journal_entries j
 JOIN public.accounting_events e ON e.tenant_id=j.tenant_id AND e.id=j.event_id AND e.journal_entry_id=j.id
 WHERE j.tenant_id=p_tenant AND j.id=p_entry AND j.source_type='cash_movement' AND (
 (e.reversal_of_event_id IS NULL AND (
 EXISTS(SELECT 1 FROM public.customer_account_deposits d JOIN public.customer_account_movements m
   ON m.tenant_id=d.tenant_id AND m.id=d.account_movement_id
   JOIN public.cash_movements c ON c.tenant_id=d.tenant_id AND c.id=d.cash_movement_id
   WHERE d.tenant_id=e.tenant_id AND d.accounting_event_id=e.id AND d.journal_entry_id=j.id
   AND e.source_id=c.id AND e.amount=d.amount AND e.currency=d.currency AND m.accounting_event_id=e.id
   AND m.account_id=d.account_id AND m.amount=d.amount AND c.source_id=d.id AND c.amount=d.amount)
 OR EXISTS(SELECT 1 FROM public.customer_account_withdrawals w JOIN public.customer_account_movements m
   ON m.tenant_id=w.tenant_id AND m.id=w.account_movement_id
   JOIN public.cash_movements c ON c.tenant_id=w.tenant_id AND c.id=w.cash_movement_id
   WHERE w.tenant_id=e.tenant_id AND w.status='EXECUTED' AND w.accounting_event_id=e.id AND w.journal_entry_id=j.id
   AND e.source_id=c.id AND e.amount=w.amount AND e.currency=w.currency AND m.accounting_event_id=e.id
   AND m.account_id=w.account_id AND m.amount=w.amount AND c.source_id=w.id AND c.amount=w.amount)))
 OR (e.reversal_of_event_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.customer_account_operations o
   JOIN public.customer_account_movements m ON m.tenant_id=o.tenant_id AND m.id=o.account_movement_id
   JOIN public.cash_movements c ON c.tenant_id=o.tenant_id AND c.id=o.cash_movement_id
   WHERE o.tenant_id=e.tenant_id AND o.status='EXECUTED' AND o.kind IN ('DEPOSIT_REVERSAL','WITHDRAWAL_REVERSAL')
   AND o.accounting_event_id=e.id AND m.accounting_event_id=e.id AND m.reversal_of IS NOT NULL
   AND c.source_id=o.id AND c.source_type='account_cash_reversal' AND c.amount=o.amount))))
$$;
CREATE OR REPLACE FUNCTION account_liability_line_complete_165() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF public.account_liability_controlled_165(NEW.tenant_id,NEW.account_id)
 AND NOT public.account_liability_entry_valid_165(NEW.tenant_id,NEW.entry_id) THEN
  RAISE EXCEPTION 'ACCOUNT_LIABILITY_SOURCE_INCOMPLETE';
 END IF;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS account_liability_line_complete_165 ON accounting_journal_lines;
CREATE CONSTRAINT TRIGGER account_liability_line_complete_165 AFTER INSERT ON accounting_journal_lines
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION account_liability_line_complete_165();
CREATE OR REPLACE FUNCTION account_liability_role_guard_165() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF NEW.role_code='CUSTOMER_DEPOSITS_LIABILITY' AND EXISTS(SELECT 1 FROM public.accounting_journal_lines l
   WHERE l.tenant_id=NEW.tenant_id AND l.account_id=NEW.account_id
   AND NOT public.account_liability_entry_valid_165(l.tenant_id,l.entry_id)) THEN
  RAISE EXCEPTION 'ACCOUNT_LIABILITY_HISTORY_REQUIRES_REVIEW';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_liability_role_guard_165 ON accounting_account_roles;
CREATE TRIGGER account_liability_role_guard_165 BEFORE INSERT ON accounting_account_roles
 FOR EACH ROW EXECUTE FUNCTION account_liability_role_guard_165();

-- Account checks are repeated by PostgreSQL, with no OWNER exception.
CREATE OR REPLACE FUNCTION account_operation_actor_check_165(p_tenant uuid,p_account uuid,p_client uuid,p_actor uuid,p_debit boolean)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a record;
BEGIN
 SELECT c.*,t.regulatory_class INTO a FROM public.customer_accounts c JOIN public.account_product_types t ON t.code=c.product_type
 WHERE c.tenant_id=p_tenant AND c.id=p_account;
 IF a.id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
 IF a.status<>'ACTIVE' THEN RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE'; END IF;
 IF a.restriction='TOTAL' OR (p_debit AND a.restriction='NO_DEBITS') OR (NOT p_debit AND a.restriction='NO_CREDITS') THEN
 RAISE EXCEPTION 'ACCOUNT_RESTRICTED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.customer_account_parties p JOIN public.clients c ON c.tenant_id=p.tenant_id AND c.id=p.client_id
 WHERE p.tenant_id=p_tenant AND p.account_id=p_account AND p.client_id=p_client AND p.role='PRIMARY_HOLDER'
 AND p.valid_until IS NULL AND c.approval_status='APPROVED' AND NOT c.is_archived AND NOT c.is_anonymized AND c.document_number IS NOT NULL)
 THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_NOT_HOLDER'; END IF;
 IF NOT public.account_class_authorized_161(p_tenant,a.regulatory_class) THEN RAISE EXCEPTION 'ACCOUNT_AUTHORIZATION_REQUIRED'; END IF;
 IF NOT public.user_conflict_declaration_current_161(p_tenant,p_actor) THEN RAISE EXCEPTION 'CONFLICT_DECLARATION_REQUIRED'; END IF;
 IF public.account_actor_conflicted_161(p_tenant,p_account,p_actor) THEN RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST'; END IF;
END $$;

CREATE OR REPLACE FUNCTION account_operation_guard_165() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE original record;actor uuid;h record;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE'; END IF;
 IF TG_OP='INSERT' THEN
   IF NEW.status NOT IN ('PENDING','REVIEW_REQUIRED') OR NEW.decided_by IS NOT NULL OR NEW.executed_by IS NOT NULL
      OR NEW.execution_key IS NOT NULL OR NEW.cash_movement_id IS NOT NULL OR NEW.deposit_id IS NOT NULL
      OR NEW.account_movement_id IS NOT NULL OR NEW.accounting_event_id IS NOT NULL OR NEW.version<>1
      OR NEW.expires_at<=CURRENT_TIMESTAMP THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_TRANSITION_INVALID'; END IF;
   NEW.requested_at:=CURRENT_TIMESTAMP;
   actor:=NEW.requested_by;
 ELSE
   IF (NEW.id,NEW.tenant_id,NEW.account_id,NEW.client_id,NEW.kind,NEW.original_deposit_id,NEW.original_withdrawal_id,
       NEW.amount,NEW.currency,NEW.reason,NEW.evidence,NEW.requested_by,NEW.requested_at,NEW.expires_at,NEW.hold_id,
       NEW.idempotency_key,NEW.request_fingerprint) IS DISTINCT FROM
      (OLD.id,OLD.tenant_id,OLD.account_id,OLD.client_id,OLD.kind,OLD.original_deposit_id,OLD.original_withdrawal_id,
       OLD.amount,OLD.currency,OLD.reason,OLD.evidence,OLD.requested_by,OLD.requested_at,OLD.expires_at,OLD.hold_id,
       OLD.idempotency_key,OLD.request_fingerprint) THEN RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE'; END IF;
   IF NEW.version<>OLD.version+1 OR NOT (
     (OLD.status='PENDING' AND NEW.status IN ('APPROVED','REJECTED','CANCELLED','EXPIRED')) OR
     (OLD.status='APPROVED' AND NEW.status IN ('EXECUTED','CANCELLED','EXPIRED')) OR
     (OLD.status='REVIEW_REQUIRED' AND NEW.status='CANCELLED')) THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_TRANSITION_INVALID'; END IF;
   IF NEW.status='EXPIRED' THEN
    IF NEW.expires_at>CURRENT_TIMESTAMP OR NEW.closed_by IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_NOT_EXPIRED'; END IF;
   ELSIF NEW.expires_at<=CURRENT_TIMESTAMP THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_EXPIRED'; END IF;
   IF NEW.status IN ('APPROVED','REJECTED') THEN
     IF NEW.decided_by IS NULL OR NEW.decided_by=NEW.requested_by OR NEW.decided_at IS NULL THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_SELF_APPROVAL'; END IF;
     actor:=NEW.decided_by;
   ELSIF NEW.status='EXECUTED' THEN
     IF NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.decided_by=NEW.executed_by THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_SELF_APPROVAL'; END IF;
     actor:=NEW.executed_by;
   ELSE
     IF (NEW.decided_by,NEW.decided_at,NEW.decision_reason) IS DISTINCT FROM (OLD.decided_by,OLD.decided_at,OLD.decision_reason)
     THEN RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE'; END IF;
     actor:=NEW.closed_by;
   END IF;
   IF NEW.status<>'EXECUTED' AND (NEW.cash_movement_id IS NOT NULL OR NEW.deposit_id IS NOT NULL OR NEW.account_movement_id IS NOT NULL
     OR NEW.accounting_event_id IS NOT NULL OR NEW.execution_key IS NOT NULL OR NEW.executed_by IS NOT NULL)
   THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_INCOMPLETE'; END IF;
 END IF;
 IF NEW.kind='DEPOSIT_REVERSAL' THEN
   SELECT account_id,client_id,amount,currency INTO original FROM public.customer_account_deposits
    WHERE tenant_id=NEW.tenant_id AND id=NEW.original_deposit_id;
 ELSIF NEW.kind='WITHDRAWAL_REVERSAL' THEN
   SELECT account_id,client_id,amount,currency INTO original FROM public.customer_account_withdrawals
    WHERE tenant_id=NEW.tenant_id AND id=NEW.original_withdrawal_id AND status='EXECUTED';
 END IF;
 IF NEW.kind<>'DEPOSIT_APPROVAL' THEN
 IF (original.account_id IS DISTINCT FROM NEW.account_id OR original.client_id IS DISTINCT FROM NEW.client_id
 OR original.amount IS DISTINCT FROM NEW.amount OR original.currency IS DISTINCT FROM NEW.currency) THEN RAISE EXCEPTION 'ACCOUNT_REVERSAL_ORIGINAL_INVALID'; END IF;
 END IF;
 IF NEW.currency IS DISTINCT FROM (SELECT currency FROM public.customer_accounts WHERE tenant_id=NEW.tenant_id AND id=NEW.account_id)
 THEN RAISE EXCEPTION 'ACCOUNT_MOVEMENT_CURRENCY_MISMATCH'; END IF;
 IF actor IS NOT NULL THEN PERFORM public.account_operation_actor_check_165(NEW.tenant_id,NEW.account_id,NEW.client_id,actor,NEW.kind='DEPOSIT_REVERSAL'); END IF;
 IF NEW.kind='DEPOSIT_REVERSAL' AND NEW.status IN ('PENDING','APPROVED') THEN
   SELECT * INTO h FROM public.customer_account_holds WHERE tenant_id=NEW.tenant_id AND id=NEW.hold_id;
   IF h.id IS NULL OR h.kind<>'OPERATIONAL' OR h.status<>'ACTIVE' OR h.account_id<>NEW.account_id OR h.amount<>NEW.amount
    OR h.source_id<>NEW.id OR h.source_type<>'account_cash_reversal' OR h.expires_at IS DISTINCT FROM NEW.expires_at
   THEN RAISE EXCEPTION 'ACCOUNT_REVERSAL_RESERVE_REQUIRED'; END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_operation_guard_165 ON customer_account_operations;
CREATE TRIGGER account_operation_guard_165 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_operations
 FOR EACH ROW EXECUTE FUNCTION account_operation_guard_165();
CREATE OR REPLACE FUNCTION account_operation_event_165() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 INSERT INTO public.customer_account_operation_events(tenant_id,operation_id,previous_status,status,actor_id,reason)
 VALUES(NEW.tenant_id,NEW.id,CASE WHEN TG_OP='UPDATE' THEN OLD.status ELSE NULL END,NEW.status,
 CASE WHEN NEW.status='EXECUTED' THEN NEW.executed_by WHEN NEW.status IN ('APPROVED','REJECTED') THEN NEW.decided_by
 WHEN TG_OP='INSERT' THEN NEW.requested_by ELSE NEW.closed_by END,coalesce(NEW.close_reason,NEW.decision_reason,NEW.reason));
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS account_operation_event_165 ON customer_account_operations;
CREATE TRIGGER account_operation_event_165 AFTER INSERT OR UPDATE ON customer_account_operations
 FOR EACH ROW EXECUTE FUNCTION account_operation_event_165();

CREATE OR REPLACE FUNCTION account_operation_complete_165() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE o record; original record; am record; ev record; cm record;s record;h record; qty numeric;bad integer;
BEGIN
 IF TG_TABLE_NAME='customer_account_operations' THEN
  SELECT * INTO o FROM public.customer_account_operations WHERE tenant_id=NEW.tenant_id AND id=NEW.id;
 ELSIF TG_TABLE_NAME='cash_movements' THEN
  SELECT * INTO o FROM public.customer_account_operations WHERE tenant_id=NEW.tenant_id AND id=NEW.source_id;
 ELSIF TG_TABLE_NAME='customer_account_movements' THEN
  SELECT * INTO o FROM public.customer_account_operations WHERE tenant_id=NEW.tenant_id AND account_movement_id=NEW.id;
 ELSIF TG_TABLE_NAME='accounting_events' THEN
  SELECT * INTO o FROM public.customer_account_operations WHERE tenant_id=NEW.tenant_id AND accounting_event_id=NEW.id;
 ELSE
  SELECT * INTO o FROM public.customer_account_operations WHERE tenant_id=NEW.tenant_id AND id=NEW.source_id;
 END IF;
 IF o.id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_INCOMPLETE'; END IF;
 IF o.status<>'EXECUTED' THEN
  IF TG_TABLE_NAME IN ('cash_movements','customer_account_movements','accounting_events') THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_INCOMPLETE'; END IF;
  IF o.hold_id IS NOT NULL AND o.status IN ('REJECTED','CANCELLED','EXPIRED') AND EXISTS(
   SELECT 1 FROM public.customer_account_holds WHERE tenant_id=o.tenant_id AND id=o.hold_id AND status NOT IN ('RELEASED','EXPIRED'))
  THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_RESERVE_NOT_RELEASED'; END IF;
  RETURN NULL;
 END IF;
 IF o.kind='DEPOSIT_APPROVAL' THEN
  IF NOT EXISTS(SELECT 1 FROM public.customer_account_deposits d WHERE d.tenant_id=o.tenant_id AND d.id=o.deposit_id
  AND d.account_id=o.account_id AND d.client_id=o.client_id AND d.amount=o.amount AND d.currency=o.currency AND d.created_by=o.executed_by
  AND d.idempotency_key=o.execution_key) THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_INCOMPLETE'; END IF;
  RETURN NULL;
 END IF;
 IF o.kind='DEPOSIT_REVERSAL' THEN
  SELECT d.account_movement_id,d.accounting_event_id,d.cash_session_id,d.cash_movement_id,d.branch_id INTO original
  FROM public.customer_account_deposits d WHERE d.tenant_id=o.tenant_id AND d.id=o.original_deposit_id;
 ELSE
  SELECT w.account_movement_id,w.accounting_event_id,w.cash_session_id,w.cash_movement_id,w.cash_branch_id AS branch_id INTO original
  FROM public.customer_account_withdrawals w WHERE w.tenant_id=o.tenant_id AND w.id=o.original_withdrawal_id AND w.status='EXECUTED';
 END IF;
 SELECT * INTO am FROM public.customer_account_movements WHERE tenant_id=o.tenant_id AND id=o.account_movement_id;
 SELECT * INTO ev FROM public.accounting_events WHERE tenant_id=o.tenant_id AND id=o.accounting_event_id;
 SELECT * INTO cm FROM public.cash_movements WHERE tenant_id=o.tenant_id AND id=o.cash_movement_id;
 IF original.account_movement_id IS NULL OR am.id IS NULL OR ev.id IS NULL OR cm.id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_INCOMPLETE'; END IF;
 IF am.reversal_of IS DISTINCT FROM original.account_movement_id OR am.account_id<>o.account_id OR am.amount<>o.amount
 OR am.currency<>o.currency OR am.accounting_event_id IS DISTINCT FROM ev.id OR am.source_id IS DISTINCT FROM o.id
 OR am.source_type<>'account_cash_reversal' OR am.created_by<>o.executed_by OR am.operational_date<>o.operational_date
 OR am.direction<>(CASE WHEN o.kind='DEPOSIT_REVERSAL' THEN 'DEBIT' ELSE 'CREDIT' END)
 OR am.consumed_hold_id IS DISTINCT FROM o.hold_id THEN RAISE EXCEPTION 'ACCOUNT_REVERSAL_SUBLEDGER_MISMATCH'; END IF;
 IF ev.reversal_of_event_id IS DISTINCT FROM original.accounting_event_id OR ev.status<>'POSTED'
 OR ev.amount<>o.amount OR ev.currency<>o.currency OR ev.business_date<>o.operational_date
 OR NOT EXISTS(SELECT 1 FROM public.accounting_events e WHERE e.tenant_id=o.tenant_id AND e.id=original.accounting_event_id
 AND e.status='REVERSED' AND e.reversed_by_event_id=ev.id)
 THEN RAISE EXCEPTION 'ACCOUNT_REVERSAL_ACCOUNTING_MISMATCH'; END IF;
 IF cm.source_type<>'account_cash_reversal' OR cm.source_id IS DISTINCT FROM o.id OR cm.amount<>o.amount
 OR cm.currency<>o.currency OR cm.sequence_code IS DISTINCT FROM o.cash_sequence_code OR cm.status<>'POSTED'
 OR cm.branch_id<>original.branch_id OR cm.operational_date<>o.operational_date
 OR cm.direction<>(CASE WHEN o.kind='DEPOSIT_REVERSAL' THEN 'OUTFLOW' ELSE 'INFLOW' END)
 OR cm.movement_type<>(CASE WHEN o.kind='DEPOSIT_REVERSAL' THEN 'ACCOUNT_DEPOSIT_REVERSAL' ELSE 'ACCOUNT_WITHDRAWAL_REVERSAL' END)
 THEN RAISE EXCEPTION 'ACCOUNT_REVERSAL_CASH_MISMATCH'; END IF;
 SELECT * INTO s FROM public.cash_sessions WHERE tenant_id=o.tenant_id AND id=cm.cash_session_id;
 IF s.id IS NULL OR s.responsible_user_id<>o.executed_by OR s.currency<>o.currency OR s.branch_id<>cm.branch_id
 OR s.operational_date<>o.operational_date THEN RAISE EXCEPTION 'ACCOUNT_REVERSAL_CASH_MISMATCH'; END IF;
 SELECT coalesce(sum(d.quantity*c.face_value),0),count(*) FILTER(WHERE d.cash_session_id<>cm.cash_session_id OR d.currency<>o.currency
 OR d.direction<>(CASE WHEN o.kind='DEPOSIT_REVERSAL' THEN 'OUT' ELSE 'IN' END)) INTO qty,bad
 FROM public.cash_denomination_movements d JOIN public.currency_denominations c ON c.id=d.denomination_id
 WHERE d.tenant_id=o.tenant_id AND d.source_id=o.id AND d.source_type='ACCOUNT_CASH_REVERSAL';
 IF qty<>o.amount OR bad<>0 THEN RAISE EXCEPTION 'ACCOUNT_REVERSAL_DENOMINATION_MISMATCH'; END IF;
 IF o.hold_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.customer_account_holds WHERE tenant_id=o.tenant_id AND id=o.hold_id
 AND status='CONSUMED' AND consumed_movement_id=am.id) THEN RAISE EXCEPTION 'ACCOUNT_REVERSAL_RESERVE_REQUIRED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.customer_account_operation_vouchers WHERE tenant_id=o.tenant_id AND operation_id=o.id)
 THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_VOUCHER_REQUIRED'; END IF;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS account_operation_complete_165 ON customer_account_operations;
CREATE CONSTRAINT TRIGGER account_operation_complete_165 AFTER INSERT OR UPDATE ON customer_account_operations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION account_operation_complete_165();
DROP TRIGGER IF EXISTS account_reversal_cash_complete_165 ON cash_movements;
CREATE CONSTRAINT TRIGGER account_reversal_cash_complete_165 AFTER INSERT ON cash_movements
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.source_type='account_cash_reversal') EXECUTE FUNCTION account_operation_complete_165();
DROP TRIGGER IF EXISTS account_reversal_movement_complete_165 ON customer_account_movements;
CREATE CONSTRAINT TRIGGER account_reversal_movement_complete_165 AFTER INSERT ON customer_account_movements
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.source_type='account_cash_reversal') EXECUTE FUNCTION account_operation_complete_165();
DROP TRIGGER IF EXISTS account_reversal_event_complete_165 ON accounting_events;
CREATE CONSTRAINT TRIGGER account_reversal_event_complete_165 AFTER INSERT ON accounting_events
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.reversal_of_event_id IS NOT NULL AND NEW.operation_type IN ('CUSTOMER_ACCOUNT_DEPOSIT','CUSTOMER_ACCOUNT_WITHDRAWAL'))
 EXECUTE FUNCTION account_operation_complete_165();
DROP TRIGGER IF EXISTS account_reversal_hold_complete_165 ON customer_account_holds;
CREATE CONSTRAINT TRIGGER account_reversal_hold_complete_165 AFTER INSERT ON customer_account_holds
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.source_type='account_cash_reversal') EXECUTE FUNCTION account_operation_complete_165();

-- Full original movement guard, with a narrow exception for approved deposit
-- compensation consuming its own reserve. All other movement semantics retained.
CREATE OR REPLACE FUNCTION customer_account_movement_guard_162() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account record;
  kind record;
  original record;
  hold record;
  event record;
  ledger numeric;
  held numeric;
  minimum numeric;
BEGIN
  -- Todas las operaciones sobre los fondos de una cuenta se serializan aquí.
  SELECT a.id, a.status, a.restriction, a.currency INTO account
    FROM public.customer_accounts a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id FOR UPDATE;
  IF account.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_FOUND';
  END IF;
  SELECT t.* INTO kind FROM public.account_movement_types t WHERE t.code = NEW.movement_type;
  IF kind.code IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_MOVEMENT_TYPE_NOT_ENABLED';
  END IF;
  -- La fecha operativa nunca es posterior al día local de la empresa.
  IF NEW.operational_date > (SELECT (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date
                               FROM public.organizations o WHERE o.id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'ACCOUNT_MOVEMENT_DATE_INVALID';
  END IF;
  IF NEW.currency <> account.currency THEN
    RAISE EXCEPTION 'ACCOUNT_MOVEMENT_CURRENCY_MISMATCH';
  END IF;
  IF NEW.reversal_of IS NULL THEN
    IF kind.status <> 'ENABLED' THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_TYPE_NOT_ENABLED';
    END IF;
    IF NEW.direction <> kind.direction THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_DIRECTION_INVALID';
    END IF;
    IF account.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE';
    END IF;
    IF (NEW.direction = 'CREDIT' AND account.restriction IN ('NO_CREDITS','TOTAL'))
       OR (NEW.direction = 'DEBIT' AND account.restriction IN ('NO_DEBITS','TOTAL')) THEN
      RAISE EXCEPTION 'ACCOUNT_RESTRICTED';
    END IF;
  ELSE
    -- Compensación: mismo tipo, cuenta, importe y moneda, sentido opuesto;
    -- una sola por movimiento y nunca de otra compensación.
    SELECT m.* INTO original FROM public.customer_account_movements m
     WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.reversal_of;
    IF original.id IS NULL OR original.account_id <> NEW.account_id OR original.movement_type <> NEW.movement_type
       OR original.amount <> NEW.amount OR original.currency <> NEW.currency OR original.reversal_of IS NOT NULL
       OR original.direction = NEW.direction THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_REVERSAL_INVALID';
    END IF;
    IF EXISTS (SELECT 1 FROM public.customer_account_movements m
                WHERE m.tenant_id = NEW.tenant_id AND m.reversal_of = NEW.reversal_of) THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_ALREADY_REVERSED';
    END IF;
    IF account.status NOT IN ('ACTIVE','SUSPENDED') THEN
      RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE';
    END IF;
  END IF;
  -- Ningún movimiento monetario sin su hecho contable en la misma moneda e importe.
  IF kind.requires_accounting_event THEN
    IF NEW.accounting_event_id IS NULL THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_ACCOUNTING_REQUIRED';
    END IF;
  END IF;
  IF NEW.accounting_event_id IS NOT NULL THEN
    SELECT e.currency, e.amount INTO event FROM public.accounting_events e
     WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.accounting_event_id;
    IF event.currency IS DISTINCT FROM NEW.currency OR event.amount IS DISTINCT FROM NEW.amount THEN
      RAISE EXCEPTION 'ACCOUNT_MOVEMENT_ACCOUNTING_MISMATCH';
    END IF;
  END IF;
  IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.created_by) THEN
    RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
  END IF;
  SELECT COALESCE(max(m.sequence), 0) + 1 INTO NEW.sequence FROM public.customer_account_movements m
   WHERE m.tenant_id = NEW.tenant_id AND m.account_id = NEW.account_id;
  NEW.recorded_at := CURRENT_TIMESTAMP;
  IF NEW.direction = 'DEBIT' THEN
    ledger := public.customer_account_ledger_balance_162(NEW.tenant_id, NEW.account_id);
    IF NEW.consumed_hold_id IS NOT NULL THEN
      SELECT h.* INTO hold FROM public.customer_account_holds h
       WHERE h.tenant_id = NEW.tenant_id AND h.id = NEW.consumed_hold_id FOR UPDATE;
      IF hold.id IS NULL OR hold.account_id <> NEW.account_id OR hold.kind <> 'OPERATIONAL' OR hold.status <> 'ACTIVE'
         OR (hold.expires_at IS NOT NULL AND hold.expires_at <= CURRENT_TIMESTAMP) OR hold.amount <> NEW.amount THEN
        RAISE EXCEPTION 'ACCOUNT_HOLD_NOT_CONSUMABLE';
      END IF;
    END IF;
    IF NEW.reversal_of IS NOT NULL AND NEW.source_type <> 'account_cash_reversal' THEN
      -- Una compensación nunca deja el saldo contable negativo (sin sobregiro).
      IF ledger - NEW.amount < 0 THEN
        RAISE EXCEPTION 'ACCOUNT_INSUFFICIENT_FUNDS';
      END IF;
    ELSE
      held := public.customer_account_held_balance_162(NEW.tenant_id, NEW.account_id, NEW.consumed_hold_id);
      minimum := public.customer_account_minimum_balance_162(NEW.tenant_id, NEW.account_id);
      IF ledger - NEW.amount - held - minimum < 0 THEN
        RAISE EXCEPTION 'ACCOUNT_INSUFFICIENT_FUNDS';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DO $$ DECLARE c record;BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='public.customer_account_movements'::regclass AND contype='c'
 AND pg_get_constraintdef(oid) LIKE '%reversal_of IS NULL%consumed_hold_id IS NULL%' LOOP
 EXECUTE format('ALTER TABLE public.customer_account_movements DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE customer_account_movements DROP CONSTRAINT IF EXISTS account_reversal_reserve_link_165;
ALTER TABLE customer_account_movements ADD CONSTRAINT account_reversal_reserve_link_165 CHECK(
 reversal_of IS NULL OR consumed_hold_id IS NULL OR (source_type='account_cash_reversal' AND movement_type='CASH_DEPOSIT' AND direction='DEBIT'));

-- Deposits above the threshold require an independent, current approval.
CREATE OR REPLACE FUNCTION account_deposit_approval_complete_165() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE threshold numeric;BEGIN
 SELECT v.dual_control_threshold INTO threshold FROM public.customer_accounts a JOIN public.account_product_versions v
 ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id WHERE a.tenant_id=NEW.tenant_id AND a.id=NEW.account_id;
 IF threshold IS NOT NULL AND NEW.amount>=threshold AND NOT EXISTS(SELECT 1 FROM public.customer_account_operations o
 WHERE o.tenant_id=NEW.tenant_id AND o.kind='DEPOSIT_APPROVAL' AND o.status='EXECUTED' AND o.deposit_id=NEW.id
 AND o.account_id=NEW.account_id AND o.amount=NEW.amount AND o.currency=NEW.currency AND o.client_id=NEW.client_id
 AND o.executed_by=NEW.created_by AND o.expires_at>CURRENT_TIMESTAMP)
 THEN RAISE EXCEPTION 'ACCOUNT_DEPOSIT_APPROVAL_REQUIRED'; END IF;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS account_deposit_approval_complete_165 ON customer_account_deposits;
CREATE CONSTRAINT TRIGGER account_deposit_approval_complete_165 AFTER INSERT ON customer_account_deposits
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION account_deposit_approval_complete_165();

CREATE OR REPLACE FUNCTION account_operation_voucher_guard_165() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text||':'||NEW.voucher_number,165));
 IF EXISTS(SELECT 1 FROM public.customer_account_vouchers WHERE tenant_id=NEW.tenant_id AND voucher_number=NEW.voucher_number)
 OR EXISTS(SELECT 1 FROM public.customer_account_withdrawal_vouchers WHERE tenant_id=NEW.tenant_id AND voucher_number=NEW.voucher_number)
 OR EXISTS(SELECT 1 FROM public.customer_account_operation_vouchers WHERE tenant_id=NEW.tenant_id AND voucher_number=NEW.voucher_number)
 THEN RAISE EXCEPTION 'ACCOUNT_VOUCHER_DUPLICATE'; END IF;
 NEW.snapshot_sha256:=encode(public.digest(NEW.snapshot::text,'sha256'),'hex');
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_operation_voucher_guard_165 ON customer_account_operation_vouchers;
CREATE TRIGGER account_operation_voucher_guard_165 BEFORE INSERT ON customer_account_operation_vouchers
 FOR EACH ROW EXECUTE FUNCTION account_operation_voucher_guard_165();
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['customer_account_operations','customer_account_operation_events','customer_account_operation_vouchers'] LOOP
 EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I',t);
 EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING(tenant_id=(SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK(tenant_id=(SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))',t);
 EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I',t||'_no_truncate_165',t);
 EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.customer_account_deposit_immutable_163()',t||'_no_truncate_165',t);
 IF t<>'customer_account_operations' THEN
 EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I',t||'_immutable_165',t);
 EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.customer_account_deposit_immutable_163()',t||'_immutable_165',t);
 END IF;
 END LOOP;
END $$;

-- The API and the scheduled worker share this bounded, request-first lock order.
CREATE OR REPLACE FUNCTION account_operations_expire_165(p_tenant uuid,p_limit integer DEFAULT 100) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r record;n integer:=0;BEGIN
 FOR r IN SELECT id,account_id,hold_id FROM public.customer_account_withdrawals WHERE tenant_id=p_tenant
 AND status IN ('PENDING_APPROVAL','APPROVED') AND expires_at<=CURRENT_TIMESTAMP ORDER BY expires_at,id
 LIMIT least(greatest(p_limit,1),500) FOR UPDATE SKIP LOCKED LOOP
  PERFORM 1 FROM public.customer_accounts WHERE tenant_id=p_tenant AND id=r.account_id FOR UPDATE;
  UPDATE public.customer_account_holds SET status='EXPIRED',version=version+1 WHERE tenant_id=p_tenant AND id=r.hold_id AND status='ACTIVE';
  UPDATE public.customer_account_withdrawals SET status='EXPIRED',version=version+1 WHERE tenant_id=p_tenant AND id=r.id;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,entity_type,entity_id,metadata)
  VALUES(p_tenant,NULL,'ACCOUNT_WITHDRAWAL_EXPIRED','customer-account',r.account_id,jsonb_build_object('withdrawalId',r.id,'worker','account-operations'));
  n:=n+1;
 END LOOP;
 FOR r IN SELECT id,account_id,hold_id FROM public.customer_account_operations WHERE tenant_id=p_tenant
 AND status IN ('PENDING','APPROVED') AND expires_at<=CURRENT_TIMESTAMP ORDER BY expires_at,id
 LIMIT least(greatest(p_limit,1),500) FOR UPDATE SKIP LOCKED LOOP
  PERFORM 1 FROM public.customer_accounts WHERE tenant_id=p_tenant AND id=r.account_id FOR UPDATE;
  UPDATE public.customer_account_holds SET status='EXPIRED',version=version+1 WHERE tenant_id=p_tenant AND id=r.hold_id AND status='ACTIVE';
  UPDATE public.customer_account_operations SET status='EXPIRED',version=version+1 WHERE tenant_id=p_tenant AND id=r.id;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,entity_type,entity_id,metadata)
  VALUES(p_tenant,NULL,'ACCOUNT_OPERATION_EXPIRED','customer-account',r.account_id,jsonb_build_object('operationId',r.id,'worker','account-operations'));
  n:=n+1;
 END LOOP;
 RETURN n;
END $$;
CREATE OR REPLACE FUNCTION customer_account_withdrawals_expire_164(p_tenant uuid) RETURNS integer
LANGUAGE sql SET search_path=pg_catalog,public,pg_temp AS $$ SELECT public.account_operations_expire_165(p_tenant,100) $$;

INSERT INTO schema_migrations(version,name) VALUES(165,'customer_accounts_integrity') ON CONFLICT(version) DO NOTHING;
COMMIT;
