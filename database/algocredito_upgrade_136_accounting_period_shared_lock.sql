-- AlgoCrédito 136: el período contable se comparte entre asientos, no se
-- serializa.
--
-- `accounting_period_for_date_124` creaba o buscaba el período de una fecha
-- con `INSERT … ON CONFLICT DO UPDATE`, que deja la fila del período
-- bloqueada en exclusiva hasta el COMMIT de quien la llamó. Todo hecho
-- contable —cada cobro, cada desembolso— pasaba por ahí, así que los cobros
-- de una misma empresa se ponían en fila detrás de una sola fila: medido con
-- ocho cobros simultáneos sobre préstamos distintos, 24 ms de espera media
-- por cobro en esa sola sentencia, y un tope de unos 80 cobros por segundo
-- por empresa.
--
-- El bloqueo sí cumplía una función: un cierre de período (`FOR UPDATE` en
-- `accounting_period_transition_124`) no puede cruzarse con un asiento en
-- vuelo. `FOR SHARE` lo conserva —un cierre espera a que terminen los
-- asientos en curso y un asiento espera a que termine un cierre en curso—
-- sin que los asientos se esperen entre sí. La fila se crea solo si no
-- existe, con `ON CONFLICT DO NOTHING`, y después se lee compartida.
--
-- Misma firma, mismo nombre, mismas filas devueltas, mismo SECURITY DEFINER
-- con `search_path` fijo. Los disparadores que la llaman (124, 127, 130) no
-- cambian.
\set ON_ERROR_STOP on
BEGIN;

CREATE OR REPLACE FUNCTION accounting_period_for_date_124(p_tenant_id uuid, p_date date)
RETURNS TABLE (period_id uuid, period_status varchar, starts_on date, ends_on date) AS $$
DECLARE
  inicio date := date_trunc('month', p_date)::date;
BEGIN
  RETURN QUERY
  SELECT periodo.id, periodo.status, periodo.period_start, periodo.period_end
    FROM accounting_periods periodo
   WHERE periodo.tenant_id = p_tenant_id AND periodo.period_start = inicio
     FOR SHARE OF periodo;
  IF FOUND THEN RETURN; END IF;

  INSERT INTO accounting_periods (tenant_id, period_start, period_end, status)
  VALUES (
    p_tenant_id,
    inicio,
    (inicio + interval '1 month' - interval '1 day')::date,
    'OPEN'
  )
  ON CONFLICT (tenant_id, period_start) DO NOTHING;

  RETURN QUERY
  SELECT periodo.id, periodo.status, periodo.period_start, periodo.period_end
    FROM accounting_periods periodo
   WHERE periodo.tenant_id = p_tenant_id AND periodo.period_start = inicio
     FOR SHARE OF periodo;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

INSERT INTO schema_migrations(version, name)
VALUES (136, 'accounting_period_shared_lock') ON CONFLICT (version) DO NOTHING;
COMMIT;
