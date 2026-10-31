-- Solo lectura. 180 añade una condición de elegibilidad de plataforma a la admisión
-- de captación; no limpia ni cambia datos para superar este control.
\set ON_ERROR_STOP on
DO $preflight$
BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version>=180) THEN RETURN;END IF;
 IF (SELECT max(version) FROM schema_migrations)<>179 THEN RAISE EXCEPTION 'SAVINGS_ELIGIBILITY_REQUIRES179';END IF;
 IF to_regprocedure('account_class_authorized_161(uuid,character varying)') IS NULL
  OR to_regprocedure('account_current_declaration_174(uuid,character varying)') IS NULL
  OR to_regprocedure('account_platform_prohibited_174(uuid,character varying)') IS NULL
  OR to_regprocedure('account_signed_class_authorized_174(uuid,character varying)') IS NULL
  OR to_regprocedure('independent_admin_schema_contract_179()') IS NULL
  OR position('financial_operator_accounts_ready_177' IN pg_get_functiondef('account_class_authorized_161(uuid,character varying)'::regprocedure))=0
 THEN RAISE EXCEPTION 'SAVINGS_ELIGIBILITY_EXPECTED_177_AUTHORIZATION';END IF;
 IF to_regclass('public.account_platform_eligibility_decisions') IS NOT NULL THEN
  RAISE EXCEPTION 'SAVINGS_ELIGIBILITY_TABLE_ALREADY_EXISTS';END IF;
END $preflight$;
