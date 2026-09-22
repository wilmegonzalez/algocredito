-- AlgoCredito 106: autoridad exclusiva y ledger S2S. No migra tenants.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE subscriptions ADD COLUMN billing_authority varchar(20) NOT NULL DEFAULT 'LOCAL_LEGACY';
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_billing_authority_106
  CHECK (billing_authority IN ('LOCAL_LEGACY', 'ALGOBACK'));
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_authority_identity_106
  UNIQUE (tenant_id, id, billing_authority);

CREATE TABLE algoback_tenant_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  algoback_tenant_id bigint,
  external_reference uuid NOT NULL,
  provisioning_status varchar(32) NOT NULL DEFAULT 'PENDING',
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_retry_at timestamptz,
  last_error_code varchar(80),
  last_synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT algoback_tenant_links_tenant_106 UNIQUE (tenant_id),
  CONSTRAINT algoback_tenant_links_identity_106 UNIQUE (tenant_id, id),
  CONSTRAINT algoback_tenant_links_external_id_106 UNIQUE (algoback_tenant_id),
  CONSTRAINT algoback_tenant_links_reference_106 UNIQUE (external_reference),
  CONSTRAINT algoback_tenant_links_positive_id_106 CHECK (algoback_tenant_id > 0),
  CONSTRAINT algoback_tenant_links_status_106 CHECK (provisioning_status IN
    ('PENDING','IN_PROGRESS','LINKED','WAITING_FISCAL_ID','FAILED_RETRYABLE',
     'FAILED_TERMINAL','RECONCILIATION_REQUIRED')),
  CONSTRAINT algoback_tenant_links_linked_106 CHECK
    (provisioning_status <> 'LINKED' OR algoback_tenant_id IS NOT NULL),
  CONSTRAINT algoback_tenant_links_error_106 CHECK
    (last_error_code IS NULL OR last_error_code ~ '^[A-Z][A-Z0-9_]{0,79}$')
);

CREATE TABLE algoback_subscription_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  tenant_link_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  billing_authority varchar(20) NOT NULL DEFAULT 'ALGOBACK',
  algoback_subscription_id bigint NOT NULL,
  external_reference uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT algoback_subscription_links_tenant_fk_106 FOREIGN KEY (tenant_id, tenant_link_id)
    REFERENCES algoback_tenant_links(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT algoback_subscription_links_authority_fk_106
    FOREIGN KEY (tenant_id, subscription_id, billing_authority)
    REFERENCES subscriptions(tenant_id, id, billing_authority) ON DELETE RESTRICT,
  CONSTRAINT algoback_subscription_links_authority_106 CHECK (billing_authority = 'ALGOBACK'),
  CONSTRAINT algoback_subscription_links_positive_id_106 CHECK (algoback_subscription_id > 0),
  CONSTRAINT algoback_subscription_links_identity_106 UNIQUE (tenant_id, id),
  CONSTRAINT algoback_subscription_links_subscription_106 UNIQUE (tenant_id, subscription_id),
  CONSTRAINT algoback_subscription_links_external_id_106 UNIQUE (algoback_subscription_id),
  CONSTRAINT algoback_subscription_links_reference_106 UNIQUE (external_reference)
);

CREATE TABLE algoback_operations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  tenant_link_id uuid,
  subscription_link_id uuid,
  command varchar(40) NOT NULL,
  fingerprint char(64) NOT NULL,
  idempotency_key uuid,
  status varchar(32) NOT NULL DEFAULT 'PENDING',
  attempts integer NOT NULL DEFAULT 0,
  correlation_id uuid NOT NULL,
  last_http_status smallint,
  last_error_code varchar(80),
  -- Referencias tipadas: nunca JSON libre, cuerpos remotos ni mensajes crudos.
  result_tenant_id bigint,
  result_subscription_id bigint,
  result_payment_id bigint,
  result_outcome varchar(20),
  started_at timestamptz,
  finished_at timestamptz,
  next_retry_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT algoback_operations_tenant_fk_106 FOREIGN KEY (tenant_id, tenant_link_id)
    REFERENCES algoback_tenant_links(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT algoback_operations_subscription_fk_106 FOREIGN KEY (tenant_id, subscription_link_id)
    REFERENCES algoback_subscription_links(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT algoback_operations_identity_106 UNIQUE (tenant_id, id),
  CONSTRAINT algoback_operations_idempotency_106 UNIQUE (idempotency_key),
  CONSTRAINT algoback_operations_command_106 CHECK (command IN
    ('CREATE_CUSTOMER','CHARGE_SUBSCRIPTION','MARK_PAID','VOID_MANUAL_PAYMENT','CARD_REFUND')),
  CONSTRAINT algoback_operations_money_key_106 CHECK
    ((command IN ('CHARGE_SUBSCRIPTION','MARK_PAID','VOID_MANUAL_PAYMENT')) = (idempotency_key IS NOT NULL)),
  CONSTRAINT algoback_operations_fingerprint_106 CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  CONSTRAINT algoback_operations_status_106 CHECK (status IN
    ('PENDING','IN_FLIGHT','SUCCEEDED','FAILED_RETRYABLE','FAILED_TERMINAL','RECONCILIATION_REQUIRED')),
  CONSTRAINT algoback_operations_attempts_106 CHECK (attempts >= 0),
  CONSTRAINT algoback_operations_http_status_106 CHECK (last_http_status BETWEEN 100 AND 599),
  CONSTRAINT algoback_operations_error_106 CHECK
    (last_error_code IS NULL OR last_error_code ~ '^[A-Z][A-Z0-9_]{0,79}$'),
  CONSTRAINT algoback_operations_results_106 CHECK
    ((result_tenant_id IS NULL OR result_tenant_id > 0)
     AND (result_subscription_id IS NULL OR result_subscription_id > 0)
     AND (result_payment_id IS NULL OR result_payment_id > 0)
     AND (result_outcome IS NULL OR result_outcome IN ('APPROVED','DECLINED','VOIDED','CREATED'))),
  CONSTRAINT algoback_operations_finished_106 CHECK
    ((status IN ('SUCCEEDED','FAILED_TERMINAL','RECONCILIATION_REQUIRED')) = (finished_at IS NOT NULL))
);
CREATE INDEX algoback_operations_tenant_recent_106 ON algoback_operations(tenant_id, created_at DESC);
CREATE INDEX algoback_operations_retry_106 ON algoback_operations(tenant_id, next_retry_at)
  WHERE status = 'FAILED_RETRYABLE';

CREATE FUNCTION protect_algoback_operation_identity_106() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id,NEW.tenant_id,NEW.command,NEW.fingerprint,NEW.idempotency_key,
         NEW.tenant_link_id,NEW.subscription_link_id,NEW.correlation_id)
     IS DISTINCT FROM
     ROW(OLD.id,OLD.tenant_id,OLD.command,OLD.fingerprint,OLD.idempotency_key,
         OLD.tenant_link_id,OLD.subscription_link_id,OLD.correlation_id) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='ALGOBACK_OPERATION_IDENTITY_IMMUTABLE';
  END IF;
  IF OLD.status IN ('SUCCEEDED','FAILED_TERMINAL','RECONCILIATION_REQUIRED')
     AND ROW(NEW.status,NEW.result_tenant_id,NEW.result_subscription_id,NEW.result_payment_id,NEW.result_outcome)
       IS DISTINCT FROM ROW(OLD.status,OLD.result_tenant_id,OLD.result_subscription_id,OLD.result_payment_id,OLD.result_outcome) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='ALGOBACK_OPERATION_FINAL';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER algoback_operations_identity_106 BEFORE UPDATE ON algoback_operations
  FOR EACH ROW EXECUTE FUNCTION protect_algoback_operation_identity_106();

DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['algoback_tenant_links','algoback_subscription_links','algoback_operations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING '
      || '(tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK '
      || '(tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', table_name);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      table_name || '_updated_106', table_name);
  END LOOP;
END $$;

-- También bloquea inserts realizados por un release local anterior.
CREATE FUNCTION enforce_local_billing_authority_106() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE authority text; BEGIN
  SELECT billing_authority INTO authority FROM subscriptions WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  IF authority = 'ALGOBACK' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'LOCAL_BILLING_DISABLED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER billing_attempt_authority_106 BEFORE INSERT ON billing_charge_attempts
  FOR EACH ROW EXECUTE FUNCTION enforce_local_billing_authority_106();
CREATE TRIGGER billing_invoice_authority_106 BEFORE INSERT ON billing_invoices
  FOR EACH ROW EXECUTE FUNCTION enforce_local_billing_authority_106();
CREATE TRIGGER billing_registration_authority_106 BEFORE INSERT ON billing_card_registrations
  FOR EACH ROW EXECUTE FUNCTION enforce_local_billing_authority_106();

CREATE FUNCTION protect_billing_authority_change_106() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.billing_authority IS DISTINCT FROM OLD.billing_authority AND
    (EXISTS (SELECT 1 FROM billing_invoices WHERE tenant_id = NEW.tenant_id AND status = 'OPEN')
     OR EXISTS (SELECT 1 FROM billing_charge_attempts WHERE tenant_id = NEW.tenant_id AND status = 'PENDING')
     OR EXISTS (SELECT 1 FROM billing_card_registrations WHERE tenant_id = NEW.tenant_id AND status = 'PENDING')) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'BILLING_RECONCILIATION_REQUIRED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER subscriptions_authority_change_106 BEFORE UPDATE OF billing_authority ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION protect_billing_authority_change_106();

INSERT INTO schema_migrations(version, name) VALUES (106, 'algoback_billing_bridge');
COMMIT;
