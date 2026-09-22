-- verify-mode: read-only
-- Verificación del upgrade 135: políticas RLS evaluadas una vez por consulta,
-- índices duplicados retirados, índices nuevos y mantenimiento por tabla.
\set ON_ERROR_STOP on
DO $$
DECLARE
  offenders text;
  faltan text;
  sobran text;
  forced int;
  con_rls int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 135) THEN
    RAISE EXCEPTION 'FALLO 135: migration no registrada';
  END IF;

  -- 1. Ninguna política llama a la función ni lee la sesión fila a fila.
  SELECT string_agg(tablename || '.' || policyname, ', ')
    INTO offenders
    FROM pg_policies
   WHERE schemaname = 'public'
     AND (
       COALESCE(qual, '') ~ 'branch_scope_allows_043\('
       OR COALESCE(with_check, '') ~ 'branch_scope_allows_043\('
       OR (length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), '( SELECT ', ''))) / 9
       OR (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), '( SELECT ', ''))) / 9
     );
  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 135: políticas que leen la sesión por fila: %', offenders;
  END IF;

  -- 2. Toda tabla con RLS la fuerza, y toda tabla con tenant_id tiene su política.
  SELECT COUNT(*) FILTER (WHERE relrowsecurity), COUNT(*) FILTER (WHERE relforcerowsecurity)
    INTO con_rls, forced
    FROM pg_class
   WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relrowsecurity;
  IF con_rls <> forced THEN
    RAISE EXCEPTION 'FALLO 135: % tablas con RLS sin FORCE', con_rls - forced;
  END IF;
  SELECT string_agg(c.relname, ', ')
    INTO offenders
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
   WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
     -- Tablas del plano de control y de acceso, sin RLS a propósito: la
     -- pertenencia se resuelve en la sesión; la auditoría M2M registra
     -- rechazos antes de conocer la empresa; las rutas de webhook son del
     -- proveedor de suscripciones.
     AND c.relname NOT IN ('memberships', 'internal_platform_audit_log', 'subscription_webhook_routes')
     AND NOT EXISTS (
       SELECT 1 FROM pg_policies p
        WHERE p.schemaname = 'public' AND p.tablename = c.relname
          AND COALESCE(p.qual, p.with_check) LIKE '%app.tenant_id%'
     );
  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 135: tablas con tenant_id sin política de empresa: %', offenders;
  END IF;

  -- 3. Índices retirados y añadidos.
  SELECT string_agg(indexname, ', ') INTO sobran
    FROM pg_indexes
   WHERE schemaname = 'public'
     AND indexname IN (
       'idx_payment_allocations_tenant_payment_069', 'idx_payment_receipts_tenant_payment_069',
       'idx_loan_disbursements_confirmed_069', 'notifications_recipient_feed_idx',
       'idx_roles_tenant_name', 'idx_client_identity_documents_history',
       'accounting_entry_one_per_event_120', 'idx_payments_date'
     );
  IF sobran IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 135: índices duplicados aún presentes: %', sobran;
  END IF;
  SELECT string_agg(expected, ', ') INTO faltan
    FROM unnest(ARRAY[
      'payment_allocations_goal_payment_idx', 'payment_receipts_tenant_id_payment_id_key',
      'loan_disbursements_confirmed_loan_key', 'notifications_recipient_recent_075',
      'roles_tenant_id_name_key', 'accounting_entry_one_event_131',
      'idx_payment_allocations_late_fee_135', 'idx_payment_promises_tenant_loan_135',
      'idx_payments_tenant_date_id_135'
    ]) AS expected
   WHERE NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = expected);
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 135: índices esperados ausentes: %', faltan;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE indexname = 'idx_payment_allocations_late_fee_135'
      AND indexdef LIKE '%WHERE (late_fee_amount > (0)::numeric)%'
  ) THEN
    RAISE EXCEPTION 'FALLO 135: el índice de mora cobrada no es parcial';
  END IF;

  -- 4. Mantenimiento por tabla.
  SELECT string_agg(relname, ', ') INTO faltan
    FROM unnest(ARRAY['installments', 'payments', 'payment_allocations', 'audit_logs']) AS relname
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_class
      WHERE oid = ('public.' || relname)::regclass
        AND array_to_string(reloptions, ',') LIKE '%autovacuum_vacuum_scale_factor=%'
        AND array_to_string(reloptions, ',') LIKE '%autovacuum_analyze_scale_factor=%'
   );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 135: tablas sin autovacuum ajustado: %', faltan;
  END IF;
END $$;
SELECT 'VERIFY 135 OK' AS resultado;
