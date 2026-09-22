-- AlgoCrédito 117: un solo esquema, vengan de donde vengan las bases.
--
-- Hay dos maneras legítimas de llegar a la versión actual y no producían el
-- mismo esquema:
--
--   1. `algocredito_full.sql` (la v1 real) y después cada upgrade desde 002.
--      Es la historia que vivió la base de desarrollo y la que viviría
--      cualquier base que existiera antes de los baselines.
--   2. `algocredito_install.sql` (la consolidación v1–v20 escrita a mano) y
--      después cada upgrade desde 021. Es el fixture con el que
--      `migration-matrix.test.sh` reconstruye «la historia», y de ahí
--      salieron los baselines v103 a v111.
--
-- La consolidación se separó de las migraciones que resumía en cinco puntos,
-- y esta migración los cierra en el sentido que dictan las migraciones
-- históricas —que son el contrato— salvo donde se explica lo contrario:
--
--   a) Nombres de restricciones. Las migraciones 002–018 nombran cada CHECK y
--      cada FOREIGN KEY; la consolidación los dejó con nombres automáticos
--      (`payments_check1`, `organizations_check`, `..._fkey`). El código ya
--      cita al menos uno de los nombres históricos
--      (`payments_void_state_consistency`), así que una base instalada desde
--      la consolidación nunca coincidía con lo que el código espera.
--   b) `auth_sessions`: la 016 dejó las columnas DPoP nulas y exigió, con
--      `auth_sessions_active_requires_dpop`, que toda sesión ACTIVA las tenga.
--      La consolidación las declaró NOT NULL. Se converge al contrato de la
--      016: la invariante de seguridad —ninguna sesión viva sin DPoP— es la
--      misma, y NOT NULL sobre sesiones revocadas no protege nada.
--   c) Índices de la 015 y la 016 que la consolidación omitió: sin ellos la
--      expiración de refresh tokens y de pruebas DPoP recorre la tabla entera.
--   d) FOREIGN KEY de la v1 hacia `users` que ninguna migración retiró y que
--      la consolidación no reprodujo. Se añaden: la historia manda, y una FK
--      redundante no cuesta nada frente a una que falta.
--   e) `loan_workouts`: la 026 crea la tabla con dos CHECK sobre el documento,
--      pero su rama «la tabla ya existía» los omite. Se añaden donde faltan.
--
-- Único punto donde se converge hacia la consolidación y no hacia la
-- historia: la unicidad (tenant_id, id) de `auth_sessions` y
-- (tenant_id, id, user_id) de `memberships`. La historia la declaró como
-- índice único y la consolidación como restricción UNIQUE. Convertir la
-- restricción en índice exige soltar las FOREIGN KEY que dependen de ella;
-- convertir el índice en restricción es una sola sentencia sin reescritura,
-- y el nombre pasa a ser el que PostgreSQL da a una restricción UNIQUE.
--
-- Nada de esto toca datos. Todo es idempotente: cada rama comprueba el
-- estado de la base antes de actuar, así que la migración es la misma para
-- una base que vivió la historia, una que salió de la consolidación y una que
-- ya la aplicó.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- a) Nombres históricos para restricciones que la consolidación bautizó sola.
--
-- Se renombra sólo si existe la restricción con el nombre automático, no
-- existe aún con el histórico y su definición contiene la marca esperada:
-- los nombres `_check`/`_check1` dependen del orden de creación y no basta
-- con fiarse de ellos.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  regla record;
  definicion text;
BEGIN
  FOR regla IN
    SELECT * FROM (VALUES
      ('audit_logs', 'audit_logs_tenant_id_user_id_fkey', 'audit_tenant_user_membership_fk', 'memberships'),
      ('auth_refresh_tokens', 'auth_refresh_tokens_tenant_id_replaced_by_id_fkey', 'auth_refresh_tokens_replaced_by_fk', 'replaced_by_id'),
      ('clients', 'clients_tenant_id_assigned_to_fkey', 'clients_assigned_to_membership_fk', 'assigned_to'),
      ('clients', 'clients_tenant_id_created_by_fkey', 'clients_created_by_membership_fk', 'created_by'),
      ('clients', 'clients_tenant_id_reviewed_by_fkey', 'clients_reviewed_by_membership_fk', 'reviewed_by'),
      ('loans', 'loans_tenant_id_assigned_to_fkey', 'loans_assigned_to_membership_fk', 'assigned_to'),
      ('loans', 'loans_tenant_id_created_by_fkey', 'loans_tenant_creator_membership_fk', 'created_by'),
      ('loans', 'loans_currency_check', 'loans_currency_format', 'currency'),
      ('memberships', 'memberships_check', 'memberships_bypass_admin_only', 'bypass_schedule_restrictions'),
      ('memberships', 'memberships_preferred_session_duration_minutes_check', 'memberships_session_duration_check', 'preferred_session_duration_minutes'),
      ('memberships', 'memberships_tenant_id_role_id_fkey', 'memberships_tenant_role_fk', 'role_id'),
      ('organizations', 'organizations_check', 'organizations_loan_amount_policy_check', 'minimum_loan_amount'),
      ('organizations', 'organizations_check1', 'organizations_access_schedule_time_check', 'access_start_time'),
      ('organizations', 'organizations_max_session_duration_minutes_check', 'organizations_session_duration_check', 'max_session_duration_minutes'),
      ('payments', 'payments_check', 'payments_location_pair', 'longitude'),
      ('payments', 'payments_check1', 'payments_void_state_consistency', 'voided_at'),
      ('payments', 'payments_currency_check', 'payments_currency_format', 'currency'),
      ('payments', 'payments_latitude_check', 'payments_latitude_range', 'latitude'),
      ('payments', 'payments_longitude_check', 'payments_longitude_range', 'longitude'),
      ('payments', 'payments_request_fingerprint_check', 'payments_request_fingerprint_format', 'request_fingerprint'),
      ('payments', 'payments_tenant_id_received_by_fkey', 'payments_tenant_receiver_membership_fk', 'received_by'),
      ('payments', 'payments_tenant_id_voided_by_fkey', 'payments_voided_by_fk', 'voided_by'),
      ('users', 'users_auth_version_check', 'users_auth_version_positive', 'auth_version')
    ) AS reglas(tabla, nombre_automatico, nombre_historico, marca)
  LOOP
    SELECT pg_get_constraintdef(con.oid) INTO definicion
      FROM pg_constraint con
     WHERE con.conrelid = format('public.%I', regla.tabla)::regclass
       AND con.conname = regla.nombre_automatico;
    CONTINUE WHEN definicion IS NULL;
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM pg_constraint con
       WHERE con.conrelid = format('public.%I', regla.tabla)::regclass
         AND con.conname = regla.nombre_historico
    );
    IF position(regla.marca IN definicion) = 0 THEN
      RAISE EXCEPTION
        '117: % en % no tiene la definición esperada (%); no se renombra a ciegas',
        regla.nombre_automatico, regla.tabla, definicion;
    END IF;
    EXECUTE format(
      'ALTER TABLE %I RENAME CONSTRAINT %I TO %I',
      regla.tabla, regla.nombre_automatico, regla.nombre_historico
    );
  END LOOP;
END $$;

-- La 015 declara una sola restricción para los dos saldos; la consolidación
-- escribió dos. Se sustituyen sólo donde falta la histórica, para no
-- reescanear `payments` en una base que ya la tiene.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.payments'::regclass
       AND conname = 'payments_balance_snapshot_valid'
  ) THEN
    ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_balance_after_check;
    ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_balance_before_check;
    ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_balance_snapshot_valid;
    ALTER TABLE payments
      ADD CONSTRAINT payments_balance_snapshot_valid
      CHECK (balance_before >= 0 AND balance_after >= 0);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- b) auth_sessions: el contrato de la 016.
-- ---------------------------------------------------------------------------
ALTER TABLE auth_sessions
  ALTER COLUMN key_thumbprint DROP NOT NULL,
  ALTER COLUMN public_jwk DROP NOT NULL,
  ALTER COLUMN refresh_family_id DROP NOT NULL,
  ALTER COLUMN current_refresh_token_hash DROP NOT NULL,
  ALTER COLUMN refresh_expires_at DROP NOT NULL,
  ALTER COLUMN dpop_nonce DROP NOT NULL;

ALTER TABLE auth_sessions
  DROP CONSTRAINT IF EXISTS auth_sessions_public_jwk_check;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.auth_sessions'::regclass
       AND conname = 'auth_sessions_active_requires_dpop'
  ) THEN
    ALTER TABLE auth_sessions
      DROP CONSTRAINT IF EXISTS auth_sessions_active_requires_dpop;
    ALTER TABLE auth_sessions
      ADD CONSTRAINT auth_sessions_active_requires_dpop
      CHECK (
        revoked_at IS NOT NULL
        OR (
          key_thumbprint IS NOT NULL
          AND public_jwk IS NOT NULL
          AND refresh_family_id IS NOT NULL
          AND current_refresh_token_hash IS NOT NULL
          AND refresh_expires_at IS NOT NULL
          AND dpop_nonce IS NOT NULL
        )
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.auth_sessions'::regclass
       AND conname = 'auth_sessions_public_jwk_object'
  ) THEN
    ALTER TABLE auth_sessions
      DROP CONSTRAINT IF EXISTS auth_sessions_public_jwk_object;
    ALTER TABLE auth_sessions
      ADD CONSTRAINT auth_sessions_public_jwk_object
      CHECK (public_jwk IS NULL OR jsonb_typeof(public_jwk) = 'object');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Unicidad como restricción en los dos linajes.
--
-- `ADD CONSTRAINT ... UNIQUE USING INDEX` adopta el índice existente sin
-- reconstruirlo ni soltar las FOREIGN KEY que ya se apoyan en él; el índice
-- pasa a llamarse como la restricción.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.auth_sessions'::regclass
       AND conname = 'auth_sessions_tenant_id_id_key'
  ) AND EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'auth_sessions'
       AND indexname = 'idx_auth_sessions_tenant_id'
  ) THEN
    ALTER TABLE auth_sessions
      DROP CONSTRAINT IF EXISTS auth_sessions_tenant_id_id_key;
    ALTER TABLE auth_sessions
      ADD CONSTRAINT auth_sessions_tenant_id_id_key
      UNIQUE USING INDEX idx_auth_sessions_tenant_id;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.memberships'::regclass
       AND conname = 'memberships_tenant_id_id_user_id_key'
  ) AND EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'memberships'
       AND indexname = 'idx_memberships_tenant_id_user'
  ) THEN
    ALTER TABLE memberships
      DROP CONSTRAINT IF EXISTS memberships_tenant_id_id_user_id_key;
    ALTER TABLE memberships
      ADD CONSTRAINT memberships_tenant_id_id_user_id_key
      UNIQUE USING INDEX idx_memberships_tenant_id_user;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- c) Índices de la 015 y la 016.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_session
  ON auth_refresh_tokens(tenant_id, session_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_family
  ON auth_refresh_tokens(tenant_id, family_id);
CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_expiration
  ON auth_refresh_tokens(tenant_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_dpop_proofs_expiration
  ON dpop_proofs(tenant_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_key_thumbprint
  ON auth_sessions(tenant_id, key_thumbprint)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_payment_receipts_tenant_generated
  ON payment_receipts(tenant_id, generated_at DESC);

-- ---------------------------------------------------------------------------
-- d) FOREIGN KEY de la v1 hacia users.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.audit_logs'::regclass
       AND conname = 'audit_logs_user_id_fkey'
  ) THEN
    ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_user_id_fkey;
    ALTER TABLE audit_logs
      ADD CONSTRAINT audit_logs_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.loans'::regclass
       AND conname = 'loans_created_by_fkey'
  ) THEN
    ALTER TABLE loans DROP CONSTRAINT IF EXISTS loans_created_by_fkey;
    ALTER TABLE loans
      ADD CONSTRAINT loans_created_by_fkey
      FOREIGN KEY (created_by) REFERENCES users(id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.payments'::regclass
       AND conname = 'payments_received_by_fkey'
  ) THEN
    ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_received_by_fkey;
    ALTER TABLE payments
      ADD CONSTRAINT payments_received_by_fkey
      FOREIGN KEY (received_by) REFERENCES users(id);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- e) loan_workouts: los CHECK que la rama «ya existía» de la 026 no puso.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.loan_workouts'::regclass
       AND conname = 'loan_workouts_document_version_check'
  ) THEN
    ALTER TABLE loan_workouts
      DROP CONSTRAINT IF EXISTS loan_workouts_document_version_check;
    ALTER TABLE loan_workouts
      ADD CONSTRAINT loan_workouts_document_version_check
      CHECK (document_version >= 1);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.loan_workouts'::regclass
       AND conname = 'loan_workouts_document_snapshot_check'
  ) THEN
    ALTER TABLE loan_workouts
      DROP CONSTRAINT IF EXISTS loan_workouts_document_snapshot_check;
    ALTER TABLE loan_workouts
      ADD CONSTRAINT loan_workouts_document_snapshot_check
      CHECK (document_snapshot IS NULL OR jsonb_typeof(document_snapshot) = 'object');
  END IF;
END $$;

INSERT INTO schema_migrations(version,name)
VALUES(117,'schema_lineage_convergence') ON CONFLICT(version) DO NOTHING;
COMMIT;
