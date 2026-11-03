-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='account_platform_eligibility_decisions'::regclass AND conname='savings_authority_184') THEN RAISE EXCEPTION 'SAVINGS184_INVALID';END IF;END $$;
