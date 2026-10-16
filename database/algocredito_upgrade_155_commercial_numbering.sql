-- Commercial reference metadata only. No changes to financial tables or history.
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS commercial_numbering_formats (
 tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
 module varchar(16) NOT NULL CHECK(module IN ('LOANS','RECEIPTS','EMPLOYEES','PAYROLL')),
 template varchar(120) NOT NULL,
 reset varchar(8) NOT NULL CHECK(reset IN ('NONE','YEARLY','MONTHLY')),
 revision integer NOT NULL CHECK(revision>0),
 updated_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,module)
);
CREATE TABLE IF NOT EXISTS commercial_numbering_issues (
 tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
 module varchar(16) NOT NULL CHECK(module IN ('LOANS','RECEIPTS','EMPLOYEES','PAYROLL')),
 period varchar(7) NOT NULL CHECK(period ~ '^(ALL|[0-9]{4}(-[0-9]{2})?)$'),
 sequence_number bigint NOT NULL CHECK(sequence_number BETWEEN 1 AND 999999999999999999),
 number varchar(32) NOT NULL,
 issued_on date NOT NULL,
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,module,number),
 UNIQUE(tenant_id,module,period,sequence_number)
);
ALTER TABLE commercial_numbering_formats ENABLE ROW LEVEL SECURITY;
ALTER TABLE commercial_numbering_formats FORCE ROW LEVEL SECURITY;
ALTER TABLE commercial_numbering_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE commercial_numbering_issues FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON commercial_numbering_formats;
CREATE POLICY tenant_isolation ON commercial_numbering_formats
 USING(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid));
DROP POLICY IF EXISTS tenant_isolation ON commercial_numbering_issues;
CREATE POLICY tenant_isolation ON commercial_numbering_issues
 USING(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid));
CREATE OR REPLACE FUNCTION preserve_commercial_numbering_issue_155()
RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 RAISE EXCEPTION 'Commercial numbering reservations are immutable' USING ERRCODE='23514';
END $$;
DROP TRIGGER IF EXISTS commercial_numbering_issue_immutable_155 ON commercial_numbering_issues;
CREATE TRIGGER commercial_numbering_issue_immutable_155 BEFORE UPDATE OR DELETE ON commercial_numbering_issues
 FOR EACH ROW EXECUTE FUNCTION preserve_commercial_numbering_issue_155();
COMMENT ON TABLE commercial_numbering_issues IS 'Append-only commercial references. Same transaction as the future record, never rewrites historical documents.';
INSERT INTO schema_migrations(version,name) VALUES(155,'commercial_numbering') ON CONFLICT(version) DO NOTHING;
COMMIT;
