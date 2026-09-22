-- PrestaFlow 051: cierre directo de jornadas del propietario.
-- El propietario no se autoaprueba; su cierre queda explícitamente marcado
-- como directo y se conserva cualquier diferencia para conciliación posterior.
BEGIN;

ALTER TABLE cash_session_closures
  DROP CONSTRAINT IF EXISTS cash_session_closures_status_valid_048;

ALTER TABLE cash_session_closures
  ADD CONSTRAINT cash_session_closures_status_valid_051 CHECK (
    status IN (
      'SUBMITTED',
      'UNDER_REVIEW',
      'APPROVED',
      'REJECTED',
      'SUPERSEDED',
      'CLOSED_DIRECT'
    )
  );

-- La opción heredada deja de habilitar una autoaprobación. El flujo correcto
-- del propietario pasa a ser cierre directo dentro del backend.
UPDATE cash_settings
SET allow_owner_self_approval = false
WHERE allow_owner_self_approval;

INSERT INTO schema_migrations (version, name)
VALUES (51, 'owner_direct_cash_closure')
ON CONFLICT (version) DO NOTHING;

COMMIT;
