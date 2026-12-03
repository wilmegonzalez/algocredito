\set ON_ERROR_STOP on
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 218
    OR to_regclass('public.collateral_valuations') IS NOT NULL
    OR to_regclass('public.collateral_valuation_methods') IS NOT NULL
  THEN RAISE EXCEPTION 'COLLATERAL_219_REQUIRES_218'; END IF;
END $$;
