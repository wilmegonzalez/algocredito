-- migration-window: maintenance
-- Comunicaciones por correo a clientes y socios (186).
--
-- Reglas por evento, plantillas, preferencia del cliente e historial, que también
-- es la cola: el worker crea cada fila leyendo audit_logs después del COMMIT de la
-- operación, y envía fuera de toda transacción. No toca tablas ni reglas financieras.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$
DECLARE t text;
BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version=186) THEN RETURN; END IF;

 CREATE TABLE client_communication_rules (
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  event_code varchar(40) NOT NULL CHECK (event_code ~ '^[A-Z][A-Z_]{2,39}$'),
  enabled boolean NOT NULL DEFAULT false,
  -- Solo cuentan los hechos posteriores: activar nunca envía el pasado.
  enabled_since timestamptz,
  scan_cursor timestamptz,
  reminder_days smallint CHECK (reminder_days BETWEEN 0 AND 60),
  subject_template varchar(200),
  body_template varchar(4000),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, event_code),
  CHECK (NOT enabled OR enabled_since IS NOT NULL)
 );

 CREATE TABLE client_communication_preferences (
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  client_id uuid NOT NULL,
  email_opt_out boolean NOT NULL DEFAULT false,
  reason varchar(300),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, client_id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id) ON DELETE CASCADE
 );

 CREATE TABLE client_communications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  event_code varchar(40) NOT NULL CHECK (event_code ~ '^[A-Z][A-Z_]{2,39}$'),
  dedup_key varchar(240) NOT NULL,
  -- Sobrevive a la eliminación legal del cliente, sin identificarlo.
  client_id uuid,
  branch_id uuid,
  entity_type varchar(40) NOT NULL,
  entity_id uuid NOT NULL,
  source_audit_id uuid,
  trigger_kind varchar(10) NOT NULL DEFAULT 'AUTOMATIC' CHECK (trigger_kind IN ('AUTOMATIC','MANUAL')),
  requested_by uuid REFERENCES users(id),
  status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','RETRYING','ACCEPTED',
    'FAILED','NO_RECIPIENT','OPTED_OUT','NOT_CONFIGURED','SKIPPED')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
  available_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_error varchar(500),
  recipient_masked varchar(260),
  -- Importe, moneda y referencia para el mensaje. Nunca correo, documento ni cuerpo.
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload)='object'),
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id) ON DELETE SET NULL (client_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  CHECK ((status='ACCEPTED') = (accepted_at IS NOT NULL))
 );
 CREATE UNIQUE INDEX client_communications_dedup_186 ON client_communications(tenant_id, dedup_key);
 CREATE INDEX client_communications_queue_186 ON client_communications(tenant_id, available_at, id)
   WHERE status IN ('PENDING','RETRYING','PROCESSING');
 CREATE INDEX client_communications_history_186 ON client_communications(tenant_id, created_at DESC, id DESC);
 CREATE INDEX client_communications_entity_186 ON client_communications(tenant_id, entity_type, entity_id, created_at DESC);
 CREATE INDEX client_communications_client_186 ON client_communications(tenant_id, client_id) WHERE client_id IS NOT NULL;
 CREATE INDEX client_communications_branch_186 ON client_communications(tenant_id, branch_id) WHERE branch_id IS NOT NULL;
 CREATE INDEX audit_logs_tenant_action_created_186 ON audit_logs(tenant_id, action, created_at);

 FOREACH t IN ARRAY ARRAY['client_communication_rules','client_communication_preferences','client_communications'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
 END LOOP;
 CREATE POLICY branch_scope_restriction_186 ON client_communications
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

 -- Empresas que ya activaron el comprobante como destinatario de la regla interna:
 -- pasa a su regla propia, sin enviar pagos anteriores.
 INSERT INTO client_communication_rules(tenant_id,event_code,enabled,enabled_since,scan_cursor)
 SELECT tenant_id,'PAYMENT_RECEIPT',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP FROM notification_event_settings
  WHERE event_type='PAYMENT_RECEIVED' AND enabled AND audiences @> '[{"type":"CLIENT_EMAIL"}]'::jsonb;
 UPDATE notification_event_settings SET audiences=(
   SELECT coalesce(jsonb_agg(item),'[]'::jsonb) FROM jsonb_array_elements(audiences) item
    WHERE item->>'type' IS DISTINCT FROM 'CLIENT_EMAIL')
  WHERE audiences @> '[{"type":"CLIENT_EMAIL"}]'::jsonb;
 UPDATE notification_outbox SET status='PROCESSED',processed_at=CURRENT_TIMESTAMP,
   last_error='Sustituido por las comunicaciones al cliente (186).'
  WHERE aggregate_type='client_payment_email' AND status<>'PROCESSED';

 INSERT INTO schema_migrations(version,name) VALUES(186,'Client communications: rules, templates, preferences and history');
END $upgrade$;

-- Identidad fija; un resultado final no vuelve atrás ni se reescribe.
CREATE OR REPLACE FUNCTION client_communication_guard_186() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN
 IF (NEW.id,NEW.tenant_id,NEW.event_code,NEW.dedup_key,NEW.entity_type,NEW.entity_id,NEW.trigger_kind,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.tenant_id,OLD.event_code,OLD.dedup_key,OLD.entity_type,OLD.entity_id,OLD.trigger_kind,OLD.created_at)
 THEN RAISE EXCEPTION 'CLIENT_COMMUNICATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('ACCEPTED','FAILED','NO_RECIPIENT','OPTED_OUT','NOT_CONFIGURED','SKIPPED') AND NEW.status<>OLD.status
 THEN RAISE EXCEPTION 'CLIENT_COMMUNICATION_FINAL' USING ERRCODE='23514'; END IF;
 NEW.updated_at := CURRENT_TIMESTAMP;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS client_communication_guard_186 ON client_communications;
CREATE TRIGGER client_communication_guard_186 BEFORE UPDATE ON client_communications
 FOR EACH ROW EXECUTE FUNCTION client_communication_guard_186();
COMMIT;
