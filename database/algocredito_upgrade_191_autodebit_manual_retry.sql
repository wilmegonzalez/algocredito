-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
DO $$ DECLARE constraint_name text; BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version=191) THEN RETURN; END IF;
 ALTER TABLE customer_account_autodebit_executions ADD COLUMN manual_retry_used boolean NOT NULL DEFAULT false;
 FOR constraint_name IN SELECT conname FROM pg_constraint WHERE conrelid='customer_account_autodebit_executions'::regclass AND contype='c'
  AND pg_get_constraintdef(oid) LIKE '%attempts >= 0%' LOOP
  EXECUTE format('ALTER TABLE customer_account_autodebit_executions DROP CONSTRAINT %I',constraint_name);
 END LOOP;
 ALTER TABLE customer_account_autodebit_executions ADD CONSTRAINT autodebit_attempt_budget_191
  CHECK(attempts BETWEEN 0 AND max_attempts + CASE WHEN manual_retry_used THEN 1 ELSE 0 END);
 ALTER TABLE customer_account_autodebit_attempts DROP CONSTRAINT customer_account_autodebit_attempts_attempt_no_check;
 ALTER TABLE customer_account_autodebit_attempts ADD CONSTRAINT autodebit_attempt_number_191 CHECK(attempt_no BETWEEN 1 AND 11);
 CREATE TABLE customer_account_autodebit_manual_retries(
  tenant_id uuid NOT NULL, execution_id uuid NOT NULL, branch_id uuid NOT NULL, requested_by uuid NOT NULL,
  idempotency_key uuid NOT NULL, reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
  expected_version integer NOT NULL CHECK(expected_version>0), attempt_no integer NOT NULL CHECK(attempt_no BETWEEN 1 AND 11),
  requested_at timestamptz NOT NULL DEFAULT current_timestamp,
  PRIMARY KEY(tenant_id,execution_id), UNIQUE(tenant_id,idempotency_key),
  FOREIGN KEY(tenant_id,execution_id) REFERENCES customer_account_autodebit_executions(tenant_id,id),
  FOREIGN KEY(tenant_id,requested_by) REFERENCES memberships(tenant_id,user_id));
 ALTER TABLE customer_account_autodebit_manual_retries ENABLE ROW LEVEL SECURITY;
 ALTER TABLE customer_account_autodebit_manual_retries FORCE ROW LEVEL SECURITY;
 CREATE POLICY tenant_isolation ON customer_account_autodebit_manual_retries
 USING(tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
 CREATE POLICY manual_branch_191 ON customer_account_autodebit_manual_retries AS RESTRICTIVE
 USING((SELECT coalesce(nullif(current_setting('app.branch_scope_enabled',true),''),'false')<>'true')
 OR (SELECT coalesce(nullif(current_setting('app.branch_all',true),''),'false')='true')
 OR branch_id=ANY((SELECT coalesce(string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[],'{}'::uuid[]))::uuid[]));
 INSERT INTO schema_migrations(version,name) VALUES(191,'Controlled single manual autodebit retry');
END $$;
CREATE OR REPLACE FUNCTION autodebit_manual_actor_191(p_tenant uuid,p_actor uuid,p_account uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE permissions text[]; BEGIN
 SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) INTO permissions
 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
 WHERE m.tenant_id=p_tenant AND m.user_id=p_actor AND m.is_active AND u.is_active FOR SHARE OF m,u;
 IF permissions IS NULL OR NOT (permissions && ARRAY['*','accounts.*','accounts.autodebit.*','accounts.autodebit.approve'])
 OR NOT (permissions && ARRAY['*','accounts.*','accounts.loan-payments.*','accounts.loan-payments.create']) THEN
 RAISE EXCEPTION 'AUTODEBIT_MANUAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
 PERFORM public.customer_account_loan_payment_actor_check_170(p_tenant,p_account,p_actor,true);
END $$;
CREATE OR REPLACE FUNCTION autodebit_manual_request_guard_191() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE x record; m record; clock record; BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'AUTODEBIT_MANUAL_IMMUTABLE'; END IF;
 SELECT * INTO x FROM public.customer_account_autodebit_executions WHERE tenant_id=NEW.tenant_id AND id=NEW.execution_id;
 SELECT * INTO m FROM public.customer_account_autodebit_mandates WHERE tenant_id=x.tenant_id AND id=x.mandate_id;
 SELECT s.enabled, to_char(CURRENT_TIMESTAMP AT TIME ZONE o.timezone,'HH24:MI') AS local_time,
  s.window_start,s.window_end INTO clock FROM public.organizations o
 JOIN public.customer_account_autodebit_settings s ON s.tenant_id=o.id WHERE o.id=NEW.tenant_id;
 IF x.id IS NULL OR x.status<>'FAILED' OR x.manual_retry_used OR x.version<>NEW.expected_version
 OR NEW.attempt_no<>x.attempts+1 OR NEW.branch_id<>m.branch_id OR m.status<>'ACTIVE'
 OR m.start_date>public.customer_account_autodebit_today_171(NEW.tenant_id)
 OR m.end_date<public.customer_account_autodebit_today_171(NEW.tenant_id)
 OR NOT (x.last_outcome='INSUFFICIENT_FUNDS' OR (x.last_outcome='TECHNICAL_ERROR' AND x.last_detail IN ('55P03','40P01')))
 OR clock.enabled IS DISTINCT FROM true OR clock.local_time::time<clock.window_start OR clock.local_time::time>=clock.window_end
 OR NOT EXISTS(SELECT 1 FROM public.customer_account_autodebit_attempts a WHERE a.tenant_id=x.tenant_id AND a.execution_id=x.id
 AND a.attempt_no=x.attempts AND a.attempted_at+make_interval(mins=>x.retry_interval_minutes)<=CURRENT_TIMESTAMP)
 OR NOT EXISTS(SELECT 1 FROM public.installments i WHERE i.tenant_id=x.tenant_id AND i.loan_id=x.loan_id
 AND i.is_active AND i.due_date=x.obligation_due_date AND i.status<>'PAID') THEN
 RAISE EXCEPTION 'AUTODEBIT_MANUAL_NOT_ELIGIBLE' USING ERRCODE='23514'; END IF;
 PERFORM public.autodebit_manual_actor_191(NEW.tenant_id,NEW.requested_by,x.account_id);
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS autodebit_manual_guard_191 ON customer_account_autodebit_manual_retries;
CREATE TRIGGER autodebit_manual_guard_191 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_autodebit_manual_retries
 FOR EACH ROW EXECUTE FUNCTION autodebit_manual_request_guard_191();
DROP TRIGGER IF EXISTS autodebit_manual_truncate_191 ON customer_account_autodebit_manual_retries;
CREATE TRIGGER autodebit_manual_truncate_191 BEFORE TRUNCATE ON customer_account_autodebit_manual_retries
 FOR EACH STATEMENT EXECUTE FUNCTION autodebit_manual_request_guard_191();
CREATE OR REPLACE FUNCTION customer_account_autodebit_execution_guard_171() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE m record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.manual_retry_used THEN RAISE EXCEPTION 'AUTODEBIT_MANUAL_INVALID'; END IF;
    SELECT * INTO m FROM public.customer_account_autodebit_mandates WHERE tenant_id = NEW.tenant_id AND id = NEW.mandate_id;
    IF m.id IS NULL OR m.status <> 'ACTIVE' OR m.loan_id <> NEW.loan_id OR m.account_id <> NEW.account_id
       OR NEW.obligation_due_date < m.start_date OR (m.end_date IS NOT NULL AND NEW.obligation_due_date > m.end_date) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_MANDATE_INACTIVE';
    END IF;
    IF NEW.status <> 'SCHEDULED' OR NEW.attempts <> 0 OR NEW.version <> 1 OR NEW.loan_payment_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID';
    END IF;
    NEW.created_at := CURRENT_TIMESTAMP; NEW.updated_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.mandate_id, NEW.loan_id, NEW.account_id, NEW.obligation_due_date, NEW.scheduled_for,
      NEW.max_attempts, NEW.retry_interval_minutes, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.mandate_id, OLD.loan_id, OLD.account_id, OLD.obligation_due_date,
      OLD.scheduled_for, OLD.max_attempts, OLD.retry_interval_minutes, OLD.created_at) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE';
  END IF;
  IF NEW.manual_retry_used IS DISTINCT FROM OLD.manual_retry_used AND NOT
    (NOT OLD.manual_retry_used AND NEW.manual_retry_used AND OLD.status='FAILED' AND NEW.status='RETRY_PENDING') THEN
    RAISE EXCEPTION 'AUTODEBIT_MANUAL_INVALID';
  END IF;
  IF OLD.status='FAILED' AND NEW.status='RETRY_PENDING' THEN
    IF OLD.manual_retry_used OR NOT NEW.manual_retry_used OR NEW.attempts<>OLD.attempts OR NEW.version<>OLD.version+1
      OR (NEW.loan_payment_id,NEW.payment_id,NEW.amount,NEW.last_outcome,NEW.last_detail) IS DISTINCT FROM
         (OLD.loan_payment_id,OLD.payment_id,OLD.amount,OLD.last_outcome,OLD.last_detail)
      OR NOT EXISTS(SELECT 1 FROM public.customer_account_autodebit_manual_retries r WHERE r.tenant_id=NEW.tenant_id
        AND r.execution_id=NEW.id AND r.expected_version=OLD.version AND r.attempt_no=OLD.attempts+1) THEN
      RAISE EXCEPTION 'AUTODEBIT_MANUAL_INVALID';
    END IF;
    NEW.updated_at:=CURRENT_TIMESTAMP; RETURN NEW;
  END IF;
  IF NEW.version <> OLD.version + 1 THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID'; END IF;
  IF OLD.status = 'SUCCEEDED' AND NEW.status = 'REVERSED' THEN
    IF NEW.attempts <> OLD.attempts OR (NEW.loan_payment_id, NEW.payment_id, NEW.receipt_number, NEW.voucher_number, NEW.amount)
       IS DISTINCT FROM (OLD.loan_payment_id, OLD.payment_id, OLD.receipt_number, OLD.voucher_number, OLD.amount) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_IMMUTABLE';
    END IF;
  ELSIF OLD.status IN ('SCHEDULED','RETRY_PENDING')
        AND NEW.status IN ('RETRY_PENDING','SUCCEEDED','NOTHING_DUE','FAILED','CANCELLED') THEN
    -- Cada salida de un estado abierto es un intento registrado.
    IF NEW.attempts <> OLD.attempts + 1 THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID'; END IF;
    IF NEW.status = 'RETRY_PENDING' AND NEW.attempts >= NEW.max_attempts THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ATTEMPTS_EXHAUSTED';
    END IF;
    IF NEW.status <> 'SUCCEEDED' AND NEW.loan_payment_id IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID'; END IF;
    IF NEW.status NOT IN ('RETRY_PENDING') THEN NEW.completed_at := CURRENT_TIMESTAMP; END IF;
  ELSE
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID';
  END IF;
  NEW.updated_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION autodebit_manual_complete_191() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.customer_account_autodebit_executions x
 JOIN public.customer_account_autodebit_attempts a ON a.tenant_id=x.tenant_id AND a.execution_id=x.id AND a.attempt_no=NEW.attempt_no
 WHERE x.tenant_id=NEW.tenant_id AND x.id=NEW.execution_id AND x.manual_retry_used AND x.attempts=NEW.attempt_no
 AND x.status NOT IN ('SCHEDULED','RETRY_PENDING')) THEN RAISE EXCEPTION 'AUTODEBIT_MANUAL_INCOMPLETE'; END IF;
 RETURN NULL; END $$;
DROP TRIGGER IF EXISTS autodebit_manual_complete_191 ON customer_account_autodebit_manual_retries;
CREATE CONSTRAINT TRIGGER autodebit_manual_complete_191 AFTER INSERT ON customer_account_autodebit_manual_retries
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION autodebit_manual_complete_191();
CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_191() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 PERFORM customer_accounts_schema_contract_190();
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='customer_account_autodebit_manual_retries'::regclass AND relrowsecurity AND relforcerowsecurity)
 THEN RAISE EXCEPTION 'AUTODEBIT191_CONTRACT'; END IF; END $$;
COMMIT;
