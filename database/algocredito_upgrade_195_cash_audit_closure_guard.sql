-- migration-window: maintenance
--195: ningún cierre de Caja termina con un arqueo activo en su alcance (2026-11-22).
-- Cuadre y cierre de jornada, cuadre y cierre de custodia y cierre del día de
-- bóveda se rechazan mientras un arqueo OPEN/DECLARED con bloqueo vigente
-- cubra su caja, custodia o bóveda. Solo añade funciones y disparadores: no
-- cambia saldos, asientos, diferencias, movimientos ni la historia. 061 a 194
-- quedan intactas.
\set ON_ERROR_STOP on
BEGIN;

/*
 * Candado transaccional por empresa y sucursal. El arqueo lo toma exclusivo al
 * nacer; un cierre lo toma compartido antes de comprobar. Así un arqueo y un
 * cierre de la misma sucursal no se cruzan, y dos cierres no se esperan entre
 * sí. Se libera con la transacción.
 */
CREATE OR REPLACE FUNCTION cash_audit_scope_lock_195(
  p_tenant_id uuid, p_branch_id uuid, p_exclusive boolean
) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  k bigint := hashtextextended(p_tenant_id::text || ':' || p_branch_id::text || ':cash-audit-closure-195', 0);
BEGIN
  IF p_exclusive THEN
    PERFORM pg_advisory_xact_lock(k);
  ELSE
    PERFORM pg_advisory_xact_lock_shared(k);
  END IF;
END $$;

/*
 * Arqueo activo que impide un cierre. Alcance por tipo de cierre:
 *   SESSION   — la caja o la jornada que se cierra.
 *   CUSTODY   — el arqueo de bóveda de esa bóveda o el del propio oficial.
 *   VAULT_DAY — cualquier arqueo de la sucursal en la moneda de la bóveda.
 * Toma el candado compartido antes de leer: lo que devuelve sigue valiendo
 * hasta el COMMIT del cierre.
 */
CREATE OR REPLACE FUNCTION cash_audit_closure_blocker_195(
  p_tenant_id uuid, p_closure varchar, p_branch_id uuid, p_currency char(3),
  p_cash_register_id uuid, p_cash_session_id uuid, p_vault_id uuid, p_officer_user_id uuid
) RETURNS TABLE(audit_code varchar, audit_type varchar, status varchar)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF p_closure NOT IN ('SESSION', 'CUSTODY', 'VAULT_DAY') THEN
    RAISE EXCEPTION 'CASH_AUDIT_CLOSURE_KIND_INVALID';
  END IF;
  PERFORM public.cash_audit_scope_lock_195(p_tenant_id, p_branch_id, false);
  RETURN QUERY
  SELECT a.audit_code, a.audit_type, a.status
    FROM public.cash_audits a
   WHERE a.tenant_id = p_tenant_id
     AND a.status IN ('OPEN', 'DECLARED')
     AND a.operations_locked
     AND CASE p_closure
       WHEN 'SESSION' THEN
         a.cash_register_id = p_cash_register_id OR a.cash_session_id = p_cash_session_id
       WHEN 'CUSTODY' THEN
         (a.audit_type = 'VAULT' AND a.vault_id = p_vault_id) OR a.custodian_user_id = p_officer_user_id
       ELSE
         a.vault_id = p_vault_id OR (a.branch_id = p_branch_id AND a.currency = p_currency)
     END
   ORDER BY a.started_at, a.id
   LIMIT 1;
END $$;

CREATE OR REPLACE FUNCTION cash_audit_closure_guard_195() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  blocker varchar;
BEGIN
  IF TG_TABLE_NAME = 'cash_sessions' THEN
    SELECT b.audit_code INTO blocker FROM public.cash_audit_closure_blocker_195(
      NEW.tenant_id, 'SESSION', NEW.branch_id, NEW.currency,
      NEW.cash_register_id, NEW.id, NULL, NULL) b;
  ELSIF TG_TABLE_NAME = 'cash_officer_custodies' THEN
    SELECT b.audit_code INTO blocker FROM public.cash_audit_closure_blocker_195(
      NEW.tenant_id, 'CUSTODY', NEW.branch_id, NEW.currency,
      NULL, NULL, NEW.vault_id, NEW.officer_user_id) b;
  ELSE
    SELECT b.audit_code INTO blocker FROM public.cash_audit_closure_blocker_195(
      NEW.tenant_id, 'VAULT_DAY', NEW.branch_id, NEW.currency,
      NULL, NULL, NEW.vault_id, NULL) b;
  END IF;
  IF blocker IS NOT NULL THEN
    RAISE EXCEPTION 'CASH_AUDIT_BLOCKS_CLOSURE';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION cash_audit_scope_lock_insert_195() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM public.cash_audit_scope_lock_195(NEW.tenant_id, NEW.branch_id, true);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS cash_session_audit_closure_guard_195 ON cash_sessions;
CREATE TRIGGER cash_session_audit_closure_guard_195
  BEFORE UPDATE OF status ON cash_sessions FOR EACH ROW
  WHEN (NEW.status IN ('SUBMITTED', 'CLOSED') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION cash_audit_closure_guard_195();

DROP TRIGGER IF EXISTS cash_custody_audit_closure_guard_195 ON cash_officer_custodies;
CREATE TRIGGER cash_custody_audit_closure_guard_195
  BEFORE UPDATE OF status ON cash_officer_custodies FOR EACH ROW
  WHEN (NEW.status IN ('SUBMITTED', 'CLOSED') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION cash_audit_closure_guard_195();

DROP TRIGGER IF EXISTS cash_vault_day_audit_closure_guard_195 ON cash_vault_days;
CREATE TRIGGER cash_vault_day_audit_closure_guard_195
  BEFORE UPDATE OF status ON cash_vault_days FOR EACH ROW
  WHEN (NEW.status = 'CLOSED' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION cash_audit_closure_guard_195();

DROP TRIGGER IF EXISTS cash_audit_scope_lock_195 ON cash_audits;
CREATE TRIGGER cash_audit_scope_lock_195
  BEFORE INSERT ON cash_audits FOR EACH ROW
  EXECUTE FUNCTION cash_audit_scope_lock_insert_195();

CREATE OR REPLACE FUNCTION cash_audit_closure_contract_195() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM public.account_holder_branch_transfers_contract_194();
  IF (SELECT count(*) FROM pg_trigger
       WHERE tgname IN ('cash_session_audit_closure_guard_195', 'cash_custody_audit_closure_guard_195',
                        'cash_vault_day_audit_closure_guard_195', 'cash_audit_scope_lock_195')
         AND NOT tgisinternal AND tgenabled = 'O') <> 4 THEN
    RAISE EXCEPTION 'CASH_AUDIT_CLOSURE_CONTRACT';
  END IF;
  IF position('cash_audit_scope_lock_195' IN pg_get_functiondef('public.cash_audit_closure_blocker_195(uuid,varchar,uuid,char,uuid,uuid,uuid,uuid)'::regprocedure)) = 0
  OR position('CASH_AUDIT_BLOCKS_CLOSURE' IN pg_get_functiondef('public.cash_audit_closure_guard_195()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CASH_AUDIT_CLOSURE_CONTRACT';
  END IF;
END $$;

INSERT INTO schema_migrations(version, name)
VALUES (195, 'Cash closures blocked by active audits') ON CONFLICT (version) DO NOTHING;
COMMIT;
