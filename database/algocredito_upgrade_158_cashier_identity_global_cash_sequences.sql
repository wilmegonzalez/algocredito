-- Cashier identity codes and tenant-wide CJ/EG cash sequences.
--
-- Authorized Financial Core scope (2026-10-17): identity of cashiers and the
-- numbering of cash operations only. No amounts, balances, allocations,
-- accounting, reversals or closings change. Historical operation codes,
-- receipts and snapshots are preserved byte for byte; nothing is renumbered.
--
--  * cashier_identities_132 accepts administrator-defined codes (CAJ0001,
--    CAJEPRUEBA, CAJ-MARIA). Existing CJ-NNNNNN codes are kept as they are.
--  * New default identities use CAJNNNN, a series distinct from CJ operations.
--  * CJ (income) and EG (egress) become one tenant-wide series each, issued by
--    the commercial numbering engine (modules CASH_INCOME/CASH_EGRESS).
--  * cash_sequence_legacy_codes freezes every code issued by the former
--    per-cashier counters, so the global series never repeats one of them and
--    starts after the highest historical ordinal of each kind.
--  * cash_cashier_sequences stays as read-only historical evidence.
\set ON_ERROR_STOP on
BEGIN;

-- 1. Cashier identity: custom, case-insensitive unique codes per tenant. -----
ALTER TABLE cashier_identities_132 ALTER COLUMN cashier_code TYPE varchar(20);
ALTER TABLE cashier_identities_132 DROP CONSTRAINT IF EXISTS cashier_identity_code_132;
ALTER TABLE cashier_identities_132 DROP CONSTRAINT IF EXISTS cashier_identity_code_158;
-- Upper case only: the existing UNIQUE (tenant_id, cashier_code) therefore
-- rejects codes that differ only in letter case. The application normalizes.
ALTER TABLE cashier_identities_132 ADD CONSTRAINT cashier_identity_code_158
  CHECK (cashier_code ~ '^[A-Z0-9][A-Z0-9_-]{0,18}[A-Z0-9]$');
COMMENT ON COLUMN cashier_identities_132.cashier_code IS
  'Human code of the cashier (who). Unique per tenant, upper case, editable by authorized administrators. Independent of branch, register, session and CJ/EG sequences.';

ALTER TABLE cashier_identity_counters_132
  ADD COLUMN IF NOT EXISTS next_default_value integer NOT NULL DEFAULT 1;
ALTER TABLE cashier_identity_counters_132 DROP CONSTRAINT IF EXISTS cashier_identity_default_counter_158;
ALTER TABLE cashier_identity_counters_132 ADD CONSTRAINT cashier_identity_default_counter_158
  CHECK (next_default_value BETWEEN 1 AND 100000000);

-- New identities: CAJ0001, CAJ0002... skipping any code already chosen by an
-- administrator. The counter row serializes generators of the same tenant.
CREATE OR REPLACE FUNCTION ensure_cashier_identity_158(
  p_tenant_id uuid,
  p_user_id uuid
) RETURNS varchar AS $$
DECLARE
  existing_code varchar(20);
  value_to_use integer;
  candidate varchar(20);
BEGIN
  SELECT cashier_code INTO existing_code
    FROM cashier_identities_132
   WHERE tenant_id = p_tenant_id AND user_id = p_user_id
   FOR UPDATE;
  IF existing_code IS NOT NULL THEN RETURN existing_code; END IF;

  INSERT INTO cashier_identity_counters_132(tenant_id, next_value)
  VALUES (p_tenant_id, 1)
  ON CONFLICT (tenant_id) DO NOTHING;
  SELECT next_default_value INTO value_to_use
    FROM cashier_identity_counters_132
   WHERE tenant_id = p_tenant_id
   FOR UPDATE;

  -- A concurrent generator for the same user may have committed while this
  -- transaction waited for the counter: never create a second identity.
  SELECT cashier_code INTO existing_code
    FROM cashier_identities_132
   WHERE tenant_id = p_tenant_id AND user_id = p_user_id;
  IF existing_code IS NOT NULL THEN RETURN existing_code; END IF;

  LOOP
    IF value_to_use > 99999999 THEN
      RAISE EXCEPTION 'CASHIER_IDENTITY_SEQUENCE_EXHAUSTED_158' USING ERRCODE = '22003';
    END IF;
    candidate := 'CAJ' || CASE WHEN value_to_use < 10000
      THEN lpad(value_to_use::text, 4, '0') ELSE value_to_use::text END;
    IF NOT EXISTS (
      SELECT 1 FROM cashier_identities_132
       WHERE tenant_id = p_tenant_id AND cashier_code = candidate
    ) THEN
      BEGIN
        INSERT INTO cashier_identities_132(tenant_id, user_id, cashier_code)
        VALUES (p_tenant_id, p_user_id, candidate);
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        -- An administrator committed the same code meanwhile; keep looking.
        SELECT cashier_code INTO existing_code
          FROM cashier_identities_132
         WHERE tenant_id = p_tenant_id AND user_id = p_user_id;
        IF existing_code IS NOT NULL THEN RETURN existing_code; END IF;
      END;
    END IF;
    value_to_use := value_to_use + 1;
  END LOOP;

  UPDATE cashier_identity_counters_132
     SET next_default_value = value_to_use + 1
   WHERE tenant_id = p_tenant_id;
  RETURN candidate;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- The 132 generator delegates: one source of truth for new identities.
CREATE OR REPLACE FUNCTION ensure_cashier_identity_132(
  p_tenant_id uuid,
  p_user_id uuid
) RETURNS varchar AS $$
BEGIN
  RETURN ensure_cashier_identity_158(p_tenant_id, p_user_id);
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- 2. Commercial numbering: CASH_INCOME and CASH_EGRESS modules. --------------
ALTER TABLE commercial_numbering_formats DROP CONSTRAINT IF EXISTS commercial_numbering_formats_module_check;
ALTER TABLE commercial_numbering_formats ADD CONSTRAINT commercial_numbering_formats_module_check
 CHECK(module IN ('LOANS','CONTRACTS','RECEIPTS','EMPLOYEES','PAYROLL','CASH_INCOME','CASH_EGRESS'));
ALTER TABLE commercial_numbering_issues DROP CONSTRAINT IF EXISTS commercial_numbering_issues_module_check;
ALTER TABLE commercial_numbering_issues ADD CONSTRAINT commercial_numbering_issues_module_check
 CHECK(module IN ('LOANS','CONTRACTS','RECEIPTS','EMPLOYEES','PAYROLL','CASH_INCOME','CASH_EGRESS'));

-- 3. Frozen register of codes issued by the former per-cashier counters. -----
CREATE TABLE IF NOT EXISTS cash_sequence_legacy_codes (
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  module varchar(16) NOT NULL CHECK (module IN ('CASH_INCOME','CASH_EGRESS')),
  code varchar(60) NOT NULL,
  ordinal bigint CHECK (ordinal IS NULL OR ordinal >= 0),
  source varchar(12) NOT NULL CHECK (source IN ('OPERATION','COUNTER')),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, module, code)
);
CREATE INDEX IF NOT EXISTS cash_sequence_legacy_codes_ordinal_158
  ON cash_sequence_legacy_codes (tenant_id, module, ordinal DESC)
  WHERE ordinal IS NOT NULL;
CREATE INDEX IF NOT EXISTS cash_sequence_legacy_codes_code_158
  ON cash_sequence_legacy_codes (tenant_id, code);
COMMENT ON TABLE cash_sequence_legacy_codes IS
  'Codes issued by the retired per-cashier CJ/EG counters (and their configured high-water marks). Read-only evidence: the tenant-wide series never reissues one of them. Historical duplicates between cashiers are preserved.';

ALTER TABLE cash_sequence_legacy_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_sequence_legacy_codes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cash_sequence_legacy_codes;
CREATE POLICY tenant_isolation ON cash_sequence_legacy_codes
 USING(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid));

CREATE OR REPLACE FUNCTION preserve_cash_sequence_legacy_code_158()
RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 RAISE EXCEPTION 'Historical cash sequence codes are immutable' USING ERRCODE='23514';
END $$;
DROP TRIGGER IF EXISTS cash_sequence_legacy_code_immutable_158 ON cash_sequence_legacy_codes;
CREATE TRIGGER cash_sequence_legacy_code_immutable_158 BEFORE UPDATE OR DELETE ON cash_sequence_legacy_codes
 FOR EACH ROW EXECUTE FUNCTION preserve_cash_sequence_legacy_code_158();
DROP TRIGGER IF EXISTS cash_sequence_legacy_code_no_truncate_158 ON cash_sequence_legacy_codes;
CREATE TRIGGER cash_sequence_legacy_code_no_truncate_158 BEFORE TRUNCATE ON cash_sequence_legacy_codes
 FOR EACH STATEMENT EXECUTE FUNCTION preserve_cash_sequence_legacy_code_158();

-- Tenant by tenant with its RLS context; no BYPASSRLS, no RLS relaxation.
-- Every code shaped PREFIX-NNNN is kept with its ordinal. Random session
-- references (CAJ-2026-ABCD..., CAJ-LEGACY-...) are not sequence codes.
-- Only on the first application: a repeated run must not register codes of
-- the new tenant-wide series as if they were historical.
DO $$
DECLARE empresa record;
BEGIN
  IF EXISTS (SELECT 1 FROM schema_migrations WHERE version = 158) THEN RETURN; END IF;
  FOR empresa IN SELECT id FROM organizations ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    INSERT INTO cash_sequence_legacy_codes(tenant_id, module, code, ordinal, source)
    SELECT empresa.id, legacy.module, legacy.code,
           CASE WHEN legacy.code ~ '^[A-Z0-9]{1,12}-[0-9]{1,18}$'
                THEN substring(legacy.code FROM '-([0-9]{1,18})$')::bigint END,
           'OPERATION'
      FROM (
        SELECT cash_sequence_code AS code, 'CASH_INCOME' AS module
          FROM payments WHERE tenant_id = empresa.id AND cash_sequence_code IS NOT NULL
        UNION
        SELECT sequence_code,
               CASE WHEN direction = 'INFLOW' THEN 'CASH_INCOME' ELSE 'CASH_EGRESS' END
          FROM cash_movements WHERE tenant_id = empresa.id AND sequence_code IS NOT NULL
        UNION
        SELECT sequence_code,
               CASE WHEN direction = 'OFFICER_TO_CASHIER' THEN 'CASH_INCOME' ELSE 'CASH_EGRESS' END
          FROM cash_fund_deliveries WHERE tenant_id = empresa.id AND sequence_code IS NOT NULL
        UNION
        SELECT sequence_code, 'CASH_EGRESS'
          FROM cash_transfers WHERE tenant_id = empresa.id AND sequence_code IS NOT NULL
        UNION
        SELECT session_code, 'CASH_INCOME'
          FROM cash_sessions
         WHERE tenant_id = empresa.id
           AND session_code ~ '^[A-Z0-9]{1,12}-[0-9]{1,18}$'
      ) legacy
    ON CONFLICT (tenant_id, module, code) DO NOTHING;

    -- High-water marks of each former counter: a configured next value may be
    -- above any code stored here (paper continuity). Its last ordinal is
    -- reserved as well so the global series starts after it.
    INSERT INTO cash_sequence_legacy_codes(tenant_id, module, code, ordinal, source)
    SELECT empresa.id, counter.module,
           counter.prefix || '-' || CASE WHEN counter.last_value < 10000
             THEN lpad(counter.last_value::text, 4, '0') ELSE counter.last_value::text END,
           counter.last_value, 'COUNTER'
      FROM (
        SELECT 'CASH_INCOME' AS module, prefix_income AS prefix,
               next_income_value - 1 AS last_value
          FROM cash_cashier_sequences WHERE tenant_id = empresa.id
        UNION ALL
        SELECT 'CASH_EGRESS', prefix_egress, next_egress_value - 1
          FROM cash_cashier_sequences WHERE tenant_id = empresa.id
      ) counter
     WHERE counter.last_value >= 1
    ON CONFLICT (tenant_id, module, code) DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

COMMENT ON TABLE cash_cashier_sequences IS
  'Retired per-cashier CJ/EG counters (053-066). Kept as historical evidence; since 158 CJ/EG are tenant-wide commercial numbering modules and this table is not written.';

INSERT INTO schema_migrations(version, name)
VALUES (158, 'cashier_identity_global_cash_sequences')
ON CONFLICT (version) DO NOTHING;
COMMIT;
