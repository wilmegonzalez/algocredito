import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import type { PortfolioRateFilters } from './portfolio-rates.schemas.js';
import {
  DISBURSED_LOAN_STATUSES,
  statusListSql
} from '../../shared/loan-status.js';

export const portfolioRatesRepository = repository;

export async function organizationContext(
  client: PoolClient,
  tenantId: string
) {
  const result = await client.query(
    `SELECT organization.name, organization.currency, organization.timezone,
            (CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date::text
              AS "operationalDate"
     FROM organizations organization
     WHERE organization.id = $1`,
    [tenantId]
  );
  return result.rows[0];
}

export async function rateOptions(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT jsonb_build_object(
       'products', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', product.id, 'name', product.name
         ) ORDER BY product.name)
         FROM loan_products product
         WHERE product.tenant_id = $1
       ), '[]'::jsonb),
       'collectors', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', user_account.id, 'name', user_account.name
         ) ORDER BY user_account.name)
         FROM memberships membership
         JOIN users user_account
           ON user_account.id = membership.user_id
         WHERE membership.tenant_id = $1
           AND membership.is_active = true
           AND user_account.is_active = true
           AND (membership_is_owner_237(membership.tenant_id,membership.id)
              OR membership.assigned_portfolio_scope
              OR membership_effective_permissions_058(membership.tenant_id,membership.id)
                   && ARRAY['payments.create','portfolio.assigned'])
       ), '[]'::jsonb),
       'branches', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', branch.id, 'name', branch.name
         ) ORDER BY branch.is_main DESC, branch.name)
         FROM branches branch
         WHERE branch.tenant_id = $1
           AND branch.status = 'ACTIVE'
       ), '[]'::jsonb),
       'segments', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', segment.id, 'name', segment.name
         ) ORDER BY segment.name)
         FROM portfolio_segments segment
         WHERE segment.tenant_id = $1 AND segment.is_active = true
       ), '[]'::jsonb),
       'agingBuckets', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'code', bucket.code, 'name', bucket.name
         ) ORDER BY bucket.min_days, bucket.sort_order)
         FROM portfolio_aging_buckets bucket
         WHERE bucket.tenant_id = $1 AND bucket.is_active = true
       ), '[]'::jsonb),
       'currencies', COALESCE((
         SELECT jsonb_agg(item.currency ORDER BY item.currency)
         FROM (
           SELECT organization.currency::text AS currency
           FROM organizations organization WHERE organization.id = $1
           UNION
           SELECT loan.currency::text
           FROM loans loan WHERE loan.tenant_id = $1
         ) item
       ), '[]'::jsonb),
       'guaranteeTypes', COALESCE((
         SELECT jsonb_agg(item.value ORDER BY item.value)
         FROM (
           SELECT DISTINCT 'PERSONAL_GUARANTOR'::text AS value
           FROM loan_guarantors link WHERE link.tenant_id = $1
           UNION
           SELECT DISTINCT upper(asset.asset_type)
           FROM collateral_assets asset WHERE asset.tenant_id = $1
         ) item
       ), '[]'::jsonb)
     ) AS value`,
    [tenantId]
  );
  return result.rows[0].value;
}

export async function segmentCriteria(
  client: PoolClient,
  tenantId: string,
  segmentId: string
) {
  const result = await client.query(
    `SELECT criteria
     FROM portfolio_segments
     WHERE tenant_id = $1 AND id = $2 AND is_active = true`,
    [tenantId, segmentId]
  );
  return result.rows[0]?.criteria ?? null;
}

function parameters(tenantId: string, filters: PortfolioRateFilters): unknown[] {
  return [
    tenantId,
    filters.operationalDate,
    filters.assignedOnly,
    filters.currentUserId,
    filters.weightingBasis,
    filters.includePaid,
    filters.currency,
    filters.productId || null,
    filters.collectorId || null,
    filters.status,
    filters.riskLevel,
    filters.agingBucketCode,
    filters.guaranteeType,
    filters.disbursedFrom || null,
    filters.disbursedTo || null,
    filters.branchId || null,
    filters.segmentLoanIds
  ];
}

export const currentRateCte = `
  WITH confirmed_allocations AS (
    SELECT payment.loan_id,
           allocation.installment_id,
           SUM(allocation.principal_amount) AS principal_paid,
           SUM(allocation.interest_amount) AS interest_paid,
           SUM(allocation.charges_amount) AS charges_paid
    FROM payment_allocations allocation
    JOIN payments payment
      ON payment.tenant_id = allocation.tenant_id
     AND payment.id = allocation.payment_id
     AND payment.status = 'CONFIRMED'
     AND payment.operational_date <= $2::date
    WHERE allocation.tenant_id = $1
    GROUP BY payment.loan_id, allocation.installment_id
  ),
  loan_paid AS (
    SELECT loan_id, SUM(principal_paid) AS principal_paid
    FROM confirmed_allocations
    GROUP BY loan_id
  ),
  installment_balances AS (
    SELECT installment.loan_id, installment.due_date,
           GREATEST(
             installment.principal_amount
             - COALESCE(allocation.principal_paid, 0),
             0
           ) AS principal_remaining,
           GREATEST(
             installment.total_amount
             - COALESCE(allocation.principal_paid, 0)
             - COALESCE(allocation.interest_paid, 0)
             - COALESCE(allocation.charges_paid, 0),
             0
           ) AS scheduled_remaining
    FROM installments installment
    LEFT JOIN confirmed_allocations allocation
      ON allocation.installment_id = installment.id
    WHERE installment.tenant_id = $1 AND installment.is_active = true
  ),
  schedule AS (
    SELECT balance.loan_id,
           MIN(balance.due_date) FILTER (
             WHERE balance.scheduled_remaining > 0
           ) AS oldest_pending_due_date,
           SUM(balance.principal_remaining) AS scheduled_principal
    FROM installment_balances balance
    GROUP BY balance.loan_id
  ),
  guarantees AS (
    SELECT loan.id AS loan_id,
           array_remove(array_agg(DISTINCT item.guarantee_type), NULL)
             AS guarantee_types
    FROM loans loan
    LEFT JOIN LATERAL (
      SELECT 'PERSONAL_GUARANTOR'::text AS guarantee_type
      FROM loan_guarantors link
      WHERE link.tenant_id = loan.tenant_id
        AND link.loan_id = loan.id AND link.is_active = true
      UNION ALL
      SELECT upper(asset.asset_type)
      FROM loan_collateral link
      JOIN collateral_assets asset
        ON asset.tenant_id = link.tenant_id
       AND asset.id = link.collateral_id
      WHERE link.tenant_id = loan.tenant_id
        AND link.loan_id = loan.id AND link.is_active = true
        AND asset.is_active = true
    ) item ON true
    WHERE loan.tenant_id = $1
    GROUP BY loan.id
  ),
  base AS (
    SELECT loan.id, loan.loan_number, loan.currency, loan.product_id,
           loan.assigned_to, assignment.target_id AS assignment_target_id,
           loan.origin_branch_id, loan.servicing_branch_id,
           loan.status::text AS loan_status, loan.principal AS original_principal,
           GREATEST(
             loan.principal - COALESCE(paid.principal_paid, 0),
             0
           ) AS principal_balance,
           loan.annual_interest_rate,
           loan.interest_rate_type, loan.interest_rate_basis,
           loan.interest_rate_periodicity, loan.interest_rate_day_count,
           loan.calculation_method,
           loan.interest_rate_effective_from AS rate_effective_from,
           loan.predecessor_loan_id, loan.workout_id,
           disbursement.operational_date AS confirmed_disbursement_date,
           COALESCE(guarantee.guarantee_types, ARRAY[]::text[])
             AS guarantee_types,
           GREATEST(
             $2::date - schedule.oldest_pending_due_date,
             0
           )::int AS days_overdue,
           CASE
             WHEN GREATEST($2::date - schedule.oldest_pending_due_date, 0) >= 91
               THEN 'CRITICAL'
             WHEN GREATEST($2::date - schedule.oldest_pending_due_date, 0) >= 61
               THEN 'HIGH'
             WHEN GREATEST($2::date - schedule.oldest_pending_due_date, 0) >= 31
               THEN 'MEDIUM'
             WHEN GREATEST($2::date - schedule.oldest_pending_due_date, 0) >= 1
               THEN 'LOW'
             ELSE 'CURRENT'
           END AS risk_level,
           bucket.code AS aging_bucket_code,
           EXISTS (
             SELECT 1
             FROM loans successor
             WHERE successor.tenant_id = loan.tenant_id
               AND successor.predecessor_loan_id = loan.id
               AND successor.status::text IN (
                 ${statusListSql(DISBURSED_LOAN_STATUSES)}
               )
               AND EXISTS (
                 SELECT 1 FROM loan_disbursements successor_disbursement
                 WHERE successor_disbursement.tenant_id = successor.tenant_id
                   AND successor_disbursement.loan_id = successor.id
                   AND successor_disbursement.status = 'CONFIRMED'
                   AND successor_disbursement.operational_date <= $2::date
               )
           ) AS has_disbursed_successor
    FROM loans loan
    LEFT JOIN loan_paid paid ON paid.loan_id = loan.id
    LEFT JOIN schedule ON schedule.loan_id = loan.id
    LEFT JOIN guarantees guarantee ON guarantee.loan_id = loan.id
    LEFT JOIN LATERAL (
      SELECT MIN(item.operational_date) AS operational_date
      FROM loan_disbursements item
      WHERE item.tenant_id = loan.tenant_id
        AND item.loan_id = loan.id
        AND item.status = 'CONFIRMED'
        AND item.operational_date <= $2::date
    ) disbursement ON true
    LEFT JOIN LATERAL (
      SELECT item.target_id
      FROM loan_portfolio_assignments item
      WHERE item.tenant_id = loan.tenant_id
        AND item.loan_id = loan.id
        AND item.status = 'ACTIVE'
        AND item.starts_on <= $2::date
        AND (item.ends_on IS NULL OR item.ends_on >= $2::date)
      ORDER BY item.assigned_at DESC
      LIMIT 1
    ) assignment ON true
    LEFT JOIN portfolio_aging_buckets bucket
      ON bucket.tenant_id = loan.tenant_id
     AND bucket.is_active = true
     AND GREATEST($2::date - schedule.oldest_pending_due_date, 0)
       >= bucket.min_days
     AND (
       bucket.max_days IS NULL
       OR GREATEST($2::date - schedule.oldest_pending_due_date, 0)
         <= bucket.max_days
     )
    WHERE loan.tenant_id = $1
  ),
  scoped AS (
    SELECT base.*,
           CASE
             WHEN $5::text = 'ORIGINAL_DISBURSED'
               THEN base.original_principal
             ELSE base.principal_balance
           END AS calculation_weight
    FROM base
    WHERE ($3::boolean = false OR base.assigned_to = $4::uuid)
      AND ($7::text = '' OR base.currency = $7::text)
      AND ($8::uuid IS NULL OR base.product_id = $8::uuid)
      AND ($9::uuid IS NULL OR base.assigned_to = $9::uuid)
      AND ($10::text = '' OR base.loan_status = $10::text)
      AND ($11::text = '' OR base.risk_level = $11::text)
      AND (
        $12::text = ''
        OR COALESCE(base.aging_bucket_code, 'CURRENT') = $12::text
      )
      AND (
        $13::text = ''
        OR $13::text = ANY(base.guarantee_types)
      )
      AND (
        $14::date IS NULL
        OR base.confirmed_disbursement_date >= $14::date
      )
      AND (
        $15::date IS NULL
        OR base.confirmed_disbursement_date <= $15::date
      )
      AND (
        $16::uuid IS NULL
        OR base.servicing_branch_id = $16::uuid
      )
      AND (
        $17::uuid[] IS NULL
        OR base.id = ANY($17::uuid[])
      )
  ),
  classified AS (
    SELECT scoped.*,
           CASE
             WHEN confirmed_disbursement_date IS NULL
               THEN 'NOT_DISBURSED'
             WHEN loan_status IN ('REJECTED', 'CANCELED', 'DRAFT',
                                  'PENDING_APPROVAL',
                                  'APPROVED_PENDING_DOCUMENTS',
                                  'READY_FOR_DISBURSEMENT')
               THEN 'STATUS_NOT_ELIGIBLE'
             WHEN has_disbursed_successor
               THEN 'SUPERSEDED_LOAN'
             WHEN loan_status = 'PAID' AND NOT $6::boolean
               THEN 'PAID_EXCLUDED'
             WHEN loan_status NOT IN (${statusListSql(DISBURSED_LOAN_STATUSES)})
               THEN 'STATUS_NOT_ELIGIBLE'
             WHEN interest_rate_type <> 'FIXED'
               THEN 'VARIABLE_RATE_NOT_SUPPORTED'
             WHEN interest_rate_periodicity <> 'ANNUAL'
               THEN 'RATE_PERIOD_NOT_COMPARABLE'
             WHEN interest_rate_basis NOT IN (
               'NOMINAL_ANNUAL', 'EFFECTIVE_ANNUAL', 'FLAT_ANNUAL'
             )
               THEN 'RATE_BASIS_NOT_COMPARABLE'
             WHEN calculation_method NOT IN (
               'FRENCH_AMORTIZATION', 'FLAT_INTEREST'
             )
               THEN 'CALCULATION_METHOD_NOT_COMPARABLE'
             WHEN calculation_weight <= 0
               THEN 'ZERO_WEIGHT'
             ELSE NULL
           END AS exclusion_reason
    FROM scoped
  )
`;

export async function currentRateAnalysis(
  client: PoolClient,
  tenantId: string,
  filters: PortfolioRateFilters
) {
  const params = parameters(tenantId, filters);
  const groups = await client.query(
    `${currentRateCte}
     SELECT currency, calculation_method AS "calculationMethod",
            interest_rate_type AS "rateType",
            interest_rate_basis AS "rateBasis",
            interest_rate_periodicity AS "ratePeriodicity",
            interest_rate_day_count AS "dayCountBasis",
            ROUND(
              SUM(calculation_weight * annual_interest_rate)
              / NULLIF(SUM(calculation_weight), 0),
              6
            )::text AS "weightedRate",
            ROUND(AVG(annual_interest_rate), 6)::text AS "simpleRate",
            ROUND(SUM(calculation_weight), 2)::text AS "weightTotal",
            ROUND(SUM(principal_balance), 2)::text AS "principalBalance",
            COUNT(*)::int AS "loanCount"
     FROM classified
     WHERE exclusion_reason IS NULL
     GROUP BY currency, calculation_method, interest_rate_type,
              interest_rate_basis, interest_rate_periodicity,
              interest_rate_day_count
     ORDER BY currency, calculation_method, interest_rate_basis`,
    params
  );
  const distribution = await client.query(
    `${currentRateCte}
     SELECT currency, calculation_method AS "calculationMethod",
            interest_rate_basis AS "rateBasis",
            interest_rate_day_count AS "dayCountBasis",
            (floor(annual_interest_rate / 5) * 5)::text AS "rateFrom",
            (floor(annual_interest_rate / 5) * 5 + 5)::text AS "rateTo",
            COUNT(*)::int AS "loanCount",
            ROUND(SUM(calculation_weight), 2)::text AS "weightTotal"
     FROM classified
     WHERE exclusion_reason IS NULL
     GROUP BY currency, calculation_method, interest_rate_basis,
              interest_rate_day_count,
              floor(annual_interest_rate / 5)
     ORDER BY currency, calculation_method, interest_rate_basis,
              interest_rate_day_count,
              floor(annual_interest_rate / 5)`,
    params
  );
  const exclusions = await client.query(
    `${currentRateCte}
     SELECT exclusion_reason AS reason, currency,
            COUNT(*)::int AS "loanCount",
            ROUND(SUM(principal_balance), 2)::text AS "principalBalance"
     FROM classified
     WHERE exclusion_reason IS NOT NULL
     GROUP BY exclusion_reason, currency
     ORDER BY COUNT(*) DESC, exclusion_reason, currency`,
    params
  );
  const excludedLoans = await client.query(
    `${currentRateCte}
     SELECT id, loan_number AS "loanNumber", currency, loan_status AS status,
            principal_balance::text AS "principalBalance",
            annual_interest_rate::text AS "annualInterestRate",
            exclusion_reason AS reason
     FROM classified
     WHERE exclusion_reason IS NOT NULL
     ORDER BY loan_number
     LIMIT 50`,
    params
  );
  return {
    groups: groups.rows,
    distribution: distribution.rows,
    exclusions: exclusions.rows,
    excludedLoans: excludedLoans.rows
  };
}

export async function rateHistory(
  client: PoolClient,
  tenantId: string,
  filters: PortfolioRateFilters,
  months: number
) {
  const params = parameters(tenantId, filters);
  const result = await client.query(
    `WITH monthly_run AS (
       SELECT date_trunc('month', snapshot_date)::date AS month,
              MAX(snapshot_date) AS snapshot_date
       FROM portfolio_rate_snapshot_runs
       WHERE tenant_id = $1
         AND snapshot_date >= (
           date_trunc('month', $2::date)
           - (($18::int - 1) || ' months')::interval
         )::date
       GROUP BY date_trunc('month', snapshot_date)
     ),
     scoped AS (
       SELECT snapshot.*,
              CASE WHEN $5::text = 'ORIGINAL_DISBURSED'
                THEN snapshot.original_principal
                ELSE snapshot.principal_balance
              END AS calculation_weight,
              run.month
       FROM monthly_run run
       JOIN portfolio_rate_snapshot_loans snapshot
         ON snapshot.tenant_id = $1
        AND snapshot.snapshot_date = run.snapshot_date
       WHERE ($3::boolean = false OR snapshot.assigned_to = $4::uuid)
         AND ($7::text = '' OR snapshot.currency = $7::text)
         AND ($8::uuid IS NULL OR snapshot.product_id = $8::uuid)
         AND ($9::uuid IS NULL OR snapshot.assigned_to = $9::uuid)
         AND ($10::text = '' OR snapshot.loan_status = $10::text)
         AND ($11::text = '' OR snapshot.risk_level = $11::text)
         AND (
           $12::text = ''
           OR COALESCE(snapshot.aging_bucket_code, 'CURRENT') = $12::text
         )
         AND (
           $13::text = ''
           OR $13::text = ANY(snapshot.guarantee_types)
         )
         AND (
           $14::date IS NULL
           OR snapshot.disbursement_date >= $14::date
         )
         AND (
           $15::date IS NULL
           OR snapshot.disbursement_date <= $15::date
         )
         AND (
           $16::uuid IS NULL
           OR snapshot.servicing_branch_id = $16::uuid
         )
         AND (
           $17::uuid[] IS NULL
           OR snapshot.loan_id = ANY($17::uuid[])
         )
     ),
     eligible AS (
       SELECT *
       FROM scoped
       WHERE loan_status IN (${statusListSql(DISBURSED_LOAN_STATUSES)})
         AND (loan_status <> 'PAID' OR $6::boolean)
         AND (
           exclusion_reason IS NULL
           OR (exclusion_reason = 'PAID_EXCLUDED' AND $6::boolean)
         )
         AND interest_rate_type = 'FIXED'
         AND interest_rate_periodicity = 'ANNUAL'
         AND calculation_weight > 0
     )
     SELECT month::text, currency,
            calculation_method AS "calculationMethod",
            interest_rate_basis AS "rateBasis",
            interest_rate_day_count AS "dayCountBasis",
            ROUND(
              SUM(calculation_weight * annual_interest_rate)
              / NULLIF(SUM(calculation_weight), 0),
              6
            )::text AS "weightedRate",
            ROUND(AVG(annual_interest_rate), 6)::text AS "simpleRate",
            ROUND(SUM(calculation_weight), 2)::text AS "weightTotal",
            COUNT(*)::int AS "loanCount"
     FROM eligible
     GROUP BY month, currency, calculation_method, interest_rate_basis,
              interest_rate_day_count
     ORDER BY month, currency, calculation_method, interest_rate_basis,
              interest_rate_day_count`,
    [...params, months]
  );
  return result.rows;
}

export async function captureSnapshot(
  client: PoolClient,
  tenantId: string,
  operationalDate: string,
  timezone: string,
  generatedBy: string | null
) {
  const run = await client.query(
    `INSERT INTO portfolio_rate_snapshot_runs (
       tenant_id, snapshot_date, timezone, generated_by
     )
     VALUES ($1, $2::date, $3, $4::uuid)
     ON CONFLICT (tenant_id, snapshot_date) DO NOTHING
     RETURNING id`,
    [tenantId, operationalDate, timezone, generatedBy]
  );
  if (!run.rowCount) {
    const existing = await client.query(
      `SELECT id FROM portfolio_rate_snapshot_runs
       WHERE tenant_id = $1 AND snapshot_date = $2::date`,
      [tenantId, operationalDate]
    );
    return { created: false, runId: existing.rows[0].id, loanCount: 0 };
  }

  const filters: PortfolioRateFilters = {
    operationalDate,
    assignedOnly: false,
    currentUserId: generatedBy ?? '00000000-0000-4000-8000-000000000000',
    weightingBasis: 'OUTSTANDING_PRINCIPAL',
    includePaid: false,
    currency: '',
    productId: '',
    collectorId: '',
    status: '',
    riskLevel: '',
    agingBucketCode: '',
    guaranteeType: '',
    disbursedFrom: '',
    disbursedTo: '',
    branchId: '',
    segmentId: '',
    segmentLoanIds: null
  };
  const snapshot = await client.query(
    `${currentRateCte}
     INSERT INTO portfolio_rate_snapshot_loans (
       tenant_id, snapshot_run_id, snapshot_date, loan_id, currency,
       product_id, assigned_to, assignment_target_id,
       origin_branch_id, servicing_branch_id, loan_status,
       risk_level, aging_bucket_code, guarantee_types, disbursement_date,
       original_principal, principal_balance, annual_interest_rate,
       interest_rate_type, interest_rate_basis, interest_rate_periodicity,
       interest_rate_day_count, calculation_method, rate_effective_from,
       is_included, exclusion_reason, predecessor_loan_id, workout_id
     )
     SELECT $1, $18::uuid, $2::date, id, currency, product_id, assigned_to,
            assignment_target_id, origin_branch_id, servicing_branch_id,
            loan_status, risk_level, aging_bucket_code,
            guarantee_types, confirmed_disbursement_date, original_principal,
            principal_balance, annual_interest_rate, interest_rate_type,
            interest_rate_basis, interest_rate_periodicity,
            interest_rate_day_count, calculation_method, rate_effective_from,
            exclusion_reason IS NULL, exclusion_reason,
            predecessor_loan_id, workout_id
     FROM classified
     ON CONFLICT (tenant_id, snapshot_date, loan_id) DO NOTHING
     RETURNING id`,
    [...parameters(tenantId, filters), run.rows[0].id]
  );
  return {
    created: true,
    runId: run.rows[0].id,
    loanCount: snapshot.rowCount ?? 0
  };
}
