import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import { currentPortfolioCte } from '../portfolio-aging/portfolio-aging.repository.js';
import type { GoalInput } from './collection-goals.schemas.js';
import { clientNameSql } from '../../shared/client-display-name.js';

export const collectionGoalsRepository = repository;

export async function organizationContext(
  client: PoolClient,
  tenantId: string
) {
  const result = await client.query(
    `SELECT organization.name, organization.currency, organization.timezone,
            (CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date::text
              AS "operationalDate",
            CURRENT_TIMESTAMP::text AS "serverTimestamp"
     FROM organizations organization
     WHERE organization.id = $1`,
    [tenantId]
  );
  return result.rows[0];
}

export async function goalOptions(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT jsonb_build_object(
       'users', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', user_account.id,
           'name', user_account.name,
           'roleName', role.name,
           'roleCode', role.code,
           'canCollect', membership_effective_permissions_058(membership.tenant_id, membership.id)
             && ARRAY['*','collections.create']::text[]
         ) ORDER BY user_account.name)
         FROM memberships membership
         JOIN users user_account
           ON user_account.id = membership.user_id
          AND user_account.is_active = true
         JOIN roles role
           ON role.tenant_id = membership.tenant_id
          AND role.id = membership.role_id
         WHERE membership.tenant_id = $1 AND membership.is_active = true
       ), '[]'::jsonb),
       'targets', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', target.id, 'name', target.name, 'targetType', target.target_type
         ) ORDER BY target.target_type, target.name)
         FROM portfolio_targets target
         WHERE target.tenant_id = $1 AND target.is_active = true
           AND target.target_type = 'TEAM'
       ), '[]'::jsonb),
       'branches', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', branch.id, 'code', branch.code, 'name', branch.name,
           'isMain', branch.is_main
         ) ORDER BY branch.is_main DESC, lower(branch.name))
         FROM branches branch
         WHERE branch.tenant_id = $1 AND branch.status = 'ACTIVE'
       ), '[]'::jsonb),
       'segments', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', segment.id, 'name', segment.name, 'criteria', segment.criteria
         ) ORDER BY segment.name)
         FROM portfolio_segments segment
         WHERE segment.tenant_id = $1 AND segment.is_active = true
       ), '[]'::jsonb),
       'products', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', product.id, 'name', product.name
         ) ORDER BY product.name)
         FROM loan_products product
         WHERE product.tenant_id = $1 AND product.is_active = true
       ), '[]'::jsonb),
       'agingBuckets', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'code', bucket.code, 'name', bucket.name
         ) ORDER BY bucket.min_days, bucket.sort_order)
         FROM portfolio_aging_buckets bucket
         WHERE bucket.tenant_id = $1 AND bucket.is_active = true
       ), '[]'::jsonb),
       'currencies', COALESCE((
         SELECT jsonb_agg(currency ORDER BY currency)
         FROM (
           SELECT organization.currency::text AS currency
           FROM organizations organization WHERE organization.id = $1
           UNION
           SELECT loan.currency::text
           FROM loans loan WHERE loan.tenant_id = $1
         ) currencies
       ), '[]'::jsonb)
     ) AS value`,
    [tenantId]
  );
  return result.rows[0].value;
}

const goalSelect = `
  SELECT goal.id, goal.name, goal.period_month::text AS month,
         goal.currency, goal.metric_type AS "metricType",
         goal.target_value::text AS "targetValue",
         goal.scope_type AS "scopeType",
         goal.scope_user_id AS "scopeUserId",
         goal.scope_target_id AS "scopeTargetId",
         COALESCE((
           SELECT jsonb_agg(scope.branch_id ORDER BY branch.is_main DESC, branch.name)
           FROM collection_goal_branch_scopes scope
           JOIN branches branch
             ON branch.tenant_id = scope.tenant_id AND branch.id = scope.branch_id
           WHERE scope.tenant_id = goal.tenant_id AND scope.goal_id = goal.id
         ), '[]'::jsonb) AS "branchIds",
         COALESCE((
           SELECT jsonb_agg(branch.name ORDER BY branch.is_main DESC, branch.name)
           FROM collection_goal_branch_scopes scope
           JOIN branches branch
             ON branch.tenant_id = scope.tenant_id AND branch.id = scope.branch_id
           WHERE scope.tenant_id = goal.tenant_id AND scope.goal_id = goal.id
         ), '[]'::jsonb) AS "branchNames",
         goal.segment_id AS "segmentId", goal.product_id AS "productId",
         goal.geography, goal.metric_config AS "metricConfig",
         goal.scope_snapshot AS "scopeSnapshot",
         goal.starts_on::text AS "startsOn",
         goal.ends_on::text AS "endsOn", goal.status, goal.observations,
         goal.created_by AS "createdBy", creator.name AS "createdByName",
         updater.name AS "updatedByName",
         goal.activated_at AS "activatedAt",
         goal.closed_at AS "closedAt", goal.closed_by AS "closedBy",
         goal.final_value::text AS "finalValue",
         goal.final_result AS "finalResult",
         goal.canceled_at AS "canceledAt",
         goal.cancel_reason AS "cancelReason",
         goal.created_at AS "createdAt", goal.updated_at AS "updatedAt",
         scope_user.name AS "scopeUserName",
         target.name AS "scopeTargetName",
         target.target_type AS "scopeTargetType",
         segment.name AS "segmentName", product.name AS "productName"
  FROM collection_goals goal
  JOIN users creator ON creator.id = goal.created_by
  JOIN users updater ON updater.id = goal.updated_by
  LEFT JOIN users scope_user ON scope_user.id = goal.scope_user_id
  LEFT JOIN portfolio_targets target
    ON target.tenant_id = goal.tenant_id AND target.id = goal.scope_target_id
  LEFT JOIN portfolio_segments segment
    ON segment.tenant_id = goal.tenant_id AND segment.id = goal.segment_id
  LEFT JOIN loan_products product
    ON product.tenant_id = goal.tenant_id AND product.id = goal.product_id
`;

export async function listGoals(
  client: PoolClient,
  tenantId: string,
  filters: {
    month: string;
    status: string;
    page: number;
    limit: number;
    assignedOnly: boolean;
    userId: string;
  }
) {
  const offset = (filters.page - 1) * filters.limit;
  const result = await client.query(
    `${goalSelect}
     WHERE goal.tenant_id = $1
       AND ($2::text = '' OR to_char(goal.period_month, 'YYYY-MM') = $2)
       AND ($3::text = '' OR goal.status = $3)
       AND (
         $4::boolean = false
         OR goal.scope_user_id = $5::uuid
         OR EXISTS (
           SELECT 1
           FROM portfolio_target_members member
           WHERE member.tenant_id = goal.tenant_id
             AND member.target_id = goal.scope_target_id
             AND member.user_id = $5::uuid
             AND member.is_active = true
         )
         OR EXISTS (
           SELECT 1
           FROM collection_goal_portfolio_snapshots snapshot
           WHERE snapshot.tenant_id = goal.tenant_id
             AND snapshot.goal_id = goal.id
             AND snapshot.responsible_user_id = $5::uuid
         )
       )
     ORDER BY goal.period_month DESC, goal.created_at DESC
     LIMIT $6 OFFSET $7`,
    [
      tenantId, filters.month, filters.status, filters.assignedOnly,
      filters.userId, filters.limit, offset
    ]
  );
  const count = await client.query(
    `SELECT COUNT(*)::int AS total
     FROM collection_goals goal
     WHERE goal.tenant_id = $1
       AND ($2::text = '' OR to_char(goal.period_month, 'YYYY-MM') = $2)
       AND ($3::text = '' OR goal.status = $3)
       AND (
         $4::boolean = false
         OR goal.scope_user_id = $5::uuid
         OR EXISTS (
           SELECT 1 FROM portfolio_target_members member
           WHERE member.tenant_id = goal.tenant_id
             AND member.target_id = goal.scope_target_id
             AND member.user_id = $5::uuid AND member.is_active = true
         )
         OR EXISTS (
           SELECT 1 FROM collection_goal_portfolio_snapshots snapshot
           WHERE snapshot.tenant_id = goal.tenant_id
             AND snapshot.goal_id = goal.id
             AND snapshot.responsible_user_id = $5::uuid
         )
       )`,
    [
      tenantId, filters.month, filters.status, filters.assignedOnly,
      filters.userId
    ]
  );
  return { rows: result.rows, total: Number(count.rows[0].total) };
}

export async function goalById(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  assignedOnly: boolean,
  userId: string,
  lock = false
) {
  const result = await client.query(
    `${goalSelect}
     WHERE goal.tenant_id = $1 AND goal.id = $2
       AND (
         $3::boolean = false
         OR goal.scope_user_id = $4::uuid
         OR EXISTS (
           SELECT 1 FROM portfolio_target_members member
           WHERE member.tenant_id = goal.tenant_id
             AND member.target_id = goal.scope_target_id
             AND member.user_id = $4::uuid AND member.is_active = true
         )
         OR EXISTS (
           SELECT 1 FROM collection_goal_portfolio_snapshots snapshot
           WHERE snapshot.tenant_id = goal.tenant_id
             AND snapshot.goal_id = goal.id
             AND snapshot.responsible_user_id = $4::uuid
         )
       )
     ${lock ? 'FOR UPDATE OF goal' : ''}`,
    [tenantId, goalId, assignedOnly, userId]
  );
  return result.rows[0] ?? null;
}

function goalValues(
  tenantId: string,
  userId: string,
  data: GoalInput,
  scopeSnapshot: Record<string, unknown>
) {
  const usesUser = ['COLLECTOR', 'USER'].includes(data.scopeType);
  const usesTarget = data.scopeType === 'TEAM';
  const usesSegment = data.scopeType === 'SEGMENT';
  const usesProduct = data.scopeType === 'PRODUCT';
  const usesGeography = data.scopeType === 'GEOGRAPHY';

  return [
    tenantId, data.name, `${data.month}-01`, data.currency,
    data.metricType, data.targetValue, data.scopeType,
    usesUser ? data.scopeUserId || null : null,
    usesTarget ? data.scopeTargetId || null : null,
    usesSegment ? data.segmentId || null : null,
    usesProduct ? data.productId || null : null,
    JSON.stringify(usesGeography ? data.geography : {}),
    JSON.stringify(data.metricConfig),
    JSON.stringify(scopeSnapshot), data.startsOn, data.endsOn,
    data.observations || null, userId
  ];
}

export async function createGoal(
  client: PoolClient,
  tenantId: string,
  userId: string,
  data: GoalInput,
  scopeSnapshot: Record<string, unknown>
) {
  const result = await client.query(
    `INSERT INTO collection_goals (
       tenant_id, name, period_month, currency, metric_type, target_value,
       scope_type, scope_user_id, scope_target_id, segment_id, product_id,
       geography, metric_config, scope_snapshot, starts_on, ends_on,
       observations, created_by, updated_by
     ) VALUES (
       $1, $2, $3::date, $4, $5, $6::numeric, $7, $8, $9, $10, $11,
       $12::jsonb, $13::jsonb, $14::jsonb, $15::date, $16::date,
       $17, $18, $18
     )
     RETURNING id`,
    goalValues(tenantId, userId, data, scopeSnapshot)
  );
  return result.rows[0].id as string;
}

export async function replaceGoalBranchScopes(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  branchIds: string[]
) {
  await client.query(
    `DELETE FROM collection_goal_branch_scopes
     WHERE tenant_id = $1 AND goal_id = $2`,
    [tenantId, goalId]
  );
  if (!branchIds.length) return;
  await client.query(
    `INSERT INTO collection_goal_branch_scopes (
       tenant_id, goal_id, branch_id
     )
     SELECT $1, $2, branch.id
     FROM branches branch
     WHERE branch.tenant_id = $1
       AND branch.id = ANY($3::uuid[])
       AND branch.status = 'ACTIVE'
     ON CONFLICT (tenant_id, goal_id, branch_id) DO NOTHING`,
    [tenantId, goalId, branchIds]
  );
}

export async function updateGoal(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  userId: string,
  data: GoalInput,
  scopeSnapshot: Record<string, unknown>
) {
  const values = goalValues(tenantId, userId, data, scopeSnapshot);
  const result = await client.query(
    `UPDATE collection_goals
     SET name = $2, period_month = $3::date, currency = $4,
         metric_type = $5, target_value = $6::numeric, scope_type = $7,
         scope_user_id = $8, scope_target_id = $9, segment_id = $10,
         product_id = $11, geography = $12::jsonb,
         metric_config = $13::jsonb, scope_snapshot = $14::jsonb,
         starts_on = $15::date, ends_on = $16::date,
         observations = $17, updated_by = $18
     WHERE tenant_id = $1 AND id = $19 AND status = 'DRAFT'
     RETURNING id`,
    [...values, goalId]
  );
  return result.rows[0]?.id as string | undefined;
}

export async function activateGoal(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  userId: string,
  activatedAt: string
) {
  const result = await client.query(
    `UPDATE collection_goals
     SET status = 'ACTIVE', activated_at = $4::timestamptz,
         updated_by = $3
     WHERE tenant_id = $1 AND id = $2 AND status = 'DRAFT'
     RETURNING id`,
    [tenantId, goalId, userId, activatedAt]
  );
  return Boolean(result.rowCount);
}

export async function updateScopeSnapshot(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  userId: string,
  scopeSnapshot: Record<string, unknown>
) {
  await client.query(
    `UPDATE collection_goals
     SET scope_snapshot = $4::jsonb, updated_by = $3
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, goalId, userId, JSON.stringify(scopeSnapshot)]
  );
}

export async function cancelGoal(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  userId: string,
  reason: string
) {
  const result = await client.query(
    `UPDATE collection_goals
     SET status = 'CANCELED', canceled_at = CURRENT_TIMESTAMP,
         canceled_by = $3, cancel_reason = $4, updated_by = $3
     WHERE tenant_id = $1 AND id = $2 AND status IN ('DRAFT', 'ACTIVE')
     RETURNING id`,
    [tenantId, goalId, userId, reason]
  );
  return Boolean(result.rowCount);
}

export async function closeGoal(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  userId: string,
  closedAt: string,
  finalValue: number,
  finalResult: Record<string, unknown>
) {
  const result = await client.query(
    `UPDATE collection_goals
     SET status = 'CLOSED', closed_at = $4::timestamptz, closed_by = $3,
         final_value = $5::numeric, final_result = $6::jsonb,
         updated_by = $3
     WHERE tenant_id = $1 AND id = $2 AND status = 'ACTIVE'
     RETURNING id`,
    [
      tenantId, goalId, userId, closedAt, finalValue,
      JSON.stringify(finalResult)
    ]
  );
  return Boolean(result.rowCount);
}

export async function materializePortfolio(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  snapshotDate: string,
  actorId: string,
  selectedLoanIds: string[]
) {
  const result = await client.query(
    `${currentPortfolioCte}
     INSERT INTO collection_goal_portfolio_snapshots (
       tenant_id, goal_id, snapshot_date, loan_id, client_id, currency,
       responsible_user_id, assignment_target_id, product_id,
       province, municipality, sector, baseline_bucket_code,
       baseline_days_overdue, baseline_principal_balance,
       baseline_overdue_amount, baseline_total_outstanding
     )
     SELECT $1, goal.id, $2::date, portfolio.id, portfolio.client_id,
            portfolio.currency,
            COALESCE(assignment.responsible_user_id, portfolio.assigned_to),
            assignment.target_id, portfolio.product_id,
            portfolio.province, portfolio.municipality, portfolio.sector,
            portfolio.bucket_code, portfolio.days_overdue,
            portfolio.principal_balance, portfolio.overdue_amount,
            portfolio.total_outstanding
     FROM collection_goals goal
     JOIN bucketed portfolio ON portfolio.currency = goal.currency
     LEFT JOIN LATERAL (
       SELECT history.responsible_user_id, history.target_id
       FROM loan_portfolio_assignments history
       WHERE history.tenant_id = goal.tenant_id
         AND history.loan_id = portfolio.id
         AND history.status <> 'CANCELED'
         AND history.starts_on <= $2::date
         AND (history.ends_on IS NULL OR history.ends_on >= $2::date)
       ORDER BY history.assigned_at DESC, history.id DESC
       LIMIT 1
     ) assignment ON true
     WHERE goal.tenant_id = $1 AND goal.id = $5
       AND (
         goal.scope_type = 'ORGANIZATION'
         OR (
           goal.scope_type IN ('COLLECTOR', 'USER')
           AND COALESCE(
             assignment.responsible_user_id, portfolio.assigned_to
           ) = goal.scope_user_id
         )
         OR (
           goal.scope_type = 'TEAM'
           AND assignment.target_id = goal.scope_target_id
         )
         OR (
           goal.scope_type = 'BRANCH'
           AND EXISTS (
             SELECT 1
             FROM collection_goal_branch_scopes branch_scope
             WHERE branch_scope.tenant_id = goal.tenant_id
               AND branch_scope.goal_id = goal.id
               AND branch_scope.branch_id = portfolio.servicing_branch_id
           )
         )
         OR (
           goal.scope_type = 'PRODUCT'
           AND portfolio.product_id = goal.product_id
         )
         OR (
           goal.scope_type = 'GEOGRAPHY'
           AND (
             COALESCE(goal.geography->>'province', '') = ''
             OR lower(COALESCE(portfolio.province, ''))
                = lower(goal.geography->>'province')
           )
           AND (
             COALESCE(goal.geography->>'municipality', '') = ''
             OR lower(COALESCE(portfolio.municipality, ''))
                = lower(goal.geography->>'municipality')
           )
           AND (
             COALESCE(goal.geography->>'sector', '') = ''
             OR lower(COALESCE(portfolio.sector, ''))
                = lower(goal.geography->>'sector')
           )
         )
         OR (
           goal.scope_type = 'SEGMENT'
           AND portfolio.id = ANY($6::uuid[])
         )
       )
     ON CONFLICT (tenant_id, goal_id, loan_id) DO NOTHING
     RETURNING id`,
    [
      tenantId, snapshotDate, false, actorId, goalId, selectedLoanIds
    ]
  );
  return result.rowCount ?? 0;
}

export async function portfolioSnapshotCount(
  client: PoolClient,
  tenantId: string,
  goalId: string
) {
  const result = await client.query(
    `SELECT COUNT(*)::int AS count
     FROM collection_goal_portfolio_snapshots
     WHERE tenant_id = $1 AND goal_id = $2`,
    [tenantId, goalId]
  );
  return Number(result.rows[0].count);
}

export async function resetDraftPortfolioSnapshot(
  client: PoolClient,
  tenantId: string,
  goalId: string
) {
  const result = await client.query(
    `DELETE FROM collection_goal_portfolio_snapshots AS snapshot
     USING collection_goals AS goal
     WHERE snapshot.tenant_id = $1
       AND snapshot.goal_id = $2
       AND goal.tenant_id = snapshot.tenant_id
       AND goal.id = snapshot.goal_id
       AND goal.status = 'DRAFT'`,
    [tenantId, goalId]
  );
  return result.rowCount ?? 0;
}

export function goalScopePredicate(paymentAlias: string, goalAlias: string) {
  return `
      ${goalAlias}.scope_type = 'ORGANIZATION'
      OR (
        ${goalAlias}.scope_type IN ('COLLECTOR', 'USER')
        AND ${paymentAlias}.attributed_user_id = ${goalAlias}.scope_user_id
      )
      OR (
        ${goalAlias}.scope_type = 'TEAM'
        AND (
          ${paymentAlias}.historical_target_id = ${goalAlias}.scope_target_id
          OR EXISTS (
            SELECT 1
            FROM portfolio_target_members AS member
            WHERE member.tenant_id = ${goalAlias}.tenant_id
              AND member.target_id = ${goalAlias}.scope_target_id
              AND member.user_id = ${paymentAlias}.attributed_user_id
              AND member.added_at::date <= ${paymentAlias}.operational_date
              AND (
                member.removed_at IS NULL
                OR member.removed_at::date >= ${paymentAlias}.operational_date
              )
          )
        )
      )
      OR (
        ${goalAlias}.scope_type = 'BRANCH'
        AND EXISTS (
          SELECT 1
          FROM collection_goal_branch_scopes AS branch_scope
          WHERE branch_scope.tenant_id = ${goalAlias}.tenant_id
            AND branch_scope.goal_id = ${goalAlias}.id
            AND branch_scope.branch_id = ${paymentAlias}.collection_branch_id
        )
      )
      OR (
        ${goalAlias}.scope_type = 'PRODUCT'
        AND ${paymentAlias}.product_id = ${goalAlias}.product_id
      )
      OR (
        ${goalAlias}.scope_type = 'SEGMENT'
        AND EXISTS (
          SELECT 1
          FROM collection_goal_portfolio_snapshots AS snapshot
          WHERE snapshot.tenant_id = ${goalAlias}.tenant_id
            AND snapshot.goal_id = ${goalAlias}.id
            AND snapshot.loan_id = ${paymentAlias}.loan_id
        )
      )
      OR (
        ${goalAlias}.scope_type = 'GEOGRAPHY'
        AND (
          COALESCE(${goalAlias}.geography->>'province', '') = ''
          OR lower(COALESCE(${paymentAlias}.province, ''))
             = lower(${goalAlias}.geography->>'province')
        )
        AND (
          COALESCE(${goalAlias}.geography->>'municipality', '') = ''
          OR lower(COALESCE(${paymentAlias}.municipality, ''))
             = lower(${goalAlias}.geography->>'municipality')
        )
        AND (
          COALESCE(${goalAlias}.geography->>'sector', '') = ''
          OR lower(COALESCE(${paymentAlias}.sector, ''))
             = lower(${goalAlias}.geography->>'sector')
        )
      )
  `;
}

const goalPaymentFactsCte = `
  goal_context AS (
    SELECT
      goal.id,
      goal.tenant_id,
      goal.currency,
      goal.metric_type,
      goal.scope_type,
      goal.scope_user_id,
      goal.scope_target_id,
      goal.segment_id,
      goal.product_id,
      goal.geography,
      -- El detalle de pagos compara la fecha de registro y la fecha
      -- operativa contra el período de la meta para separar los cobros
      -- registrados fuera de plazo: sin estas dos columnas la consulta
      -- falla al resolver goal.starts_on.
      goal.starts_on,
      goal.ends_on
    FROM collection_goals AS goal
    WHERE goal.tenant_id = $1 AND goal.id = $2
  ),
  payment_facts AS (
    SELECT
      payment.id AS payment_id,
      payment.loan_id,
      loan.client_id,
      loan.product_id,
      payment.receipt_number,
      payment.operational_date,
      payment.payment_date,
      payment.created_at,
      payment.status,
      payment.amount,
      payment.currency,
      payment.method,
      payment.payment_type,
      payment.classification,
      payment.reference,
      payment.notes,
      payment.voided_at,
      payment.void_reason,
      payment.collected_by,
      payment.recorded_by,
      payment.collection_branch_id,
      COALESCE(
        payment.responsible_user_id,
        historical_assignment.responsible_user_id
      ) AS historical_responsible_user_id,
      historical_assignment.target_id AS historical_target_id,
      COALESCE(
        payment.collected_by,
        payment.responsible_user_id,
        historical_assignment.responsible_user_id,
        CASE
          WHEN payment.collector_is_recorder THEN payment.recorded_by
          ELSE NULL
        END
      ) AS attributed_user_id,
      COALESCE(
        payment.attribution_source,
        CASE
        WHEN payment.collected_by IS NOT NULL THEN 'EXPLICIT_COLLECTOR'
        WHEN COALESCE(
          payment.responsible_user_id,
          historical_assignment.responsible_user_id
        ) IS NOT NULL THEN 'PORTFOLIO_HISTORY'
        WHEN payment.collector_is_recorder THEN 'RECORDER_CONFIRMED'
        ELSE 'UNASSIGNED'
        END
      ) AS resolved_attribution_source,
      COALESCE(
        payment.attribution_reason,
        CASE
          WHEN payment.collected_by IS NOT NULL
            THEN 'Cobrador indicado explícitamente al registrar el pago.'
          WHEN COALESCE(
            payment.responsible_user_id,
            historical_assignment.responsible_user_id
          ) IS NOT NULL
            THEN 'Responsable vigente de la cartera en la fecha operativa del pago.'
          WHEN payment.collector_is_recorder
            THEN 'La operación confirma que quien registró también recibió el pago.'
          ELSE 'No existe información histórica suficiente para atribuir el cobro.'
        END
      ) AS resolved_attribution_reason,
      ${clientNameSql('client')} AS client_name,
      client.document_number,
      client.province,
      client.municipality,
      client.sector,
      loan.loan_number
    FROM goal_context AS goal
    JOIN payments AS payment
      ON payment.tenant_id = goal.tenant_id
     AND payment.currency = goal.currency
     AND payment.operational_date BETWEEN $3::date AND $4::date
     AND ($5::timestamptz IS NULL OR payment.created_at <= $5)
    JOIN loans AS loan
      ON loan.tenant_id = payment.tenant_id
     AND loan.id = payment.loan_id
    JOIN clients AS client
      ON client.tenant_id = loan.tenant_id
     AND client.id = loan.client_id
    LEFT JOIN LATERAL (
      SELECT
        assignment.responsible_user_id,
        assignment.target_id
      FROM loan_portfolio_assignments AS assignment
      WHERE assignment.tenant_id = payment.tenant_id
        AND assignment.loan_id = payment.loan_id
        AND assignment.status <> 'CANCELED'
        AND assignment.starts_on <= payment.operational_date
        AND (
          assignment.ends_on IS NULL
          OR assignment.ends_on >= payment.operational_date
        )
      ORDER BY assignment.assigned_at DESC, assignment.id DESC
      LIMIT 1
    ) AS historical_assignment ON true
  ),
  scoped_payment_facts AS (
    SELECT payment_fact.*
    FROM payment_facts AS payment_fact
    JOIN goal_context AS goal ON true
    WHERE ${goalScopePredicate('payment_fact', 'goal')}
  )
`;

export async function activityMetrics(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  startsOn: string,
  effectiveTo: string,
  cutoff: string | null,
  timezone: string
) {
  const result = await client.query(
    `WITH ${goalPaymentFactsCte},
     scope AS (
       SELECT loan_id, client_id, responsible_user_id
       FROM collection_goal_portfolio_snapshots
       WHERE tenant_id = $1 AND goal_id = $2
     ),
     payment_metrics AS (
       SELECT payment.attributed_user_id AS responsible_user_id,
              SUM(payment.amount) AS total_collected,
              COUNT(DISTINCT payment.payment_id)::numeric AS payment_count,
              COUNT(DISTINCT payment.loan_id)::numeric AS loan_count,
              0::numeric AS principal_recovered,
              0::numeric AS interest_collected,
              0::numeric AS late_fee_recovered,
              0::numeric AS clients_contacted,
              0::numeric AS promises_kept
       FROM scoped_payment_facts AS payment
       WHERE payment.status = 'CONFIRMED'
       GROUP BY payment.attributed_user_id
     ),
     allocation_metrics AS (
       SELECT payment.attributed_user_id AS responsible_user_id,
              0::numeric AS total_collected, 0::numeric AS payment_count,
              0::numeric AS loan_count,
              SUM(allocation.principal_amount) AS principal_recovered,
              SUM(allocation.interest_amount) AS interest_collected,
              SUM(allocation.late_fee_amount) AS late_fee_recovered,
              0::numeric AS clients_contacted,
              0::numeric AS promises_kept
       FROM scoped_payment_facts AS payment
       JOIN payment_allocations allocation
         ON allocation.tenant_id = $1
        AND allocation.payment_id = payment.payment_id
       WHERE payment.status = 'CONFIRMED'
       GROUP BY payment.attributed_user_id
     ),
     contact_metrics AS (
       SELECT scope.responsible_user_id,
              0::numeric AS total_collected, 0::numeric AS payment_count,
              0::numeric AS loan_count,
              0::numeric AS principal_recovered,
              0::numeric AS interest_collected,
              0::numeric AS late_fee_recovered,
              COUNT(DISTINCT action.client_id)::numeric AS clients_contacted,
              0::numeric AS promises_kept
       FROM scope
       JOIN collection_actions action
         ON action.tenant_id = $1 AND action.loan_id = scope.loan_id
       WHERE action.operational_date BETWEEN $3::date AND $4::date
       GROUP BY scope.responsible_user_id
     ),
     promise_metrics AS (
       SELECT scope.responsible_user_id,
              0::numeric AS total_collected, 0::numeric AS payment_count,
              0::numeric AS loan_count,
              0::numeric AS principal_recovered,
              0::numeric AS interest_collected,
              0::numeric AS late_fee_recovered,
              0::numeric AS clients_contacted,
              COUNT(DISTINCT promise.id)::numeric AS promises_kept
       FROM scope
       JOIN payment_promises promise
         ON promise.tenant_id = $1 AND promise.loan_id = scope.loan_id
       WHERE promise.status = 'KEPT'
         AND (promise.resolved_at AT TIME ZONE $6)::date
             BETWEEN $3::date AND $4::date
         AND ($5::timestamptz IS NULL OR promise.resolved_at <= $5)
       GROUP BY scope.responsible_user_id
     ),
     combined AS (
       SELECT * FROM payment_metrics
       UNION ALL SELECT * FROM allocation_metrics
       UNION ALL SELECT * FROM contact_metrics
       UNION ALL SELECT * FROM promise_metrics
     )
     SELECT combined.responsible_user_id AS "responsibleUserId",
            COALESCE(user_account.name, 'Sin asignar') AS "responsibleName",
            role.name AS "responsibleRoleName",
            ROUND(SUM(total_collected), 2)::text AS "totalCollected",
            ROUND(SUM(principal_recovered), 2)::text AS "principalRecovered",
            ROUND(SUM(interest_collected), 2)::text AS "interestCollected",
            ROUND(SUM(late_fee_recovered), 2)::text AS "lateFeeRecovered",
            SUM(payment_count)::int AS "paymentCount",
            SUM(loan_count)::int AS "loanCount",
            (
              SELECT COUNT(DISTINCT payment.payment_id)::int
              FROM scoped_payment_facts AS payment
              WHERE payment.status = 'CONFIRMED'
            ) AS "overallPaymentCount",
            (
              SELECT COUNT(DISTINCT payment.loan_id)::int
              FROM scoped_payment_facts AS payment
              WHERE payment.status = 'CONFIRMED'
            ) AS "overallLoanCount",
            SUM(clients_contacted)::int AS "clientsContacted",
            SUM(promises_kept)::int AS "promisesKept"
     FROM combined
     LEFT JOIN users user_account
       ON user_account.id = combined.responsible_user_id
     LEFT JOIN memberships AS membership
       ON membership.tenant_id = $1
      AND membership.user_id = combined.responsible_user_id
     LEFT JOIN roles AS role
       ON role.tenant_id = membership.tenant_id
      AND role.id = membership.role_id
     GROUP BY combined.responsible_user_id, user_account.name, role.name
     ORDER BY SUM(total_collected) DESC, "responsibleName"`,
    [tenantId, goalId, startsOn, effectiveTo, cutoff, timezone]
  );
  return result.rows;
}

export async function contactedClientCount(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  startsOn: string,
  effectiveTo: string
) {
  const result = await client.query(
    `SELECT COUNT(DISTINCT action.client_id)::int AS count
     FROM collection_goal_portfolio_snapshots scope
     JOIN collection_actions action
       ON action.tenant_id = scope.tenant_id AND action.loan_id = scope.loan_id
     WHERE scope.tenant_id = $1 AND scope.goal_id = $2
       AND action.operational_date BETWEEN $3::date AND $4::date`,
    [tenantId, goalId, startsOn, effectiveTo]
  );
  return Number(result.rows[0].count);
}

export async function goalPaymentDetails(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  startsOn: string,
  endsOn: string,
  filters: {
    responsibleUserId: string;
    status: string;
    channel: string;
    paymentType: string;
    search: string;
    unassignedOnly: boolean;
    page: number;
    limit: number;
  }
) {
  const offset = (filters.page - 1) * filters.limit;
  const result = await client.query(
    `WITH ${goalPaymentFactsCte},
     allocation_by_payment AS (
       SELECT
         allocation.payment_id,
         SUM(allocation.principal_amount) AS principal,
         SUM(allocation.interest_amount) AS interest,
         SUM(allocation.late_fee_amount) AS late_fee,
         SUM(allocation.charges_amount) AS charges,
         SUM(allocation.other_amount) AS other_amount
       FROM payment_allocations AS allocation
       WHERE allocation.tenant_id = $1
       GROUP BY allocation.payment_id
     ),
     filtered AS (
       SELECT
         payment.payment_id,
         payment.receipt_number,
         payment.operational_date,
         payment.payment_date,
         payment.loan_id,
         payment.loan_number,
         payment.client_id,
         payment.client_name,
         payment.document_number,
         payment.amount,
         payment.collection_branch_id,
         payment.currency,
         payment.method,
         payment.payment_type,
         payment.classification,
         payment.status AS payment_status,
         payment.reference,
         payment.notes,
         payment.voided_at,
         payment.void_reason,
         payment.collected_by,
         payment.recorded_by,
         payment.historical_responsible_user_id,
         payment.attributed_user_id,
         payment.resolved_attribution_source,
         payment.resolved_attribution_reason,
         COALESCE(allocation.principal, 0) AS principal,
         COALESCE(allocation.interest, 0) AS interest,
         COALESCE(allocation.late_fee, 0) AS late_fee,
         COALESCE(allocation.charges, 0) AS charges,
         COALESCE(allocation.other_amount, 0) AS other_amount
       FROM scoped_payment_facts AS payment
       LEFT JOIN allocation_by_payment AS allocation
         ON allocation.payment_id = payment.payment_id
       WHERE ($6::uuid IS NULL OR payment.attributed_user_id = $6)
         AND ($7::text = '' OR payment.status::text = $7)
         AND ($8::text = '' OR payment.method::text = $8)
         AND (
           $9::text = ''
           OR payment.receipt_number ILIKE '%' || $9 || '%'
           OR payment.loan_number ILIKE '%' || $9 || '%'
           OR payment.client_name ILIKE '%' || $9 || '%'
         )
         AND (
           $10::boolean = false
           OR payment.attributed_user_id IS NULL
         )
         AND (
           $11::text = ''
           OR payment.payment_type::text = $11
         )
     ),
     detail_summary AS (
       SELECT
         COUNT(*)::int AS total_rows,
         COALESCE(SUM(
           CASE
             WHEN filtered.payment_status = 'CONFIRMED'
               THEN filtered.amount
             ELSE 0
           END
         ), 0) AS included_amount,
         COUNT(*) FILTER (
           WHERE filtered.payment_status = 'CONFIRMED'
         )::int
           AS included_payment_count,
         COUNT(DISTINCT filtered.loan_id) FILTER (
           WHERE filtered.payment_status = 'CONFIRMED'
         )::int
           AS included_loan_count,
         COUNT(DISTINCT filtered.attributed_user_id) FILTER (
           WHERE filtered.payment_status = 'CONFIRMED'
         )::int AS responsible_count,
         COUNT(*) FILTER (
           WHERE filtered.payment_status = 'CONFIRMED'
             AND filtered.attributed_user_id IS NULL
         )::int AS unassigned_payment_count,
         COALESCE(SUM(
           CASE
             WHEN filtered.payment_status = 'VOIDED'
               THEN filtered.amount
             ELSE 0
           END
         ), 0) AS reversed_amount,
         COALESCE(SUM(
           CASE
             WHEN filtered.payment_status <> 'CONFIRMED' THEN 0
             WHEN goal.metric_type = 'TOTAL_COLLECTED' THEN filtered.amount
             WHEN goal.metric_type = 'PRINCIPAL_RECOVERED' THEN filtered.principal
             WHEN goal.metric_type = 'INTEREST_COLLECTED' THEN filtered.interest
             WHEN goal.metric_type = 'LATE_FEE_RECOVERED' THEN filtered.late_fee
             WHEN goal.metric_type = 'PAYMENT_COUNT' THEN 1
             ELSE 0
           END
         ), 0) AS metric_value
       FROM filtered
       CROSS JOIN goal_context AS goal
     )
     SELECT
       filtered.payment_id AS "paymentId",
       filtered.receipt_number AS "receiptNumber",
       filtered.operational_date::text AS "operationalDate",
       filtered.payment_date AS "paymentDate",
       filtered.loan_id AS "loanId",
       filtered.loan_number AS "loanNumber",
       filtered.client_id AS "clientId",
       filtered.client_name AS "clientName",
       filtered.document_number AS "documentNumber",
       filtered.amount::text AS amount,
       filtered.currency,
       filtered.method AS channel,
       filtered.payment_type AS "paymentType",
       filtered.classification,
       filtered.payment_status AS status,
       filtered.payment_status AS "paymentStatus",
       filtered.reference,
       filtered.notes,
       filtered.principal::text AS principal,
       filtered.interest::text AS interest,
       filtered.late_fee::text AS "lateFee",
       filtered.charges::text AS charges,
       filtered.other_amount::text AS other,
       collected_user.name AS "collectedByName",
       recorded_user.name AS "recordedByName",
       responsible_user.name AS "responsibleName",
       attributed_user.name AS "attributedToName",
       attributed_role.name AS "attributedRoleName",
       filtered.resolved_attribution_source AS "attributionSource",
       filtered.resolved_attribution_reason AS "attributionReason",
       filtered.voided_at AS "voidedAt",
       filtered.void_reason AS "voidReason",
       (filtered.payment_status = 'CONFIRMED') AS included,
       CASE
         WHEN filtered.payment_status = 'CONFIRMED'
           THEN 'Pago confirmado dentro del período, moneda y alcance de la meta.'
         WHEN filtered.payment_status = 'VOIDED'
           THEN 'Pago anulado o revertido; no forma parte del resultado vigente.'
         ELSE 'El estado del pago no permite contabilizarlo.'
       END AS "inclusionReason",
       detail_summary.total_rows AS "totalRows",
       detail_summary.included_amount::text AS "includedAmount",
       detail_summary.included_payment_count AS "includedPaymentCount",
       detail_summary.included_loan_count AS "includedLoanCount",
       detail_summary.responsible_count AS "responsibleCount",
       detail_summary.unassigned_payment_count AS "unassignedPaymentCount",
       detail_summary.reversed_amount::text AS "reversedAmount",
       detail_summary.metric_value::text AS "metricValue"
     FROM filtered
     CROSS JOIN detail_summary
     LEFT JOIN users AS collected_user
       ON collected_user.id = filtered.collected_by
     LEFT JOIN users AS recorded_user
       ON recorded_user.id = filtered.recorded_by
     LEFT JOIN users AS responsible_user
       ON responsible_user.id = filtered.historical_responsible_user_id
     LEFT JOIN users AS attributed_user
       ON attributed_user.id = filtered.attributed_user_id
     LEFT JOIN memberships AS attributed_membership
       ON attributed_membership.tenant_id = $1
      AND attributed_membership.user_id = filtered.attributed_user_id
     LEFT JOIN roles AS attributed_role
       ON attributed_role.tenant_id = attributed_membership.tenant_id
      AND attributed_role.id = attributed_membership.role_id
     ORDER BY filtered.operational_date DESC, filtered.payment_date DESC,
              filtered.payment_id DESC
     LIMIT $12 OFFSET $13`,
    [
      tenantId,
      goalId,
      startsOn,
      endsOn,
      null,
      filters.responsibleUserId || null,
      filters.status,
      filters.channel,
      filters.search,
      filters.unassignedOnly,
      filters.paymentType,
      filters.limit,
      offset
    ]
  );
  const first = result.rows[0];
  return {
    rows: result.rows.map((row) => {
      const {
        totalRows: _totalRows,
        includedAmount: _includedAmount,
        includedPaymentCount: _includedPaymentCount,
        includedLoanCount: _includedLoanCount,
        responsibleCount: _responsibleCount,
        unassignedPaymentCount: _unassignedPaymentCount,
        reversedAmount: _reversedAmount,
        metricValue: _metricValue,
        ...item
      } = row;
      return item;
    }),
    total: Number(first?.totalRows ?? 0),
    summary: {
      includedAmount: first?.includedAmount ?? '0',
      metricValue: first?.metricValue ?? '0',
      includedPaymentCount: Number(first?.includedPaymentCount ?? 0),
      includedLoanCount: Number(first?.includedLoanCount ?? 0),
      responsibleCount: Number(first?.responsibleCount ?? 0),
      unassignedPaymentCount: Number(first?.unassignedPaymentCount ?? 0),
      reversedAmount: first?.reversedAmount ?? '0'
    }
  };
}

export async function activeTenantUser(
  client: PoolClient,
  tenantId: string,
  userId: string
) {
  const result = await client.query(
    `SELECT user_account.id, user_account.name
     FROM memberships AS membership
     JOIN users AS user_account
       ON user_account.id = membership.user_id
      AND user_account.is_active = true
     WHERE membership.tenant_id = $1
       AND membership.user_id = $2
       AND membership.is_active = true`,
    [tenantId, userId]
  );
  return result.rows[0] ?? null;
}

export async function paymentAttributionForUpdate(
  client: PoolClient,
  tenantId: string,
  paymentId: string
) {
  const result = await client.query(
    `SELECT
       payment.id,
       payment.loan_id AS "loanId",
       payment.operational_date::text AS "operationalDate",
       payment.recorded_by AS "recordedBy",
       payment.collected_by AS "collectedBy",
       payment.responsible_user_id AS "responsibleUserId",
       payment.collector_is_recorder AS "collectorIsRecorder",
       payment.attribution_source AS "attributionSource",
       payment.attribution_reason AS "attributionReason"
     FROM payments AS payment
     WHERE payment.tenant_id = $1 AND payment.id = $2
     FOR UPDATE`,
    [tenantId, paymentId]
  );
  return result.rows[0] ?? null;
}

export async function regularizePaymentAttribution(
  client: PoolClient,
  tenantId: string,
  paymentId: string,
  actorId: string,
  collectedByUserId: string | null,
  collectorIsRecorder: boolean,
  reason: string
) {
  const result = await client.query(
    `UPDATE payments
     SET collected_by = $4,
         collector_is_recorder = $5,
         attribution_source = CASE
           WHEN $4::uuid IS NOT NULL THEN 'MANUAL_REGULARIZATION'
           WHEN $5 THEN 'MANUAL_REGULARIZATION'
           ELSE 'UNASSIGNED'
         END,
         attribution_reason = $6,
         attribution_regularized_by = $3,
         attribution_regularized_at = CURRENT_TIMESTAMP,
         attribution_regularization_reason = $6
     WHERE tenant_id = $1 AND id = $2
     RETURNING id`,
    [
      tenantId,
      paymentId,
      actorId,
      collectedByUserId,
      collectorIsRecorder,
      reason
    ]
  );
  return Boolean(result.rowCount);
}

function balanceMetricQuery(source: string) {
  return `
    WITH current_balance AS (${source}),
    metrics AS (
      SELECT baseline.responsible_user_id,
             COUNT(*) FILTER (
               WHERE baseline.baseline_overdue_amount > 0
                 AND COALESCE(current.overdue_amount, 0) = 0
             )::numeric AS loans_regularized,
             SUM(GREATEST(
               baseline.baseline_overdue_amount
               - COALESCE(current.overdue_amount, 0), 0
             )) AS overdue_recovered,
             SUM(
               CASE
                 WHEN baseline.baseline_bucket_code = ANY($6::text[])
                 THEN GREATEST(
                   baseline.baseline_principal_balance
                   - COALESCE(current.principal_balance, 0), 0
                 )
                 ELSE 0
               END
             ) AS aging_balance_reduction
      FROM collection_goal_portfolio_snapshots baseline
      LEFT JOIN current_balance current ON current.loan_id = baseline.loan_id
      WHERE baseline.tenant_id = $1 AND baseline.goal_id = $5
      GROUP BY baseline.responsible_user_id
    )
    SELECT metrics.responsible_user_id AS "responsibleUserId",
           COALESCE(user_account.name, 'Sin asignar') AS "responsibleName",
           COALESCE(loans_regularized, 0)::int AS "loansRegularized",
           ROUND(COALESCE(overdue_recovered, 0), 2)::text
             AS "overduePortfolioRecovered",
           ROUND(COALESCE(aging_balance_reduction, 0), 2)::text
             AS "agingBalanceReduction"
    FROM metrics
    LEFT JOIN users user_account ON user_account.id = metrics.responsible_user_id
    ORDER BY overdue_recovered DESC, "responsibleName"
  `;
}

export async function currentBalanceMetrics(
  client: PoolClient,
  tenantId: string,
  operationalDate: string,
  actorId: string,
  goalId: string,
  bucketCodes: string[]
) {
  const source = `
    ${currentPortfolioCte}
    SELECT id AS loan_id, principal_balance, overdue_amount FROM bucketed
  `;
  const result = await client.query(
    balanceMetricQuery(source),
    [tenantId, operationalDate, false, actorId, goalId, bucketCodes]
  );
  return result.rows;
}

export async function historicalBalanceMetrics(
  client: PoolClient,
  tenantId: string,
  snapshotDate: string,
  actorId: string,
  goalId: string,
  bucketCodes: string[]
) {
  const source = `
    SELECT loan_id, principal_balance, overdue_amount
    FROM portfolio_aging_snapshot_loans
    WHERE tenant_id = $1 AND snapshot_date = $2::date
      AND $3::boolean = false
      AND $4::uuid IS NOT NULL
  `;
  const result = await client.query(
    balanceMetricQuery(source),
    [tenantId, snapshotDate, false, actorId, goalId, bucketCodes]
  );
  return result.rows;
}

export async function hasAgingSnapshot(
  client: PoolClient,
  tenantId: string,
  date: string
) {
  const result = await client.query(
    `SELECT EXISTS (
       SELECT 1 FROM portfolio_aging_snapshot_runs
       WHERE tenant_id = $1 AND snapshot_date = $2::date
     ) AS value`,
    [tenantId, date]
  );
  return Boolean(result.rows[0].value);
}

export async function goalAdjustments(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  startsOn: string,
  endsOn: string,
  closedAt: string | null,
  timezone: string
) {
  if (!closedAt) {
    return {
      latePostedAmount: '0',
      postCloseReversedAmount: '0',
      postCloseReversedPrincipal: '0',
      postCloseReversedInterest: '0',
      postCloseReversedLateFee: '0',
      outsidePeriodAmount: '0'
    };
  }
  const result = await client.query(
    `WITH ${goalPaymentFactsCte},
     late_posted AS (
       SELECT COALESCE(SUM(payment.amount), 0) AS amount
       FROM scoped_payment_facts AS payment
       WHERE payment.status = 'CONFIRMED'
         AND payment.created_at > $6::timestamptz
     ),
     reversed_payments AS (
       SELECT COALESCE(SUM(payment.amount), 0) AS amount
       FROM scoped_payment_facts AS payment
       WHERE payment.status = 'VOIDED'
         AND payment.created_at <= $6::timestamptz
         AND payment.voided_at > $6::timestamptz
     ),
     reversed_allocations AS (
       SELECT COALESCE(SUM(allocation.principal_amount), 0) AS principal,
              COALESCE(SUM(allocation.interest_amount), 0) AS interest,
              COALESCE(SUM(allocation.late_fee_amount), 0) AS late_fee
       FROM scoped_payment_facts AS payment
       LEFT JOIN payment_allocations allocation
         ON allocation.tenant_id = $1
        AND allocation.payment_id = payment.payment_id
       WHERE payment.status = 'VOIDED'
         AND payment.created_at <= $6::timestamptz
         AND payment.voided_at > $6::timestamptz
     ),
     outside_payment_facts AS (
       SELECT
         payment.id AS payment_id,
         payment.loan_id,
         loan.product_id,
         payment.operational_date,
         payment.amount,
         -- Una meta de alcance BRANCH filtra por esta columna, así que
         -- debe viajar también en los pagos registrados fuera de plazo.
         payment.collection_branch_id,
         historical_assignment.target_id AS historical_target_id,
         COALESCE(
           payment.collected_by,
           payment.responsible_user_id,
           historical_assignment.responsible_user_id,
           CASE
             WHEN payment.collector_is_recorder THEN payment.recorded_by
             ELSE NULL
           END
         ) AS attributed_user_id,
         client.province,
         client.municipality,
         client.sector
       FROM payments AS payment
       JOIN goal_context AS goal
         ON goal.tenant_id = payment.tenant_id
        AND goal.currency = payment.currency
       JOIN loans AS loan
         ON loan.tenant_id = payment.tenant_id
        AND loan.id = payment.loan_id
       JOIN clients AS client
         ON client.tenant_id = loan.tenant_id
        AND client.id = loan.client_id
       LEFT JOIN LATERAL (
         SELECT
           assignment.responsible_user_id,
           assignment.target_id
         FROM loan_portfolio_assignments AS assignment
         WHERE assignment.tenant_id = payment.tenant_id
           AND assignment.loan_id = payment.loan_id
           AND assignment.status <> 'CANCELED'
           AND assignment.starts_on <= payment.operational_date
           AND (
             assignment.ends_on IS NULL
             OR assignment.ends_on >= payment.operational_date
           )
         ORDER BY assignment.assigned_at DESC, assignment.id DESC
         LIMIT 1
       ) AS historical_assignment ON true
       WHERE payment.status = 'CONFIRMED'
         AND (payment.created_at AT TIME ZONE $7)::date
             BETWEEN goal.starts_on AND goal.ends_on
         AND payment.operational_date
             NOT BETWEEN goal.starts_on AND goal.ends_on
     ),
     outside_scoped AS (
       SELECT outside_payment.*
       FROM outside_payment_facts AS outside_payment
       JOIN goal_context AS goal ON true
       WHERE ${goalScopePredicate('outside_payment', 'goal')}
     ),
     outside_period AS (
       SELECT COALESCE(SUM(outside_payment.amount), 0) AS amount
       FROM outside_scoped AS outside_payment
     )
     SELECT late_posted.amount::text AS "latePostedAmount",
            reversed_payments.amount::text AS "postCloseReversedAmount",
            reversed_allocations.principal::text AS "postCloseReversedPrincipal",
            reversed_allocations.interest::text AS "postCloseReversedInterest",
            reversed_allocations.late_fee::text AS "postCloseReversedLateFee",
            outside_period.amount::text AS "outsidePeriodAmount"
     FROM late_posted, reversed_payments, reversed_allocations, outside_period`,
    [tenantId, goalId, startsOn, endsOn, null, closedAt, timezone]
  );
  return result.rows[0];
}

export async function previousGoalValue(
  client: PoolClient,
  tenantId: string,
  goal: Record<string, any>
) {
  const result = await client.query(
    `SELECT final_value::text AS value
     FROM collection_goals previous
     WHERE previous.tenant_id = $1
       AND previous.period_month = ($2::date - INTERVAL '1 month')::date
       AND previous.currency = $3
       AND previous.metric_type = $4
       AND previous.scope_type = $5
       AND previous.scope_user_id IS NOT DISTINCT FROM $6::uuid
       AND previous.scope_target_id IS NOT DISTINCT FROM $7::uuid
       AND previous.segment_id IS NOT DISTINCT FROM $8::uuid
       AND previous.product_id IS NOT DISTINCT FROM $9::uuid
       AND previous.geography = $10::jsonb
       AND previous.metric_config = $11::jsonb
       AND previous.status = 'CLOSED'
     ORDER BY previous.closed_at DESC
     LIMIT 1`,
    [
      tenantId, goal.month, goal.currency, goal.metricType, goal.scopeType,
      goal.scopeUserId || null, goal.scopeTargetId || null,
      goal.segmentId || null, goal.productId || null,
      JSON.stringify(goal.geography), JSON.stringify(goal.metricConfig)
    ]
  );
  return result.rows[0]?.value ?? null;
}

export async function upsertProgressSnapshot(
  client: PoolClient,
  tenantId: string,
  goalId: string,
  snapshotDate: string,
  targetValue: number,
  actualValue: number,
  breakdown: unknown[],
  adjustments: Record<string, unknown>,
  calculationDetails: Record<string, unknown>,
  isFinal: boolean
) {
  const result = await client.query(
    `INSERT INTO collection_goal_progress_snapshots (
       tenant_id, goal_id, snapshot_date, actual_value, target_value,
       breakdown, adjustments, calculation_details, is_final
     ) VALUES (
       $1, $2, $3::date, $4::numeric, $5::numeric,
       $6::jsonb, $7::jsonb, $8::jsonb, $9
     )
     ON CONFLICT (tenant_id, goal_id, snapshot_date) DO UPDATE
     SET actual_value = EXCLUDED.actual_value,
         target_value = EXCLUDED.target_value,
         breakdown = EXCLUDED.breakdown,
         adjustments = EXCLUDED.adjustments,
         calculation_details = EXCLUDED.calculation_details,
         is_final = EXCLUDED.is_final,
         calculated_at = CURRENT_TIMESTAMP
     WHERE collection_goal_progress_snapshots.is_final = false
     RETURNING id`,
    [
      tenantId, goalId, snapshotDate, actualValue, targetValue,
      JSON.stringify(breakdown), JSON.stringify(adjustments),
      JSON.stringify(calculationDetails), isFinal
    ]
  );
  return result.rows[0]?.id as string | undefined;
}

export async function progressHistory(
  client: PoolClient,
  tenantId: string,
  goalId: string
) {
  const result = await client.query(
    `SELECT snapshot_date::text AS date,
            actual_value::text AS "actualValue",
            target_value::text AS "targetValue",
            breakdown, adjustments, is_final AS "isFinal",
            calculated_at AS "calculatedAt"
     FROM collection_goal_progress_snapshots
     WHERE tenant_id = $1 AND goal_id = $2
     ORDER BY snapshot_date`,
    [tenantId, goalId]
  );
  return result.rows;
}

export async function latestProgressSnapshot(
  client: PoolClient,
  tenantId: string,
  goalId: string
) {
  const result = await client.query(
    `SELECT actual_value::text AS "actualValue", target_value::text AS "targetValue",
            breakdown, adjustments, calculation_details AS "calculationDetails",
            snapshot_date::text AS "snapshotDate", is_final AS "isFinal"
     FROM collection_goal_progress_snapshots
     WHERE tenant_id = $1 AND goal_id = $2
     ORDER BY snapshot_date DESC, calculated_at DESC
     LIMIT 1`,
    [tenantId, goalId]
  );
  return result.rows[0] ?? null;
}

export async function activeGoalIds(
  client: PoolClient,
  tenantId: string,
  operationalDate: string
) {
  const result = await client.query<{ id: string }>(
    `SELECT id FROM collection_goals
     WHERE tenant_id = $1 AND status = 'ACTIVE'
       AND starts_on <= $2::date
     ORDER BY id`,
    [tenantId, operationalDate]
  );
  return result.rows.map((row) => row.id);
}
