-- Editable future commercial counters; historical reservations remain immutable.
\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE commercial_numbering_formats
 ADD COLUMN IF NOT EXISTS sequence_start bigint,
 ADD COLUMN IF NOT EXISTS sequence_period varchar(7),
 ADD COLUMN IF NOT EXISTS sequence_generation uuid;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='commercial_numbering_formats'::regclass
   AND conname='commercial_numbering_sequence_start_156') THEN
 ALTER TABLE commercial_numbering_formats ADD CONSTRAINT commercial_numbering_sequence_start_156 CHECK (
  (sequence_start IS NULL AND sequence_period IS NULL AND sequence_generation IS NULL) OR
  (sequence_start IS NOT NULL AND sequence_period IS NOT NULL AND sequence_generation IS NOT NULL
   AND sequence_start BETWEEN 1 AND 999999999999999999
   AND sequence_period ~ '^(ALL|[0-9]{4}(-[0-9]{2})?)$')
 );
 END IF;
END $$;
ALTER TABLE commercial_numbering_issues ADD COLUMN IF NOT EXISTS generation uuid;
CREATE INDEX IF NOT EXISTS commercial_numbering_generation_156 ON commercial_numbering_issues
 (tenant_id,module,period,generation,sequence_number) WHERE generation IS NOT NULL;
COMMENT ON COLUMN commercial_numbering_formats.sequence_start IS 'Next requested ordinal for sequence_period. Consumed by immutable issues tagged with sequence_generation; never rewrites history.';
INSERT INTO schema_migrations(version,name) VALUES(156,'commercial_sequence_start') ON CONFLICT(version) DO NOTHING;
COMMIT;
