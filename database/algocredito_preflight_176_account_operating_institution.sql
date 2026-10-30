-- Preflight176: solo lectura. Requiere175; no altera evidencia, identidad ni hechos financieros.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<175 THEN RAISE EXCEPTION 'Preflight176 requires175'; END IF;
 PERFORM public.customer_accounts_schema_contract_174();
 IF to_regprocedure('public.account_declaration_guard_174()') IS NULL
  OR to_regprocedure('public.account_class_authorized_161(uuid,character varying)') IS NULL
  OR to_regprocedure('public.is_valid_dominican_rnc_064(text)') IS NULL
 THEN RAISE EXCEPTION 'Preflight176 missing existing contracts'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version>=176)
  AND (to_regclass('public.account_institution_links') IS NOT NULL OR to_regclass('public.account_institution_link_events') IS NOT NULL)
 THEN RAISE EXCEPTION 'Preflight176 objects outside migration ledger'; END IF;
 IF EXISTS(SELECT 1 FROM public.account_enablement_documents WHERE kind NOT IN ('LEGAL_BASIS','TAX_BASIS','OTHER','REPRESENTATION'))
 THEN RAISE EXCEPTION 'Preflight176 unknown document kind'; END IF;
END $$;
