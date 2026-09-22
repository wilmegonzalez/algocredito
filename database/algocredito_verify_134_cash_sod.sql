-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 134) THEN
    RAISE EXCEPTION 'FALLO 134: migration no registrada';
  END IF;
  IF EXISTS (
    SELECT 1 FROM cash_register_assignments c JOIN cash_officer_assignments o
      ON o.tenant_id=c.tenant_id AND o.officer_user_id=c.cashier_user_id AND o.status='ACTIVE'
    WHERE c.status='ACTIVE'
  ) THEN RAISE EXCEPTION 'FALLO 134: perfil dual activo'; END IF;
END $$;
SELECT 'VERIFY 134 OK' AS resultado;
