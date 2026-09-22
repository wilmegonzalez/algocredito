BEGIN;

-- La migración se detiene antes de modificar datos si encuentra conflictos.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM users
    GROUP BY lower(btrim(email))
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      '022 bloqueada: existen correos globales duplicados en users. Ejecute prestaflow_preflight_022_identity_clients_trial.sql.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM clients
    WHERE NULLIF(btrim(email), '') IS NOT NULL
    GROUP BY tenant_id, lower(btrim(email))
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      '022 bloqueada: existen correos de clientes duplicados dentro de un tenant. Ejecute el reporte preflight.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM clients
    WHERE NULLIF(btrim(document_number), '') IS NOT NULL
    GROUP BY tenant_id,
      upper(regexp_replace(btrim(document_number), '[^A-Za-z0-9]', '', 'g'))
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      '022 bloqueada: existen documentos de clientes duplicados dentro de un tenant. Ejecute el reporte preflight.';
  END IF;
END $$;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS username varchar(254);

-- No inventar identidades para cuentas existentes. El preflight 024 reporta
-- faltantes y el operador los completa de forma controlada antes de hacer la
-- columna obligatoria.

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_email_key;

CREATE UNIQUE INDEX IF NOT EXISTS users_normalized_email_key
  ON users (lower(btrim(email)));

CREATE UNIQUE INDEX IF NOT EXISTS users_normalized_username_key
  ON users (lower(btrim(username)));

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_username_not_blank;
ALTER TABLE users
  ADD CONSTRAINT users_username_not_blank
  CHECK (btrim(username) <> '');

ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS document_type varchar(30) NOT NULL DEFAULT 'CEDULA',
  ADD COLUMN IF NOT EXISTS issuing_country char(2),
  ADD COLUMN IF NOT EXISTS normalized_email varchar(254)
    GENERATED ALWAYS AS (NULLIF(lower(btrim(email)), '')) STORED,
  ADD COLUMN IF NOT EXISTS normalized_document_number varchar(80)
    GENERATED ALWAYS AS (
      NULLIF(
        upper(regexp_replace(btrim(document_number), '[^A-Za-z0-9]', '', 'g')),
        ''
      )
    ) STORED;

UPDATE clients
SET document_type = 'CEDULA',
    issuing_country = NULL
WHERE document_type IS NULL OR btrim(document_type) = '';

ALTER TABLE clients
  DROP CONSTRAINT IF EXISTS clients_tenant_id_document_number_key;

ALTER TABLE clients
  DROP CONSTRAINT IF EXISTS clients_passport_country_required;
ALTER TABLE clients
  ADD CONSTRAINT clients_passport_country_required
  CHECK (
    document_type <> 'PASSPORT'
    OR document_number IS NULL
    OR issuing_country ~ '^[A-Z]{2}$'
  );

CREATE UNIQUE INDEX IF NOT EXISTS clients_tenant_normalized_email_key
  ON clients (tenant_id, normalized_email)
  WHERE normalized_email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS clients_tenant_document_key
  ON clients (tenant_id, document_type, normalized_document_number)
  WHERE normalized_document_number IS NOT NULL
    AND document_type <> 'PASSPORT';

CREATE UNIQUE INDEX IF NOT EXISTS clients_tenant_passport_key
  ON clients (
    tenant_id,
    document_type,
    issuing_country,
    normalized_document_number
  )
  WHERE normalized_document_number IS NOT NULL
    AND document_type = 'PASSPORT';

ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS trial_loan_limit integer NOT NULL DEFAULT 100;

ALTER TABLE subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_trial_loan_limit_valid;
ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_trial_loan_limit_valid
  CHECK (trial_loan_limit >= 1 AND trial_loan_limit <= 100000);

-- Libro mayor de consumo: no depende del estado actual ni de la existencia
-- posterior del préstamo. No se expone una API de exclusión o eliminación.
CREATE TABLE IF NOT EXISTS trial_loan_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id),
  loan_id uuid NOT NULL,
  loan_number varchar(40) NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  consumed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, loan_id)
);

CREATE INDEX IF NOT EXISTS idx_trial_loan_usage_tenant_consumed
  ON trial_loan_usage (tenant_id, consumed_at DESC);

INSERT INTO trial_loan_usage (
  tenant_id, loan_id, loan_number, created_by, consumed_at
)
SELECT l.tenant_id, l.id, l.loan_number, l.created_by, l.created_at
FROM loans l
JOIN subscriptions s ON s.tenant_id = l.tenant_id
WHERE l.created_at >= s.created_at
  AND (s.trial_ends_at IS NULL OR l.created_at <= s.trial_ends_at)
ON CONFLICT (tenant_id, loan_id) DO NOTHING;

ALTER TABLE trial_loan_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE trial_loan_usage FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON trial_loan_usage;
CREATE POLICY tenant_isolation ON trial_loan_usage
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

INSERT INTO schema_migrations (version, name)
VALUES (22, 'global_user_identity_client_documents_trial_loan_ledger')
ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name;

COMMIT;
