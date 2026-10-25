-- Preflight174: solo lectura. Requiere 173; no altera evidencia ni hechos financieros.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<173 THEN RAISE EXCEPTION 'Preflight174 requires173'; END IF;
 IF to_regprocedure('public.customer_accounts_schema_contract_173()') IS NULL
  OR to_regprocedure('public.account_class_authorized_161(uuid,character varying)') IS NULL
  OR to_regprocedure('public.customer_account_withdrawal_actor_check_164(uuid,uuid,uuid,uuid)') IS NULL
  OR to_regclass('public.stored_files') IS NULL
 THEN RAISE EXCEPTION 'Preflight174 missing existing contracts'; END IF;
 PERFORM public.customer_accounts_schema_contract_173();
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version>=174)
  AND (to_regclass('public.account_type_declarations') IS NOT NULL
    OR to_regclass('public.account_enablement_documents') IS NOT NULL
    OR to_regprocedure('public.account_return_allowed_174(uuid,uuid)') IS NOT NULL)
 THEN RAISE EXCEPTION 'Preflight174 objects outside migration ledger'; END IF;
 IF EXISTS(SELECT 1 FROM public.account_product_types WHERE is_available AND code<>'SAVINGS_DEMAND')
 THEN RAISE EXCEPTION 'Preflight174 unsupported product availability'; END IF;
END $$;
