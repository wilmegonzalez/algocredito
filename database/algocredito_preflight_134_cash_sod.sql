-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM cash_register_assignments c
    JOIN cash_officer_assignments o
      ON o.tenant_id = c.tenant_id AND o.officer_user_id = c.cashier_user_id
     AND o.status = 'ACTIVE'
    WHERE c.status = 'ACTIVE'
  ) OR EXISTS (
    SELECT 1 FROM cash_register_assignments WHERE status = 'ACTIVE' AND dual_profile_exception
  ) OR EXISTS (
    SELECT 1 FROM cash_officer_assignments WHERE status = 'ACTIVE' AND dual_profile_exception
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT_134_CASH_SOD_CONFLICT'
      USING ERRCODE = 'P0001',
            HINT = 'Finaliza conflicto operativo antes de aplicar. Migration no selecciona persona ni elimina historia.';
  END IF;
END $$;
SELECT 'PREFLIGHT 134 OK' AS resultado;
