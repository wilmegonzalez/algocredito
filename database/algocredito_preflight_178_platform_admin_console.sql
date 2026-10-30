-- Preflight178: solo lectura. El panel administrativo solo añade objetos propios.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<177 THEN RAISE EXCEPTION 'Preflight178 requires177';END IF;
 PERFORM public.single_financial_operator_schema_contract_177();
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version>=178)
  AND (to_regclass('public.platform_admin_users') IS NOT NULL OR to_regclass('public.password_recovery_tokens') IS NOT NULL
   OR to_regclass('public.platform_admin_requests') IS NOT NULL)
 THEN RAISE EXCEPTION 'Preflight178 objects outside migration ledger';END IF;
 IF to_regclass('public.users') IS NULL OR to_regclass('public.organizations') IS NULL
  OR to_regclass('public.account_institution_links') IS NULL OR to_regclass('public.subscription_trial_periods') IS NULL
 THEN RAISE EXCEPTION 'Preflight178 missing identity or subscription contracts';END IF;
END $$;
