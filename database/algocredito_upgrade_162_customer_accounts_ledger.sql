-- Cuentas de Clientes, fase 2A: subledger por cuenta, saldos derivados y
-- retenciones/reservas. Sin depósitos, retiros ni transferencias: todos los
-- tipos de movimiento monetario quedan RESERVED y exigen hecho contable, así
-- que ninguna operación monetaria es posible hasta su fase autorizada (2B/2C).
-- No se modifica ninguna tabla ni función de préstamos, pagos, caja,
-- contabilidad o recibos. Las migraciones 160/161 no se editan.
\set ON_ERROR_STOP on
BEGIN;

-- 1. Catálogo global de tipos de movimiento. Solo cambia por migración:
--    una fila RESERVED puede pasar a ENABLED (y solo eso).
CREATE TABLE IF NOT EXISTS account_movement_types (
  code varchar(32) PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]{2,31}$'),
  label varchar(80) NOT NULL,
  direction varchar(6) NOT NULL CHECK (direction IN ('CREDIT','DEBIT')),
  family varchar(12) NOT NULL CHECK (family IN ('CASH','TRANSFER','INTEREST','FEE','ADJUSTMENT')),
  status varchar(8) NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED','ENABLED')),
  requires_accounting_event boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE account_movement_types IS
  'Tipos de movimiento del subledger de Cuentas de Clientes (162). Todos RESERVED: habilitar uno exige una migración autorizada con su integración de Caja y Contabilidad.';
INSERT INTO account_movement_types(code,label,direction,family,status,requires_accounting_event) VALUES
  ('CASH_DEPOSIT','Depósito en efectivo','CREDIT','CASH','RESERVED',true),
  ('CASH_WITHDRAWAL','Retiro en efectivo','DEBIT','CASH','RESERVED',true),
  ('TRANSFER_IN','Transferencia recibida','CREDIT','TRANSFER','RESERVED',true),
  ('TRANSFER_OUT','Transferencia enviada','DEBIT','TRANSFER','RESERVED',true),
  ('INTEREST_CREDIT','Interés acreditado','CREDIT','INTEREST','RESERVED',true),
  ('FEE_DEBIT','Comisión cobrada','DEBIT','FEE','RESERVED',true)
ON CONFLICT (code) DO NOTHING;

CREATE OR REPLACE FUNCTION account_movement_type_guard_162() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_CATALOG_IMMUTABLE';
  END IF;
  IF (NEW.code, NEW.label, NEW.direction, NEW.family, NEW.requires_accounting_event, NEW.created_at)
     IS DISTINCT FROM (OLD.code, OLD.label, OLD.direction, OLD.family, OLD.requires_accounting_event, OLD.created_at)
     OR NOT (NEW.status = OLD.status OR (OLD.status = 'RESERVED' AND NEW.status = 'ENABLED')) THEN
    RAISE EXCEPTION 'ACCOUNT_CATALOG_IMMUTABLE';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS account_movement_type_guard_162 ON account_movement_types;
CREATE TRIGGER account_movement_type_guard_162 BEFORE UPDATE OR DELETE ON account_movement_types
  FOR EACH ROW EXECUTE FUNCTION account_movement_type_guard_162();
DROP TRIGGER IF EXISTS account_movement_types_no_truncate_162 ON account_movement_types;
CREATE TRIGGER account_movement_types_no_truncate_162 BEFORE TRUNCATE ON account_movement_types
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- 2. Retenciones administrativas y reservas operativas. No alteran el saldo
--    contable: solo reducen el disponible mientras están vigentes.
CREATE TABLE IF NOT EXISTS customer_account_holds (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  kind varchar(14) NOT NULL CHECK (kind IN ('ADMINISTRATIVE','OPERATIONAL')),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) >= 3),
  status varchar(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RELEASED','CONSUMED','EXPIRED')),
  expires_at timestamptz,
  source_module varchar(40) NOT NULL CHECK (source_module ~ '^[a-z][a-z0-9_.-]{1,39}$'),
  source_type varchar(60) NOT NULL CHECK (source_type ~ '^[a-z][a-z0-9_.-]{1,59}$'),
  source_id uuid,
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_by uuid,
  closed_at timestamptz,
  close_reason varchar(1000),
  consumed_movement_id uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, closed_by) REFERENCES memberships(tenant_id, user_id),
  CHECK (expires_at IS NULL OR expires_at > created_at),
  CHECK ((status = 'ACTIVE') = (closed_at IS NULL)),
  CHECK (status <> 'RELEASED' OR (closed_by IS NOT NULL AND length(btrim(COALESCE(close_reason, ''))) >= 3)),
  CHECK ((status = 'CONSUMED') = (consumed_movement_id IS NOT NULL)),
  CHECK (status <> 'CONSUMED' OR kind = 'OPERATIONAL'),
  CHECK (status <> 'EXPIRED' OR expires_at IS NOT NULL)
);
COMMENT ON TABLE customer_account_holds IS
  'Retenciones (ADMINISTRATIVE) y reservas (OPERATIONAL) de fondos (162). Reducen el disponible mientras están ACTIVE y no vencidas; nunca cambian el saldo contable.';
CREATE INDEX IF NOT EXISTS customer_account_holds_account_162
  ON customer_account_holds (tenant_id, account_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS customer_account_hold_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  hold_id uuid NOT NULL,
  account_id uuid NOT NULL,
  event_type varchar(10) NOT NULL CHECK (event_type IN ('PLACED','RELEASED','CONSUMED','EXPIRED')),
  actor_id uuid,
  reason varchar(1000),
  movement_id uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, hold_id) REFERENCES customer_account_holds(tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS customer_account_hold_events_hold_162
  ON customer_account_hold_events (tenant_id, hold_id, created_at);

-- 3. Subledger: movimientos confirmados, inmutables, con secuencia por cuenta.
--    No existe columna de saldo: todo saldo se deriva de estas filas.
CREATE TABLE IF NOT EXISTS customer_account_movements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence >= 1),
  movement_type varchar(32) NOT NULL REFERENCES account_movement_types(code),
  direction varchar(6) NOT NULL CHECK (direction IN ('CREDIT','DEBIT')),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  operational_date date NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by uuid NOT NULL,
  source_module varchar(40) NOT NULL CHECK (source_module ~ '^[a-z][a-z0-9_.-]{1,39}$'),
  source_type varchar(60) NOT NULL CHECK (source_type ~ '^[a-z][a-z0-9_.-]{1,59}$'),
  source_id uuid,
  idempotency_key uuid NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  document_references jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(document_references) = 'array' AND jsonb_array_length(document_references) <= 20),
  description varchar(500),
  correlation_id varchar(120),
  accounting_event_id uuid,
  reversal_of uuid,
  consumed_hold_id uuid,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, account_id, sequence),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, accounting_event_id) REFERENCES accounting_events(tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_of) REFERENCES customer_account_movements(tenant_id, id),
  FOREIGN KEY (tenant_id, consumed_hold_id) REFERENCES customer_account_holds(tenant_id, id),
  CHECK (reversal_of IS NULL OR consumed_hold_id IS NULL),
  CHECK (consumed_hold_id IS NULL OR direction = 'DEBIT')
);
COMMENT ON TABLE customer_account_movements IS
  'Subledger de Cuentas de Clientes (162): solo movimientos confirmados, inmutables. El saldo contable es créditos menos débitos; una corrección es un movimiento compensatorio (reversal_of).';
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_movements_one_reversal_162
  ON customer_account_movements (tenant_id, reversal_of) WHERE reversal_of IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_movements_one_consumption_162
  ON customer_account_movements (tenant_id, consumed_hold_id) WHERE consumed_hold_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS customer_account_movements_accounting_event_162
  ON customer_account_movements (tenant_id, accounting_event_id) WHERE accounting_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_account_movements_history_162
  ON customer_account_movements (tenant_id, account_id, operational_date, sequence);

ALTER TABLE customer_account_holds DROP CONSTRAINT IF EXISTS customer_account_holds_consumed_movement_162;
ALTER TABLE customer_account_holds ADD CONSTRAINT customer_account_holds_consumed_movement_162
  FOREIGN KEY (tenant_id, consumed_movement_id) REFERENCES customer_account_movements(tenant_id, id)
  DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE customer_account_hold_events DROP CONSTRAINT IF EXISTS customer_account_hold_events_movement_162;
ALTER TABLE customer_account_hold_events ADD CONSTRAINT customer_account_hold_events_movement_162
  FOREIGN KEY (tenant_id, movement_id) REFERENCES customer_account_movements(tenant_id, id)
  DEFERRABLE INITIALLY DEFERRED;

-- 4. Saldos derivados. Invoker: respetan RLS del llamador. Nunca recortan un
--    resultado negativo: una inconsistencia se ve como tal.
CREATE OR REPLACE FUNCTION customer_account_ledger_balance_162(p_tenant uuid, p_account uuid, p_as_of date DEFAULT NULL)
RETURNS numeric LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT COALESCE(sum(CASE WHEN m.direction = 'CREDIT' THEN m.amount ELSE -m.amount END), 0)::numeric(20,2)
    FROM public.customer_account_movements m
   WHERE m.tenant_id = p_tenant AND m.account_id = p_account
     AND (p_as_of IS NULL OR m.operational_date <= p_as_of)
$$;

CREATE OR REPLACE FUNCTION customer_account_held_balance_162(p_tenant uuid, p_account uuid, p_exclude_hold uuid DEFAULT NULL)
RETURNS numeric LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT COALESCE(sum(h.amount), 0)::numeric(20,2)
    FROM public.customer_account_holds h
   WHERE h.tenant_id = p_tenant AND h.account_id = p_account AND h.status = 'ACTIVE'
     AND (h.expires_at IS NULL OR h.expires_at > CURRENT_TIMESTAMP)
     AND (p_exclude_hold IS NULL OR h.id <> p_exclude_hold)
$$;

CREATE OR REPLACE FUNCTION customer_account_minimum_balance_162(p_tenant uuid, p_account uuid)
RETURNS numeric LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT COALESCE(v.min_balance, 0)::numeric(20,2)
    FROM public.customer_accounts a
    JOIN public.account_product_versions v ON v.tenant_id = a.tenant_id AND v.id = a.product_version_id
   WHERE a.tenant_id = p_tenant AND a.id = p_account
$$;

-- Totales del subledger por moneda para la futura conciliación con el pasivo
-- del mayor. No lee ni escribe el mayor.
CREATE OR REPLACE FUNCTION customer_account_subledger_totals_162(p_tenant uuid)
RETURNS TABLE(currency char(3), accounts bigint, credits numeric, debits numeric, ledger numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.currency, count(DISTINCT m.account_id),
         COALESCE(sum(m.amount) FILTER (WHERE m.direction = 'CREDIT'), 0)::numeric(20,2),
         COALESCE(sum(m.amount) FILTER (WHERE m.direction = 'DEBIT'), 0)::numeric(20,2),
         COALESCE(sum(CASE WHEN m.direction = 'CREDIT' THEN m.amount ELSE -m.amount END), 0)::numeric(20,2)
    FROM public.customer_account_movements m
   WHERE m.tenant_id = p_tenant
   GROUP BY m.currency
$$;

-- 5. Guarda del subledger: bloqueo de la cuenta, tipo habilitado, contabilidad,
--    estado/restricción, conflicto de interés, secuencia y fondos suficientes.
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
    IF NEW.reversal_of IS NOT NULL THEN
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
DROP TRIGGER IF EXISTS customer_account_movement_guard_162 ON customer_account_movements;
CREATE TRIGGER customer_account_movement_guard_162 BEFORE INSERT ON customer_account_movements
  FOR EACH ROW EXECUTE FUNCTION customer_account_movement_guard_162();

-- El consumo de una reserva queda registrado en la misma transacción.
CREATE OR REPLACE FUNCTION customer_account_movement_consume_162() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  UPDATE public.customer_account_holds
     SET status = 'CONSUMED', consumed_movement_id = NEW.id, closed_by = NEW.created_by,
         closed_at = CURRENT_TIMESTAMP, version = version + 1
   WHERE tenant_id = NEW.tenant_id AND id = NEW.consumed_hold_id;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_movement_consume_162 ON customer_account_movements;
CREATE TRIGGER customer_account_movement_consume_162 AFTER INSERT ON customer_account_movements
  FOR EACH ROW WHEN (NEW.consumed_hold_id IS NOT NULL) EXECUTE FUNCTION customer_account_movement_consume_162();

DROP TRIGGER IF EXISTS customer_account_movements_immutable_162 ON customer_account_movements;
CREATE TRIGGER customer_account_movements_immutable_162 BEFORE UPDATE OR DELETE ON customer_account_movements
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS customer_account_movements_no_truncate_162 ON customer_account_movements;
CREATE TRIGGER customer_account_movements_no_truncate_162 BEFORE TRUNCATE ON customer_account_movements
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- 6. Guardas de retenciones/reservas.
CREATE OR REPLACE FUNCTION customer_account_hold_insert_guard_162() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account record;
  available numeric;
BEGIN
  SELECT a.id, a.status, a.restriction, a.currency INTO account
    FROM public.customer_accounts a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id FOR UPDATE;
  IF account.id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_FOUND';
  END IF;
  IF NEW.status <> 'ACTIVE' OR NEW.version <> 1 OR NEW.closed_at IS NOT NULL OR NEW.consumed_movement_id IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_HOLD_INVALID';
  END IF;
  IF NEW.currency <> account.currency THEN
    RAISE EXCEPTION 'ACCOUNT_MOVEMENT_CURRENCY_MISMATCH';
  END IF;
  IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.created_by) THEN
    RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
  END IF;
  IF NEW.kind = 'ADMINISTRATIVE' THEN
    -- Una retención administrativa puede superar el disponible: se informa
    -- como disponible negativo, nunca se recorta.
    IF account.status NOT IN ('ACTIVE','SUSPENDED') THEN
      RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE';
    END IF;
  ELSE
    -- Una reserva operativa compromete fondos para un débito futuro.
    IF account.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'ACCOUNT_NOT_OPERABLE';
    END IF;
    IF account.restriction IN ('NO_DEBITS','TOTAL') THEN
      RAISE EXCEPTION 'ACCOUNT_RESTRICTED';
    END IF;
    available := public.customer_account_ledger_balance_162(NEW.tenant_id, NEW.account_id)
               - public.customer_account_held_balance_162(NEW.tenant_id, NEW.account_id)
               - public.customer_account_minimum_balance_162(NEW.tenant_id, NEW.account_id);
    IF available - NEW.amount < 0 THEN
      RAISE EXCEPTION 'ACCOUNT_INSUFFICIENT_FUNDS';
    END IF;
  END IF;
  NEW.created_at := CURRENT_TIMESTAMP;
  IF NEW.expires_at IS NOT NULL AND NEW.expires_at <= NEW.created_at THEN
    RAISE EXCEPTION 'ACCOUNT_HOLD_INVALID';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_hold_insert_guard_162 ON customer_account_holds;
CREATE TRIGGER customer_account_hold_insert_guard_162 BEFORE INSERT ON customer_account_holds
  FOR EACH ROW EXECUTE FUNCTION customer_account_hold_insert_guard_162();

CREATE OR REPLACE FUNCTION customer_account_hold_update_guard_162() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.account_id, NEW.kind, NEW.amount, NEW.currency, NEW.reason, NEW.expires_at,
      NEW.source_module, NEW.source_type, NEW.source_id, NEW.idempotency_key, NEW.request_fingerprint,
      NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.account_id, OLD.kind, OLD.amount, OLD.currency, OLD.reason, OLD.expires_at,
      OLD.source_module, OLD.source_type, OLD.source_id, OLD.idempotency_key, OLD.request_fingerprint,
      OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'ACCOUNT_HOLD_IDENTITY_IMMUTABLE';
  END IF;
  IF OLD.status <> 'ACTIVE' OR NEW.status = 'ACTIVE' OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_HOLD_TRANSITION_INVALID';
  END IF;
  NEW.closed_at := CURRENT_TIMESTAMP;
  IF NEW.status = 'RELEASED' THEN
    -- Quien coloca una retención administrativa no la libera (sin excepción OWNER).
    IF OLD.kind = 'ADMINISTRATIVE' AND NEW.closed_by = OLD.created_by THEN
      RAISE EXCEPTION 'ACCOUNT_HOLD_SELF_RELEASE';
    END IF;
    IF public.account_actor_conflicted_161(NEW.tenant_id, NEW.account_id, NEW.closed_by) THEN
      RAISE EXCEPTION 'ACCOUNT_CONFLICT_OF_INTEREST';
    END IF;
  ELSIF NEW.status = 'EXPIRED' THEN
    IF OLD.expires_at IS NULL OR OLD.expires_at > CURRENT_TIMESTAMP OR NEW.closed_by IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_HOLD_TRANSITION_INVALID';
    END IF;
  ELSIF NEW.status = 'CONSUMED' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_account_movements m
                    WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.consumed_movement_id
                      AND m.consumed_hold_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_HOLD_TRANSITION_INVALID';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_hold_update_guard_162 ON customer_account_holds;
CREATE TRIGGER customer_account_hold_update_guard_162 BEFORE UPDATE OR DELETE ON customer_account_holds
  FOR EACH ROW EXECUTE FUNCTION customer_account_hold_update_guard_162();

CREATE OR REPLACE FUNCTION customer_account_hold_history_162() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  INSERT INTO public.customer_account_hold_events(tenant_id, hold_id, account_id, event_type, actor_id, reason, movement_id)
  VALUES (NEW.tenant_id, NEW.id, NEW.account_id,
          CASE WHEN TG_OP = 'INSERT' THEN 'PLACED' ELSE NEW.status END,
          CASE WHEN TG_OP = 'INSERT' THEN NEW.created_by ELSE NEW.closed_by END,
          CASE WHEN TG_OP = 'INSERT' THEN NEW.reason ELSE NEW.close_reason END,
          NEW.consumed_movement_id);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_hold_history_162 ON customer_account_holds;
CREATE TRIGGER customer_account_hold_history_162 AFTER INSERT OR UPDATE ON customer_account_holds
  FOR EACH ROW EXECUTE FUNCTION customer_account_hold_history_162();
DROP TRIGGER IF EXISTS customer_account_hold_events_immutable_162 ON customer_account_hold_events;
CREATE TRIGGER customer_account_hold_events_immutable_162 BEFORE UPDATE OR DELETE ON customer_account_hold_events
  FOR EACH ROW EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS customer_account_holds_no_truncate_162 ON customer_account_holds;
CREATE TRIGGER customer_account_holds_no_truncate_162 BEFORE TRUNCATE ON customer_account_holds
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();
DROP TRIGGER IF EXISTS customer_account_hold_events_no_truncate_162 ON customer_account_hold_events;
CREATE TRIGGER customer_account_hold_events_no_truncate_162 BEFORE TRUNCATE ON customer_account_hold_events
  FOR EACH STATEMENT EXECUTE FUNCTION account_history_append_only_160();

-- Vencimiento explícito (mantenimiento): una retención vencida ya no reduce el
-- disponible aunque siga ACTIVE; esto solo deja constancia del vencimiento.
CREATE OR REPLACE FUNCTION customer_account_holds_expire_162(p_tenant uuid)
RETURNS integer LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  changed integer;
BEGIN
  UPDATE public.customer_account_holds SET status = 'EXPIRED', version = version + 1
   WHERE tenant_id = p_tenant AND status = 'ACTIVE' AND expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END $$;

-- 7. Cierre de cuenta: sin saldo y sin retenciones/reservas activas.
CREATE OR REPLACE FUNCTION customer_account_close_guard_162() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF NEW.status = 'CLOSED' AND OLD.status <> 'CLOSED' THEN
    IF public.customer_account_ledger_balance_162(NEW.tenant_id, NEW.id) <> 0 THEN
      RAISE EXCEPTION 'ACCOUNT_CLOSE_BALANCE_NOT_ZERO';
    END IF;
    IF EXISTS (SELECT 1 FROM public.customer_account_holds h
                WHERE h.tenant_id = NEW.tenant_id AND h.account_id = NEW.id AND h.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'ACCOUNT_CLOSE_HOLDS_ACTIVE';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_close_guard_162 ON customer_accounts;
CREATE TRIGGER customer_account_close_guard_162 BEFORE UPDATE ON customer_accounts
  FOR EACH ROW EXECUTE FUNCTION customer_account_close_guard_162();

-- 8. RLS por empresa. El alcance de sucursal se aplica a través de la cuenta:
--    la guarda y el servicio leen customer_accounts (con su política de
--    sucursal) antes de escribir o consultar movimientos y retenciones.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['customer_account_movements','customer_account_holds','customer_account_hold_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))', t);
  END LOOP;
END $$;

INSERT INTO schema_migrations(version,name) VALUES(162,'customer_accounts_ledger') ON CONFLICT(version) DO NOTHING;
COMMIT;
