-- Payroll bonus configuration and reproducible deduction-base snapshots.
-- NULL keeps each deduction's established legacy base; an explicit array is
-- the earning-code allowlist, with [] intentionally representing zero income.
-- No Dominican tax treatment is inferred or seeded by this migration.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE payroll_concepts
  ADD COLUMN base_include_earning_codes text[];

ALTER TABLE payroll_concepts
  ADD CONSTRAINT payroll_concepts_base_earnings_153 CHECK (
    base_include_earning_codes IS NULL
    OR (
      cardinality(base_include_earning_codes) <= 40
      AND array_position(base_include_earning_codes, NULL::text) IS NULL
    )
  );

ALTER TABLE payroll_item_lines
  ADD COLUMN basis_snapshot jsonb;

ALTER TABLE payroll_item_lines
  ADD CONSTRAINT payroll_item_lines_basis_snapshot_153 CHECK (
    basis_snapshot IS NULL OR jsonb_typeof(basis_snapshot) = 'object'
  );

COMMENT ON COLUMN payroll_concepts.base_include_earning_codes IS
  'NULL preserves the existing calculation base. An explicit list selects earning codes included in this deduction base; BASE_SALARY selects ordinary salary and an empty list is an intentional zero base. No legal treatment is inferred.';
COMMENT ON COLUMN payroll_item_lines.basis_snapshot IS
  'Calculation-time snapshot of the earning codes, deduction exclusions and amounts used to compute a rule-based deduction base.';

INSERT INTO schema_migrations(version, name)
VALUES (153, 'payroll_bonus_tax_bases')
ON CONFLICT (version) DO NOTHING;

COMMIT;
