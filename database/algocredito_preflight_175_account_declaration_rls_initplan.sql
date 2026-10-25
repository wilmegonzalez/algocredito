-- Solo lectura: requiere174 íntegra. No modifica evidencia ni registros financieros.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<174 THEN RAISE EXCEPTION 'Preflight175 requires174'; END IF;
 PERFORM public.customer_accounts_schema_contract_174();
END $$;
