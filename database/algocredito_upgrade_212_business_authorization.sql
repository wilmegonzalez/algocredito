\set ON_ERROR_STOP on

BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 212) AS apply_212 \gset
\if :apply_212

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=211)
     OR EXISTS (SELECT 1 FROM public.schema_migrations WHERE version>211) THEN
    RAISE EXCEPTION 'BUSINESS_AUTHORIZATION212_REQUIRES211';
  END IF;
END $$;

ALTER TABLE public.business_savings_authorizations ADD COLUMN operation_fingerprint text
  CHECK (operation_fingerprint ~ '^[a-f0-9]{64}$');

-- The policy recognizes the effective database identity of the narrowly scoped
-- functions below. FORCE RLS and the permissive tenant policy still apply.
CREATE OR REPLACE FUNCTION public.business_savings_guard_read_211()
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT current_user = pg_get_userbyid(relowner)
  FROM pg_class WHERE oid='public.business_savings_instruments'::regclass
$$;


CREATE OR REPLACE FUNCTION public.business_savings_product_company_211(t uuid, product_version uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE ok boolean;
BEGIN
  IF t IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'')::uuid THEN
    RETURN false;
  END IF;
  ok := coalesce((SELECT 'COMPANY' = ANY(e.party_types) FROM public.business_savings_product_eligibility e
     WHERE e.tenant_id = t AND e.product_version_id = product_version ORDER BY e.revision DESC LIMIT 1), false);
  RETURN ok;
END $$;

CREATE OR REPLACE FUNCTION public.business_savings_contract_current_211(t uuid, instrument uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_variable
DECLARE ok boolean;
BEGIN
  IF t IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'')::uuid THEN
    RETURN false;
  END IF;
  ok := coalesce((SELECT EXISTS (SELECT 1 FROM public.business_savings_instruments i WHERE i.tenant_id = t AND i.id = instrument
     AND i.kind = 'CONTRACT' AND i.status = 'APPROVED'
     AND public.business_savings_today_211(t) BETWEEN i.valid_from AND coalesce(i.valid_until, 'infinity')
     AND public.business_savings_signatures_ready_210(i))), false);
  RETURN ok;
END $$;

CREATE OR REPLACE FUNCTION public.business_savings_signers_ok_211(t uuid, company uuid, act text, amount numeric, currency text, ids uuid[])
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_variable
DECLARE ok boolean;
BEGIN
  IF t IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'')::uuid THEN
    RETURN false;
  END IF;
  ok := coalesce((WITH valid AS (
    SELECT i.id, p.identity, p.mode, p.required
      FROM public.business_savings_instruments i
      CROSS JOIN LATERAL public.business_savings_power_210(i.tenant_id, i.client_id, i.power_id, ARRAY[act]) p
     WHERE i.tenant_id = t AND i.id = ANY(ids) AND i.kind = 'SIGNER' AND i.status = 'APPROVED' AND i.client_id = company
       AND act = ANY(i.acts) AND i.currency = currency AND (i.max_amount IS NULL OR amount <= i.max_amount)
       AND public.business_savings_today_211(t) BETWEEN i.valid_from AND coalesce(i.valid_until, 'infinity')
       AND public.business_savings_signer_valid_210(i))
  SELECT cardinality(ids) > 0
     AND (SELECT count(DISTINCT id) FROM valid) = (SELECT count(DISTINCT x) FROM unnest(ids) x)
     AND (SELECT count(DISTINCT identity) FROM valid) = (SELECT count(*) FROM valid)
     AND coalesce((SELECT bool_or(mode = 'INDIVIDUAL')
            OR coalesce(count(DISTINCT identity) FILTER (WHERE mode = 'JOINT') >= max(required) FILTER (WHERE mode = 'JOINT'), false)
           FROM valid), false)), false);
  RETURN ok;
END $$;

CREATE OR REPLACE FUNCTION public.business_savings_mandate_ok_211(t uuid, company uuid, instrument uuid, loan uuid, amount numeric, currency text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_variable
DECLARE ok boolean;
BEGIN
  IF t IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'')::uuid OR NOT public.rls_client_visible_205(t, company) THEN
    RETURN false;
  END IF;
  ok := coalesce((SELECT EXISTS (SELECT 1 FROM public.business_savings_instruments i WHERE i.tenant_id = t AND i.id = instrument
     AND i.kind = 'MANDATE' AND i.status = 'APPROVED' AND i.client_id = company AND i.loan_id = loan AND i.currency = currency
     AND (amount IS NULL OR amount <= i.max_amount)
     AND public.business_savings_today_211(t) BETWEEN i.valid_from AND coalesce(i.valid_until, 'infinity')
     AND public.business_savings_signatures_ready_210(i))), false);
  RETURN ok;
END $$;

CREATE OR REPLACE FUNCTION public.business_savings_guard_211()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  company uuid;
  version_id uuid;
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_IMMUTABLE'; END IF;
  IF NEW.tenant_id IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'')::uuid THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_SCOPE';
  END IF;
  IF TG_TABLE_NAME = 'business_savings_account_links' THEN
    IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_IMMUTABLE'; END IF;
    NEW.created_txid := pg_current_xact_id();
    NEW.created_at := statement_timestamp();
    SELECT product_version_id INTO version_id FROM public.customer_accounts WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id
       AND status = 'PENDING_APPROVAL';
    -- Solo una solicitud nueva, sin titular todavía: el vínculo precede al titular empresa en la misma transacción.
    IF version_id IS NULL OR EXISTS (SELECT 1 FROM public.customer_account_parties p WHERE p.tenant_id = NEW.tenant_id
         AND p.account_id = NEW.account_id) THEN
      RAISE EXCEPTION 'BUSINESS_SAVINGS_ADMISSION';
    END IF;
    IF NOT public.business_savings_enabled_211(NEW.tenant_id) THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_NOT_ENABLED'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.business_savings_instruments i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.instrument_id
                     AND i.client_id = NEW.client_id AND i.product_version_id = version_id)
       OR NOT public.business_savings_contract_current_211(NEW.tenant_id, NEW.instrument_id)
       OR NOT public.business_savings_product_company_211(NEW.tenant_id, version_id)
       OR NOT public.business_kyb_approved_209(NEW.tenant_id, NEW.client_id) THEN
      RAISE EXCEPTION 'BUSINESS_SAVINGS_ADMISSION';
    END IF;
    RETURN NEW;
  END IF;
  -- business_savings_authorizations
  IF TG_OP = 'UPDATE' THEN
    IF OLD.consumed_movement_id IS NULL AND NEW.consumed_movement_id IS NOT NULL AND OLD.stage = 'EXECUTION'
       AND OLD.created_txid = pg_current_xact_id()
       AND (to_jsonb(NEW) - 'consumed_movement_id') = (to_jsonb(OLD) - 'consumed_movement_id') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'BUSINESS_SAVINGS_IMMUTABLE';
  END IF;
  NEW.created_txid := pg_current_xact_id();
  NEW.created_at := statement_timestamp();
  NEW.consumed_movement_id := NULL;
  company := public.business_savings_company_holder_211(NEW.tenant_id, NEW.account_id);
  IF company IS NULL OR company <> NEW.client_id THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_AUTHORIZATION_INVALID'; END IF;
  -- Retirar y cerrar quedan disponibles aunque la política se apague: los fondos no se quedan sin cauce.
  IF NEW.act IN ('ACCOUNT_TRANSFER','AUTODEBIT_EXECUTE') AND NOT public.business_savings_enabled_211(NEW.tenant_id) THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_NOT_ENABLED';
  END IF;
  IF NEW.act = 'AUTODEBIT_EXECUTE' THEN
    PERFORM 1 FROM public.business_savings_instruments WHERE tenant_id = NEW.tenant_id AND id = NEW.mandate_instrument_id FOR SHARE;
    PERFORM 1 FROM public.client_representation_powers w WHERE w.tenant_id = NEW.tenant_id AND w.id IN (
      SELECT s.power_id FROM public.business_savings_signatures s WHERE s.tenant_id = NEW.tenant_id AND s.instrument_id = NEW.mandate_instrument_id)
      ORDER BY w.id FOR SHARE;
    IF NOT public.business_savings_mandate_ok_211(NEW.tenant_id, company, NEW.mandate_instrument_id, NEW.loan_id, NEW.amount, NEW.currency)
       OR NOT EXISTS (SELECT 1 FROM public.customer_account_autodebit_mandates m WHERE m.tenant_id = NEW.tenant_id
             AND m.account_id = NEW.account_id AND m.loan_id = NEW.loan_id AND m.business_instrument_id = NEW.mandate_instrument_id
             AND m.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'BUSINESS_SAVINGS_MANDATE_NOT_AUTHORIZED';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.client_company_documents d WHERE d.tenant_id = NEW.tenant_id AND d.client_id = company AND d.id = NEW.evidence_id) THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_EVIDENCE';
  END IF;
  -- Revocaciones concurrentes: instrumentos y poderes se bloquean en orden antes de evaluar.
  PERFORM 1 FROM public.business_savings_instruments WHERE tenant_id = NEW.tenant_id AND id = ANY(NEW.signer_instrument_ids) ORDER BY id FOR SHARE;
  PERFORM 1 FROM public.client_representation_powers w WHERE w.tenant_id = NEW.tenant_id AND w.id IN (
    SELECT i.power_id FROM public.business_savings_instruments i WHERE i.tenant_id = NEW.tenant_id AND i.id = ANY(NEW.signer_instrument_ids))
    ORDER BY w.id FOR SHARE;
  IF NOT public.business_savings_signers_ok_211(NEW.tenant_id, company, NEW.act, NEW.amount, NEW.currency, NEW.signer_instrument_ids) THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_SIGNERS_INSUFFICIENT';
  END IF;
  IF NEW.stage = 'EXECUTION' AND EXISTS (SELECT 1 FROM public.business_savings_authorizations r WHERE r.tenant_id = NEW.tenant_id
       AND r.stage = 'REQUEST' AND r.operation_ref = NEW.operation_ref
       AND ((r.instruction_sha256, r.account_id, r.act, r.amount, r.currency, r.destination_account_id)
        IS DISTINCT FROM (NEW.instruction_sha256, NEW.account_id, NEW.act, NEW.amount, NEW.currency, NEW.destination_account_id)
        OR (r.operation_fingerprint IS NOT NULL AND r.operation_fingerprint IS DISTINCT FROM NEW.operation_fingerprint))) THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_INSTRUCTION_CHANGED';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.business_savings_account_status_211()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  company uuid; link record;
BEGIN
  IF NEW.status = OLD.status OR NEW.status NOT IN ('ACTIVE','CLOSED') THEN RETURN NEW; END IF;
  company := public.business_savings_company_holder_211(NEW.tenant_id, NEW.id);
  IF company IS NULL THEN RETURN NEW; END IF;
  -- Cerrar exige el acto expreso ACCOUNT_CLOSE de firmantes vigentes en la misma transacción.
  IF NEW.status = 'CLOSED' THEN
    IF NOT EXISTS (SELECT 1 FROM public.business_savings_authorizations a
        JOIN public.customer_account_closings c ON c.tenant_id=a.tenant_id AND a.operation_ref='closing-final:' || c.id::text
        WHERE a.tenant_id=NEW.tenant_id AND a.account_id=NEW.id AND c.account_id=NEW.id
          AND c.status='PROCESSING' AND a.operation_fingerprint=c.request_fingerprint AND a.amount=0 AND a.currency=c.currency
          AND a.act='ACCOUNT_CLOSE' AND a.stage='EXECUTION' AND a.created_txid=pg_current_xact_id()) THEN
      RAISE EXCEPTION 'BUSINESS_SAVINGS_AUTHORIZATION_REQUIRED';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO link FROM public.business_savings_account_links WHERE tenant_id = NEW.tenant_id AND account_id = NEW.id;
  IF link IS NULL OR NOT public.business_savings_enabled_211(NEW.tenant_id)
     OR NOT public.business_savings_contract_current_211(NEW.tenant_id, link.instrument_id)
     OR NOT public.business_savings_product_company_211(NEW.tenant_id, NEW.product_version_id)
     OR NOT public.business_kyb_approved_209(NEW.tenant_id, company) THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_ADMISSION';
  END IF;
  IF OLD.status = 'PENDING_APPROVAL' AND NEW.decided_by IS NOT DISTINCT FROM NEW.requested_by THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_SOD';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.business_savings_mandate_guard_211()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  company uuid;
BEGIN
  company := public.business_savings_company_holder_211(NEW.tenant_id, NEW.account_id);
  IF company IS NULL THEN
    IF NEW.business_instrument_id IS NOT NULL THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_MANDATE_NOT_AUTHORIZED'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.business_instrument_id IS DISTINCT FROM OLD.business_instrument_id THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_IMMUTABLE';
  END IF;
  IF (TG_OP = 'INSERT' OR (NEW.status = 'ACTIVE' AND OLD.status IS DISTINCT FROM 'ACTIVE'))
     AND (NOT public.business_savings_enabled_211(NEW.tenant_id) OR NEW.business_instrument_id IS NULL OR NEW.max_amount IS NULL
          OR NOT public.business_savings_mandate_ok_211(NEW.tenant_id, company, NEW.business_instrument_id, NEW.loan_id, NEW.max_amount, NEW.currency)) THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_MANDATE_NOT_AUTHORIZED';
  END IF;
  RETURN NEW;
END $$;

-- The debit must identify the exact canonical operation, before it can consume its authorization.
CREATE OR REPLACE FUNCTION public.business_savings_movement_211()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE authorization_id uuid; acts text[]; ref text; operation_id uuid;
BEGIN
  IF public.business_savings_company_holder_211(NEW.tenant_id, NEW.account_id) IS NULL OR NEW.reversal_of IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.movement_type IN ('CASH_DEPOSIT','TRANSFER_IN','BANK_TRANSFER_IN','CHECK_DEPOSIT') THEN
    IF NOT public.business_savings_enabled_211(NEW.tenant_id) THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_NOT_ENABLED'; END IF;
    RETURN NEW;
  END IF;
  CASE NEW.movement_type
    WHEN 'CASH_WITHDRAWAL' THEN
      IF NEW.source_module = 'accounts' AND NEW.source_type = 'customer_account_withdrawal' THEN
        operation_id := NEW.source_id; ref := 'withdrawal:';
      END IF;
      acts := ARRAY['ACCOUNT_WITHDRAW','ACCOUNT_CLOSE'];
    WHEN 'TRANSFER_OUT' THEN
      IF NEW.source_module = 'accounts' AND NEW.source_type = 'customer_account_transfer'
         AND NEW.correlation_id = NEW.source_id::text THEN
        operation_id := NEW.source_id; ref := 'transfer:';
      END IF;
      acts := ARRAY['ACCOUNT_TRANSFER','ACCOUNT_CLOSE'];
    WHEN 'LOAN_PAYMENT' THEN
      IF NEW.source_module = 'payments' AND NEW.source_type = 'payment' AND NEW.source_id IS NOT NULL
         AND NEW.correlation_id = NEW.idempotency_key::text THEN
        operation_id := NEW.idempotency_key; ref := 'autodebit:';
      END IF;
      acts := ARRAY['AUTODEBIT_EXECUTE'];
    WHEN 'LOAN_PRINCIPAL_PAYMENT' THEN
      RAISE EXCEPTION 'BUSINESS_SAVINGS_AUTHORIZATION_REQUIRED';
    ELSE RETURN NEW;
  END CASE;
  IF operation_id IS NULL OR operation_id <> NEW.idempotency_key OR NEW.direction <> 'DEBIT' THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_AUTHORIZATION_REQUIRED';
  END IF;
  SELECT a.id INTO authorization_id FROM public.business_savings_authorizations a
   WHERE a.tenant_id = NEW.tenant_id AND a.account_id = NEW.account_id AND a.stage = 'EXECUTION'
     AND a.operation_ref = ref || operation_id::text AND a.operation_fingerprint IS NOT NULL
     AND a.created_txid = pg_current_xact_id() AND a.consumed_movement_id IS NULL
     AND a.amount = NEW.amount AND a.currency = NEW.currency AND a.act = ANY(acts)
   FOR UPDATE;
  IF authorization_id IS NULL THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_AUTHORIZATION_REQUIRED'; END IF;
  UPDATE public.business_savings_authorizations SET consumed_movement_id = NEW.id
   WHERE tenant_id = NEW.tenant_id AND id = authorization_id;
  RETURN NEW;
END $$;

-- Some canonical rows acquire the movement ID only after the ledger insert.
-- Check the completed operation before it is possible to commit either side.
CREATE FUNCTION public.business_savings_verify_execution_212()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE m public.customer_account_movements%ROWTYPE; matches boolean := false;
BEGIN
  IF NEW.consumed_movement_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO m FROM public.customer_account_movements
    WHERE tenant_id=NEW.tenant_id AND id=NEW.consumed_movement_id;
  IF NOT FOUND OR m.account_id <> NEW.account_id OR m.amount <> NEW.amount OR m.currency <> NEW.currency
     OR m.reversal_of IS NOT NULL OR m.direction <> 'DEBIT' OR NEW.operation_fingerprint IS NULL THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_INSTRUCTION_CHANGED';
  END IF;

  IF m.movement_type = 'CASH_WITHDRAWAL' AND NEW.act IN ('ACCOUNT_WITHDRAW','ACCOUNT_CLOSE')
     AND NEW.operation_ref = 'withdrawal:' || m.source_id::text AND NEW.destination_account_id IS NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.customer_account_withdrawals w
       WHERE w.tenant_id=NEW.tenant_id AND w.id=m.source_id AND w.account_movement_id=m.id
         AND w.account_id=NEW.account_id AND w.client_id=NEW.client_id AND w.status='EXECUTED'
         AND w.amount=NEW.amount AND w.currency=NEW.currency AND w.request_fingerprint=NEW.operation_fingerprint
         AND w.cash_movement_id::text=m.correlation_id AND w.description IS NOT DISTINCT FROM m.description
    ) INTO matches;
  ELSIF m.movement_type = 'TRANSFER_OUT' AND NEW.act IN ('ACCOUNT_TRANSFER','ACCOUNT_CLOSE')
     AND NEW.operation_ref = 'transfer:' || m.source_id::text THEN
    SELECT EXISTS (
      SELECT 1 FROM public.customer_account_transfers t
      JOIN public.customer_account_movements credit ON (credit.tenant_id, credit.id)=(t.tenant_id,t.credit_movement_id)
       WHERE t.tenant_id=NEW.tenant_id AND t.id=m.source_id AND t.debit_movement_id=m.id
         AND t.origin_account_id=NEW.account_id AND t.origin_client_id=NEW.client_id AND t.status='EXECUTED'
         AND t.destination_account_id=NEW.destination_account_id AND t.amount=NEW.amount AND t.currency=NEW.currency
         AND t.request_fingerprint=NEW.operation_fingerprint AND t.concept=m.description AND t.concept=credit.description
         AND credit.account_id=t.destination_account_id AND credit.source_id=t.id AND credit.correlation_id=t.id::text
         AND credit.movement_type='TRANSFER_IN' AND credit.direction='CREDIT'
         AND credit.amount=t.amount AND credit.currency=t.currency
    ) INTO matches;
  ELSIF m.movement_type = 'LOAN_PAYMENT' AND NEW.act='AUTODEBIT_EXECUTE'
     AND NEW.operation_ref = 'autodebit:' || m.correlation_id THEN
    SELECT EXISTS (
      SELECT 1 FROM public.customer_account_loan_payments p
      JOIN public.payments pay ON (pay.tenant_id,pay.id)=(p.tenant_id,p.payment_id)
      JOIN public.customer_account_autodebit_mandates mandate ON (mandate.tenant_id,mandate.id)=(p.tenant_id,p.mandate_id)
      JOIN public.customer_account_autodebit_executions e ON (e.tenant_id,e.id)=(p.tenant_id,p.execution_id)
       WHERE p.tenant_id=NEW.tenant_id AND p.id=m.idempotency_key AND p.account_movement_id=m.id AND p.payment_id=m.source_id
         AND p.account_id=NEW.account_id AND p.client_id=NEW.client_id AND p.amount=NEW.amount AND p.currency=NEW.currency
         AND p.loan_id=NEW.loan_id AND p.request_fingerprint=NEW.operation_fingerprint
         AND p.origin='AUTO_DEBIT' AND p.payment_type='INSTALLMENT' AND p.status='EXECUTED'
         AND pay.loan_id=NEW.loan_id AND pay.amount=NEW.amount
         AND mandate.business_instrument_id=NEW.mandate_instrument_id
         AND (mandate.account_id,mandate.loan_id,mandate.currency)=(NEW.account_id,NEW.loan_id,NEW.currency)
         AND e.mandate_id=mandate.id
    ) INTO matches;
  END IF;
  IF matches AND NEW.act='ACCOUNT_CLOSE' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.customer_account_closings c
      JOIN public.business_savings_authorizations a ON a.tenant_id=c.tenant_id
        AND a.operation_ref='closing:' || c.id::text AND a.stage='REQUEST' AND a.act='ACCOUNT_CLOSE'
       WHERE c.tenant_id=NEW.tenant_id AND c.account_id=NEW.account_id
         AND c.status IN ('PROCESSING','PENDING','COMPLETED')
         AND c.amount=NEW.amount AND c.currency=NEW.currency
         AND a.account_id=NEW.account_id AND a.amount=NEW.amount AND a.currency=NEW.currency
         AND a.client_id=NEW.client_id AND a.evidence_id=NEW.evidence_id
         AND a.signer_instrument_ids @> NEW.signer_instrument_ids AND NEW.signer_instrument_ids @> a.signer_instrument_ids
         AND (a.operation_fingerprint IS NULL OR a.operation_fingerprint=c.request_fingerprint)
         AND ((c.method='CASH' AND c.withdrawal_id=m.source_id AND m.movement_type='CASH_WITHDRAWAL')
           OR (c.method='TRANSFER' AND c.transfer_id=m.source_id AND m.movement_type='TRANSFER_OUT'
               AND c.destination_account_id=NEW.destination_account_id))
    ) INTO matches;
  END IF;
  IF NOT matches THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_INSTRUCTION_CHANGED'; END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER business_savings_verify_execution_212
AFTER INSERT OR UPDATE ON public.business_savings_authorizations DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.consumed_movement_id IS NOT NULL)
EXECUTE FUNCTION public.business_savings_verify_execution_212();

CREATE FUNCTION public.business_savings_verify_close_212()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF public.business_savings_company_holder_211(NEW.tenant_id, NEW.id) IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.customer_account_closings c
    JOIN public.business_savings_authorizations final ON final.tenant_id=c.tenant_id
      AND final.operation_ref='closing-final:' || c.id::text AND final.stage='EXECUTION'
    JOIN public.business_savings_authorizations original ON original.tenant_id=c.tenant_id
      AND original.operation_ref='closing:' || c.id::text AND original.stage='REQUEST'
    WHERE c.tenant_id=NEW.tenant_id AND c.account_id=NEW.id AND c.status='COMPLETED'
      AND final.account_id=c.account_id AND final.currency=c.currency AND final.amount=0 AND final.act='ACCOUNT_CLOSE'
      AND final.created_txid=pg_current_xact_id() AND final.operation_fingerprint=c.request_fingerprint
      AND original.account_id=c.account_id AND original.currency=c.currency AND original.amount=c.amount
      AND original.act=final.act AND original.client_id=final.client_id AND original.evidence_id=final.evidence_id
      AND original.signer_instrument_ids @> final.signer_instrument_ids AND final.signer_instrument_ids @> original.signer_instrument_ids
      AND (original.operation_fingerprint IS NULL OR (original.operation_fingerprint=c.request_fingerprint
           AND original.destination_account_id IS NOT DISTINCT FROM c.destination_account_id))
      AND CASE c.method WHEN 'CASH' THEN EXISTS (SELECT 1 FROM public.business_savings_authorizations d
              WHERE d.tenant_id=c.tenant_id AND d.account_id=c.account_id AND d.act='ACCOUNT_CLOSE' AND d.stage='EXECUTION'
                AND d.operation_ref='withdrawal:' || c.withdrawal_id::text AND d.amount=c.amount AND d.consumed_movement_id IS NOT NULL)
            WHEN 'TRANSFER' THEN EXISTS (SELECT 1 FROM public.business_savings_authorizations d
              WHERE d.tenant_id=c.tenant_id AND d.account_id=c.account_id AND d.act='ACCOUNT_CLOSE' AND d.stage='EXECUTION'
                AND d.operation_ref='transfer:' || c.transfer_id::text AND d.amount=c.amount
                AND d.destination_account_id=c.destination_account_id AND d.consumed_movement_id IS NOT NULL)
            ELSE c.amount=0 END
  ) THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_INSTRUCTION_CHANGED'; END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER business_savings_verify_close_212
AFTER UPDATE OF status ON public.customer_accounts DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status='CLOSED')
EXECUTE FUNCTION public.business_savings_verify_close_212();

-- Only the guards may invoke the internal readers. Keep the mandate validator
-- callable by the canonical worker, which gets only an eligibility boolean.
DO $$
DECLARE entry record;
BEGIN
  FOR entry IN
    SELECT p.oid::regprocedure AS fn, a.grantee, CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE quote_ident(r.rolname) END AS role_sql
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      LEFT JOIN pg_roles r ON r.oid=a.grantee
     WHERE p.oid IN ('public.business_savings_product_company_211(uuid,uuid)'::regprocedure,
                     'public.business_savings_contract_current_211(uuid,uuid)'::regprocedure,
                     'public.business_savings_signers_ok_211(uuid,uuid,text,numeric,text,uuid[])'::regprocedure)
       AND a.grantee<>p.proowner AND a.privilege_type='EXECUTE'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %s',entry.fn,entry.role_sql);
  END LOOP;
END $$;

-- This marker is written once per write transaction by the API, after session
-- and DPoP validation. It is a restriction on the request, never a privilege.
CREATE FUNCTION public.business_mobile_write_guard_212()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb[]; item jsonb; tenant uuid; target uuid; relation_id uuid; account_ids uuid[]; loan_ids uuid[];
BEGIN
  IF current_setting('app.request_mobile_write',true) IS DISTINCT FROM 'true' THEN
    RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
  END IF;

  items := CASE TG_OP WHEN 'INSERT' THEN ARRAY[to_jsonb(NEW)] WHEN 'DELETE' THEN ARRAY[to_jsonb(OLD)]
             ELSE ARRAY[to_jsonb(NEW),to_jsonb(OLD)] END;
  FOREACH item IN ARRAY items LOOP
    tenant := (item->>'tenant_id')::uuid;
    IF tenant IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'')::uuid THEN CONTINUE; END IF;
    target := (item->>'client_id')::uuid;
    account_ids := ARRAY[(item->>'account_id')::uuid,(item->>'origin_account_id')::uuid,(item->>'destination_account_id')::uuid];
    loan_ids := ARRAY[(item->>'loan_id')::uuid];

    CASE TG_ARGV[0]
      WHEN 'account' THEN account_ids := account_ids || (item->>'id')::uuid;
      WHEN 'payment' THEN
        relation_id := (item->>'payment_id')::uuid;
        SELECT loan_ids || p.loan_id INTO loan_ids FROM public.payments p WHERE p.tenant_id=tenant AND p.id=relation_id;
      WHEN 'contract' THEN
        relation_id := (item->>'contract_id')::uuid;
        SELECT loan_ids || c.loan_id INTO loan_ids FROM public.loan_contracts c WHERE c.tenant_id=tenant AND c.id=relation_id;
      WHEN 'transfer' THEN
        relation_id := (item->>'transfer_id')::uuid;
        SELECT account_ids || ARRAY[t.origin_account_id,t.destination_account_id] INTO account_ids
          FROM public.customer_account_transfers t WHERE t.tenant_id=tenant AND t.id=relation_id;
      WHEN 'bank-deposit' THEN
        relation_id := (item->>'deposit_id')::uuid;
        SELECT account_ids || d.account_id INTO account_ids
          FROM public.customer_account_bank_deposits d WHERE d.tenant_id=tenant AND d.id=relation_id;
      WHEN 'execution' THEN
        relation_id := (item->>'execution_id')::uuid;
        SELECT array_append(account_ids,e.account_id), array_append(loan_ids,e.loan_id) INTO account_ids,loan_ids
          FROM public.customer_account_autodebit_executions e WHERE e.tenant_id=tenant AND e.id=relation_id;
      WHEN 'guarantor' THEN
        relation_id := coalesce(item->>'guarantor_id',item->>'id')::uuid;
        SELECT coalesce(g.company_client_id,g.client_id) INTO target FROM public.guarantors g
          WHERE g.tenant_id=tenant AND g.id=relation_id;
      WHEN 'guarantee-document' THEN
        SELECT coalesce(g.company_client_id,g.client_id,c.client_id) INTO target
          FROM (SELECT (item->>'guarantor_id')::uuid AS guarantor,(item->>'collateral_id')::uuid AS collateral) key
          LEFT JOIN public.guarantors g ON g.tenant_id=tenant AND g.id=key.guarantor
          LEFT JOIN public.collateral_assets c ON c.tenant_id=tenant AND c.id=key.collateral;
      WHEN 'instrument' THEN
        relation_id := (item->>'instrument_id')::uuid;
        SELECT i.client_id INTO target FROM public.business_savings_instruments i WHERE i.tenant_id=tenant AND i.id=relation_id;
      ELSE NULL;
    END CASE;

    IF EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id=tenant
          AND c.id IN (target,(item->>'company_client_id')::uuid) AND c.party_type='COMPANY')
       OR EXISTS (SELECT 1 FROM public.loans l JOIN public.clients c ON (c.tenant_id,c.id)=(l.tenant_id,l.client_id)
          WHERE l.tenant_id=tenant AND l.id=ANY(loan_ids) AND c.party_type='COMPANY')
       OR EXISTS (SELECT 1 FROM unnest(account_ids) AS a(id)
          WHERE a.id IS NOT NULL AND public.business_savings_company_holder_211(tenant,a.id) IS NOT NULL) THEN
      RAISE EXCEPTION 'BUSINESS_MOBILE_READ_ONLY';
    END IF;
  END LOOP;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;

-- A write is rejected at its underlying record, including approvals, reversals
-- and indirect operations that do not carry the customer ID in the API route.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['loans','loan_approval_decisions','loan_branch_transfers','loan_business_gates',
    'loan_charge_offs','loan_collateral','loan_contracts','loan_credit_assessments','loan_disbursements',
    'loan_interest_rate_changes','loan_late_fee_waivers','loan_portfolio_assignments',
    'loan_supporting_documents','loan_term_edits','loan_workouts','collateral_assets','guarantors','payments','payment_promises','payment_agreements','collection_actions',
    'customer_account_parties','customer_account_movements','customer_account_holds','customer_account_withdrawals',
    'customer_account_deposits','customer_account_bank_deposits','customer_account_operations','customer_account_transfers',
    'customer_account_loan_payments','customer_account_closings','customer_account_autodebit_mandates',
    'customer_account_autodebit_alerts','customer_account_interest_reversals','customer_account_fee_refunds',
    'customer_account_autodebit_executions','business_savings_account_links','business_savings_authorizations',
    'business_savings_instruments']
  LOOP
    EXECUTE format('CREATE TRIGGER a01_business_mobile_read_only_212 BEFORE INSERT OR UPDATE OR DELETE ON public.%I
                    FOR EACH ROW EXECUTE FUNCTION public.business_mobile_write_guard_212()',t);
  END LOOP;
  CREATE TRIGGER a01_business_mobile_read_only_212 BEFORE INSERT OR UPDATE OR DELETE ON public.customer_accounts
    FOR EACH ROW EXECUTE FUNCTION public.business_mobile_write_guard_212('account');
  CREATE TRIGGER a01_business_mobile_read_only_212 BEFORE INSERT OR UPDATE OR DELETE ON public.payment_receipts
    FOR EACH ROW EXECUTE FUNCTION public.business_mobile_write_guard_212('payment');
  CREATE TRIGGER a01_business_mobile_read_only_212 BEFORE INSERT OR UPDATE OR DELETE ON public.customer_account_autodebit_manual_retries
    FOR EACH ROW EXECUTE FUNCTION public.business_mobile_write_guard_212('execution');
  CREATE TRIGGER a01_business_mobile_read_only_212 BEFORE INSERT OR UPDATE OR DELETE ON public.loan_guarantors
    FOR EACH ROW EXECUTE FUNCTION public.business_mobile_write_guard_212('guarantor');
  CREATE TRIGGER a01_business_mobile_read_only_212 BEFORE INSERT OR UPDATE OR DELETE ON public.guarantee_documents
    FOR EACH ROW EXECUTE FUNCTION public.business_mobile_write_guard_212('guarantee-document');
  CREATE TRIGGER a01_business_mobile_read_only_212 BEFORE INSERT OR UPDATE OR DELETE ON public.loan_contract_signatures
    FOR EACH ROW EXECUTE FUNCTION public.business_mobile_write_guard_212('contract');
  CREATE TRIGGER a01_business_mobile_read_only_212 BEFORE INSERT OR UPDATE OR DELETE ON public.customer_account_transfer_reversals
    FOR EACH ROW EXECUTE FUNCTION public.business_mobile_write_guard_212('transfer');
  FOREACH t IN ARRAY ARRAY['customer_account_bank_deposit_reversals','bank_statement_deposit_matches','bank_operation_documents']
  LOOP
    EXECUTE format('CREATE TRIGGER a01_business_mobile_read_only_212 BEFORE INSERT OR UPDATE OR DELETE ON public.%I
                    FOR EACH ROW EXECUTE FUNCTION public.business_mobile_write_guard_212(''bank-deposit'')',t);
  END LOOP;
  CREATE TRIGGER a01_business_mobile_read_only_212 BEFORE INSERT OR UPDATE OR DELETE ON public.business_savings_signatures
    FOR EACH ROW EXECUTE FUNCTION public.business_mobile_write_guard_212('instrument');
END $$;

INSERT INTO public.schema_migrations(version,name) VALUES (212,'business_authorization');
\endif
COMMIT;
