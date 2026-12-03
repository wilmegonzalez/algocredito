-- migration-window: rolling
DO $$
BEGIN
 IF (SELECT max(version) FROM public.schema_migrations) NOT IN (209,210)
 OR to_regclass('public.account_product_versions') IS NULL
 OR to_regclass('public.client_representation_power_limits') IS NULL THEN
   RAISE EXCEPTION 'BUSINESS_SAVINGS_PREDECESSOR_REQUIRED';
 END IF;
END $$;
