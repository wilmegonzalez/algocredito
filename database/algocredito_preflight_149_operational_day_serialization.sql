-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF to_regclass('public.operational_day_closures') IS NULL
 OR to_regprocedure('public.reject_closed_operational_day_067()') IS NULL
 OR to_regprocedure('public.cash_assert_business_day_open_118(uuid,uuid,character,date)') IS NULL
 OR NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version>=148) THEN
  RAISE EXCEPTION 'Se requiere el schema anterior y las guardas canónicas de fecha operativa';
 END IF;
END $$;
