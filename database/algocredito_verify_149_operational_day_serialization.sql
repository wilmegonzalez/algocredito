-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=149 OR (version>149 AND name~'^baseline_v[0-9]{3,}$')) THEN
  RAISE EXCEPTION 'Serialización de fecha operativa no registrada';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='public.operational_day_lock_149(uuid,date,boolean)'::regprocedure AND provolatile='v' AND NOT prosecdef) THEN
  RAISE EXCEPTION 'El cerrojo de fecha debe ser VOLATILE y SECURITY INVOKER';
 END IF;
 IF position('operational_day_lock_149' IN pg_get_functiondef('public.reject_closed_operational_day_067()'::regprocedure))=0
 OR position('operational_day_lock_149' IN pg_get_functiondef('public.cash_assert_business_day_open_118(uuid,uuid,character,date)'::regprocedure))=0
 OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='public.cash_assert_business_day_open_118(uuid,uuid,character,date)'::regprocedure AND provolatile='v') THEN
  RAISE EXCEPTION 'Las guardas canónicas deben compartir el cerrojo antes de comprobar la fecha';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.payments'::regclass AND tgname='payments_reject_closed_day_067' AND tgenabled='O')
 OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.loan_disbursements'::regclass AND tgname='disbursements_reject_closed_day_067' AND tgenabled='O') THEN
  RAISE EXCEPTION 'Faltan guardas de pagos/desembolsos de fecha cerrada';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.operational_day_closures'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
  RAISE EXCEPTION 'El corte conserva RLS forzada';
 END IF;
END $$;
