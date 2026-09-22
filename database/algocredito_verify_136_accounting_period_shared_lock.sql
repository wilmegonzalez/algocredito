-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  cuerpo text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 136) THEN
    RAISE EXCEPTION 'FALLO 136: migration no registrada';
  END IF;
  SELECT prosrc INTO cuerpo FROM pg_proc WHERE proname = 'accounting_period_for_date_124';
  IF cuerpo IS NULL OR cuerpo NOT LIKE '%FOR SHARE OF periodo%' OR cuerpo LIKE '%ON CONFLICT (tenant_id, period_start) DO UPDATE%' THEN
    RAISE EXCEPTION 'FALLO 136: el período contable sigue bloqueándose en exclusiva por cada asiento';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'accounting_period_for_date_124' AND prosecdef
      AND array_to_string(proconfig, ',') LIKE '%search_path=pg_catalog, public%'
  ) THEN
    RAISE EXCEPTION 'FALLO 136: la función perdió SECURITY DEFINER o su search_path fijo';
  END IF;
END $$;
SELECT 'VERIFY 136 OK' AS resultado;
