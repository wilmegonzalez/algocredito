-- AlgoCrédito 119: una custodia cerrada es terminal (ADR-007, VAULT-INV-010).
--
-- Cerrar la custodia del oficial devuelve a la bóveda el remanente que él
-- declaró: entra un movimiento RETURN_FROM_OFFICER en el libro de bóveda, sale
-- el mismo efectivo del libro de billetes del oficial y se asienta
-- OFFICER_FUND_RETURN (Dr 1100 / Cr 1108). Desde ese instante el dinero está
-- en la bóveda y la custodia ya no tiene nada bajo su responsabilidad.
--
-- La disponibilidad de una custodia (`custodyAvailableCash`) parte de
-- `allocated_amount` y descuenta entregas y traspasos; no descuenta la
-- devolución del cierre, porque una custodia cerrada no vuelve a operar. Hasta
-- la 118 la base no impedía que un UPDATE la sacara de CLOSED, y una custodia
-- reabierta habría mostrado como disponible un efectivo que ya está en la
-- bóveda: el mismo billete en dos custodias, que es exactamente lo que la
-- cadena única de custodia (ADR-001) prohíbe.
--
-- Esta migración añade una guarda de transición: ninguna fila de
-- cash_officer_custodies sale de CLOSED, venga de donde venga el UPDATE.
-- `cash_officer_custody_guard_118` se conserva tal cual (identidad, importes y
-- fecha inmutables; sin DELETE): su verify 118 exige que siga activa, y una
-- migración anterior nunca se edita. La regla nueva vive en su propio
-- disparador para que cada guarda señale la migración que la creó.
--
-- No toca datos.
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. CLOSED es terminal.
--
-- Solo mira el estado: el resto de columnas ya lo vigila la guarda 118. Un
-- UPDATE que no cambia el estado de una custodia cerrada (por ejemplo, tocar
-- `last_activity_at`) sigue pasando; el que intenta llevarla a REOPENED,
-- OPEN o cualquier otro estado, no.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cash_officer_custody_status_guard_119() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'CLOSED' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'CASH_CUSTODY_ALREADY_CLOSED'
      USING ERRCODE = 'P0001',
            DETAIL = 'La custodia ' || OLD.id || ' está cerrada y su remanente '
                     || 'ya volvió a la bóveda: no admite la transición a '
                     || coalesce(NEW.status, 'NULL') || '.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cash_officer_custody_status_guard_119 ON cash_officer_custodies;
CREATE TRIGGER cash_officer_custody_status_guard_119
BEFORE UPDATE OF status ON cash_officer_custodies
FOR EACH ROW EXECUTE FUNCTION cash_officer_custody_status_guard_119();

INSERT INTO schema_migrations(version,name)
VALUES(119,'cash_custody_closed_terminal') ON CONFLICT(version) DO NOTHING;
COMMIT;
