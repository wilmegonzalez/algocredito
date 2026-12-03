-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=227 AND name='Simulated bank settlement of savings interest')
 OR (SELECT count(*) FROM pg_class WHERE oid IN (to_regclass('public.interest_bank_orders_227'),to_regclass('public.interest_bank_inbox_227'),
   to_regclass('public.interest_bank_beneficiaries_227'),to_regclass('public.interest_bank_sandbox_227'))
   AND relrowsecurity AND relforcerowsecurity)<>4
 OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('interest_bank_order_complete_227','interest_bank_event_complete_227')
    AND tgenabled='O' AND tginitdeferred)<>2 THEN RAISE EXCEPTION 'BANK_INTEREST_CONTRACT_227'; END IF;
END $$;
