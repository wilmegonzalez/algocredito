-- migration-window: maintenance
-- Forward-only completion of phase2C.1 provenance guards; preserves165.
\set ON_ERROR_STOP on
BEGIN;
CREATE OR REPLACE FUNCTION account_operation_voucher_guard_165() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE o record;BEGIN
 SELECT * INTO o FROM public.customer_account_operations WHERE tenant_id=NEW.tenant_id AND id=NEW.operation_id;
 IF o.id IS NULL OR o.status<>'EXECUTED' OR o.kind='DEPOSIT_APPROVAL' OR NEW.issued_by<>o.executed_by
 OR (NEW.snapshot->>'amount')::numeric IS DISTINCT FROM o.amount OR NEW.snapshot->>'currency' IS DISTINCT FROM o.currency
 OR NEW.snapshot->>'voucherNumber' IS DISTINCT FROM NEW.voucher_number
 OR NEW.snapshot->>'cashOperationCode' IS DISTINCT FROM o.cash_sequence_code
 THEN RAISE EXCEPTION 'ACCOUNT_OPERATION_INCOMPLETE'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text||':'||NEW.voucher_number,165));
 IF EXISTS(SELECT 1 FROM public.customer_account_vouchers WHERE tenant_id=NEW.tenant_id AND voucher_number=NEW.voucher_number)
 OR EXISTS(SELECT 1 FROM public.customer_account_withdrawal_vouchers WHERE tenant_id=NEW.tenant_id AND voucher_number=NEW.voucher_number)
 OR EXISTS(SELECT 1 FROM public.customer_account_operation_vouchers WHERE tenant_id=NEW.tenant_id AND voucher_number=NEW.voucher_number)
 THEN RAISE EXCEPTION 'ACCOUNT_VOUCHER_DUPLICATE'; END IF;
 NEW.snapshot_sha256:=encode(public.digest(NEW.snapshot::text,'sha256'),'hex');
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_reversal_movement_complete_165 ON customer_account_movements;
CREATE CONSTRAINT TRIGGER account_reversal_movement_complete_165 AFTER INSERT ON customer_account_movements
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN(NEW.source_type='account_cash_reversal' OR (NEW.reversal_of IS NOT NULL AND NEW.movement_type IN ('CASH_DEPOSIT','CASH_WITHDRAWAL')))
 EXECUTE FUNCTION account_operation_complete_165();
-- A denomination origin cannot be forged independently of the compensation.
DROP TRIGGER IF EXISTS account_reversal_denominations_complete_165 ON cash_denomination_movements;
CREATE CONSTRAINT TRIGGER account_reversal_denominations_complete_165 AFTER INSERT ON cash_denomination_movements
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.source_type='ACCOUNT_CASH_REVERSAL')
 EXECUTE FUNCTION account_operation_complete_165();


INSERT INTO schema_migrations(version,name) VALUES(166,'customer_accounts_provenance_completion') ON CONFLICT(version) DO NOTHING;
COMMIT;
