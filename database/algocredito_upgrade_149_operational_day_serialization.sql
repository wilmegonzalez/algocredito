-- OCL-02 autorizado: serializar corte diario con hechos en vuelo.
-- Sin nuevos saldos, estados, tablas ni backfill. No modifica historia.
\set ON_ERROR_STOP on
BEGIN;
-- Los escritores comparten el cerrojo hasta COMMIT/ROLLBACK; el cierre y
-- la reapertura lo toman en exclusiva ANTES de leer su foto. Dos cobros
-- siguen siendo concurrentes. SECURITY INVOKER, sin privilegios de dueño.
CREATE OR REPLACE FUNCTION operational_day_lock_149(
 p_tenant_id uuid, p_date date, p_exclusive boolean DEFAULT false
) RETURNS void LANGUAGE plpgsql VOLATILE
SET search_path=pg_catalog,public,pg_temp
AS $$ DECLARE day_key bigint; BEGIN
 IF p_tenant_id IS NULL OR p_date IS NULL
 OR p_tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id',true),'')::uuid THEN
  RAISE EXCEPTION 'OPERATIONAL_DAY_TENANT_CONTEXT_REQUIRED' USING ERRCODE='42501';
 END IF;
 day_key:=hashtextextended('operational-day:'||p_tenant_id::text||':'||p_date::text,149);
 IF p_exclusive THEN PERFORM pg_advisory_xact_lock(day_key);
 ELSE PERFORM pg_advisory_xact_lock_shared(day_key); END IF;
END $$;
-- Conserva guarda y error originales; la lectura tras esperar debe ser fresca.
CREATE OR REPLACE FUNCTION reject_closed_operational_day_067()
RETURNS trigger LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp
AS $$ BEGIN
 PERFORM operational_day_lock_149(NEW.tenant_id,NEW.operational_date);
 IF operational_day_is_closed_067(NEW.tenant_id,NEW.operational_date) THEN
  RAISE EXCEPTION USING ERRCODE='P0001',CONSTRAINT='operational_day_closed_067',
   MESSAGE='La fecha operativa '||NEW.operational_date||' está cerrada. Reábrela con motivo antes de registrar operaciones con esa fecha.';
 END IF;
 RETURN NEW;
END $$;
-- Los movimientos físicos conservan también la guarda de bóveda existente.
CREATE OR REPLACE FUNCTION cash_assert_business_day_open_118(
 p_tenant_id uuid,p_branch_id uuid,p_currency char(3),p_date date
) RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp
AS $$ DECLARE dia_cerrado boolean; BEGIN
 PERFORM operational_day_lock_149(p_tenant_id,p_date);
 IF operational_day_is_closed_067(p_tenant_id,p_date) THEN
  RAISE EXCEPTION 'CASH_OPERATIONAL_DAY_CLOSED' USING ERRCODE='P0001',
   CONSTRAINT='operational_day_closed_067',DETAIL='La fecha operativa '||p_date||' está cerrada.';
 END IF;
 SELECT EXISTS(SELECT 1 FROM cash_vault_days dia JOIN cash_branch_vaults boveda
  ON boveda.tenant_id=dia.tenant_id AND boveda.id=dia.vault_id
  WHERE dia.tenant_id=p_tenant_id AND boveda.branch_id=p_branch_id
  AND boveda.currency=p_currency AND dia.business_date=p_date AND dia.status='CLOSED') INTO dia_cerrado;
 IF dia_cerrado THEN
  RAISE EXCEPTION 'CASH_VAULT_DAY_CLOSED' USING ERRCODE='P0001',
   CONSTRAINT='cash_vault_day_closed_118',DETAIL='El día de bóveda '||p_date||' ya fue cerrado.';
 END IF;
END $$;
INSERT INTO schema_migrations(version,name) VALUES(149,'operational_day_serialization') ON CONFLICT(version) DO NOTHING;
COMMIT;
