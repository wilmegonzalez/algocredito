-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$
DECLARE t text; original text;
BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version=185) THEN RETURN; END IF;
 -- Extend the existing closed registry. No financial series is changed.
 FOREACH t IN ARRAY ARRAY['commercial_numbering_formats','commercial_numbering_issues'] LOOP
   SELECT pg_get_constraintdef(oid) INTO STRICT original FROM pg_constraint
    WHERE conrelid=t::regclass AND conname=t||'_module_check';
   EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I',t,t||'_module_check');
   EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR module=''MEMBERS'')',
     t,t||'_module_check',substring(original FROM 8 FOR length(original)-8));
 END LOOP;
 ALTER TABLE party_affiliations ADD COLUMN registration_key uuid,
   ADD COLUMN registration_fingerprint varchar(64), ADD COLUMN numbering_branch_id uuid;
 ALTER TABLE party_affiliations ADD CONSTRAINT affiliation_registration_185 CHECK (
   (registration_key IS NULL AND registration_fingerprint IS NULL) OR
   (registration_key IS NOT NULL AND registration_fingerprint ~ '^[0-9a-f]{64}$')),
   ADD CONSTRAINT affiliation_branch_185 FOREIGN KEY(tenant_id,numbering_branch_id) REFERENCES branches(tenant_id,id);
 CREATE UNIQUE INDEX affiliation_registration_key_185 ON party_affiliations(tenant_id,registration_key) WHERE registration_key IS NOT NULL;
 INSERT INTO schema_migrations(version,name) VALUES(185,'Canonical member numbering and registration receipts');
END $upgrade$;
-- Preserve all historical references, including ended affiliations and legacy
-- duplicates. Only new inserts are checked; no retrofit or renumbering.
CREATE OR REPLACE FUNCTION affiliation_reference_guard_185() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='UPDATE' THEN
   IF (NEW.registration_key,NEW.registration_fingerprint,NEW.numbering_branch_id) IS DISTINCT FROM
      (OLD.registration_key,OLD.registration_fingerprint,OLD.numbering_branch_id) THEN
     RAISE EXCEPTION 'ACCOUNT_HISTORY_IMMUTABLE' USING ERRCODE='23514';
   END IF;
 ELSIF NEW.member_reference IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text||':member-reference:'||NEW.member_reference,185));
   IF EXISTS(SELECT 1 FROM party_affiliations WHERE tenant_id=NEW.tenant_id AND member_reference=NEW.member_reference) THEN
     RAISE EXCEPTION 'MEMBER_REFERENCE_USED' USING ERRCODE='23505',CONSTRAINT='party_affiliations_tenant_id_member_reference_key';
   END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS affiliation_reference_guard_185 ON party_affiliations;
CREATE TRIGGER affiliation_reference_guard_185 BEFORE INSERT OR UPDATE ON party_affiliations
 FOR EACH ROW EXECUTE FUNCTION affiliation_reference_guard_185();
COMMIT;
