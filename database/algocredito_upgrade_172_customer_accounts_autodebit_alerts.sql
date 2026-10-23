-- Cuentas de Clientes, cierre 2H-03 (172): alertas operativas de débitos automáticos.
--
-- Autorización del propietario (2026-10-22): «AUTORIZO corregir el hallazgo 2H-03:
-- Implementar alertas operativas para débitos automáticos fallidos, especialmente
-- cuando se agotan los reintentos. No crear funcionalidades financieras nuevas.»
--
-- Una alerta es un registro operativo sobre una ejecución de débito automático
-- (171) que necesita intervención humana. Nunca cobra, reintenta, confirma ni
-- modifica saldos, cuotas, allocations, contabilidad, REC, MOV, mandatos ni
-- ejecuciones: solo se lee la ejecución para decidir si la alerta es legítima.
--
-- Tipos, a lo sumo uno por ejecución (UNIQUE):
--   FAILED_DEFINITIVE   la ejecución terminó FAILED por una condición que no se
--                       reintenta (límite, atrasos excluidos, producto).
--   RETRIES_EXHAUSTED   la ejecución terminó FAILED tras agotar sus intentos.
--   TECHNICAL_REPEATED  fallo técnico o contable en los últimos intentos mientras
--                       todavía quedan reintentos: aviso temprano.
--   OVERDUE_UNPROCESSED la ejecución sigue abierta más allá del margen configurado
--                       dentro de la ventana: el procesamiento no avanza.
-- Resultados esperados (cobro, nada que cobrar, mandato revocado o vencido,
-- préstamo cerrado, reintento pendiente por fondos) no son incidentes.
--
-- Estados: OPEN → ACKNOWLEDGED → RESOLVED. RESOLVED lleva su resolución:
-- ATTENDED (una persona, con nota), AUTO_CLEARED (el sistema: la condición
-- desapareció) o SUPERSEDED (el sistema: un aviso temprano que pasó a definitivo).
-- Solo un aviso de procesamiento autodespejado se reabre si la condición vuelve;
-- lo atendido por una persona nunca se regenera. Toda versión deja su evento en
-- una historia de solo añadir.

-- 1. Margen de procesamiento configurable por empresa.
ALTER TABLE customer_account_autodebit_settings
  ADD COLUMN IF NOT EXISTS overdue_alert_minutes integer NOT NULL DEFAULT 60;
ALTER TABLE customer_account_autodebit_settings DROP CONSTRAINT IF EXISTS customer_account_autodebit_settings_overdue_alert_172;
ALTER TABLE customer_account_autodebit_settings ADD CONSTRAINT customer_account_autodebit_settings_overdue_alert_172
  CHECK (overdue_alert_minutes BETWEEN 15 AND 1440);

-- 2. Alertas.
CREATE TABLE IF NOT EXISTS customer_account_autodebit_alerts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  execution_id uuid NOT NULL,
  mandate_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  account_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  alert_kind varchar(30) NOT NULL CHECK (alert_kind IN ('FAILED_DEFINITIVE','RETRIES_EXHAUSTED','TECHNICAL_REPEATED',
    'OVERDUE_UNPROCESSED')),
  category varchar(20) NOT NULL CHECK (category IN ('BUSINESS','CONFIGURATION','TECHNICAL','PROCESSING')),
  priority varchar(10) NOT NULL CHECK (priority IN ('CRITICAL','HIGH','MEDIUM')),
  outcome varchar(40) CHECK (outcome IN ('SUCCEEDED','NOTHING_DUE','INSUFFICIENT_FUNDS','LIMIT_EXCEEDED',
    'ARREARS_EXCLUDED','MANDATE_INACTIVE','MANDATE_EXPIRED','ACCOUNT_RESTRICTED','LOAN_NOT_PAYABLE','LICENSE_UNAVAILABLE',
    'AUTHORIZATION_REQUIRED','PRODUCT_DISABLED','ACCOUNTING_ERROR','TECHNICAL_ERROR')),
  attempts integer NOT NULL CHECK (attempts BETWEEN 0 AND 10),
  max_attempts integer NOT NULL CHECK (max_attempts BETWEEN 1 AND 10),
  status varchar(15) NOT NULL CHECK (status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
  resolution varchar(15) CHECK (resolution IN ('ATTENDED','AUTO_CLEARED','SUPERSEDED')),
  occurrences integer NOT NULL DEFAULT 1 CHECK (occurrences BETWEEN 1 AND 100000),
  raised_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_raised_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  acknowledged_by uuid REFERENCES users(id),
  acknowledged_at timestamptz,
  resolved_by uuid REFERENCES users(id),
  resolved_at timestamptz,
  resolution_note varchar(1000),
  last_event varchar(20) NOT NULL CHECK (last_event IN ('RAISED','ACKNOWLEDGED','RESOLVED','AUTO_CLEARED','SUPERSEDED','REOPENED')),
  last_actor_id uuid REFERENCES users(id),
  last_note varchar(1000),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, execution_id, alert_kind),
  FOREIGN KEY (tenant_id, execution_id) REFERENCES customer_account_autodebit_executions(tenant_id, id),
  FOREIGN KEY (tenant_id, mandate_id) REFERENCES customer_account_autodebit_mandates(tenant_id, id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES customer_accounts(tenant_id, id),
  CHECK ((status = 'RESOLVED') = (resolution IS NOT NULL AND resolved_at IS NOT NULL)),
  CHECK (resolution IS DISTINCT FROM 'ATTENDED' OR (resolved_by IS NOT NULL AND resolution_note IS NOT NULL)),
  CHECK (resolution IS NULL OR resolution = 'ATTENDED' OR resolved_by IS NULL),
  CHECK ((acknowledged_by IS NULL) = (acknowledged_at IS NULL)),
  CHECK (status <> 'ACKNOWLEDGED' OR acknowledged_by IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS customer_account_autodebit_alerts_open_172
  ON customer_account_autodebit_alerts (tenant_id, priority, last_raised_at DESC) WHERE status <> 'RESOLVED';
CREATE INDEX IF NOT EXISTS customer_account_autodebit_alerts_list_172
  ON customer_account_autodebit_alerts (tenant_id, status, alert_kind, last_raised_at DESC);
-- Para el barrido: ejecuciones fallidas recientes.
CREATE INDEX IF NOT EXISTS customer_account_autodebit_executions_completed_172
  ON customer_account_autodebit_executions (tenant_id, completed_at) WHERE status = 'FAILED';

-- 3. Historia de solo añadir: un evento por versión de la alerta.
CREATE TABLE IF NOT EXISTS customer_account_autodebit_alert_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  alert_id uuid NOT NULL,
  alert_version integer NOT NULL CHECK (alert_version >= 1),
  event varchar(20) NOT NULL CHECK (event IN ('RAISED','ACKNOWLEDGED','RESOLVED','AUTO_CLEARED','SUPERSEDED','REOPENED')),
  from_status varchar(15),
  to_status varchar(15) NOT NULL,
  actor_id uuid REFERENCES users(id),
  note varchar(1000),
  recorded_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, alert_id, alert_version),
  FOREIGN KEY (tenant_id, alert_id) REFERENCES customer_account_autodebit_alerts(tenant_id, id)
);

-- 4. Clasificación: un solo lugar decide categoría y prioridad.
CREATE OR REPLACE FUNCTION customer_account_autodebit_alert_category_172(p_kind text, p_outcome text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_kind = 'OVERDUE_UNPROCESSED' THEN 'PROCESSING'
    WHEN p_outcome = 'TECHNICAL_ERROR' THEN 'TECHNICAL'
    WHEN p_outcome IN ('ACCOUNTING_ERROR','LICENSE_UNAVAILABLE','AUTHORIZATION_REQUIRED','PRODUCT_DISABLED') THEN 'CONFIGURATION'
    ELSE 'BUSINESS' END
$$;
CREATE OR REPLACE FUNCTION customer_account_autodebit_alert_priority_172(p_kind text, p_outcome text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE public.customer_account_autodebit_alert_category_172(p_kind, p_outcome)
    WHEN 'PROCESSING' THEN 'CRITICAL' WHEN 'TECHNICAL' THEN 'CRITICAL' WHEN 'CONFIGURATION' THEN 'HIGH' ELSE 'MEDIUM' END
$$;

CREATE OR REPLACE FUNCTION customer_account_autodebit_alert_immutable_172() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_IMMUTABLE';
END $$;

-- 5. Guarda: una alerta solo nace de una ejecución que la justifica, avanza por
--    transiciones explícitas y nunca cambia su identidad. Sin excepción OWNER: quien
--    tiene un conflicto de interés con el titular no la reconoce ni la atiende.
CREATE OR REPLACE FUNCTION customer_account_autodebit_alert_guard_172() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE x record; a record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_IMMUTABLE'; END IF;
  SELECT * INTO x FROM public.customer_account_autodebit_executions WHERE tenant_id = NEW.tenant_id AND id = NEW.execution_id;
  IF x.id IS NULL THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_INVALID'; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT c.branch_id INTO a FROM public.customer_accounts c WHERE c.tenant_id = NEW.tenant_id AND c.id = x.account_id;
    IF NEW.mandate_id <> x.mandate_id OR NEW.loan_id <> x.loan_id OR NEW.account_id <> x.account_id
       OR a.branch_id IS NULL OR NEW.branch_id <> a.branch_id THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_INVALID';
    END IF;
    IF NOT (
         (NEW.alert_kind = 'FAILED_DEFINITIVE' AND x.status = 'FAILED'
            AND x.last_outcome IN ('LIMIT_EXCEEDED','ARREARS_EXCLUDED','PRODUCT_DISABLED'))
      OR (NEW.alert_kind = 'RETRIES_EXHAUSTED' AND x.status = 'FAILED' AND x.attempts = x.max_attempts
            AND x.last_outcome IN ('INSUFFICIENT_FUNDS','ACCOUNT_RESTRICTED','LICENSE_UNAVAILABLE','AUTHORIZATION_REQUIRED',
                                   'ACCOUNTING_ERROR','TECHNICAL_ERROR'))
      OR (NEW.alert_kind = 'TECHNICAL_REPEATED' AND x.status = 'RETRY_PENDING' AND x.attempts >= 2
            AND x.last_outcome IN ('ACCOUNTING_ERROR','TECHNICAL_ERROR'))
      OR (NEW.alert_kind = 'OVERDUE_UNPROCESSED' AND x.status IN ('SCHEDULED','RETRY_PENDING'))) THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_CONDITION_INVALID';
    END IF;
    NEW.outcome := x.last_outcome; NEW.attempts := x.attempts; NEW.max_attempts := x.max_attempts;
    NEW.category := public.customer_account_autodebit_alert_category_172(NEW.alert_kind, x.last_outcome);
    NEW.priority := public.customer_account_autodebit_alert_priority_172(NEW.alert_kind, x.last_outcome);
    NEW.status := 'OPEN'; NEW.resolution := NULL; NEW.occurrences := 1; NEW.version := 1;
    NEW.acknowledged_by := NULL; NEW.acknowledged_at := NULL; NEW.resolved_by := NULL; NEW.resolved_at := NULL;
    NEW.resolution_note := NULL; NEW.last_event := 'RAISED'; NEW.last_actor_id := NULL; NEW.last_note := NULL;
    NEW.raised_at := CURRENT_TIMESTAMP; NEW.last_raised_at := CURRENT_TIMESTAMP; NEW.updated_at := CURRENT_TIMESTAMP;
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.tenant_id, NEW.execution_id, NEW.mandate_id, NEW.loan_id, NEW.account_id, NEW.branch_id, NEW.alert_kind,
      NEW.category, NEW.priority, NEW.raised_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.execution_id, OLD.mandate_id, OLD.loan_id, OLD.account_id, OLD.branch_id,
      OLD.alert_kind, OLD.category, OLD.priority, OLD.raised_at) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_IMMUTABLE';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_VERSION_INVALID'; END IF;
  -- Lo que la transición no cambia se conserva tal cual.
  NEW.outcome := OLD.outcome; NEW.attempts := OLD.attempts; NEW.max_attempts := OLD.max_attempts;
  NEW.occurrences := OLD.occurrences; NEW.last_raised_at := OLD.last_raised_at;
  NEW.acknowledged_by := OLD.acknowledged_by; NEW.acknowledged_at := OLD.acknowledged_at;
  NEW.resolution := OLD.resolution; NEW.resolved_by := OLD.resolved_by; NEW.resolved_at := OLD.resolved_at;
  NEW.resolution_note := OLD.resolution_note; NEW.updated_at := CURRENT_TIMESTAMP;
  NEW.last_note := nullif(btrim(coalesce(NEW.last_note, '')), '');

  IF NEW.last_event IN ('ACKNOWLEDGED','RESOLVED') THEN
    -- Una persona: reconoce un aviso abierto o lo marca atendido con una nota.
    IF NEW.last_actor_id IS NULL OR NEW.last_actor_id = public.account_autodebit_executor_171() THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_ACTOR_REQUIRED';
    END IF;
    PERFORM public.customer_account_loan_payment_actor_check_170(NEW.tenant_id, NEW.account_id, NEW.last_actor_id, false);
    IF NEW.last_event = 'ACKNOWLEDGED' THEN
      IF OLD.status <> 'OPEN' THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_TRANSITION_INVALID'; END IF;
      NEW.status := 'ACKNOWLEDGED';
      NEW.acknowledged_by := NEW.last_actor_id; NEW.acknowledged_at := CURRENT_TIMESTAMP;
    ELSE
      IF OLD.status NOT IN ('OPEN','ACKNOWLEDGED') THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_TRANSITION_INVALID'; END IF;
      IF NEW.last_note IS NULL OR length(NEW.last_note) < 3 THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_NOTE_REQUIRED'; END IF;
      NEW.status := 'RESOLVED'; NEW.resolution := 'ATTENDED';
      NEW.resolved_by := NEW.last_actor_id; NEW.resolved_at := CURRENT_TIMESTAMP; NEW.resolution_note := NEW.last_note;
    END IF;
    RETURN NEW;
  END IF;

  -- El sistema: sin actor humano.
  IF NEW.last_actor_id IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_TRANSITION_INVALID'; END IF;
  IF NEW.last_event IN ('AUTO_CLEARED','SUPERSEDED') THEN
    -- Solo los avisos que dependen de una condición viva se despejan solos; un
    -- fallo definitivo espera a una persona.
    IF OLD.status NOT IN ('OPEN','ACKNOWLEDGED') OR OLD.alert_kind NOT IN ('TECHNICAL_REPEATED','OVERDUE_UNPROCESSED') THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_TRANSITION_INVALID';
    END IF;
    IF NEW.last_event = 'SUPERSEDED' AND x.status <> 'FAILED' THEN RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_TRANSITION_INVALID'; END IF;
    IF NEW.last_event = 'AUTO_CLEARED' AND OLD.alert_kind = 'TECHNICAL_REPEATED' AND x.status = 'RETRY_PENDING'
       AND x.last_outcome IN ('ACCOUNTING_ERROR','TECHNICAL_ERROR') THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_CONDITION_INVALID';
    END IF;
    NEW.status := 'RESOLVED'; NEW.resolution := NEW.last_event; NEW.resolved_by := NULL; NEW.resolved_at := CURRENT_TIMESTAMP;
    NEW.resolution_note := NULL;
    RETURN NEW;
  END IF;
  IF NEW.last_event = 'REOPENED' THEN
    -- Solo un aviso de procesamiento que el sistema despejó vuelve a abrirse; lo
    -- atendido por una persona no se regenera.
    IF OLD.alert_kind <> 'OVERDUE_UNPROCESSED' OR OLD.status <> 'RESOLVED' OR OLD.resolution <> 'AUTO_CLEARED'
       OR x.status NOT IN ('SCHEDULED','RETRY_PENDING') THEN
      RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_TRANSITION_INVALID';
    END IF;
    NEW.status := 'OPEN'; NEW.resolution := NULL; NEW.resolved_by := NULL; NEW.resolved_at := NULL;
    NEW.acknowledged_by := NULL; NEW.acknowledged_at := NULL; NEW.occurrences := OLD.occurrences + 1;
    NEW.last_raised_at := CURRENT_TIMESTAMP; NEW.outcome := x.last_outcome; NEW.attempts := x.attempts;
    NEW.max_attempts := x.max_attempts; NEW.last_note := NULL;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_TRANSITION_INVALID';
END $$;
DROP TRIGGER IF EXISTS customer_account_autodebit_alert_guard_172 ON customer_account_autodebit_alerts;
CREATE TRIGGER customer_account_autodebit_alert_guard_172 BEFORE INSERT OR UPDATE OR DELETE ON customer_account_autodebit_alerts
  FOR EACH ROW EXECUTE FUNCTION customer_account_autodebit_alert_guard_172();
DROP TRIGGER IF EXISTS customer_account_autodebit_alerts_no_truncate_172 ON customer_account_autodebit_alerts;
CREATE TRIGGER customer_account_autodebit_alerts_no_truncate_172 BEFORE TRUNCATE ON customer_account_autodebit_alerts
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_autodebit_alert_immutable_172();

-- 6. Cada versión deja su evento; un evento que no corresponde a la versión vigente no entra.
CREATE OR REPLACE FUNCTION customer_account_autodebit_alert_event_172() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  INSERT INTO public.customer_account_autodebit_alert_events(tenant_id, alert_id, alert_version, event, from_status, to_status,
    actor_id, note)
  VALUES (NEW.tenant_id, NEW.id, NEW.version, NEW.last_event, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status,
          NEW.last_actor_id, NEW.last_note);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_account_autodebit_alert_event_172 ON customer_account_autodebit_alerts;
CREATE TRIGGER customer_account_autodebit_alert_event_172 AFTER INSERT OR UPDATE ON customer_account_autodebit_alerts
  FOR EACH ROW EXECUTE FUNCTION customer_account_autodebit_alert_event_172();

CREATE OR REPLACE FUNCTION customer_account_autodebit_alert_event_guard_172() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.customer_account_autodebit_alerts a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.alert_id
       AND a.version = NEW.alert_version AND a.last_event = NEW.event AND a.status = NEW.to_status
       AND a.last_actor_id IS NOT DISTINCT FROM NEW.actor_id AND a.last_note IS NOT DISTINCT FROM NEW.note) THEN
    RAISE EXCEPTION 'ACCOUNT_AUTODEBIT_ALERT_EVENT_INVALID';
  END IF;
  NEW.recorded_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS customer_account_autodebit_alert_event_guard_172 ON customer_account_autodebit_alert_events;
CREATE TRIGGER customer_account_autodebit_alert_event_guard_172 BEFORE INSERT ON customer_account_autodebit_alert_events
  FOR EACH ROW EXECUTE FUNCTION customer_account_autodebit_alert_event_guard_172();
DROP TRIGGER IF EXISTS customer_account_autodebit_alert_events_immutable_172 ON customer_account_autodebit_alert_events;
CREATE TRIGGER customer_account_autodebit_alert_events_immutable_172 BEFORE UPDATE OR DELETE ON customer_account_autodebit_alert_events
  FOR EACH ROW EXECUTE FUNCTION customer_account_autodebit_alert_immutable_172();
DROP TRIGGER IF EXISTS customer_account_autodebit_alert_events_no_truncate_172 ON customer_account_autodebit_alert_events;
CREATE TRIGGER customer_account_autodebit_alert_events_no_truncate_172 BEFORE TRUNCATE ON customer_account_autodebit_alert_events
  FOR EACH STATEMENT EXECUTE FUNCTION customer_account_autodebit_alert_immutable_172();

-- 7. Aislamiento por empresa y, para las alertas, por sucursal de la cuenta (como
--    las cuentas de 160): quien no ve la sucursal no ve su alerta.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['customer_account_autodebit_alerts','customer_account_autodebit_alert_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
  END LOOP;
END $$;
DROP POLICY IF EXISTS branch_scope_restriction_172 ON customer_account_autodebit_alerts;
CREATE POLICY branch_scope_restriction_172 ON customer_account_autodebit_alerts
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

-- 8. Contrato de esquema 172: el de 171 más las alertas.
CREATE OR REPLACE FUNCTION customer_accounts_schema_contract_172() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ DECLARE t text; BEGIN
  PERFORM public.customer_accounts_schema_contract_171();
  FOREACH t IN ARRAY ARRAY['customer_account_autodebit_alerts','customer_account_autodebit_alert_events'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = to_regclass('public.' || t) AND c.relrowsecurity AND c.relforcerowsecurity)
       OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'Missing FORCE RLS: %', t;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'customer_account_autodebit_alerts'
                   AND policyname = 'branch_scope_restriction_172' AND permissive = 'RESTRICTIVE') THEN
    RAISE EXCEPTION 'Missing branch scope: customer_account_autodebit_alerts';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'customer_account_autodebit_alert_guard_172','customer_account_autodebit_alerts_no_truncate_172',
        'customer_account_autodebit_alert_event_172','customer_account_autodebit_alert_event_guard_172',
        'customer_account_autodebit_alert_events_immutable_172','customer_account_autodebit_alert_events_no_truncate_172')) <> 6 THEN
    RAISE EXCEPTION 'Incomplete autodebit alert guard inventory';
  END IF;
  -- Las alertas no tocan dinero: ninguna tabla financiera las referencia.
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name IN ('loans','payments','payment_allocations','installments','customer_account_movements',
                                  'customer_account_loan_payments','customer_account_autodebit_executions')
               AND column_name LIKE '%alert%') THEN
    RAISE EXCEPTION 'Financial tables must not reference autodebit alerts';
  END IF;
END $$;

INSERT INTO schema_migrations(version, name) VALUES (172, 'customer_accounts_autodebit_alerts') ON CONFLICT (version) DO NOTHING;
