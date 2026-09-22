-- verify-mode: read-only
--
-- Las dos formas de llegar a la versión actual producen el mismo esquema.
-- Comprueba el resultado, no el camino: da igual si la base vivió la historia
-- desde la v1 o nació de la consolidación.
\set ON_ERROR_STOP on
DO $$
DECLARE
  faltan text;
  sobran text;
  nulas text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=117 OR (version>117 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN RAISE EXCEPTION 'FALLO 117: migración no registrada'; END IF;

  -- a) Los nombres históricos existen...
  SELECT string_agg(esperada.tabla || '.' || esperada.nombre, ', ') INTO faltan
  FROM (VALUES
    ('audit_logs', 'audit_tenant_user_membership_fk'),
    ('auth_refresh_tokens', 'auth_refresh_tokens_replaced_by_fk'),
    ('clients', 'clients_assigned_to_membership_fk'),
    ('clients', 'clients_created_by_membership_fk'),
    ('clients', 'clients_reviewed_by_membership_fk'),
    ('loans', 'loans_assigned_to_membership_fk'),
    ('loans', 'loans_tenant_creator_membership_fk'),
    ('loans', 'loans_currency_format'),
    ('memberships', 'memberships_bypass_admin_only'),
    ('memberships', 'memberships_session_duration_check'),
    ('memberships', 'memberships_tenant_role_fk'),
    ('organizations', 'organizations_loan_amount_policy_check'),
    ('organizations', 'organizations_access_schedule_time_check'),
    ('organizations', 'organizations_session_duration_check'),
    ('payments', 'payments_balance_snapshot_valid'),
    ('payments', 'payments_location_pair'),
    ('payments', 'payments_void_state_consistency'),
    ('payments', 'payments_currency_format'),
    ('payments', 'payments_latitude_range'),
    ('payments', 'payments_longitude_range'),
    ('payments', 'payments_request_fingerprint_format'),
    ('payments', 'payments_tenant_receiver_membership_fk'),
    ('payments', 'payments_voided_by_fk'),
    ('users', 'users_auth_version_positive'),
    -- b) auth_sessions según la 016
    ('auth_sessions', 'auth_sessions_active_requires_dpop'),
    ('auth_sessions', 'auth_sessions_public_jwk_object'),
    -- unicidad como restricción
    ('auth_sessions', 'auth_sessions_tenant_id_id_key'),
    ('memberships', 'memberships_tenant_id_id_user_id_key'),
    -- d) FOREIGN KEY de la v1
    ('audit_logs', 'audit_logs_user_id_fkey'),
    ('loans', 'loans_created_by_fkey'),
    ('payments', 'payments_received_by_fkey'),
    -- e) loan_workouts
    ('loan_workouts', 'loan_workouts_document_version_check'),
    ('loan_workouts', 'loan_workouts_document_snapshot_check')
  ) AS esperada(tabla, nombre)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_constraint con
     WHERE con.conrelid = format('public.%I', esperada.tabla)::regclass
       AND con.conname = esperada.nombre
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 117: faltan restricciones: %', faltan;
  END IF;

  -- ...y los automáticos de la consolidación ya no.
  SELECT string_agg(con.conrelid::regclass::text || '.' || con.conname, ', ')
    INTO sobran
    FROM pg_constraint con
   WHERE con.conname IN (
     'audit_logs_tenant_id_user_id_fkey',
     'auth_refresh_tokens_tenant_id_replaced_by_id_fkey',
     'auth_sessions_public_jwk_check',
     'clients_tenant_id_assigned_to_fkey', 'clients_tenant_id_created_by_fkey',
     'clients_tenant_id_reviewed_by_fkey',
     'loans_tenant_id_assigned_to_fkey', 'loans_tenant_id_created_by_fkey',
     'loans_currency_check',
     'memberships_check', 'memberships_preferred_session_duration_minutes_check',
     'memberships_tenant_id_role_id_fkey',
     'organizations_check', 'organizations_check1',
     'organizations_max_session_duration_minutes_check',
     'payments_balance_after_check', 'payments_balance_before_check',
     'payments_check', 'payments_check1', 'payments_currency_check',
     'payments_latitude_check', 'payments_longitude_check',
     'payments_request_fingerprint_check',
     'payments_tenant_id_received_by_fkey', 'payments_tenant_id_voided_by_fkey',
     'users_auth_version_check'
   );
  IF sobran IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 117: quedan nombres automáticos: %', sobran;
  END IF;

  -- b) Las columnas DPoP admiten nulo; la restricción exige que las sesiones
  -- activas las tengan.
  SELECT string_agg(column_name, ', ') INTO nulas
    FROM information_schema.columns
   WHERE table_schema='public' AND table_name='auth_sessions'
     AND column_name IN (
       'key_thumbprint', 'public_jwk', 'refresh_family_id',
       'current_refresh_token_hash', 'refresh_expires_at', 'dpop_nonce'
     )
     AND is_nullable = 'NO';
  IF nulas IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 117: auth_sessions sigue con NOT NULL en %', nulas;
  END IF;
  IF EXISTS (
    SELECT 1 FROM auth_sessions
     WHERE revoked_at IS NULL
       AND (key_thumbprint IS NULL OR public_jwk IS NULL
            OR refresh_family_id IS NULL OR current_refresh_token_hash IS NULL
            OR refresh_expires_at IS NULL OR dpop_nonce IS NULL)
  ) THEN
    RAISE EXCEPTION 'FALLO 117: hay sesiones activas sin DPoP';
  END IF;

  -- Los índices históricos que faltaban no quedan como índices sueltos
  -- convertidos, sino como lo que declaran la 015 y la 016.
  SELECT string_agg(esperado.nombre, ', ') INTO faltan
  FROM (VALUES
    ('idx_auth_refresh_tokens_session'),
    ('idx_auth_refresh_tokens_family'),
    ('idx_auth_refresh_tokens_expiration'),
    ('idx_dpop_proofs_expiration'),
    ('idx_auth_sessions_key_thumbprint'),
    ('idx_payment_receipts_tenant_generated')
  ) AS esperado(nombre)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname='public' AND indexname=esperado.nombre
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 117: faltan índices: %', faltan;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname='public'
       AND indexname IN ('idx_auth_sessions_tenant_id', 'idx_memberships_tenant_id_user')
  ) THEN
    RAISE EXCEPTION 'FALLO 117: la unicidad sigue como índice suelto';
  END IF;

  -- e) Sin filas que contradigan los CHECK recuperados.
  IF EXISTS (
    SELECT 1 FROM loan_workouts
     WHERE document_version < 1
        OR (document_snapshot IS NOT NULL AND jsonb_typeof(document_snapshot) <> 'object')
  ) THEN
    RAISE EXCEPTION 'FALLO 117: loan_workouts contradice sus CHECK de documento';
  END IF;

  RAISE NOTICE 'VERIFY 117 OK';
END $$;
