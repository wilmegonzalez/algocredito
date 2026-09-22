-- PrestaFlow 065: corrige el disparador de sucursal de las tablas hijas de
-- préstamo, que impedía registrar gestiones de cobranza y promesas de pago.
--
-- El upgrade 042 creó una sola función, `set_loan_child_branch_scope_042()`,
-- compartida por cinco tablas, y decidía dentro con `TG_TABLE_NAME`:
--
--   IF NEW.servicing_branch_id IS NULL
--      OR (TG_TABLE_NAME IN (...tres tablas...) AND NEW.origin_branch_id IS NULL)
--
-- PL/pgSQL no evalúa esa condición de forma perezosa: compila la expresión
-- entera contra el rowtype real de `NEW` la primera vez que la alcanza. En
-- `collection_actions` y `payment_promises`, que **no** tienen la columna
-- `origin_branch_id`, la compilación falla siempre:
--
--   ERROR: record "new" has no field "origin_branch_id"  (SQLSTATE 42703)
--
-- El resultado es que ninguna gestión de cobranza ni promesa de pago podía
-- insertarse, independientemente de los valores enviados: el módulo de
-- cobranza estaba completamente bloqueado.
--
-- La corrección separa la lógica en dos funciones, cada una compilada solo
-- contra columnas que su tabla realmente tiene. Ninguna referencia a una
-- columna inexistente sobrevive, así que el fallo no puede reaparecer al
-- añadir tablas nuevas: una tabla sin `origin_branch_id` usa la primera
-- función y una tabla con ella usa la segunda.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Tablas hijas que solo llevan sucursal de servicio.
--
-- `collection_actions` y `payment_promises`: una gestión de cobranza ocurre
-- donde se atiende el préstamo hoy, no donde se originó.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION set_loan_servicing_branch_065()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  loan_servicing_branch_id uuid;
BEGIN
  IF NEW.servicing_branch_id IS NULL THEN
    SELECT loan.servicing_branch_id
      INTO loan_servicing_branch_id
    FROM loans AS loan
    WHERE loan.tenant_id = NEW.tenant_id
      AND loan.id = NEW.loan_id;

    NEW.servicing_branch_id := loan_servicing_branch_id;
  END IF;

  IF NEW.servicing_branch_id IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'loan_child_branch_required_042',
      MESSAGE = 'The loan has no servicing branch';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. Fotos de cartera, que conservan además la sucursal de origen.
--
-- Un informe histórico debe poder responder "¿qué sucursal colocó este
-- préstamo?" aunque la cartera se haya trasladado después.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION set_loan_snapshot_branch_scope_065()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  loan_origin_branch_id uuid;
  loan_servicing_branch_id uuid;
BEGIN
  IF NEW.servicing_branch_id IS NULL OR NEW.origin_branch_id IS NULL THEN
    SELECT loan.origin_branch_id, loan.servicing_branch_id
      INTO loan_origin_branch_id, loan_servicing_branch_id
    FROM loans AS loan
    WHERE loan.tenant_id = NEW.tenant_id
      AND loan.id = NEW.loan_id;

    NEW.servicing_branch_id := COALESCE(
      NEW.servicing_branch_id,
      loan_servicing_branch_id
    );
    NEW.origin_branch_id := COALESCE(
      NEW.origin_branch_id,
      loan_origin_branch_id
    );
  END IF;

  IF NEW.servicing_branch_id IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'loan_child_branch_required_042',
      MESSAGE = 'The loan has no servicing branch';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------
-- 3. Reapuntar los cinco disparadores.
-- ---------------------------------------------------------------------------

DROP TRIGGER IF EXISTS set_collection_action_branch_scope_042
  ON collection_actions;
CREATE TRIGGER set_collection_action_branch_scope_065
BEFORE INSERT ON collection_actions
FOR EACH ROW
EXECUTE FUNCTION set_loan_servicing_branch_065();

DROP TRIGGER IF EXISTS set_payment_promise_branch_scope_042
  ON payment_promises;
CREATE TRIGGER set_payment_promise_branch_scope_065
BEFORE INSERT ON payment_promises
FOR EACH ROW
EXECUTE FUNCTION set_loan_servicing_branch_065();

DROP TRIGGER IF EXISTS set_aging_snapshot_branch_scope_042
  ON portfolio_aging_snapshot_loans;
CREATE TRIGGER set_aging_snapshot_branch_scope_065
BEFORE INSERT ON portfolio_aging_snapshot_loans
FOR EACH ROW
EXECUTE FUNCTION set_loan_snapshot_branch_scope_065();

DROP TRIGGER IF EXISTS set_goal_snapshot_branch_scope_042
  ON collection_goal_portfolio_snapshots;
CREATE TRIGGER set_goal_snapshot_branch_scope_065
BEFORE INSERT ON collection_goal_portfolio_snapshots
FOR EACH ROW
EXECUTE FUNCTION set_loan_snapshot_branch_scope_065();

DROP TRIGGER IF EXISTS set_rate_snapshot_branch_scope_042
  ON portfolio_rate_snapshot_loans;
CREATE TRIGGER set_rate_snapshot_branch_scope_065
BEFORE INSERT ON portfolio_rate_snapshot_loans
FOR EACH ROW
EXECUTE FUNCTION set_loan_snapshot_branch_scope_065();

-- La función del 042 queda sin uso: dejarla invitaría a reengancharla.
DROP FUNCTION IF EXISTS set_loan_child_branch_scope_042();

INSERT INTO schema_migrations (version, name)
VALUES (65, 'collection_branch_scope_fix')
ON CONFLICT (version) DO NOTHING;

COMMIT;
