-- migration-window: maintenance
-- Authorized follow-up to 158: seal the ORIGINAL operation identifiers.
-- Metadata only: no historical UPDATE/backfill, amounts or state rules change.
-- Existing NULL provenance means historical, not permission to renumber.
\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE commercial_numbering_issues ADD COLUMN IF NOT EXISTS issued_xid_159 xid8;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS cash_identifier_created_xid_159 xid8;
ALTER TABLE cash_movements ADD COLUMN IF NOT EXISTS cash_identifier_created_xid_159 xid8;
ALTER TABLE cash_fund_deliveries ADD COLUMN IF NOT EXISTS cash_identifier_confirmation_xid_159 xid8;
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS cash_identifier_pending_159 boolean;

-- Full transaction IDs survive savepoints and cannot be supplied by a caller.
-- Old reservations remain NULL and cannot authorize a new assignment.
CREATE OR REPLACE FUNCTION stamp_numbering_issue_159()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public AS $$ BEGIN
 NEW.issued_xid_159 := pg_current_xact_id();
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS numbering_issue_stamp_159 ON commercial_numbering_issues;
CREATE TRIGGER numbering_issue_stamp_159 BEFORE INSERT ON commercial_numbering_issues
 FOR EACH ROW EXECUTE FUNCTION stamp_numbering_issue_159();

CREATE OR REPLACE FUNCTION cash_operation_identifier_guard_159()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public AS $$
DECLARE
 previous_code text;
 assigned_code text;
 numbering_module text;
 initial_assignment boolean := false;
 pending_assignment boolean;
BEGIN
 IF TG_OP = 'INSERT' THEN
  CASE TG_TABLE_NAME
   WHEN 'payments', 'cash_movements' THEN
    NEW.cash_identifier_created_xid_159 := pg_current_xact_id();
   WHEN 'cash_fund_deliveries' THEN
    NEW.cash_identifier_confirmation_xid_159 := NULL;
   WHEN 'cash_sessions' THEN
    NEW.cash_identifier_pending_159 := NEW.status = 'PENDING_FUNDING';
   ELSE NULL;
  END CASE;
  RETURN NEW;
 END IF;

 CASE TG_TABLE_NAME
  WHEN 'payments', 'cash_movements' THEN
   IF NEW.cash_identifier_created_xid_159 IS DISTINCT FROM OLD.cash_identifier_created_xid_159 THEN
    RAISE EXCEPTION 'CASH_OPERATION_CODE_IMMUTABLE' USING ERRCODE='P0001';
   END IF;
   initial_assignment := OLD.cash_identifier_created_xid_159 = pg_current_xact_id();
   IF TG_TABLE_NAME = 'payments' THEN
    previous_code := OLD.cash_sequence_code; assigned_code := NEW.cash_sequence_code;
    numbering_module := 'CASH_INCOME';
   ELSE
    previous_code := OLD.sequence_code; assigned_code := NEW.sequence_code;
    numbering_module := CASE WHEN OLD.direction='INFLOW' THEN 'CASH_INCOME' ELSE 'CASH_EGRESS' END;
   END IF;
  WHEN 'cash_fund_deliveries' THEN
   IF NEW.cash_identifier_confirmation_xid_159 IS DISTINCT FROM OLD.cash_identifier_confirmation_xid_159 THEN
    RAISE EXCEPTION 'CASH_OPERATION_CODE_IMMUTABLE' USING ERRCODE='P0001';
   END IF;
   -- The existing service confirms first, then assigns the number in the
   -- SAME transaction. Pending deliveries created before 159 also work.
   IF OLD.status='PENDING_CONFIRMATION' AND NEW.status='CONFIRMED' THEN
    NEW.cash_identifier_confirmation_xid_159 := pg_current_xact_id();
   END IF;
   initial_assignment := NEW.status='CONFIRMED' AND
     NEW.cash_identifier_confirmation_xid_159 = pg_current_xact_id();
   previous_code := OLD.sequence_code; assigned_code := NEW.sequence_code;
   numbering_module := CASE WHEN OLD.direction='OFFICER_TO_CASHIER' THEN 'CASH_INCOME' ELSE 'CASH_EGRESS' END;
  WHEN 'cash_transfers' THEN
   initial_assignment := OLD.status IN ('REQUESTED','APPROVED') AND NEW.status='DISPATCHED';
   previous_code := OLD.sequence_code; assigned_code := NEW.sequence_code;
   numbering_module := 'CASH_EGRESS';
  WHEN 'cash_sessions' THEN
   IF NEW.cash_identifier_pending_159 IS DISTINCT FROM OLD.cash_identifier_pending_159 THEN
    RAISE EXCEPTION 'CASH_OPERATION_CODE_IMMUTABLE' USING ERRCODE='P0001';
   END IF;
   -- NULL on pre-159 rows is resolved once from the OLD state. An opened
   -- session cannot regain permission by being moved back to pending.
   pending_assignment := coalesce(OLD.cash_identifier_pending_159, OLD.status='PENDING_FUNDING');
   NEW.cash_identifier_pending_159 := pending_assignment AND NEW.status='PENDING_FUNDING';
   initial_assignment := pending_assignment AND OLD.status='PENDING_FUNDING' AND NEW.status='OPEN';
   previous_code := OLD.session_code; assigned_code := NEW.session_code;
   numbering_module := 'CASH_INCOME';
 END CASE;

 IF assigned_code IS NOT DISTINCT FROM previous_code THEN RETURN NEW; END IF;
 IF assigned_code IS NOT NULL AND initial_assignment AND
    (previous_code IS NULL OR TG_TABLE_NAME='cash_sessions') AND
    EXISTS(SELECT 1 FROM public.commercial_numbering_issues i
     WHERE i.tenant_id=NEW.tenant_id AND i.module=numbering_module
       AND i.number=assigned_code AND i.issued_xid_159=pg_current_xact_id()) THEN
  RETURN NEW;
 END IF;
 RAISE EXCEPTION 'CASH_OPERATION_CODE_IMMUTABLE' USING ERRCODE='P0001';
END $$;

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['payments','cash_movements','cash_fund_deliveries','cash_transfers','cash_sessions'] LOOP
  EXECUTE format('DROP TRIGGER IF EXISTS cash_operation_identifier_159 ON public.%I',t);
  EXECUTE format('CREATE TRIGGER cash_operation_identifier_159 BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.cash_operation_identifier_guard_159()',t);
 END LOOP;
END $$;
COMMENT ON FUNCTION cash_operation_identifier_guard_159() IS
 'Seals source CJ/EG identifiers. Allows only the existing first transactional assignment with a fresh same-tenant reservation; no historical renumbering. Invoker/RLS, no elevated privileges.';
INSERT INTO schema_migrations(version,name) VALUES(159,'cash_operation_identifier_guards') ON CONFLICT(version) DO NOTHING;
COMMIT;
