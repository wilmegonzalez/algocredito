-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['client_communication_rules','client_communication_preferences','client_communications'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_class c WHERE c.oid=to_regclass('public.'||t) AND c.relrowsecurity AND c.relforcerowsecurity)
  OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='tenant_isolation')
  THEN RAISE EXCEPTION 'COMMUNICATIONS186_RLS_INVALID: %',t; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='client_communications'
   AND policyname='branch_scope_restriction_186' AND permissive='RESTRICTIVE')
 OR NOT EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='client_communications_dedup_186'::regclass AND indisunique)
 OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='client_communications'::regclass AND tgname='client_communication_guard_186' AND tgenabled='O')
 THEN RAISE EXCEPTION 'COMMUNICATIONS186_INTEGRITY_INVALID'; END IF;
 -- El correo del cliente no se guarda completo en el historial.
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
   AND table_name='client_communications' AND column_name IN ('recipient','email','body','subject'))
 THEN RAISE EXCEPTION 'COMMUNICATIONS186_PERSONAL_DATA_COLUMN'; END IF;
END $$;
