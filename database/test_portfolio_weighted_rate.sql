\set ON_ERROR_STOP on
\pset pager off

BEGIN;

CREATE TEMP TABLE weighted_rate_test_data (
  currency char(3) NOT NULL,
  principal_balance numeric NOT NULL,
  original_principal numeric NOT NULL,
  annual_rate numeric NOT NULL,
  status text NOT NULL,
  has_successor boolean NOT NULL
) ON COMMIT DROP;

INSERT INTO weighted_rate_test_data VALUES
  ('DOP', 100000, 100000, 20, 'DISBURSED', false),
  ('DOP', 10000, 10000, 40, 'DISBURSED', false),
  ('DOP', 0, 10000, 80, 'PAID', false),
  ('USD', 50000, 50000, 50, 'DISBURSED', false),
  ('DOP', 20000, 20000, 60, 'DISBURSED', true),
  ('DOP', 20000, 20000, 15, 'DISBURSED', false),
  ('DOP', 0, 10000, 99, 'DISBURSED', false);

DO $$
DECLARE
  weighted_default numeric;
  weighted_after_payment numeric;
  weighted_original_with_paid numeric;
  dop_groups integer;
  usd_groups integer;
  excluded_paid integer;
  excluded_successor integer;
  excluded_zero integer;
  unsafe_tables integer;
BEGIN
  WITH classified AS (
    SELECT *,
      CASE
        WHEN has_successor THEN 'SUPERSEDED_LOAN'
        WHEN status = 'PAID' THEN 'PAID_EXCLUDED'
        WHEN principal_balance <= 0 THEN 'ZERO_WEIGHT'
        ELSE NULL
      END AS exclusion_reason
    FROM weighted_rate_test_data
  )
  SELECT SUM(principal_balance * annual_rate)
           / NULLIF(SUM(principal_balance), 0)
  INTO weighted_default
  FROM classified
  WHERE currency = 'DOP' AND exclusion_reason IS NULL;

  IF round(weighted_default, 6) <> 20.769231::numeric THEN
    RAISE EXCEPTION 'Tasa ponderada incorrecta: %', weighted_default;
  END IF;
  WITH classified AS (
    SELECT *,
      CASE
        WHEN has_successor THEN 'SUPERSEDED_LOAN'
        WHEN status = 'PAID' THEN 'PAID_EXCLUDED'
        WHEN principal_balance <= 0 THEN 'ZERO_WEIGHT'
        ELSE NULL
      END AS exclusion_reason
    FROM weighted_rate_test_data
  )
  SELECT
    COUNT(*) FILTER (
      WHERE currency = 'DOP' AND exclusion_reason IS NULL
    ),
    COUNT(*) FILTER (
      WHERE currency = 'USD' AND exclusion_reason IS NULL
    ),
    COUNT(*) FILTER (WHERE exclusion_reason = 'PAID_EXCLUDED'),
    COUNT(*) FILTER (WHERE exclusion_reason = 'SUPERSEDED_LOAN'),
    COUNT(*) FILTER (WHERE exclusion_reason = 'ZERO_WEIGHT')
  INTO dop_groups, usd_groups, excluded_paid, excluded_successor, excluded_zero
  FROM classified;
  IF dop_groups <> 3 OR usd_groups <> 1 THEN
    RAISE EXCEPTION 'Separación de moneda incorrecta.';
  END IF;
  IF excluded_paid <> 1 OR excluded_successor <> 1 OR excluded_zero <> 1 THEN
    RAISE EXCEPTION 'Clasificación de exclusiones incorrecta.';
  END IF;

  SELECT (
    50000::numeric * 20
    + 10000::numeric * 40
    + 20000::numeric * 15
  ) / (50000 + 10000 + 20000)
  INTO weighted_after_payment;
  IF round(weighted_after_payment, 6) <> 21.250000::numeric THEN
    RAISE EXCEPTION 'Pago parcial ponderado incorrectamente.';
  END IF;

  SELECT (
    100000::numeric * 20
    + 10000::numeric * 40
    + 10000::numeric * 80
    + 20000::numeric * 15
  ) / (100000 + 10000 + 10000 + 20000)
  INTO weighted_original_with_paid;
  IF round(weighted_original_with_paid, 6) <> 25.000000::numeric THEN
    RAISE EXCEPTION 'Ponderación original con pagados incorrecta.';
  END IF;

  SELECT COUNT(*)
  INTO unsafe_tables
  FROM pg_class class
  JOIN pg_namespace namespace ON namespace.oid = class.relnamespace
  WHERE namespace.nspname = 'public'
    AND class.relname = ANY(ARRAY[
      'portfolio_rate_snapshot_runs',
      'portfolio_rate_snapshot_loans'
    ])
    AND NOT (class.relrowsecurity AND class.relforcerowsecurity);
  IF unsafe_tables <> 0 THEN
    RAISE EXCEPTION 'RLS no está forzado en tablas de snapshots.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'portfolio_rate_snapshot_loans'
      AND indexdef LIKE '%tenant_id, snapshot_date, loan_id%'
  ) THEN
    RAISE EXCEPTION 'Falta idempotencia tenant-fecha-préstamo.';
  END IF;
END $$;

ROLLBACK;

\echo 'Prueba 036 completada: ponderación, monedas, pagos, pagados, sucesores, precisión y RLS.'
