\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations)<>185 THEN RAISE EXCEPTION 'COMMUNICATIONS186_SCHEMA_REQUIRED'; END IF;
 IF to_regclass('public.client_communications') IS NOT NULL
 THEN RAISE EXCEPTION 'COMMUNICATIONS186_UNEXPECTED_TABLE'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='clients'::regclass AND contype='u'
   AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, id)')
 THEN RAISE EXCEPTION 'COMMUNICATIONS186_CLIENT_KEY_REQUIRED'; END IF;
END $$;
