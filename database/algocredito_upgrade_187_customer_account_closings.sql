-- migration-window: maintenance
-- Cierre de cuentas con saldo en un paso (187).
--
-- Autorización del propietario (2026-11-10): solo el retiro o la transferencia con
-- que se cierra una cuenta puede llevarla por debajo del saldo mínimo de su producto,
-- hasta 0.00. Antes de esta versión una cuenta con saldo mínimo no podía vaciarse ni,
-- por tanto, cerrarse (la guarda 162 rechaza cualquier débito por debajo del mínimo
-- y el cierre exige saldo 0.00).
--
-- Un cierre deja su registro en customer_account_closings. El mínimo deja de exigirse
-- solo mientras ese cierre está en curso en la misma transacción (PROCESSING, que
-- nunca llega al COMMIT) o pendiente de aprobación con su reserva vigente por todo el
-- saldo (PENDING). Al COMMIT, un cierre COMPLETED exige la cuenta CLOSED y uno PENDING
-- exige que su reserva cubra exactamente todo el saldo. No cambia importes, asientos,
-- retiros, transferencias, intereses ni las demás reglas del subledger.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$
BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version=187) THEN RETURN; END IF;

 CREATE TABLE customer_account_closings (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  currency char(3) NOT NULL,
  -- Cómo se entrega el saldo: en caja, a otra cuenta del titular o sin saldo que entregar.
  method varchar(10) NOT NULL CHECK (method IN ('CASH','TRANSFER','NONE')),
  destination_account_id uuid,
  amount numeric(18,2) NOT NULL CHECK (amount >= 0),
  requires_approval boolean NOT NULL,
  status varchar(12) NOT NULL CHECK (status IN ('PROCESSING','PENDING','COMPLETED','CANCELLED')),
  withdrawal_id uuid,
  transfer_id uuid,
  hold_id uuid,
  interest_posting_id uuid,
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) >= 3),
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL,
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_by uuid REFERENCES users(id),
  completed_at timestamptz,
  cancelled_by uuid REFERENCES users(id),
  cancelled_at timestamptz,
  cancel_reason varchar(1000),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  -- Diferida: la comprobación no bloquea la cuenta antes que la jornada de caja y el
  -- período contable (mismo orden que el retiro y la transferencia).
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, destination_account_id) REFERENCES customer_accounts(tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  FOREIGN KEY (tenant_id, withdrawal_id) REFERENCES customer_account_withdrawals(tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, transfer_id) REFERENCES customer_account_transfers(tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, hold_id) REFERENCES customer_account_holds(tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK ((method = 'TRANSFER') = (destination_account_id IS NOT NULL)),
  CHECK (destination_account_id IS NULL OR destination_account_id <> account_id),
  CHECK (withdrawal_id IS NULL OR method = 'CASH'),
  CHECK (transfer_id IS NULL OR method = 'TRANSFER'),
  CHECK (method <> 'NONE' OR (amount = 0 AND NOT requires_approval)),
  CHECK (NOT requires_approval OR status <> 'PENDING' OR hold_id IS NOT NULL),
  CHECK ((status = 'COMPLETED') = (completed_by IS NOT NULL AND completed_at IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL))
 );
 CREATE UNIQUE INDEX customer_account_closings_key_187 ON customer_account_closings(tenant_id, idempotency_key);
 -- Un solo cierre abierto por cuenta.
 CREATE UNIQUE INDEX customer_account_closings_open_187 ON customer_account_closings(tenant_id, account_id)
   WHERE status IN ('PROCESSING','PENDING');
 CREATE INDEX customer_account_closings_account_187 ON customer_account_closings(tenant_id, account_id, requested_at DESC);
 CREATE INDEX customer_account_closings_pending_187 ON customer_account_closings(tenant_id, requested_at) WHERE status = 'PENDING';
 CREATE INDEX customer_account_closings_withdrawal_187 ON customer_account_closings(tenant_id, withdrawal_id) WHERE withdrawal_id IS NOT NULL;
 CREATE INDEX customer_account_closings_transfer_187 ON customer_account_closings(tenant_id, transfer_id) WHERE transfer_id IS NOT NULL;

 ALTER TABLE customer_account_closings ENABLE ROW LEVEL SECURITY;
 ALTER TABLE customer_account_closings FORCE ROW LEVEL SECURITY;
 CREATE POLICY tenant_isolation ON customer_account_closings
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
 CREATE POLICY branch_scope_restriction_187 ON customer_account_closings
  AS RESTRICTIVE
  USING (
    (SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
    OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
    OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[])
  )
  WITH CHECK (
    (SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
    OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
    OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[])
  );

 INSERT INTO schema_migrations(version,name) VALUES(187,'Customer account closing with balance in one step');
END $upgrade$;

-- Saldo mínimo de la versión del producto de la cuenta. Desde 187 no se exige solo
-- mientras su cierre está en curso: en la propia transacción (PROCESSING) o pendiente
-- de aprobación con su reserva vigente, que cubre todo el saldo (PENDING).
CREATE OR REPLACE FUNCTION customer_account_minimum_balance_162(p_tenant uuid, p_account uuid)
RETURNS numeric LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM public.customer_account_closings c
            WHERE c.tenant_id = p_tenant AND c.account_id = p_account
              AND (c.status = 'PROCESSING'
                   OR (c.status = 'PENDING' AND EXISTS (
                         SELECT 1 FROM public.customer_account_holds h
                          WHERE h.tenant_id = c.tenant_id AND h.id = c.hold_id AND h.status = 'ACTIVE'
                            AND (h.expires_at IS NULL OR h.expires_at > CURRENT_TIMESTAMP)))))
         THEN 0::numeric(20,2)
         ELSE COALESCE(v.min_balance, 0)::numeric(20,2) END
    FROM public.customer_accounts a
    JOIN public.account_product_versions v ON v.tenant_id = a.tenant_id AND v.id = a.product_version_id
   WHERE a.tenant_id = p_tenant AND a.id = p_account
$$;

-- Identidad fija, transiciones válidas y ningún borrado.
CREATE OR REPLACE FUNCTION customer_account_closing_guard_187() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE account record;
BEGIN
 IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_CLOSING_IMMUTABLE'; END IF;
 IF TG_OP = 'INSERT' THEN
  IF NEW.status <> 'PROCESSING' OR NEW.version <> 1 OR NEW.completed_by IS NOT NULL OR NEW.cancelled_by IS NOT NULL
     OR NEW.withdrawal_id IS NOT NULL OR NEW.transfer_id IS NOT NULL OR NEW.hold_id IS NOT NULL THEN
   RAISE EXCEPTION 'ACCOUNT_CLOSING_TRANSITION_INVALID';
  END IF;
  SELECT a.status, a.branch_id, a.currency INTO account FROM public.customer_accounts a
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id;
  IF account.status IS NULL THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF account.status NOT IN ('ACTIVE','SUSPENDED') THEN RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE'; END IF;
  IF account.branch_id <> NEW.branch_id OR account.currency <> NEW.currency THEN
   RAISE EXCEPTION 'ACCOUNT_CLOSING_ACCOUNT_MISMATCH';
  END IF;
  IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.requested_by) THEN
   RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
  END IF;
  NEW.requested_at := CURRENT_TIMESTAMP;
  RETURN NEW;
 END IF;
 IF OLD.status IN ('COMPLETED','CANCELLED') THEN RAISE EXCEPTION 'ACCOUNT_CLOSING_IMMUTABLE'; END IF;
 IF (NEW.id, NEW.tenant_id, NEW.account_id, NEW.branch_id, NEW.currency, NEW.method, NEW.destination_account_id,
     NEW.amount, NEW.requires_approval, NEW.reason, NEW.idempotency_key, NEW.request_fingerprint, NEW.requested_by,
     NEW.requested_at, NEW.interest_posting_id)
    IS DISTINCT FROM
    (OLD.id, OLD.tenant_id, OLD.account_id, OLD.branch_id, OLD.currency, OLD.method, OLD.destination_account_id,
     OLD.amount, OLD.requires_approval, OLD.reason, OLD.idempotency_key, OLD.request_fingerprint, OLD.requested_by,
     OLD.requested_at, OLD.interest_posting_id) THEN
  RAISE EXCEPTION 'ACCOUNT_CLOSING_IMMUTABLE';
 END IF;
 -- La operación de entrega y su reserva se fijan una vez, mientras el cierre está en curso.
 IF (OLD.withdrawal_id IS NOT NULL AND NEW.withdrawal_id IS DISTINCT FROM OLD.withdrawal_id)
    OR (OLD.transfer_id IS NOT NULL AND NEW.transfer_id IS DISTINCT FROM OLD.transfer_id)
    OR (OLD.hold_id IS NOT NULL AND NEW.hold_id IS DISTINCT FROM OLD.hold_id)
    OR (OLD.status <> 'PROCESSING' AND (NEW.withdrawal_id, NEW.transfer_id, NEW.hold_id)
          IS DISTINCT FROM (OLD.withdrawal_id, OLD.transfer_id, OLD.hold_id)) THEN
  RAISE EXCEPTION 'ACCOUNT_CLOSING_IMMUTABLE';
 END IF;
 IF NEW.version <> OLD.version + 1 THEN RAISE EXCEPTION 'ACCOUNT_CLOSING_TRANSITION_INVALID'; END IF;
 IF NOT ((OLD.status = 'PROCESSING' AND NEW.status IN ('PENDING','COMPLETED'))
      OR (OLD.status = 'PENDING' AND NEW.status IN ('PROCESSING','COMPLETED','CANCELLED'))) THEN
  RAISE EXCEPTION 'ACCOUNT_CLOSING_TRANSITION_INVALID';
 END IF;
 IF NEW.status = 'PENDING' AND NOT NEW.requires_approval THEN
  RAISE EXCEPTION 'ACCOUNT_CLOSING_TRANSITION_INVALID';
 END IF;
 IF NEW.status = 'COMPLETED' THEN
  IF NOT EXISTS (SELECT 1 FROM public.customer_accounts a WHERE a.tenant_id = NEW.tenant_id
                  AND a.id = NEW.account_id AND a.status = 'CLOSED') THEN
   RAISE EXCEPTION 'ACCOUNT_CLOSING_ACCOUNT_OPEN';
  END IF;
  NEW.completed_at := CURRENT_TIMESTAMP;
 ELSIF NEW.status = 'CANCELLED' THEN
  NEW.cancelled_at := CURRENT_TIMESTAMP;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_closing_guard_187 ON customer_account_closings;
CREATE TRIGGER customer_account_closing_guard_187 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_closings
 FOR EACH ROW EXECUTE FUNCTION customer_account_closing_guard_187();

-- Al COMMIT: ningún cierre queda en curso; uno completado tiene la cuenta cerrada y uno
-- pendiente reserva exactamente todo el saldo con su propia reserva, sin otras.
CREATE OR REPLACE FUNCTION customer_account_closing_complete_187() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE c record; hold record; ledger numeric; others integer;
BEGIN
 SELECT * INTO c FROM public.customer_account_closings WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
 IF c.status = 'PROCESSING' THEN RAISE EXCEPTION 'ACCOUNT_CLOSING_INCOMPLETE'; END IF;
 IF c.status = 'COMPLETED' AND NOT EXISTS (SELECT 1 FROM public.customer_accounts a
      WHERE a.tenant_id = c.tenant_id AND a.id = c.account_id AND a.status = 'CLOSED') THEN
  RAISE EXCEPTION 'ACCOUNT_CLOSING_ACCOUNT_OPEN';
 END IF;
 IF c.status = 'PENDING' AND TG_OP = 'UPDATE' AND OLD.status = 'PROCESSING' THEN
  IF (c.withdrawal_id IS NULL) = (c.transfer_id IS NULL) THEN RAISE EXCEPTION 'ACCOUNT_CLOSING_INCOMPLETE'; END IF;
  SELECT h.* INTO hold FROM public.customer_account_holds h WHERE h.tenant_id = c.tenant_id AND h.id = c.hold_id;
  ledger := public.customer_account_ledger_balance_162(c.tenant_id, c.account_id);
  SELECT count(*) INTO others FROM public.customer_account_holds h
   WHERE h.tenant_id = c.tenant_id AND h.account_id = c.account_id AND h.status = 'ACTIVE' AND h.id <> c.hold_id;
  IF hold.id IS NULL OR hold.account_id <> c.account_id OR hold.kind <> 'OPERATIONAL' OR hold.status <> 'ACTIVE'
     OR hold.amount <> c.amount OR hold.amount <> ledger OR others > 0
     OR hold.source_id IS DISTINCT FROM COALESCE(c.withdrawal_id, c.transfer_id) THEN
   RAISE EXCEPTION 'ACCOUNT_CLOSING_RESERVE_MISMATCH';
  END IF;
 END IF;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_closing_complete_187 ON customer_account_closings;
CREATE CONSTRAINT TRIGGER customer_account_closing_complete_187 AFTER INSERT OR UPDATE ON customer_account_closings
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_account_closing_complete_187();
COMMIT;
