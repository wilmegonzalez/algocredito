-- AlgoCrédito 134: Cajero y Oficial de caja nunca comparten vigencia activa.
\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM cash_register_assignments c JOIN cash_officer_assignments o
      ON o.tenant_id = c.tenant_id AND o.officer_user_id = c.cashier_user_id
     AND o.status = 'ACTIVE' WHERE c.status = 'ACTIVE'
  ) OR EXISTS (SELECT 1 FROM cash_register_assignments WHERE status='ACTIVE' AND dual_profile_exception)
     OR EXISTS (SELECT 1 FROM cash_officer_assignments WHERE status='ACTIVE' AND dual_profile_exception) THEN
    RAISE EXCEPTION 'CASH_SOD_CONFLICT_134' USING ERRCODE = 'P0001';
  END IF;
END $$;

ALTER TABLE cash_register_assignments
  DROP CONSTRAINT IF EXISTS cash_register_assignments_no_active_dual_134;
ALTER TABLE cash_register_assignments
  ADD CONSTRAINT cash_register_assignments_no_active_dual_134
  CHECK (status <> 'ACTIVE' OR dual_profile_exception = false);
ALTER TABLE cash_officer_assignments
  DROP CONSTRAINT IF EXISTS cash_officer_assignments_no_active_dual_134;
ALTER TABLE cash_officer_assignments
  ADD CONSTRAINT cash_officer_assignments_no_active_dual_134
  CHECK (status <> 'ACTIVE' OR dual_profile_exception = false);

CREATE OR REPLACE FUNCTION prevent_dual_cash_profile_056() RETURNS trigger AS $$
DECLARE conflict_exists boolean;
BEGIN
  IF NEW.status <> 'ACTIVE' THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'cash_register_assignments' THEN
    SELECT EXISTS (
      SELECT 1 FROM cash_officer_assignments
       WHERE tenant_id = NEW.tenant_id AND officer_user_id = NEW.cashier_user_id
         AND status = 'ACTIVE'
    ) INTO conflict_exists;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM cash_register_assignments
       WHERE tenant_id = NEW.tenant_id AND cashier_user_id = NEW.officer_user_id
         AND status = 'ACTIVE'
    ) INTO conflict_exists;
  END IF;
  IF conflict_exists THEN
    RAISE EXCEPTION 'CASH_DUAL_PROFILE_DENIED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

INSERT INTO schema_migrations(version, name)
VALUES (134, 'cash_segmentation_of_duties') ON CONFLICT (version) DO NOTHING;
COMMIT;
