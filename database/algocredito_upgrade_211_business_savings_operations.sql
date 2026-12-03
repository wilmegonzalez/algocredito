\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 211) AS apply_211 \gset
\if :apply_211

-- K5-B: habilitación financiera de cuentas de ahorro empresariales, autorizada por el propietario para
-- FC-K5-1 (admisión y activación), FC-K5-2 (facultades al ejecutar) y FC-K5-3 (mandatos y reintentos).
-- No cambian intereses, comisiones, saldos, Caja ni contabilización. Afiliaciones de empresas siguen
-- bloqueadas y no existe transferencia externa. Apagado por omisión: solo una política K5 aprobada y
-- vigente con operationsEnabled lo enciende. Las cuentas de personas no cambian.

-- Acto expreso de cierre y devolución de fondos en el catálogo de facultades.
ALTER TABLE public.client_representation_powers DROP CONSTRAINT client_representation_powers_acts_check;
ALTER TABLE public.client_representation_powers ADD CONSTRAINT client_representation_powers_acts_check
  CHECK (cardinality(acts) BETWEEN 1 AND 8 AND acts <@ ARRAY['LOAN_REQUEST','CONTRACT_SIGN','ACCOUNT_OPEN','ACCOUNT_WITHDRAW','ACCOUNT_TRANSFER',
    'AUTODEBIT_AUTHORIZE','GUARANTEE_GRANT','ACCOUNT_CLOSE']::text[]);
ALTER TABLE public.client_representation_power_limits DROP CONSTRAINT client_representation_power_limits_acts_check;
ALTER TABLE public.client_representation_power_limits ADD CONSTRAINT client_representation_power_limits_acts_check
  CHECK (cardinality(acts) BETWEEN 1 AND 8 AND acts <@ ARRAY['LOAN_REQUEST','CONTRACT_SIGN','ACCOUNT_OPEN','ACCOUNT_WITHDRAW','ACCOUNT_TRANSFER',
    'AUTODEBIT_AUTHORIZE','GUARANTEE_GRANT','ACCOUNT_CLOSE']::text[]);
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint WHERE conrelid = 'public.business_savings_instruments'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%ACCOUNT_WITHDRAW%';
  EXECUTE format('ALTER TABLE public.business_savings_instruments DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE public.business_savings_instruments ADD CONSTRAINT business_savings_instruments_shape_211
  CHECK ((kind='CONTRACT' AND power_id IS NULL AND acts='{}' AND max_amount IS NULL)
      OR (kind='SIGNER' AND power_id IS NOT NULL AND cardinality(acts)>0
          AND acts <@ ARRAY['ACCOUNT_OPEN','ACCOUNT_WITHDRAW','ACCOUNT_TRANSFER','AUTODEBIT_AUTHORIZE','ACCOUNT_CLOSE'])
      OR (kind='MANDATE' AND power_id IS NULL AND acts=ARRAY['AUTODEBIT_AUTHORIZE'] AND max_amount IS NOT NULL));

-- Las guardas de 211 evalúan instrumentos y firmas de 210 sin depender de los permisos de quien opera
-- (cajero, motor de débitos): la lectura se habilita solo mientras corre una guarda y se restaura al salir.
CREATE FUNCTION public.business_savings_guard_read_211()
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(current_setting('app.business_savings_guard_211', true), '') = 'on'
$$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['business_savings_product_eligibility','business_savings_instruments','business_savings_signatures'] LOOP
    EXECUTE format('ALTER POLICY business_savings_read_scope ON public.%I USING
      (public.business_savings_guard_read_211() OR public.business_savings_actor_210(tenant_id,public.compliance_acting_user_197(),''accounts.view''))', t);
    CONTINUE WHEN t = 'business_savings_product_eligibility';
    EXECUTE format('ALTER POLICY business_savings_client_scope ON public.%I USING (public.rls_client_visible_205(tenant_id,client_id)
      AND (public.business_savings_guard_read_211() OR (public.business_savings_actor_210(tenant_id,public.compliance_acting_user_197(),''clients.view'')
      AND public.business_savings_actor_210(tenant_id,public.compliance_acting_user_197(),''clients.compliance.view''))))', t);
  END LOOP;
END $$;

-- Utilidades (invocador).
CREATE FUNCTION public.business_savings_today_211(t uuid)
RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT (statement_timestamp() AT TIME ZONE o.timezone)::date FROM public.organizations o WHERE o.id = t
$$;

CREATE FUNCTION public.business_savings_enabled_211(t uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE content text;
BEGIN
  SELECT v.content INTO content FROM public.compliance_policy_versions v
    JOIN public.compliance_policies p ON (p.tenant_id, p.id) = (v.tenant_id, v.policy_id)
   WHERE v.tenant_id = t AND p.code = 'K5-BUSINESS-SAVINGS' AND p.category = 'GOVERNANCE' AND v.status = 'APPROVED'
     AND v.effective_from <= public.business_savings_today_211(t)
     AND coalesce(v.review_due_on, 'infinity') >= public.business_savings_today_211(t)
   ORDER BY v.effective_from DESC, v.version DESC LIMIT 1;
  IF content IS NULL THEN RETURN false; END IF;
  RETURN coalesce((content::jsonb ->> 'schema') = 'business-savings-v1' AND (content::jsonb -> 'operationsEnabled') = 'true'::jsonb, false);
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value THEN
  RETURN false;
END $$;

CREATE FUNCTION public.business_savings_company_holder_211(t uuid, account uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT p.client_id FROM public.customer_account_parties p JOIN public.clients c ON (c.tenant_id, c.id) = (p.tenant_id, p.client_id)
   WHERE p.tenant_id = t AND p.account_id = account AND p.role = 'PRIMARY_HOLDER' AND p.valid_until IS NULL AND c.party_type = 'COMPANY'
   LIMIT 1
$$;

CREATE FUNCTION public.business_savings_product_company_211(t uuid, product_version uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE prev text := coalesce(current_setting('app.business_savings_guard_211', true), ''); ok boolean;
BEGIN
  PERFORM set_config('app.business_savings_guard_211', 'on', true);
  ok := coalesce((SELECT 'COMPANY' = ANY(e.party_types) FROM public.business_savings_product_eligibility e
     WHERE e.tenant_id = t AND e.product_version_id = product_version ORDER BY e.revision DESC LIMIT 1), false);
  PERFORM set_config('app.business_savings_guard_211', prev, true);
  RETURN ok;
END $$;

-- Contrato de apertura vigente: aprobado, sin revocar, firmas suficientes y dentro de su vigencia.
CREATE FUNCTION public.business_savings_contract_current_211(t uuid, instrument uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_variable
DECLARE prev text := coalesce(current_setting('app.business_savings_guard_211', true), ''); ok boolean;
BEGIN
  PERFORM set_config('app.business_savings_guard_211', 'on', true);
  ok := coalesce((SELECT EXISTS (SELECT 1 FROM public.business_savings_instruments i WHERE i.tenant_id = t AND i.id = instrument
     AND i.kind = 'CONTRACT' AND i.status = 'APPROVED'
     AND public.business_savings_today_211(t) BETWEEN i.valid_from AND coalesce(i.valid_until, 'infinity')
     AND public.business_savings_signatures_ready_210(i))), false);
  PERFORM set_config('app.business_savings_guard_211', prev, true);
  RETURN ok;
END $$;

-- Firmantes de una instrucción: instrumentos SIGNER aprobados de la empresa, con el acto, la moneda, el
-- límite por operación y la vigencia; personas distintas; individual basta, mancomunada exige el mayor
-- número de firmas de los poderes. Sin firmantes válidos para todos los indicados, no hay autorización.
CREATE FUNCTION public.business_savings_signers_ok_211(t uuid, company uuid, act text, amount numeric, currency text, ids uuid[])
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_variable
DECLARE prev text := coalesce(current_setting('app.business_savings_guard_211', true), ''); ok boolean;
BEGIN
  PERFORM set_config('app.business_savings_guard_211', 'on', true);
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
  PERFORM set_config('app.business_savings_guard_211', prev, true);
  RETURN ok;
END $$;

-- Mandato empresarial vigente para un préstamo, moneda e importe.
CREATE FUNCTION public.business_savings_mandate_ok_211(t uuid, company uuid, instrument uuid, loan uuid, amount numeric, currency text)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_variable
DECLARE prev text := coalesce(current_setting('app.business_savings_guard_211', true), ''); ok boolean;
BEGIN
  PERFORM set_config('app.business_savings_guard_211', 'on', true);
  ok := coalesce((SELECT EXISTS (SELECT 1 FROM public.business_savings_instruments i WHERE i.tenant_id = t AND i.id = instrument
     AND i.kind = 'MANDATE' AND i.status = 'APPROVED' AND i.client_id = company AND i.loan_id = loan AND i.currency = currency
     AND (amount IS NULL OR amount <= i.max_amount)
     AND public.business_savings_today_211(t) BETWEEN i.valid_from AND coalesce(i.valid_until, 'infinity')
     AND public.business_savings_signatures_ready_210(i))), false);
  PERFORM set_config('app.business_savings_guard_211', prev, true);
  RETURN ok;
END $$;

-- 1. Vínculo único entre el contrato aprobado y la cuenta solicitada (FC-K5-1).
CREATE TABLE public.business_savings_account_links (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  client_id uuid NOT NULL,
  instrument_id uuid NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  created_txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  PRIMARY KEY (tenant_id, account_id),
  UNIQUE (tenant_id, instrument_id),
  FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, account_id) REFERENCES public.customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id, instrument_id) REFERENCES public.business_savings_instruments(tenant_id, client_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES public.memberships(tenant_id, user_id)
);

-- 2. Autorizaciones de operación (FC-K5-2/3): constancia inmutable de la instrucción y su consumo único.
CREATE TABLE public.business_savings_authorizations (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  client_id uuid NOT NULL,
  act text NOT NULL CHECK (act IN ('ACCOUNT_WITHDRAW','ACCOUNT_TRANSFER','ACCOUNT_CLOSE','AUTODEBIT_EXECUTE')),
  stage text NOT NULL CHECK (stage IN ('REQUEST','EXECUTION')),
  operation_ref text NOT NULL CHECK (operation_ref ~ '^[a-z-]+:[0-9a-f-]{36}$'),
  amount numeric(18,2) NOT NULL CHECK (amount > 0 OR (act = 'ACCOUNT_CLOSE' AND amount = 0)),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  destination_account_id uuid,
  loan_id uuid,
  mandate_instrument_id uuid,
  signer_instrument_ids uuid[] NOT NULL DEFAULT '{}',
  evidence_id uuid,
  instruction_sha256 char(64) NOT NULL CHECK (instruction_sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  created_txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  consumed_movement_id uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, stage, operation_ref),
  FOREIGN KEY (tenant_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, account_id) REFERENCES public.customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES public.clients(tenant_id, id),
  FOREIGN KEY (tenant_id, destination_account_id) REFERENCES public.customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES public.loans(tenant_id, id),
  FOREIGN KEY (tenant_id, mandate_instrument_id) REFERENCES public.business_savings_instruments(tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES public.client_company_documents(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, consumed_movement_id) REFERENCES public.customer_account_movements(tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK ((act = 'AUTODEBIT_EXECUTE') = (mandate_instrument_id IS NOT NULL AND loan_id IS NOT NULL)),
  CHECK (act = 'AUTODEBIT_EXECUTE' OR (cardinality(signer_instrument_ids) BETWEEN 1 AND 10 AND evidence_id IS NOT NULL)),
  CHECK (act <> 'ACCOUNT_TRANSFER' OR destination_account_id IS NOT NULL)
);
CREATE INDEX business_savings_authorizations_account_211 ON public.business_savings_authorizations (tenant_id, account_id, created_txid);
CREATE UNIQUE INDEX business_savings_authorizations_movement_211 ON public.business_savings_authorizations (tenant_id, consumed_movement_id)
  WHERE consumed_movement_id IS NOT NULL;

-- 3. Mandatos de débito automático de una cuenta empresarial: ligados a su instrumento K5 aprobado.
ALTER TABLE public.customer_account_autodebit_mandates ADD COLUMN business_instrument_id uuid;
ALTER TABLE public.customer_account_autodebit_mandates ADD CONSTRAINT customer_account_autodebit_mandates_business_211
  FOREIGN KEY (tenant_id, business_instrument_id) REFERENCES public.business_savings_instruments(tenant_id, id);

CREATE FUNCTION public.business_savings_guard_211()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  guard_prev text := coalesce(current_setting('app.business_savings_guard_211', true), '');
  company uuid;
  version_id uuid;
BEGIN
  PERFORM set_config('app.business_savings_guard_211', 'on', true);
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_IMMUTABLE'; END IF;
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
    PERFORM set_config('app.business_savings_guard_211', guard_prev, true); RETURN NEW;
  END IF;
  -- business_savings_authorizations
  IF TG_OP = 'UPDATE' THEN
    IF OLD.consumed_movement_id IS NULL AND NEW.consumed_movement_id IS NOT NULL AND OLD.stage = 'EXECUTION'
       AND OLD.created_txid = pg_current_xact_id()
       AND (to_jsonb(NEW) - 'consumed_movement_id') = (to_jsonb(OLD) - 'consumed_movement_id') THEN
      PERFORM set_config('app.business_savings_guard_211', guard_prev, true); RETURN NEW;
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
    PERFORM set_config('app.business_savings_guard_211', guard_prev, true); RETURN NEW;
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
       AND (r.instruction_sha256, r.account_id, r.act, r.amount) IS DISTINCT FROM (NEW.instruction_sha256, NEW.account_id, NEW.act, NEW.amount)) THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_INSTRUCTION_CHANGED';
  END IF;
  PERFORM set_config('app.business_savings_guard_211', guard_prev, true); RETURN NEW;
END $$;
CREATE TRIGGER business_savings_guard_211 BEFORE INSERT OR UPDATE OR DELETE ON public.business_savings_account_links
  FOR EACH ROW EXECUTE FUNCTION public.business_savings_guard_211();
CREATE TRIGGER business_savings_guard_211 BEFORE INSERT OR UPDATE OR DELETE ON public.business_savings_authorizations
  FOR EACH ROW EXECUTE FUNCTION public.business_savings_guard_211();

-- FC-K5-1: titular empresa solo con contrato aprobado vinculado en la misma transacción. Afiliaciones y
-- préstamos conservan su regla (201 y 209).
CREATE OR REPLACE FUNCTION public.clients_company_financial_guard_201()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT public.business_is_company_209(NEW.tenant_id, NEW.client_id) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'customer_account_parties' THEN
    IF NEW.role = 'PRIMARY_HOLDER' AND EXISTS (SELECT 1 FROM public.business_savings_account_links k
         WHERE k.tenant_id = NEW.tenant_id AND k.account_id = NEW.account_id AND k.client_id = NEW.client_id
           AND k.created_txid = pg_current_xact_id()) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'CLIENT_COMPANY_FINANCIAL_NOT_ENABLED';
  END IF;
  IF TG_TABLE_NAME <> 'loans' THEN RAISE EXCEPTION 'CLIENT_COMPANY_FINANCIAL_NOT_ENABLED'; END IF;
  IF TG_OP = 'UPDATE' AND NEW.client_id IS DISTINCT FROM OLD.client_id THEN
    RAISE EXCEPTION 'BUSINESS_LOAN_CLIENT_CHANGE_FORBIDDEN';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id THEN RETURN NEW; END IF;
  IF NOT public.business_lending_enabled_209(NEW.tenant_id) THEN
    RAISE EXCEPTION 'BUSINESS_LENDING_NOT_ENABLED';
  END IF;
  IF NOT coalesce((SELECT 'COMPANY' = ANY(e.party_types) FROM public.loan_product_party_eligibility e
                    WHERE e.tenant_id = NEW.tenant_id AND e.product_id = NEW.product_id
                    ORDER BY e.revision DESC LIMIT 1), false) THEN
    RAISE EXCEPTION 'BUSINESS_PRODUCT_NOT_ELIGIBLE';
  END IF;
  RETURN NEW;
END $$;

-- FC-K5-1: activar o reactivar una cuenta de empresa revalida política, contrato, firmas, KYB y
-- elegibilidad, y exige que decida otra persona que quien solicitó.
CREATE FUNCTION public.business_savings_account_status_211()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  guard_prev text := coalesce(current_setting('app.business_savings_guard_211', true), ''); company uuid; link record;
BEGIN
  PERFORM set_config('app.business_savings_guard_211', 'on', true);
  IF NEW.status = OLD.status OR NEW.status NOT IN ('ACTIVE','CLOSED') THEN PERFORM set_config('app.business_savings_guard_211', guard_prev, true); RETURN NEW; END IF;
  company := public.business_savings_company_holder_211(NEW.tenant_id, NEW.id);
  IF company IS NULL THEN PERFORM set_config('app.business_savings_guard_211', guard_prev, true); RETURN NEW; END IF;
  -- Cerrar exige el acto expreso ACCOUNT_CLOSE de firmantes vigentes en la misma transacción.
  IF NEW.status = 'CLOSED' THEN
    IF NOT EXISTS (SELECT 1 FROM public.business_savings_authorizations a WHERE a.tenant_id = NEW.tenant_id AND a.account_id = NEW.id
                     AND a.act = 'ACCOUNT_CLOSE' AND a.stage = 'EXECUTION' AND a.created_txid = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'BUSINESS_SAVINGS_AUTHORIZATION_REQUIRED';
    END IF;
    PERFORM set_config('app.business_savings_guard_211', guard_prev, true); RETURN NEW;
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
  PERFORM set_config('app.business_savings_guard_211', guard_prev, true); RETURN NEW;
END $$;
CREATE TRIGGER business_savings_account_status_211 BEFORE UPDATE OF status ON public.customer_accounts
  FOR EACH ROW EXECUTE FUNCTION public.business_savings_account_status_211();

-- FC-K5-2/3: un débito de una cuenta de empresa consume una autorización de ejecución de la misma
-- transacción, del mismo importe y acto compatible. Intereses, comisiones y reversos siguen su propio cauce.
-- Los créditos de clientes a una cuenta de empresa exigen la política habilitada.
CREATE FUNCTION public.business_savings_movement_211()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE company uuid; authorization_id uuid; acts text[];
BEGIN
  company := public.business_savings_company_holder_211(NEW.tenant_id, NEW.account_id);
  IF company IS NULL OR NEW.reversal_of IS NOT NULL THEN RETURN NEW; END IF;
  IF NEW.movement_type IN ('CASH_DEPOSIT','TRANSFER_IN','BANK_TRANSFER_IN','CHECK_DEPOSIT') THEN
    IF NOT public.business_savings_enabled_211(NEW.tenant_id) THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_NOT_ENABLED'; END IF;
    RETURN NEW;
  END IF;
  acts := CASE NEW.movement_type
    WHEN 'CASH_WITHDRAWAL' THEN ARRAY['ACCOUNT_WITHDRAW','ACCOUNT_CLOSE']
    WHEN 'TRANSFER_OUT' THEN ARRAY['ACCOUNT_TRANSFER','ACCOUNT_CLOSE']
    WHEN 'LOAN_PAYMENT' THEN ARRAY['AUTODEBIT_EXECUTE']
    WHEN 'LOAN_PRINCIPAL_PAYMENT' THEN ARRAY['AUTODEBIT_EXECUTE']
    ELSE NULL END;
  IF acts IS NULL THEN RETURN NEW; END IF;
  SELECT a.id INTO authorization_id FROM public.business_savings_authorizations a
   WHERE a.tenant_id = NEW.tenant_id AND a.account_id = NEW.account_id AND a.stage = 'EXECUTION'
     AND a.created_txid = pg_current_xact_id() AND a.consumed_movement_id IS NULL
     AND a.amount = NEW.amount AND a.currency = NEW.currency AND a.act = ANY(acts)
   ORDER BY a.created_at, a.id LIMIT 1 FOR UPDATE;
  IF authorization_id IS NULL THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_AUTHORIZATION_REQUIRED'; END IF;
  UPDATE public.business_savings_authorizations SET consumed_movement_id = NEW.id
   WHERE tenant_id = NEW.tenant_id AND id = authorization_id;
  RETURN NEW;
END $$;
CREATE TRIGGER business_savings_movement_211 BEFORE INSERT ON public.customer_account_movements
  FOR EACH ROW EXECUTE FUNCTION public.business_savings_movement_211();

-- FC-K5-3: un mandato de cuenta empresarial exige su instrumento K5 aprobado del mismo préstamo y moneda,
-- al registrarse y al activarse. Revocar el instrumento detiene todo cobro (guarda de autorización) y el
-- servicio suspende los mandatos que lo usan, bloqueándolos antes que el instrumento, como el motor.
CREATE FUNCTION public.business_savings_mandate_guard_211()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  guard_prev text := coalesce(current_setting('app.business_savings_guard_211', true), ''); company uuid;
BEGIN
  PERFORM set_config('app.business_savings_guard_211', 'on', true);
  company := public.business_savings_company_holder_211(NEW.tenant_id, NEW.account_id);
  IF company IS NULL THEN
    IF NEW.business_instrument_id IS NOT NULL THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_MANDATE_NOT_AUTHORIZED'; END IF;
    PERFORM set_config('app.business_savings_guard_211', guard_prev, true); RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.business_instrument_id IS DISTINCT FROM OLD.business_instrument_id THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_IMMUTABLE';
  END IF;
  IF (TG_OP = 'INSERT' OR (NEW.status = 'ACTIVE' AND OLD.status IS DISTINCT FROM 'ACTIVE'))
     AND (NOT public.business_savings_enabled_211(NEW.tenant_id) OR NEW.business_instrument_id IS NULL OR NEW.max_amount IS NULL
          OR NOT public.business_savings_mandate_ok_211(NEW.tenant_id, company, NEW.business_instrument_id, NEW.loan_id, NEW.max_amount, NEW.currency)) THEN
    RAISE EXCEPTION 'BUSINESS_SAVINGS_MANDATE_NOT_AUTHORIZED';
  END IF;
  PERFORM set_config('app.business_savings_guard_211', guard_prev, true); RETURN NEW;
END $$;
CREATE TRIGGER business_savings_mandate_guard_211 BEFORE INSERT OR UPDATE ON public.customer_account_autodebit_mandates
  FOR EACH ROW EXECUTE FUNCTION public.business_savings_mandate_guard_211();

-- Devolución de fondos al cerrar una cuenta de empresa: la solicitud de entrega queda pendiente de
-- aprobación de otra persona aunque el producto no fije umbral. Solo con el acto ACCOUNT_CLOSE solicitado en la
-- misma transacción y por el mismo importe; las cuentas de personas conservan la regla del producto.
CREATE FUNCTION public.business_savings_close_approval_211(t uuid, account uuid, amount numeric)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.business_savings_company_holder_211(t, account) IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.business_savings_authorizations a WHERE a.tenant_id = t AND a.account_id = account
       AND a.act = 'ACCOUNT_CLOSE' AND a.stage = 'REQUEST' AND a.amount = business_savings_close_approval_211.amount AND a.created_txid = pg_current_xact_id())
$$;
CREATE OR REPLACE FUNCTION customer_account_withdrawal_insert_guard_164() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account record;
  policy record;
  hold record;
BEGIN
  NEW.version := 1;
  NEW.requested_at := CURRENT_TIMESTAMP;
  SELECT a.id, a.currency, a.branch_id INTO account FROM public.customer_accounts a
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id;
  IF account.id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF account.currency <> NEW.currency THEN RAISE EXCEPTION 'ACCOUNT_MOVEMENT_CURRENCY_MISMATCH'; END IF;
  IF account.branch_id <> NEW.account_branch_id THEN RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_CASH_MISMATCH'; END IF;
  PERFORM public.customer_account_withdrawal_actor_check_164(NEW.tenant_id, NEW.account_id, NEW.client_id, NEW.requested_by);
  SELECT * INTO policy FROM public.customer_account_withdrawal_policy_164(NEW.tenant_id, NEW.account_id);
  IF policy.per_operation IS NOT NULL AND NEW.amount > policy.per_operation THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_LIMIT_EXCEEDED';
  END IF;
  -- La aprobación la decide el producto: ni solicitudes innecesarias ni retiros
  -- directos por encima del umbral.
  -- 211: el cierre de una cuenta de empresa siempre exige aprobación independiente de la devolución.
  IF NOT ((NEW.requires_approval = (policy.threshold IS NOT NULL AND NEW.amount >= policy.threshold)
           AND NEW.approval_threshold IS NOT DISTINCT FROM (CASE WHEN NEW.requires_approval THEN policy.threshold END))
          OR (NEW.requires_approval AND NEW.approval_threshold IS NOT DISTINCT FROM policy.threshold
              AND public.business_savings_close_approval_211(NEW.tenant_id, NEW.account_id, NEW.amount))) THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_APPROVAL_REQUIRED';
  END IF;
  IF NEW.decided_by IS NOT NULL OR NEW.closed_by IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
  END IF;
  IF NEW.status = 'PENDING_APPROVAL' THEN
    IF NEW.expires_at <= CURRENT_TIMESTAMP OR NEW.executed_by IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
    END IF;
    -- La reserva operativa de este retiro: mismos fondos, mismo vencimiento.
    SELECT h.* INTO hold FROM public.customer_account_holds h WHERE h.tenant_id = NEW.tenant_id AND h.id = NEW.hold_id;
    IF hold.id IS NULL OR hold.kind <> 'OPERATIONAL' OR hold.status <> 'ACTIVE' OR hold.account_id <> NEW.account_id
       OR hold.amount <> NEW.amount OR hold.currency <> NEW.currency OR hold.source_type <> 'customer_account_withdrawal'
       OR hold.source_id IS DISTINCT FROM NEW.id OR hold.expires_at IS DISTINCT FROM NEW.expires_at
       OR hold.created_by <> NEW.requested_by THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_RESERVE_MISMATCH';
    END IF;
  ELSIF NEW.status = 'EXECUTED' THEN
    -- Retiro directo: quien lo registra es quien entrega el efectivo.
    IF NEW.requires_approval OR NEW.executed_by IS DISTINCT FROM NEW.requested_by THEN
      RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
    END IF;
    NEW.executed_at := CURRENT_TIMESTAMP;
    PERFORM public.customer_account_withdrawal_execution_check_164(NEW);
  ELSE
    RAISE EXCEPTION 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID';
  END IF;
  RETURN NEW;
END $$;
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
    -- 211: el cierre de una cuenta de empresa siempre exige aprobación independiente de la devolución.
    IF NOT ((NEW.requires_approval = (po.threshold IS NOT NULL AND NEW.amount >= po.threshold)
             AND NEW.approval_threshold IS NOT DISTINCT FROM (CASE WHEN NEW.requires_approval THEN po.threshold END))
            OR (NEW.requires_approval AND NEW.approval_threshold IS NOT DISTINCT FROM po.threshold
                AND public.business_savings_close_approval_211(NEW.tenant_id, NEW.origin_account_id, NEW.amount))) THEN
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

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['business_savings_account_links','business_savings_authorizations'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
    EXECUTE format('CREATE POLICY company_scope_211 ON public.%I AS RESTRICTIVE USING (public.rls_client_visible_205(tenant_id, client_id))', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.business_savings_guard_211()',
      t || '_no_truncate_211', t);
  END LOOP;
END $$;

INSERT INTO public.schema_migrations(version, name) VALUES (211, 'business_savings_operations');
\endif
COMMIT;
