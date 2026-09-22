-- PrestaFlow 081: los motivos de caja que la 076 no alcanzó.
--
-- La migración 076 bajó el mínimo de los motivos a tres caracteres buscando
-- restricciones con la forma `length(btrim(reason)) >= 5`. Cuatro se le
-- escaparon porque no tienen esa forma: viven dentro de una restricción
-- compuesta que además describe el estado de la fila, y el texto va envuelto
-- en un `COALESCE`.
--
--   CHECK (... OR (rejected_by IS NOT NULL AND rejected_at IS NOT NULL
--                  AND length(btrim(COALESCE(rejection_reason, ''))) >= 5))
--
-- El resultado era que «Dup» valía como motivo para revertir un movimiento
-- de caja pero no para revertir una transferencia, sin ninguna razón de
-- negocio detrás: solo la forma en que estaba escrita cada restricción.
--
-- Relajar un CHECK nunca puede fallar sobre datos existentes: todo lo que
-- cumplía el umbral de cinco cumple el de tres.
--
-- `extraordinary_reason` se queda en cinco a propósito. No es un motivo, es
-- la justificación de haber roto el circuito habitual de custodia, y ahí un
-- relato corto sí aporta.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- cash_limit_exception_requests: motivo de la decisión
-- ---------------------------------------------------------------------------
ALTER TABLE cash_limit_exception_requests
  DROP CONSTRAINT IF EXISTS cash_limit_exception_decision_shape_057;
ALTER TABLE cash_limit_exception_requests
  ADD CONSTRAINT cash_limit_exception_decision_shape_057 CHECK (
    (
      status IN ('PENDING', 'CANCELLED')
      AND decided_by IS NULL AND decided_at IS NULL
      AND reauthenticated_at IS NULL
    )
    OR (
      status IN ('APPROVED', 'REJECTED', 'CONSUMED')
      AND decided_by IS NOT NULL AND decided_at IS NOT NULL
      AND reauthenticated_at IS NOT NULL
      AND length(btrim(COALESCE(decision_reason, ''))) >= 3
    )
  );

-- ---------------------------------------------------------------------------
-- cash_limit_policies: motivo de la desactivación
-- ---------------------------------------------------------------------------
ALTER TABLE cash_limit_policies
  DROP CONSTRAINT IF EXISTS cash_limit_policies_disabled_shape_057;
ALTER TABLE cash_limit_policies
  ADD CONSTRAINT cash_limit_policies_disabled_shape_057 CHECK (
    (status = 'ACTIVE' AND disabled_by IS NULL AND disabled_at IS NULL)
    OR (
      status = 'INACTIVE'
      AND disabled_by IS NOT NULL AND disabled_at IS NOT NULL
      AND length(btrim(COALESCE(disabled_reason, ''))) >= 3
    )
  );

-- ---------------------------------------------------------------------------
-- cash_transfers: motivos de rechazo y de reversión
--
-- El mismo umbral que ya usaban `cash_movements.reversal_reason` y
-- `cash_vault_movements.reversal_reason`, que sí alcanzó la 076.
-- ---------------------------------------------------------------------------
ALTER TABLE cash_transfers
  DROP CONSTRAINT IF EXISTS cash_transfers_rejection_shape_060;
ALTER TABLE cash_transfers
  ADD CONSTRAINT cash_transfers_rejection_shape_060 CHECK (
    (rejected_by IS NULL AND rejected_at IS NULL)
    OR (
      rejected_by IS NOT NULL AND rejected_at IS NOT NULL
      AND length(btrim(COALESCE(rejection_reason, ''))) >= 3
    )
  );

ALTER TABLE cash_transfers
  DROP CONSTRAINT IF EXISTS cash_transfers_reversal_shape_060;
ALTER TABLE cash_transfers
  ADD CONSTRAINT cash_transfers_reversal_shape_060 CHECK (
    (reversed_by IS NULL AND reversed_at IS NULL)
    OR (
      reversed_by IS NOT NULL AND reversed_at IS NOT NULL
      AND length(btrim(COALESCE(reversal_reason, ''))) >= 3
    )
  );

INSERT INTO schema_migrations (version, name)
VALUES (81, 'reason_minimum_cash')
ON CONFLICT (version) DO NOTHING;

COMMIT;
