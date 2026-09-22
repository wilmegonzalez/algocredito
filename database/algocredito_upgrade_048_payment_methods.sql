\set ON_ERROR_STOP on

BEGIN;

-- PostgreSQL no permite utilizar un valor nuevo de enum dentro de la misma
-- transacción que lo agrega. Esta migración separada debe confirmarse antes
-- de crear las configuraciones y líneas de conciliación del upgrade 049.
ALTER TYPE payment_method ADD VALUE IF NOT EXISTS 'BANK_DEPOSIT';
ALTER TYPE payment_method ADD VALUE IF NOT EXISTS 'CHECK';
ALTER TYPE payment_method ADD VALUE IF NOT EXISTS 'DIRECT_DEBIT';
ALTER TYPE payment_method ADD VALUE IF NOT EXISTS 'DIGITAL';

INSERT INTO schema_migrations (version, name)
VALUES (48, 'extended_payment_methods_for_cash')
ON CONFLICT (version) DO NOTHING;

COMMIT;
