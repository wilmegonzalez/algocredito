import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import {
  currentPortfolioCte,
  organizationContext
} from '../portfolio-aging/portfolio-aging.repository.js';
import { recordOfficerChange } from '../business-officers/business-officers.repository.js';
import type {
  AssignmentJobInput,
  PortfolioCriteria
} from './portfolio-management.schemas.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import { clientNameSql } from '../../shared/client-display-name.js';

export const portfolioManagementRepository = repository;
export { organizationContext };

const assignmentCte = `
  , current_assignment AS (
    SELECT assignment.loan_id, assignment.id AS assignment_id,
           assignment.assignment_type, assignment.target_id,
           assignment.branch_id,
           assignment.responsible_user_id,
           COALESCE(branch.name, target.name) AS target_name,
           assignment.assignment_type AS target_type
    FROM loan_portfolio_assignments assignment
    LEFT JOIN portfolio_targets target
      ON target.tenant_id = assignment.tenant_id
     AND target.id = assignment.target_id
    LEFT JOIN branches branch
      ON branch.tenant_id = assignment.tenant_id
     AND branch.id = assignment.branch_id
    WHERE assignment.tenant_id = $1
      AND assignment.status = 'ACTIVE'
  ),
  portfolio_selection AS (
    SELECT bucketed.*, current_assignment.assignment_id,
           current_assignment.assignment_type,
           current_assignment.target_id,
           current_assignment.branch_id,
           current_assignment.target_name,
           current_assignment.target_type,
           current_assignment.responsible_user_id
    FROM bucketed
    LEFT JOIN current_assignment
      ON current_assignment.loan_id = bucketed.id
  )
`;

export const portfolioCriteriaSql = `
  ($5::text = '' OR client_name ILIKE '%' || $5 || '%'
    OR COALESCE(document_number, '') ILIKE '%' || $5 || '%'
    OR COALESCE(phone, '') ILIKE '%' || $5 || '%'
    OR COALESCE(email, '') ILIKE '%' || $5 || '%'
    OR loan_number ILIKE '%' || $5 || '%')
  AND ($6::numeric IS NULL OR original_amount >= $6)
  AND ($7::numeric IS NULL OR original_amount <= $7)
  AND ($8::numeric IS NULL OR principal_balance >= $8)
  AND ($9::numeric IS NULL OR principal_balance <= $9)
  AND ($10::numeric IS NULL OR overdue_amount >= $10)
  AND ($11::numeric IS NULL OR overdue_amount <= $11)
  AND (cardinality($12::text[]) = 0 OR bucket_code = ANY($12))
  AND (cardinality($13::uuid[]) = 0 OR product_id = ANY($13))
  AND (
    cardinality($14::text[]) = 0
    OR guarantee_types && $14::text[]
  )
  AND (
    $15::text = 'ANY'
    OR ($15 = 'WITH' AND cardinality(guarantee_types) > 0)
    OR ($15 = 'WITHOUT' AND cardinality(guarantee_types) = 0)
  )
  AND ($16::numeric IS NULL OR collateral_value >= $16)
  AND ($17::numeric IS NULL OR collateral_value <= $17)
  AND (
    $18::numeric IS NULL OR balance_to_collateral_ratio >= $18
  )
  AND (
    $19::numeric IS NULL OR balance_to_collateral_ratio <= $19
  )
  AND ($20::text = '' OR COALESCE(province, address, '') ILIKE '%' || $20 || '%')
  AND ($21::text = '' OR COALESCE(municipality, address, '') ILIKE '%' || $21 || '%')
  AND ($22::text = '' OR COALESCE(sector, address, '') ILIKE '%' || $22 || '%')
  AND (cardinality($23::uuid[]) = 0 OR assigned_to = ANY($23))
  AND (cardinality($24::text[]) = 0 OR loan_status = ANY($24))
  AND (cardinality($25::text[]) = 0 OR risk_level = ANY($25))
  AND (cardinality($26::text[]) = 0 OR currency = ANY($26))
  AND (
    $27::date IS NULL
    OR portfolio_selection.disbursement_date >= $27::date
  )
  AND (
    $28::date IS NULL
    OR portfolio_selection.disbursement_date <= $28::date
  )
  AND ($29::date IS NULL OR next_due_date >= $29)
  AND ($30::date IS NULL OR next_due_date <= $30)
  AND (
    $31::text = 'ANY'
    OR ($31 = 'NONE' AND active_promises = 0 AND broken_promises = 0)
    OR ($31 = 'ACTIVE' AND active_promises > 0)
    OR ($31 = 'BROKEN' AND broken_promises > 0)
  )
  AND (
    $32::text = 'ANY'
    OR ($32 = 'NONE' AND action_count = 0)
    OR (
      $32 = 'RECENT'
      AND last_management_at >= CURRENT_TIMESTAMP - make_interval(days => $33)
    )
    OR (
      $32 = 'STALE'
      AND (
        last_management_at IS NULL
        OR last_management_at < CURRENT_TIMESTAMP - make_interval(days => $33)
      )
    )
  )
  AND (
    $34::uuid IS NULL
    OR servicing_branch_id = $34
  )
  AND (
    $35::uuid IS NULL
    OR (target_type = 'ROUTE' AND target_id = $35)
  )
  AND (
    $36::uuid IS NULL
    OR (target_type = 'CAMPAIGN' AND target_id = $36)
  )
`;

export function criteriaParams(
  tenantId: string,
  operationalDate: string,
  assignedOnly: boolean,
  userId: string,
  criteria: PortfolioCriteria
) {
  return [
    tenantId,
    operationalDate,
    assignedOnly,
    userId,
    criteria.search,
    criteria.originalAmountMin,
    criteria.originalAmountMax,
    criteria.principalBalanceMin,
    criteria.principalBalanceMax,
    criteria.overdueAmountMin,
    criteria.overdueAmountMax,
    criteria.agingBucketCodes,
    criteria.productIds,
    criteria.guaranteeTypes.map((item) => item.toUpperCase()),
    criteria.guaranteeMode,
    criteria.collateralValueMin,
    criteria.collateralValueMax,
    criteria.balanceToCollateralRatioMin,
    criteria.balanceToCollateralRatioMax,
    criteria.province,
    criteria.municipality,
    criteria.sector,
    criteria.collectorIds,
    criteria.loanStatuses.map((item) => item.toUpperCase()),
    criteria.riskLevels,
    criteria.currencies,
    criteria.disbursedFrom || null,
    criteria.disbursedTo || null,
    criteria.nextDueFrom || null,
    criteria.nextDueTo || null,
    criteria.promiseStatus,
    criteria.contactStatus,
    criteria.noManagementDays,
    criteria.branchId || null,
    criteria.routeId || null,
    criteria.campaignId || null
  ];
}

export async function previewPortfolio(
  client: PoolClient,
  context: {
    tenantId: string;
    operationalDate: string;
    assignedOnly: boolean;
    userId: string;
  },
  criteria: PortfolioCriteria,
  page: number,
  limit: number
) {
  const params = criteriaParams(
    context.tenantId,
    context.operationalDate,
    context.assignedOnly,
    context.userId,
    criteria
  );
  const offset = (page - 1) * limit;
  const items = await client.query(
    `${currentPortfolioCte}${assignmentCte}
     SELECT id, loan_number AS "loanNumber", client_id AS "clientId",
            client_name AS "clientName", document_number AS "documentNumber",
            product_id AS "productId", product_name AS "productName",
            original_amount::text AS "originalAmount",
            principal_balance::text AS "principalBalance",
            overdue_amount::text AS "overdueAmount",
            total_outstanding::text AS "totalOutstanding",
            collateral_value::text AS "collateralValue",
            balance_to_collateral_ratio::text AS "balanceToCollateralRatio",
            currency, loan_status AS "loanStatus",
            risk_level AS "riskLevel", bucket_code AS "agingBucketCode",
            bucket_name AS "agingBucketName", days_overdue AS "daysOverdue",
            portfolio_selection.disbursement_date::text
              AS "disbursementDate",
            next_due_date::text AS "nextDueDate",
            assigned_to AS "collectorId", collector_name AS "collectorName",
            assignment_type AS "assignmentType",
            COALESCE(branch_id, target_id) AS "targetId",
            target_name AS "targetName", guarantee_types AS "guaranteeTypes",
            province, municipality, sector,
            active_promises AS "activePromises",
            broken_promises AS "brokenPromises",
            last_management_at AS "lastManagementAt",
            COUNT(*) OVER()::int AS total
     FROM portfolio_selection
     WHERE ${portfolioCriteriaSql}
     ORDER BY days_overdue DESC, overdue_amount DESC, loan_number
     LIMIT $37::int OFFSET $38::int`,
    [...params, limit, offset]
  );
  const summary = await client.query(
    `${currentPortfolioCte}${assignmentCte}
     SELECT currency, COUNT(*)::int AS "loanCount",
            COUNT(DISTINCT client_id)::int AS "clientCount",
            ROUND(SUM(principal_balance), 2)::text AS "principalBalance",
            ROUND(SUM(overdue_amount), 2)::text AS "overdueAmount",
            ROUND(SUM(total_outstanding), 2)::text AS "totalOutstanding"
     FROM portfolio_selection
     WHERE ${portfolioCriteriaSql}
     GROUP BY currency
     ORDER BY currency`,
    params
  );
  return { items: items.rows, summary: summary.rows };
}

export async function exportPortfolioRows(
  client: PoolClient,
  context: {
    tenantId: string;
    operationalDate: string;
    assignedOnly: boolean;
    userId: string;
  },
  criteria: PortfolioCriteria
) {
  const params = criteriaParams(
    context.tenantId,
    context.operationalDate,
    context.assignedOnly,
    context.userId,
    criteria
  );
  const result = await client.query(
    `${currentPortfolioCte}${assignmentCte}
     SELECT loan_number AS "loanNumber", client_name AS "clientName",
            document_number AS "documentNumber",
            product_name AS "productName", currency,
            original_amount::text AS "originalAmount",
            principal_balance::text AS "principalBalance",
            overdue_amount::text AS "overdueAmount",
            total_outstanding::text AS "totalOutstanding",
            bucket_name AS "agingBucketName", days_overdue AS "daysOverdue",
            risk_level AS "riskLevel", collector_name AS "collectorName",
            target_name AS "targetName", province, municipality, sector
     FROM portfolio_selection
     WHERE ${portfolioCriteriaSql}
     ORDER BY currency, days_overdue DESC, overdue_amount DESC, loan_number
     LIMIT 10001`,
    params
  );
  return result.rows;
}

export async function portfolioLoanIds(
  client: PoolClient,
  context: {
    tenantId: string;
    operationalDate: string;
    assignedOnly: boolean;
    userId: string;
  },
  criteria: PortfolioCriteria
) {
  const params = criteriaParams(
    context.tenantId,
    context.operationalDate,
    context.assignedOnly,
    context.userId,
    criteria
  );
  const result = await client.query<{ id: string }>(
    `${currentPortfolioCte}${assignmentCte}
     SELECT id
     FROM portfolio_selection
     WHERE ${portfolioCriteriaSql}
     ORDER BY id`,
    params
  );
  return result.rows.map((row) => row.id);
}

export async function listSegments(
  client: PoolClient,
  tenantId: string,
  includeInactive: boolean
) {
  const result = await client.query(
    `SELECT segment.id, segment.name, segment.description, segment.criteria,
            segment.is_active AS "isActive",
            creator.name AS "createdByName",
            segment.created_at AS "createdAt",
            segment.updated_at AS "updatedAt"
     FROM portfolio_segments segment
     JOIN users creator ON creator.id = segment.created_by
     WHERE segment.tenant_id = $1
       AND ($2::boolean OR segment.is_active = true)
     ORDER BY segment.is_active DESC, lower(segment.name)`,
    [tenantId, includeInactive]
  );
  return result.rows;
}

export async function segmentById(
  client: PoolClient,
  tenantId: string,
  segmentId: string
) {
  const result = await client.query(
    `SELECT id, name, description, criteria,
            is_active AS "isActive"
     FROM portfolio_segments
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, segmentId]
  );
  return result.rows[0] ?? null;
}

export async function createSegment(
  client: PoolClient,
  tenantId: string,
  userId: string,
  data: {
    name: string;
    description: string;
    criteria: PortfolioCriteria;
  }
) {
  const result = await client.query(
    `INSERT INTO portfolio_segments (
       tenant_id, name, description, criteria, created_by, updated_by
     ) VALUES ($1, $2, NULLIF($3, ''), $4::jsonb, $5, $5)
     RETURNING id, name, description, criteria, is_active AS "isActive",
               created_at AS "createdAt", updated_at AS "updatedAt"`,
    [tenantId, data.name, data.description, JSON.stringify(data.criteria), userId]
  );
  return result.rows[0];
}

export async function updateSegment(
  client: PoolClient,
  tenantId: string,
  segmentId: string,
  userId: string,
  data: {
    name: string;
    description: string;
    criteria: PortfolioCriteria;
    isActive: boolean;
  }
) {
  const result = await client.query(
    `UPDATE portfolio_segments
     SET name = $3, description = NULLIF($4, ''),
         criteria = $5::jsonb, is_active = $6,
         archived_at = CASE WHEN $6 THEN NULL ELSE CURRENT_TIMESTAMP END,
         updated_by = $7
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, name, description, criteria, is_active AS "isActive",
               created_at AS "createdAt", updated_at AS "updatedAt"`,
    [
      tenantId, segmentId, data.name, data.description,
      JSON.stringify(data.criteria), data.isActive, userId
    ]
  );
  return result.rows[0] ?? null;
}

export async function listTargets(
  client: PoolClient,
  tenantId: string,
  includeInactive: boolean
) {
  const result = await client.query(
    `SELECT target.id, target.target_type AS "targetType",
            target.code, target.name, target.description, target.metadata,
            target.is_active AS "isActive",
            COALESCE(
              jsonb_agg(
                jsonb_build_object(
                  'id', member.user_id,
                  'name', user_account.name,
                  'email', user_account.email,
                  'memberRole', member.member_role
                ) ORDER BY user_account.name
              ) FILTER (WHERE member.user_id IS NOT NULL),
              '[]'::jsonb
            ) AS members
     FROM portfolio_targets target
     LEFT JOIN portfolio_target_members member
       ON member.tenant_id = target.tenant_id
      AND member.target_id = target.id
      AND member.is_active = true
     LEFT JOIN users user_account ON user_account.id = member.user_id
     WHERE target.tenant_id = $1
       AND ($2::boolean OR target.is_active = true)
     GROUP BY target.id
     ORDER BY target.target_type, target.is_active DESC, lower(target.name)`,
    [tenantId, includeInactive]
  );
  return result.rows;
}

export async function targetById(
  client: PoolClient,
  tenantId: string,
  targetId: string
) {
  const result = await client.query(
    `SELECT id, target_type AS "targetType", name,
            is_active AS "isActive"
     FROM portfolio_targets
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, targetId]
  );
  return result.rows[0] ?? null;
}

export async function upsertTarget(
  client: PoolClient,
  tenantId: string,
  userId: string,
  data: {
    id?: string;
    targetType: string;
    code: string;
    name: string;
    description: string;
    memberIds: string[];
    isActive?: boolean;
  }
) {
  const target = data.id
    ? await client.query(
      `UPDATE portfolio_targets
       SET target_type = $3, code = NULLIF($4, ''), name = $5,
           description = NULLIF($6, ''), is_active = $7,
           archived_at = CASE WHEN $7 THEN NULL ELSE CURRENT_TIMESTAMP END,
           updated_by = $8
       WHERE tenant_id = $1 AND id = $2
       RETURNING id, target_type AS "targetType", code, name, description,
                 is_active AS "isActive"`,
      [
        tenantId, data.id, data.targetType, data.code, data.name,
        data.description, data.isActive ?? true, userId
      ]
    )
    : await client.query(
      `INSERT INTO portfolio_targets (
         tenant_id, target_type, code, name, description, created_by, updated_by
       ) VALUES ($1, $2, NULLIF($3, ''), $4, NULLIF($5, ''), $6, $6)
       RETURNING id, target_type AS "targetType", code, name, description,
                 is_active AS "isActive"`,
      [tenantId, data.targetType, data.code, data.name, data.description, userId]
    );
  if (!target.rowCount) return null;
  const targetId = target.rows[0].id;
  await client.query(
    `UPDATE portfolio_target_members
     SET is_active = false, removed_by = $3, removed_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND target_id = $2 AND is_active = true
       AND NOT (user_id = ANY($4::uuid[]))`,
    [tenantId, targetId, userId, data.memberIds]
  );
  for (const memberId of data.memberIds) {
    await client.query(
      `INSERT INTO portfolio_target_members (
         tenant_id, target_id, user_id, added_by
       ) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, target_id, user_id) DO UPDATE
       SET is_active = true, added_by = EXCLUDED.added_by,
           added_at = CURRENT_TIMESTAMP, removed_by = NULL, removed_at = NULL`,
      [tenantId, targetId, memberId, userId]
    );
  }
  return target.rows[0];
}

export async function listAssignmentUsers(
  client: PoolClient,
  tenantId: string
) {
  const result = await client.query(
    `SELECT user_account.id, user_account.name, user_account.email,
            role.name AS "roleName", role.code AS "roleCode"
     FROM memberships membership
     JOIN users user_account
       ON user_account.id = membership.user_id
      AND user_account.is_active = true
     JOIN roles role
       ON role.tenant_id = membership.tenant_id
      AND role.id = membership.role_id
     WHERE membership.tenant_id = $1
       AND membership.is_active = true
       AND (
         membership.assigned_portfolio_scope
         OR 'portfolio.assigned' = ANY(membership_effective_permissions_058(membership.tenant_id,membership.id))
       )
     ORDER BY user_account.name`,
    [tenantId]
  );
  return result.rows;
}

export async function createAssignmentJob(
  client: PoolClient,
  tenantId: string,
  userId: string,
  criteria: PortfolioCriteria,
  input: AssignmentJobInput
) {
  const result = await client.query(
    `INSERT INTO portfolio_assignment_jobs (
       tenant_id, segment_id, selection_mode, criteria, selected_loan_ids,
       assignment_type, responsible_user_id, target_id, branch_id,
       starts_on, ends_on,
       reason, idempotency_key, created_by
     ) VALUES (
       $1, $2, $3, $4::jsonb, $5::uuid[], $6, $7, $8, $9,
       $10::date, $11::date, $12, $13, $14
     )
     ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
     RETURNING id, status, total_count AS "totalCount",
               processed_count AS "processedCount",
               failed_count AS "failedCount", created_at AS "createdAt"`,
    [
      tenantId, input.segmentId || null, input.selectionMode,
      JSON.stringify(criteria), input.loanIds, input.assignmentType,
      input.responsibleUserId,
      input.assignmentType === 'BRANCH' ? null : input.targetId || null,
      input.assignmentType === 'BRANCH' ? input.branchId || null : null,
      input.startsOn, input.endsOn || null, input.reason,
      input.idempotencyKey, userId
    ]
  );
  if (result.rowCount) return { ...result.rows[0], reused: false };
  const existing = await client.query(
    `SELECT id, status, total_count AS "totalCount",
            processed_count AS "processedCount",
            failed_count AS "failedCount", created_at AS "createdAt"
     FROM portfolio_assignment_jobs
     WHERE tenant_id = $1 AND idempotency_key = $2`,
    [tenantId, input.idempotencyKey]
  );
  return { ...existing.rows[0], reused: true };
}

export async function assignmentJob(
  client: PoolClient,
  tenantId: string,
  jobId: string
) {
  const result = await client.query(
    `SELECT job.id, job.selection_mode AS "selectionMode",
            job.assignment_type AS "assignmentType",
            job.responsible_user_id AS "responsibleUserId",
            responsible.name AS "responsibleUserName",
            COALESCE(job.branch_id, job.target_id) AS "targetId",
            COALESCE(branch.name, target.name) AS "targetName",
            job.starts_on::text AS "startsOn",
            job.ends_on::text AS "endsOn", job.reason, job.status,
            job.total_count AS "totalCount",
            job.processed_count AS "processedCount",
            job.failed_count AS "failedCount", job.result,
            job.created_at AS "createdAt", job.started_at AS "startedAt",
            job.completed_at AS "completedAt"
     FROM portfolio_assignment_jobs job
     JOIN users responsible ON responsible.id = job.responsible_user_id
     LEFT JOIN portfolio_targets target
       ON target.tenant_id = job.tenant_id AND target.id = job.target_id
     LEFT JOIN branches branch
       ON branch.tenant_id = job.tenant_id AND branch.id = job.branch_id
     WHERE job.tenant_id = $1 AND job.id = $2`,
    [tenantId, jobId]
  );
  return result.rows[0] ?? null;
}

export async function assignmentHistory(
  client: PoolClient,
  tenantId: string,
  filters: { page: number; limit: number; loanId: string; status: string },
  scope: { assignedOnly: boolean; userId: string } | null = null
) {
  const offset = (filters.page - 1) * filters.limit;
  const result = await client.query(
    `SELECT assignment.id, assignment.loan_id AS "loanId",
            loan.loan_number AS "loanNumber",
            ${clientNameSql('client_account')}
              AS "clientName",
            assignment.assignment_type AS "assignmentType",
            assignment.responsible_user_id AS "responsibleUserId",
            responsible.name AS "responsibleUserName",
            assignment.previous_responsible_user_id
              AS "previousResponsibleUserId",
            previous.name AS "previousResponsibleUserName",
            COALESCE(assignment.branch_id, assignment.target_id) AS "targetId",
            COALESCE(branch.name, target.name) AS "targetName",
            assignment.starts_on::text AS "startsOn",
            assignment.ends_on::text AS "endsOn", assignment.status,
            assignment.reason, actor.name AS "assignedByName",
            assignment.assigned_at AS "assignedAt",
            assignment.end_reason AS "endReason",
            COUNT(*) OVER()::int AS total
     FROM loan_portfolio_assignments assignment
     JOIN loans loan
       ON loan.tenant_id = assignment.tenant_id
      AND loan.id = assignment.loan_id
     JOIN clients client_account
       ON client_account.tenant_id = loan.tenant_id
      AND client_account.id = loan.client_id
     JOIN users responsible ON responsible.id = assignment.responsible_user_id
     LEFT JOIN users previous
       ON previous.id = assignment.previous_responsible_user_id
     LEFT JOIN portfolio_targets target
       ON target.tenant_id = assignment.tenant_id
      AND target.id = assignment.target_id
     LEFT JOIN branches branch
       ON branch.tenant_id = assignment.tenant_id
      AND branch.id = assignment.branch_id
     JOIN users actor ON actor.id = assignment.assigned_by
     WHERE assignment.tenant_id = $1
       AND ($2::uuid IS NULL OR assignment.loan_id = $2)
       AND ($3::text = '' OR assignment.status = $3)
       AND ($6::boolean=false OR loan.assigned_to=$7::uuid)
     ORDER BY assignment.assigned_at DESC, assignment.id DESC
     LIMIT $4 OFFSET $5`,
    [
      tenantId, filters.loanId || null, filters.status,
      filters.limit, offset, scope?.assignedOnly ?? false, scope?.userId ?? null
    ]
  );
  return result.rows;
}

export async function materializeJobItems(
  client: PoolClient,
  tenantId: string,
  operationalDate: string,
  job: {
    id: string;
    selectionMode: 'FILTER' | 'SELECTED';
    criteria: PortfolioCriteria;
    selectedLoanIds: string[];
  }
) {
  if (job.selectionMode === 'SELECTED') {
    await client.query(
      `INSERT INTO portfolio_assignment_job_items (tenant_id, job_id, loan_id)
       SELECT $1, $2, loan.id
       FROM loans loan
       WHERE loan.tenant_id = $1 AND loan.id = ANY($3::uuid[])
         AND loan.status::text IN (${LIVE_LOAN_STATUSES_SQL})
         AND EXISTS (
           SELECT 1 FROM loan_disbursements disbursement
           WHERE disbursement.tenant_id = loan.tenant_id
             AND disbursement.loan_id = loan.id
             AND disbursement.status = 'CONFIRMED'
         )
       ON CONFLICT (tenant_id, job_id, loan_id) DO NOTHING`,
      [tenantId, job.id, job.selectedLoanIds]
    );
  } else {
    const params = criteriaParams(
      tenantId, operationalDate, false, job.id, job.criteria
    );
    await client.query(
      `${currentPortfolioCte}${assignmentCte}
       INSERT INTO portfolio_assignment_job_items (tenant_id, job_id, loan_id)
       SELECT $1, $37::uuid, id
       FROM portfolio_selection
       WHERE ${portfolioCriteriaSql}
       ON CONFLICT (tenant_id, job_id, loan_id) DO NOTHING`,
      [...params, job.id]
    );
  }
  const count = await client.query(
    `UPDATE portfolio_assignment_jobs job
     SET total_count = item.total_count, status = 'PROCESSING',
         started_at = COALESCE(started_at, CURRENT_TIMESTAMP)
     FROM (
       SELECT job_id, COUNT(*)::int AS total_count
       FROM portfolio_assignment_job_items
       WHERE tenant_id = $1 AND job_id = $2
       GROUP BY job_id
     ) item
     WHERE job.tenant_id = $1 AND job.id = item.job_id
     RETURNING job.total_count AS "totalCount"`,
    [tenantId, job.id]
  );
  if (!count.rowCount) {
    await client.query(
      `UPDATE portfolio_assignment_jobs
       SET total_count = 0, status = 'COMPLETED',
           started_at = COALESCE(started_at, CURRENT_TIMESTAMP),
           completed_at = CURRENT_TIMESTAMP,
           result = jsonb_build_object('message', 'Ningún préstamo coincidió.')
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, job.id]
    );
  }
  return Number(count.rows[0]?.totalCount ?? 0);
}

export async function pendingJob(
  client: PoolClient,
  tenantId: string
) {
  const result = await client.query(
    `SELECT id, selection_mode AS "selectionMode", criteria,
            selected_loan_ids AS "selectedLoanIds"
     FROM portfolio_assignment_jobs
     WHERE tenant_id = $1 AND status = 'PENDING'
     ORDER BY created_at
     LIMIT 1
     FOR UPDATE SKIP LOCKED`,
    [tenantId]
  );
  return result.rows[0] ?? null;
}

export async function pendingJobItems(
  client: PoolClient,
  tenantId: string,
  jobId: string,
  limit = 100
) {
  const result = await client.query(
    `SELECT id, loan_id AS "loanId"
     FROM portfolio_assignment_job_items
     WHERE tenant_id = $1 AND job_id = $2 AND status = 'PENDING'
     ORDER BY created_at, id
     LIMIT $3
     FOR UPDATE SKIP LOCKED`,
    [tenantId, jobId, limit]
  );
  return result.rows;
}

export async function processingJob(
  client: PoolClient,
  tenantId: string
) {
  const result = await client.query(
    `SELECT id FROM portfolio_assignment_jobs
     WHERE tenant_id = $1 AND status = 'PROCESSING'
     ORDER BY started_at, created_at
     LIMIT 1`,
    [tenantId]
  );
  return result.rows[0] ?? null;
}

export async function processAssignmentItem(
  client: PoolClient,
  tenantId: string,
  itemId: string,
  loanId: string,
  job: {
    id: string;
    assignmentType: string;
    responsibleUserId: string;
    targetId: string | null;
    branchId?: string | null;
    startsOn: string;
    endsOn: string | null;
    reason: string;
    createdBy: string;
  },
  operationalDate: string
) {
  const loan = await client.query(
    `SELECT id, client_id AS "clientId", assigned_to AS "assignedTo",
            servicing_branch_id AS "servicingBranchId"
     FROM loans
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [tenantId, loanId]
  );
  if (!loan.rowCount) return null;
  const previous = await client.query(
    `SELECT id, status, responsible_user_id AS "responsibleUserId",
            target_id AS "targetId", branch_id AS "branchId",
            starts_on AS "startsOn", ends_on AS "endsOn"
     FROM loan_portfolio_assignments
     WHERE tenant_id = $1 AND loan_id = $2
       AND status IN ('ACTIVE', 'SCHEDULED')
     ORDER BY CASE status WHEN 'ACTIVE' THEN 0 ELSE 1 END
     FOR UPDATE`,
    [tenantId, loanId]
  );
  const active = previous.rows.find((row) => row.status === 'ACTIVE');
  const scheduled = previous.rows.find((row) => row.status === 'SCHEDULED');
  const future = job.startsOn > operationalDate;
  if (scheduled) {
    await client.query(
      `UPDATE loan_portfolio_assignments
       SET status = 'CANCELED', ended_by = $4, ended_at = CURRENT_TIMESTAMP,
           end_reason = 'Reemplazada por una nueva asignación programada.'
       WHERE tenant_id = $1 AND id = $2 AND loan_id = $3`,
      [tenantId, scheduled.id, loanId, job.createdBy]
    );
  }
  if (active && future) {
    await client.query(
      `UPDATE loan_portfolio_assignments
       SET ends_on = LEAST(
         COALESCE(ends_on, ($3::date - 1)),
         ($3::date - 1)
       )
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, active.id, job.startsOn]
    );
  } else if (active) {
    await client.query(
      `UPDATE loan_portfolio_assignments
       SET status = 'ENDED', ended_by = $3, ended_at = CURRENT_TIMESTAMP,
           ends_on = LEAST(COALESCE(ends_on, $4::date), $4::date),
           end_reason = $5
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, active.id, job.createdBy, operationalDate, job.reason]
    );
  }
  const inserted = await client.query(
    `INSERT INTO loan_portfolio_assignments (
       tenant_id, loan_id, job_id, assignment_type, responsible_user_id,
       target_id, branch_id, previous_responsible_user_id,
       previous_target_id, previous_branch_id,
       starts_on, ends_on, status, reason, assigned_by
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
       $11::date, $12::date, $13, $14, $15
     )
     RETURNING id`,
    [
      tenantId, loanId, job.id, job.assignmentType, job.responsibleUserId,
      job.assignmentType === 'BRANCH' ? null : job.targetId,
      job.assignmentType === 'BRANCH' ? job.branchId : null,
      active?.responsibleUserId ?? loan.rows[0].assignedTo,
      active?.targetId ?? null,
      active?.branchId ?? loan.rows[0].servicingBranchId,
      job.startsOn, job.endsOn,
      future ? 'SCHEDULED' : 'ACTIVE', job.reason, job.createdBy
    ]
  );
  if (!future) {
    await client.query(
      `UPDATE loans SET assigned_to = $3
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, loanId, job.responsibleUserId]
    );
    // La campaña de segmentación también deja su rastro en el historial
    // único de responsables, para que la ficha del préstamo cuente una sola
    // historia sin importar por dónde se cambió el oficial.
    await recordOfficerChange(client, {
      tenantId,
      entityKind: 'LOAN',
      clientId: loan.rows[0].clientId,
      loanId,
      branchId: job.assignmentType === 'BRANCH' && job.branchId
        ? job.branchId
        : loan.rows[0].servicingBranchId,
      previousOfficerUserId:
        active?.responsibleUserId ?? loan.rows[0].assignedTo ?? null,
      officerUserId: job.responsibleUserId,
      transferId: null,
      reason: job.reason,
      changedBy: job.createdBy,
      operationalDate
    });
    if (
      job.assignmentType === 'BRANCH'
      && job.branchId
      && job.branchId !== loan.rows[0].servicingBranchId
    ) {
      await client.query(
        `UPDATE loans
         SET servicing_branch_id = $3
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, loanId, job.branchId]
      );
      await client.query(
        `INSERT INTO loan_branch_transfers (
           tenant_id, loan_id, previous_branch_id, new_branch_id,
           effective_date, reason, transferred_by
         ) VALUES ($1, $2, $3, $4, $5::date, $6, $7)`,
        [
          tenantId, loanId, loan.rows[0].servicingBranchId,
          job.branchId, operationalDate, job.reason, job.createdBy
        ]
      );
    }
  }
  await client.query(
    `UPDATE portfolio_assignment_job_items
     SET status = 'COMPLETED', assignment_id = $3,
         processed_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, itemId, inserted.rows[0].id]
  );
  return inserted.rows[0].id as string;
}

export async function failAssignmentItem(
  client: PoolClient,
  tenantId: string,
  itemId: string,
  errorCode: string
) {
  await client.query(
    `UPDATE portfolio_assignment_job_items
     SET status = 'FAILED', error_code = $3, processed_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, itemId, errorCode]
  );
}

export async function refreshJobProgress(
  client: PoolClient,
  tenantId: string,
  jobId: string
) {
  const result = await client.query(
    `WITH progress AS (
       SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS processed,
              COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed,
              COUNT(*) FILTER (WHERE status = 'PENDING')::int AS pending
       FROM portfolio_assignment_job_items
       WHERE tenant_id = $1 AND job_id = $2
     )
     UPDATE portfolio_assignment_jobs job
     SET total_count = progress.total,
         processed_count = progress.processed,
         failed_count = progress.failed,
         status = CASE
           WHEN progress.pending > 0 THEN 'PROCESSING'
           WHEN progress.failed = 0 THEN 'COMPLETED'
           WHEN progress.processed = 0 THEN 'FAILED'
           ELSE 'PARTIAL'
         END,
         completed_at = CASE
           WHEN progress.pending = 0 THEN CURRENT_TIMESTAMP
           ELSE NULL
         END,
         result = jsonb_build_object(
           'processed', progress.processed,
           'failed', progress.failed
         )
     FROM progress
     WHERE job.tenant_id = $1 AND job.id = $2
     RETURNING job.status, job.total_count AS "totalCount",
               job.processed_count AS "processedCount",
               job.failed_count AS "failedCount"`,
    [tenantId, jobId]
  );
  return result.rows[0];
}

export async function jobExecutionData(
  client: PoolClient,
  tenantId: string,
  jobId: string
) {
  const result = await client.query(
    `SELECT id, assignment_type AS "assignmentType",
            responsible_user_id AS "responsibleUserId",
            target_id AS "targetId", branch_id AS "branchId",
            starts_on::text AS "startsOn",
            ends_on::text AS "endsOn", reason, created_by AS "createdBy",
            status,
            EXISTS (
              SELECT 1
              FROM memberships membership
              JOIN users user_account
                ON user_account.id = membership.user_id
               AND user_account.is_active = true
              WHERE membership.tenant_id = job.tenant_id
                AND membership.user_id = job.responsible_user_id
                AND membership.is_active = true
            ) AS "responsibleActive",
            (
              (
                job.assignment_type = 'BRANCH'
                AND EXISTS (
                  SELECT 1 FROM branches branch
                  WHERE branch.tenant_id = job.tenant_id
                    AND branch.id = job.branch_id
                    AND branch.status = 'ACTIVE'
                )
              )
              OR (
                job.assignment_type = 'USER'
                AND job.target_id IS NULL AND job.branch_id IS NULL
              )
              OR EXISTS (
                SELECT 1
                FROM portfolio_targets target
                WHERE target.tenant_id = job.tenant_id
                  AND target.id = job.target_id
                  AND target.target_type = job.assignment_type
                  AND target.is_active = true
              )
            ) AS "targetActive"
     FROM portfolio_assignment_jobs job
     WHERE job.tenant_id = $1 AND job.id = $2`,
    [tenantId, jobId]
  );
  return result.rows[0] ?? null;
}

export async function abortAssignmentJob(
  client: PoolClient,
  tenantId: string,
  jobId: string,
  reason: string
) {
  await client.query(
    `UPDATE portfolio_assignment_job_items
     SET status = 'FAILED', error_code = 'DESTINATION_UNAVAILABLE',
         processed_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND job_id = $2 AND status = 'PENDING'`,
    [tenantId, jobId]
  );
  const result = await client.query(
    `WITH totals AS (
       SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS processed,
              COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed
       FROM portfolio_assignment_job_items
       WHERE tenant_id = $1 AND job_id = $2
     )
     UPDATE portfolio_assignment_jobs job
     SET status = 'FAILED',
         total_count = totals.total,
         processed_count = totals.processed,
         failed_count = totals.failed,
         completed_at = CURRENT_TIMESTAMP,
         result = jsonb_build_object('message', $3::text)
     FROM totals
     WHERE job.tenant_id = $1 AND job.id = $2
     RETURNING job.status, job.total_count AS "totalCount",
               job.processed_count AS "processedCount",
               job.failed_count AS "failedCount"`,
    [tenantId, jobId, reason]
  );
  return result.rows[0];
}

export async function reconcileAssignments(
  client: PoolClient,
  tenantId: string,
  operationalDate: string
) {
  const activatedBranchTransfers: Array<{
    loanId: string;
    previousBranchId: string;
    newBranchId: string;
    transferredBy: string;
    reason: string;
  }> = [];
  const expired = await client.query(
    `UPDATE loan_portfolio_assignments
     SET status = 'ENDED', ended_at = CURRENT_TIMESTAMP,
         end_reason = COALESCE(end_reason, 'Finalización programada.')
     WHERE tenant_id = $1 AND status = 'ACTIVE'
       AND ends_on IS NOT NULL AND ends_on < $2::date
     RETURNING loan_id`,
    [tenantId, operationalDate]
  );
  for (const row of expired.rows) {
    await client.query(
      `UPDATE loans SET assigned_to = NULL
       WHERE tenant_id = $1 AND id = $2
         AND NOT EXISTS (
           SELECT 1 FROM loan_portfolio_assignments active
           WHERE active.tenant_id = $1 AND active.loan_id = $2
             AND active.status = 'ACTIVE'
         )`,
      [tenantId, row.loan_id]
    );
  }
  const due = await client.query(
    `SELECT id, loan_id AS "loanId",
            responsible_user_id AS "responsibleUserId",
            assignment_type AS "assignmentType",
            branch_id AS "branchId",
            assigned_by AS "assignedBy",
            reason
     FROM loan_portfolio_assignments
     WHERE tenant_id = $1 AND status = 'SCHEDULED'
       AND starts_on <= $2::date
     ORDER BY starts_on, assigned_at
     FOR UPDATE`,
    [tenantId, operationalDate]
  );
  for (const item of due.rows) {
    const loan = await client.query(
      `SELECT servicing_branch_id AS "servicingBranchId"
       FROM loans
       WHERE tenant_id = $1 AND id = $2
       FOR UPDATE`,
      [tenantId, item.loanId]
    );
    await client.query(
      `UPDATE loan_portfolio_assignments
       SET status = 'ENDED', ended_at = CURRENT_TIMESTAMP,
           ends_on = LEAST(COALESCE(ends_on, $3::date), $3::date),
           end_reason = 'Reemplazada por asignación programada.'
       WHERE tenant_id = $1 AND loan_id = $2 AND status = 'ACTIVE'`,
      [tenantId, item.loanId, operationalDate]
    );
    await client.query(
      `UPDATE loan_portfolio_assignments SET status = 'ACTIVE'
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, item.id]
    );
    await client.query(
      `UPDATE loans SET assigned_to = $3
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, item.loanId, item.responsibleUserId]
    );
    if (
      item.assignmentType === 'BRANCH'
      && item.branchId
      && loan.rows[0]?.servicingBranchId !== item.branchId
    ) {
      await client.query(
        `UPDATE loans
         SET servicing_branch_id = $3
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, item.loanId, item.branchId]
      );
      await client.query(
        `INSERT INTO loan_branch_transfers (
           tenant_id, loan_id, previous_branch_id, new_branch_id,
           effective_date, reason, transferred_by
         ) VALUES ($1, $2, $3, $4, $5::date, $6, $7)`,
        [
          tenantId,
          item.loanId,
          loan.rows[0].servicingBranchId,
          item.branchId,
          operationalDate,
          item.reason,
          item.assignedBy
        ]
      );
      activatedBranchTransfers.push({
        loanId: item.loanId,
        previousBranchId: loan.rows[0].servicingBranchId,
        newBranchId: item.branchId,
        transferredBy: item.assignedBy,
        reason: item.reason
      });
    }
  }
  return {
    expired: expired.rowCount ?? 0,
    activated: due.rowCount ?? 0,
    activatedBranchTransfers
  };
}
