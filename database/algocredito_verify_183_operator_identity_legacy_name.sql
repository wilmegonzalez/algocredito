-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$ BEGIN IF position('v.legal_name<>o.name' IN pg_get_functiondef('financial_operator_completion_guard_182()'::regprocedure))=0 THEN RAISE EXCEPTION 'OPERATOR_COMPLETION_CONTRACT_INVALID';END IF;END $$;
