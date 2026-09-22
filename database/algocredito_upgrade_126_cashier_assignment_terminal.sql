-- AlgoCrédito 126: una asignación cajero-caja finalizada es terminal.
-- Una nueva etapa siempre se inserta como otra fila; jamás se reactiva la
-- evidencia histórica. No toca jornadas, efectivo ni asientos.
\set ON_ERROR_STOP on
BEGIN;

CREATE OR REPLACE FUNCTION cash_register_assignment_status_guard_126()
RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'INACTIVE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'CASH_REGISTER_ASSIGNMENT_ALREADY_FINISHED'
      USING ERRCODE = 'P0001',
            DETAIL = 'La asignación ' || OLD.id
              || ' ya finalizó; crea una asignación nueva.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_register_assignment_status_guard_126
  ON cash_register_assignments;
CREATE TRIGGER cash_register_assignment_status_guard_126
BEFORE UPDATE OF status ON cash_register_assignments
FOR EACH ROW EXECUTE FUNCTION cash_register_assignment_status_guard_126();

INSERT INTO schema_migrations(version, name)
VALUES (126, 'cashier_assignment_terminal')
ON CONFLICT (version) DO NOTHING;

COMMIT;
