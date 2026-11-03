\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM schema_migrations)<>184 THEN RAISE EXCEPTION 'MEMBERS185_SCHEMA_REQUIRED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='party_affiliations'::regclass AND relrowsecurity AND relforcerowsecurity)
 THEN RAISE EXCEPTION 'MEMBERS185_RLS_REQUIRED'; END IF;
 -- Existing missing/duplicate manual references are retained, never repaired.
 IF EXISTS(SELECT 1 FROM commercial_numbering_formats WHERE module='MEMBERS') OR
    EXISTS(SELECT 1 FROM commercial_numbering_issues WHERE module='MEMBERS')
 THEN RAISE EXCEPTION 'MEMBERS185_UNEXPECTED_SERIES'; END IF;
END $$;
