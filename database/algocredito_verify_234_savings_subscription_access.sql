-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  guard regprocedure;
  admission oid := to_regprocedure('public.account_operational_class_authorized_234(uuid,character varying)');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version >= 234)
     OR admission IS NULL
     OR has_function_privilege('public', admission, 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid = admission AND (prosecdef OR provolatile <> 's'))
  THEN
    RAISE EXCEPTION '234: contrato de activación operativa ausente o inválido.';
  END IF;

  FOREACH guard IN ARRAY ARRAY[
    'public.account_class_authorized_160(uuid,character varying)'::regprocedure,
    'public.customer_account_deposit_guard_163()'::regprocedure,
    'public.account_operation_actor_check_165(uuid,uuid,uuid,uuid,boolean)'::regprocedure,
    'public.customer_account_transfer_actor_check_169(uuid,uuid,uuid,uuid,boolean)'::regprocedure,
    'public.customer_account_loan_payment_actor_check_170(uuid,uuid,uuid,boolean)'::regprocedure,
    'public.customer_account_autodebit_account_operable_171(uuid,uuid)'::regprocedure,
    'public.customer_account_bank_deposit_guard_189()'::regprocedure
  ] LOOP
    IF strpos(pg_get_functiondef(guard), 'public.account_operational_class_authorized_234(') = 0 THEN
      RAISE EXCEPTION '234: la guarda % no usa la admisión operativa.', guard;
    END IF;
  END LOOP;

  IF strpos(pg_get_functiondef('public.account_interest_authorized_174(uuid,character varying)'::regprocedure),
      'account_class_authorized_161(') = 0
    OR public.account_operational_class_authorized_234(NULL,'DEPOSIT_TAKING') IS DISTINCT FROM false
  THEN
    RAISE EXCEPTION '234: se perdió el control fiscal o la denegación sin empresa.';
  END IF;
END $$;
