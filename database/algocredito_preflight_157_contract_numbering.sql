-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=156) OR
    NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
      AND table_name='loan_contracts' AND column_name='contract_number' AND character_maximum_length=50) THEN
  RAISE EXCEPTION 'Schema156 and existing contract reference varchar50 are required';
 END IF;
END $$;
