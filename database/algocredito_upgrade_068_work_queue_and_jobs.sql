-- PrestaFlow 068: trabajos en segundo plano y alertas operativas.
--
-- Dos piezas que evitan colgar de una petición web algo que puede tardar, y
-- que dan visibilidad de lo que va mal sin tener que mirar los registros:
--
--   1. Una cola de trabajos sobre PostgreSQL. Sin Redis ni broker externo:
--      `FOR UPDATE SKIP LOCKED` basta para que varios workers tomen trabajos
--      distintos sin pisarse, y evita añadir una pieza más que administrar.
--
--   2. Alertas operativas con severidad y sin repetirse. Un mismo problema
--      que persiste actualiza su alerta en vez de generar cien iguales.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Cola de trabajos.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS background_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  job_type varchar(60) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  result jsonb,
  progress smallint NOT NULL DEFAULT 0,
  attempts smallint NOT NULL DEFAULT 0,
  max_attempts smallint NOT NULL DEFAULT 3,
  /** Error de la última tentativa, ya sanitizado: nunca SQL ni rutas. */
  last_error text,
  /**
   * Dos peticiones idénticas producen un solo trabajo. Es lo que evita que
   * pulsar dos veces "exportar" genere dos exportaciones.
   */
  idempotency_key varchar(200) NOT NULL,
  requested_by uuid,
  available_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT background_job_status_valid_068 CHECK (
    status IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED')
  ),
  CONSTRAINT background_job_progress_range_068 CHECK (
    progress BETWEEN 0 AND 100
  ),
  CONSTRAINT background_job_attempts_range_068 CHECK (
    attempts >= 0 AND attempts <= max_attempts
  ),
  CONSTRAINT background_job_finished_state_068 CHECK (
    (
      status IN ('PENDING', 'RUNNING')
      AND finished_at IS NULL
    )
    OR (
      status IN ('SUCCEEDED', 'FAILED', 'CANCELED')
      AND finished_at IS NOT NULL
    )
  ),
  CONSTRAINT background_job_idempotency_key_068
    UNIQUE (tenant_id, idempotency_key)
);

-- El índice que hace barata la toma de trabajos: solo mira los pendientes.
CREATE INDEX IF NOT EXISTS background_job_claimable_068
  ON background_jobs (available_at, created_at)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS background_job_tenant_recent_068
  ON background_jobs (tenant_id, created_at DESC);

ALTER TABLE background_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE background_jobs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON background_jobs;
CREATE POLICY tenant_isolation ON background_jobs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP TRIGGER IF EXISTS background_jobs_updated_at ON background_jobs;
CREATE TRIGGER background_jobs_updated_at
BEFORE UPDATE ON background_jobs
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

/**
 * Toma el siguiente trabajo disponible **de una empresa**.
 *
 * `SKIP LOCKED` es lo que permite varios workers a la vez: cada uno se lleva
 * una fila distinta sin esperar al otro. Sin él, todos harían cola sobre el
 * mismo registro.
 *
 * La empresa es un parámetro explícito porque la RLS de `background_jobs` es
 * forzada y no la evita ni el propietario de la tabla. El worker recorre las
 * empresas activas fijando el contexto de cada una, igual que el resto de
 * workers del sistema: así no hace falta ninguna puerta trasera que salte el
 * aislamiento.
 */
CREATE OR REPLACE FUNCTION claim_background_job_068(
  target_tenant_id uuid,
  worker_types text[]
)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  job_type varchar(60),
  payload jsonb,
  attempts smallint
)
LANGUAGE sql
AS $$
  UPDATE background_jobs
  SET status = 'RUNNING',
      attempts = background_jobs.attempts + 1,
      started_at = CURRENT_TIMESTAMP
  WHERE background_jobs.id = (
    SELECT candidate.id
    FROM background_jobs AS candidate
    WHERE candidate.tenant_id = target_tenant_id
      AND candidate.status = 'PENDING'
      AND candidate.available_at <= CURRENT_TIMESTAMP
      AND (
        worker_types IS NULL
        OR cardinality(worker_types) = 0
        OR candidate.job_type = ANY(worker_types)
      )
    ORDER BY candidate.available_at, candidate.created_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  )
  RETURNING background_jobs.id, background_jobs.tenant_id,
            background_jobs.job_type, background_jobs.payload,
            background_jobs.attempts;
$$;

DROP FUNCTION IF EXISTS claim_background_job_068(text[]);

/**
 * Cierra un trabajo. Si falló y le quedan intentos, vuelve a la cola con
 * espera creciente en vez de reintentar en bucle contra un servicio caído.
 */
CREATE OR REPLACE FUNCTION finish_background_job_068(
  target_job_id uuid,
  succeeded boolean,
  job_result jsonb,
  sanitized_error text
)
RETURNS varchar(20)
LANGUAGE plpgsql
AS $$
DECLARE
  current_attempts smallint;
  allowed_attempts smallint;
  next_status varchar(20);
BEGIN
  SELECT attempts, max_attempts
    INTO current_attempts, allowed_attempts
  FROM background_jobs WHERE id = target_job_id
  FOR UPDATE;

  IF current_attempts IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'El trabajo indicado no existe.';
  END IF;

  IF succeeded THEN
    next_status := 'SUCCEEDED';
    UPDATE background_jobs
    SET status = next_status, result = job_result, progress = 100,
        last_error = NULL, finished_at = CURRENT_TIMESTAMP
    WHERE id = target_job_id;
  ELSIF current_attempts < allowed_attempts THEN
    next_status := 'PENDING';
    UPDATE background_jobs
    SET status = next_status,
        last_error = sanitized_error,
        started_at = NULL,
        -- Espera creciente: 1, 2, 4… minutos.
        available_at = CURRENT_TIMESTAMP
          + make_interval(mins => power(2, current_attempts - 1)::int)
    WHERE id = target_job_id;
  ELSE
    next_status := 'FAILED';
    UPDATE background_jobs
    SET status = next_status, last_error = sanitized_error,
        finished_at = CURRENT_TIMESTAMP
    WHERE id = target_job_id;
  END IF;

  RETURN next_status;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. Alertas operativas.
--
-- Una alerta se identifica por su causa, no por el instante: un problema que
-- sigue ahí actualiza su fila y sube el contador de ocurrencias en vez de
-- generar una alerta nueva cada vez que se comprueba.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS operational_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  alert_code varchar(60) NOT NULL,
  severity varchar(20) NOT NULL,
  title varchar(200) NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(20) NOT NULL DEFAULT 'OPEN',
  occurrences integer NOT NULL DEFAULT 1,
  first_seen_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  acknowledged_by uuid,
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  /** Misma causa, misma fila. */
  fingerprint varchar(200) NOT NULL,
  CONSTRAINT operational_alert_severity_valid_068 CHECK (
    severity IN ('INFO', 'WARNING', 'CRITICAL')
  ),
  CONSTRAINT operational_alert_status_valid_068 CHECK (
    status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')
  ),
  CONSTRAINT operational_alert_fingerprint_key_068 UNIQUE (fingerprint)
);

CREATE INDEX IF NOT EXISTS operational_alert_open_068
  ON operational_alerts (severity, last_seen_at DESC)
  WHERE status <> 'RESOLVED';

ALTER TABLE operational_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE operational_alerts FORCE ROW LEVEL SECURITY;

-- Las alertas de plataforma (respaldos, antivirus, migraciones) no cuelgan de
-- ninguna empresa: `tenant_id` nulo las hace visibles a la administración sin
-- romper el aislamiento del resto.
DROP POLICY IF EXISTS tenant_isolation ON operational_alerts;
CREATE POLICY tenant_isolation ON operational_alerts
  USING (
    tenant_id IS NULL
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id IS NULL
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

/**
 * Registra una alerta sin duplicarla.
 *
 * Vuelve a abrirla si había sido resuelta y el problema reaparece: una alerta
 * cerrada que vuelve no debe pasar desapercibida.
 */
CREATE OR REPLACE FUNCTION raise_operational_alert_068(
  target_tenant_id uuid,
  code varchar(60),
  alert_severity varchar(20),
  alert_title varchar(200),
  alert_detail jsonb,
  alert_fingerprint varchar(200)
)
RETURNS uuid
LANGUAGE sql
AS $$
  INSERT INTO operational_alerts (
    tenant_id, alert_code, severity, title, detail, fingerprint
  )
  VALUES (
    target_tenant_id, code, alert_severity, alert_title,
    COALESCE(alert_detail, '{}'::jsonb), alert_fingerprint
  )
  ON CONFLICT (fingerprint) DO UPDATE
    SET last_seen_at = CURRENT_TIMESTAMP,
        occurrences = operational_alerts.occurrences + 1,
        severity = EXCLUDED.severity,
        detail = EXCLUDED.detail,
        status = CASE
          WHEN operational_alerts.status = 'RESOLVED' THEN 'OPEN'
          ELSE operational_alerts.status
        END,
        resolved_at = CASE
          WHEN operational_alerts.status = 'RESOLVED' THEN NULL
          ELSE operational_alerts.resolved_at
        END
  RETURNING id;
$$;

INSERT INTO schema_migrations (version, name)
VALUES (68, 'work_queue_and_operational_alerts')
ON CONFLICT (version) DO NOTHING;

COMMIT;
