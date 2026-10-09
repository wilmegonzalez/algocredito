import { hasPermission } from '../../core/security/auth.middleware.js';
import { csvCell, maskSensitive } from '../exports/export-catalog.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { config } from '../../core/config/environment.js';
import { assignedPortfolioOnly, authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import * as repository from './portfolio-management.repository.js';
import {
  assignmentHistoryQuerySchema,
  createAssignmentJobSchema,
  createSegmentSchema,
  createTargetSchema,
  listQuerySchema,
  portfolioCriteriaSchema,
  portfolioPreviewSchema,
  updateSegmentSchema,
  updateTargetSchema
} from './portfolio-management.schemas.js';

function error(status: number, code: string, message: string) {
  return { status, code, message };
}

function normalizeMoney(row: Record<string, unknown>) {
  const money = new Set([
    'originalAmount', 'principalBalance', 'overdueAmount',
    'totalOutstanding', 'collateralValue', 'balanceToCollateralRatio'
  ]);
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      money.has(key) && value !== null ? Number(value) : value
    ])
  );
}

export async function resolvePortfolioLoanIds(
  client: PoolClient,
  context: {
    tenantId: string;
    operationalDate: string;
    userId: string;
  },
  criteria: unknown
) {
  return repository.portfolioLoanIds(
    client,
    {
      ...context,
      assignedOnly: false
    },
    portfolioCriteriaSchema.parse(criteria)
  );
}

async function assertAssignmentUser(
  client: import('pg').PoolClient,
  tenantId: string,
  userId: string
) {
  const users = await repository.listAssignmentUsers(client, tenantId);
  if (!users.some((item) => item.id === userId)) {
    throw error(
      400,
      'INVALID_PORTFOLIO_RESPONSIBLE',
      'El responsable debe ser un cobrador activo de esta empresa.'
    );
  }
}

async function assertTarget(
  client: import('pg').PoolClient,
  tenantId: string,
  targetId: string | null,
  assignmentType: string,
  branchId: string | null = null
) {
  if (assignmentType === 'USER') return;
  if (assignmentType === 'BRANCH') {
    const branch = branchId
      ? await client.query(
        `SELECT 1 FROM branches
         WHERE tenant_id = $1 AND id = $2 AND status = 'ACTIVE'`,
        [tenantId, branchId]
      )
      : null;
    if (!branch?.rowCount) {
      throw error(
        400,
        'INVALID_PORTFOLIO_BRANCH',
        'La sucursal seleccionada no pertenece a esta empresa o no está activa.'
      );
    }
    return;
  }
  const target = targetId
    ? await repository.targetById(client, tenantId, targetId)
    : null;
  if (
    !target
    || !target.isActive
    || target.targetType !== assignmentType
  ) {
    throw error(
      400,
      'INVALID_PORTFOLIO_TARGET',
      'El destino seleccionado no está activo o no corresponde al tipo indicado.'
    );
  }
}

export async function preview(req: Request) {
  const auth = authOf(req);
  const input = portfolioPreviewSchema.parse(req.body);
  if (config.NODE_ENV === 'development') {
    (
      req as Request & {
        diagnosticContext?: Record<string, unknown>;
      }
    ).diagnosticContext = {
      operation: 'portfolio-management.preview',
      filters: {
        searchProvided: input.criteria.search.length > 0,
        originalAmountMin: input.criteria.originalAmountMin,
        originalAmountMax: input.criteria.originalAmountMax,
        principalBalanceMin: input.criteria.principalBalanceMin,
        principalBalanceMax: input.criteria.principalBalanceMax,
        overdueAmountMin: input.criteria.overdueAmountMin,
        overdueAmountMax: input.criteria.overdueAmountMax,
        agingBucketCount: input.criteria.agingBucketCodes.length,
        productCount: input.criteria.productIds.length,
        guaranteeTypeCount: input.criteria.guaranteeTypes.length,
        guaranteeMode: input.criteria.guaranteeMode,
        collectorCount: input.criteria.collectorIds.length,
        loanStatusCount: input.criteria.loanStatuses.length,
        riskLevelCount: input.criteria.riskLevels.length,
        currencyCount: input.criteria.currencies.length,
        disbursedFrom: input.criteria.disbursedFrom,
        disbursedTo: input.criteria.disbursedTo,
        nextDueFrom: input.criteria.nextDueFrom,
        nextDueTo: input.criteria.nextDueTo,
        promiseStatus: input.criteria.promiseStatus,
        contactStatus: input.criteria.contactStatus,
        hasBranch: Boolean(input.criteria.branchId),
        hasRoute: Boolean(input.criteria.routeId),
        hasCampaign: Boolean(input.criteria.campaignId),
        page: input.page,
        limit: input.limit
      }
    };
  }
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const result = await repository.previewPortfolio(
        client,
        {
          tenantId: auth.tenantId,
          operationalDate: organization.operationalDate,
          assignedOnly: assignedPortfolioOnly(req),
          userId: auth.userId
        },
        input.criteria,
        input.page,
        input.limit
      );
      const total = Number(result.items[0]?.total ?? 0);
      return {
        operationalDate: organization.operationalDate,
        items: result.items.map(({ total: _total, ...item }) => normalizeMoney(item)),
        summary: result.summary.map(normalizeMoney),
        pagination: {
          page: input.page,
          limit: input.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / input.limit))
        }
      };
    }
  );
}

export async function exportCsv(req: Request) {
  const auth = authOf(req);
  const criteria = portfolioCriteriaSchema.parse(req.body);
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const rows = await repository.exportPortfolioRows(
        client,
        {
          tenantId: auth.tenantId,
          operationalDate: organization.operationalDate,
          assignedOnly: assignedPortfolioOnly(req),
          userId: auth.userId
        },
        criteria
      );
      if (rows.length > 10_000) {
        throw error(
          413,
          'PORTFOLIO_EXPORT_TOO_LARGE',
          'La exportación supera 10,000 préstamos. Reduce los criterios.'
        );
      }
      const columns = [
        ['Préstamo', 'loanNumber'], ['Cliente', 'clientName'],
        ['Documento', 'documentNumber'], ['Producto', 'productName'],
        ['Moneda', 'currency'], ['Monto original', 'originalAmount'],
        ['Capital pendiente', 'principalBalance'],
        ['Monto vencido', 'overdueAmount'],
        ['Total pendiente', 'totalOutstanding'],
        ['Antigüedad', 'agingBucketName'], ['Días de atraso', 'daysOverdue'],
        ['Riesgo', 'riskLevel'], ['Cobrador', 'collectorName'],
        ['Destino', 'targetName'], ['Provincia', 'province'],
        ['Municipio', 'municipality'], ['Sector', 'sector']
      ] as const;
      const sensitive = hasPermission(auth, 'sensitive.export');
      await audit(client, auth.tenantId, auth.userId, 'DATA_EXPORTED', 'export', auth.tenantId, { code: 'PORTFOLIO', rows: rows.length, sensitiveIncluded: sensitive });
      return [
        columns.map(([label]) => csvCell(label)).join(','),
        ...rows.map((row) => columns.map(([, key]) => csvCell(key === 'documentNumber' && !sensitive ? maskSensitive(row[key]) : row[key])).join(','))
      ].join('\n');
    }
  );
}

export async function options(req: Request) {
  const auth = authOf(req);
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const products = await client.query(
        `SELECT id, name FROM loan_products
         WHERE tenant_id = $1 AND is_active = true
         ORDER BY lower(name)`,
        [auth.tenantId]
      );
      const buckets = await client.query(
        `SELECT code, name FROM portfolio_aging_buckets
         WHERE tenant_id = $1 AND is_active = true
         ORDER BY min_days`,
        [auth.tenantId]
      );
      const guaranteeTypes = await client.query(
        `SELECT DISTINCT upper(asset_type) AS value
         FROM collateral_assets
         WHERE tenant_id = $1 AND is_active = true
         UNION SELECT 'PERSONAL_GUARANTOR'
         ORDER BY value`,
        [auth.tenantId]
      );
      const branches = await client.query(
        `SELECT id, code, name, is_main AS "isMain"
         FROM branches
         WHERE tenant_id = $1 AND status = 'ACTIVE'
         ORDER BY is_main DESC, lower(name)`,
        [auth.tenantId]
      );
      return {
        products: products.rows,
        agingBuckets: buckets.rows,
        guaranteeTypes: guaranteeTypes.rows.map((row) => row.value),
        users: await repository.listAssignmentUsers(client, auth.tenantId),
        targets: await repository.listTargets(client, auth.tenantId, false),
        branches: branches.rows,
        capabilities: {
          structuredGeography: true,
          branches: true,
          routes: true,
          campaigns: true,
          asynchronousAssignments: true,
          asynchronousExports: false
        }
      };
    }
  );
}

export async function listSegments(req: Request) {
  const auth = authOf(req);
  const query = listQuerySchema.parse(req.query);
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    (client) => repository.listSegments(
      client,
      auth.tenantId,
      query.includeInactive
    )
  );
}

export async function createSegment(req: Request) {
  const auth = authOf(req);
  const data = createSegmentSchema.parse(req.body);
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const created = await repository.createSegment(
        client,
        auth.tenantId,
        auth.userId,
        data
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'PORTFOLIO_SEGMENT_CREATED',
        'portfolio_segment',
        created.id,
        { name: created.name, criteria: created.criteria }
      );
      return created;
    }
  );
}

export async function updateSegment(req: Request) {
  const auth = authOf(req);
  const segmentId = uuid.parse(req.params.segmentId);
  const data = updateSegmentSchema.parse(req.body);
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.segmentById(
        client,
        auth.tenantId,
        segmentId
      );
      if (!previous) {
        throw error(404, 'PORTFOLIO_SEGMENT_NOT_FOUND', 'Segmento no encontrado.');
      }
      const current = await repository.updateSegment(
        client,
        auth.tenantId,
        segmentId,
        auth.userId,
        data
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'PORTFOLIO_SEGMENT_UPDATED',
        'portfolio_segment',
        segmentId,
        { previous, current }
      );
      return current;
    }
  );
}

export async function listTargets(req: Request) {
  const auth = authOf(req);
  const query = listQuerySchema.parse(req.query);
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    (client) => repository.listTargets(
      client,
      auth.tenantId,
      query.includeInactive
    )
  );
}

async function validateMembers(
  client: import('pg').PoolClient,
  tenantId: string,
  memberIds: string[]
) {
  if (!memberIds.length) return;
  const result = await client.query(
    `SELECT COUNT(*)::int AS count
     FROM memberships
     WHERE tenant_id = $1 AND user_id = ANY($2::uuid[]) AND is_active = true`,
    [tenantId, memberIds]
  );
  if (Number(result.rows[0].count) !== new Set(memberIds).size) {
    throw error(
      400,
      'INVALID_PORTFOLIO_TARGET_MEMBERS',
      'Uno o más integrantes no pertenecen a esta empresa.'
    );
  }
}

export async function createTarget(req: Request) {
  const auth = authOf(req);
  const data = createTargetSchema.parse(req.body);
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await validateMembers(client, auth.tenantId, data.memberIds);
      const target = await repository.upsertTarget(
        client,
        auth.tenantId,
        auth.userId,
        data
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'PORTFOLIO_TARGET_CREATED',
        'portfolio_target',
        target.id,
        { ...data, memberIds: data.memberIds }
      );
      return target;
    }
  );
}

export async function updateTarget(req: Request) {
  const auth = authOf(req);
  const targetId = uuid.parse(req.params.targetId);
  const data = updateTargetSchema.parse(req.body);
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.targetById(
        client,
        auth.tenantId,
        targetId
      );
      if (!previous) {
        throw error(404, 'PORTFOLIO_TARGET_NOT_FOUND', 'Destino no encontrado.');
      }
      if (previous.targetType !== data.targetType) {
        throw error(
          409,
          'PORTFOLIO_TARGET_TYPE_IMMUTABLE',
          'El tipo del destino no puede cambiarse. Crea otro destino para conservar el historial.'
        );
      }
      await validateMembers(client, auth.tenantId, data.memberIds);
      const target = await repository.upsertTarget(
        client,
        auth.tenantId,
        auth.userId,
        { id: targetId, ...data }
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'PORTFOLIO_TARGET_UPDATED',
        'portfolio_target',
        targetId,
        { previous, current: target, memberIds: data.memberIds }
      );
      return target;
    }
  );
}

export async function createJob(req: Request) {
  const auth = authOf(req);
  const data = createAssignmentJobSchema.parse(req.body);
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertAssignmentUser(
        client,
        auth.tenantId,
        data.responsibleUserId
      );
      await assertTarget(
        client,
        auth.tenantId,
        data.targetId || null,
        data.assignmentType,
        data.branchId || null
      );
      let criteria = data.criteria;
      if (data.segmentId) {
        const segment = await repository.segmentById(
          client,
          auth.tenantId,
          data.segmentId
        );
        if (!segment || !segment.isActive) {
          throw error(
            404,
            'PORTFOLIO_SEGMENT_NOT_FOUND',
            'El segmento no existe o está archivado.'
          );
        }
        criteria = portfolioCriteriaSchema.parse(segment.criteria);
      }
      const normalizedCriteria = portfolioCriteriaSchema.parse(criteria ?? {});
      const job = await repository.createAssignmentJob(
        client,
        auth.tenantId,
        auth.userId,
        normalizedCriteria,
        data
      );
      if (!job.reused) {
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'PORTFOLIO_ASSIGNMENT_QUEUED',
          'portfolio_assignment_job',
          job.id,
          {
            segmentId: data.segmentId || null,
            selectionMode: data.selectionMode,
            selectedCount: data.loanIds.length,
            criteria: normalizedCriteria,
            assignmentType: data.assignmentType,
            responsibleUserId: data.responsibleUserId,
            targetId: data.targetId || null,
            branchId: data.branchId || null,
            startsOn: data.startsOn,
            endsOn: data.endsOn || null,
            reason: data.reason
          }
        );
      }
      return job;
    }
  );
}

export async function getJob(req: Request) {
  const auth = authOf(req);
  const jobId = uuid.parse(req.params.jobId);
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const job = await repository.assignmentJob(client, auth.tenantId, jobId);
      if (!job) {
        throw error(
          404,
          'PORTFOLIO_ASSIGNMENT_JOB_NOT_FOUND',
          'Trabajo de asignación no encontrado.'
        );
      }
      return job;
    }
  );
}

export async function getHistory(req: Request) {
  const auth = authOf(req);
  const query = assignmentHistoryQuerySchema.parse(req.query);
  return repository.portfolioManagementRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const rows = await repository.assignmentHistory(
        client,
        auth.tenantId,
        query,
        { assignedOnly: assignedPortfolioOnly(req), userId: auth.userId }
      );
      const total = Number(rows[0]?.total ?? 0);
      return {
        items: rows.map(({ total: _total, ...row }) => row),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit))
        }
      };
    }
  );
}

export async function processTenantQueue(tenantId: string): Promise<void> {
  await repository.portfolioManagementRepository.withTenant(
    tenantId,
    async (client) => {
      const organization = await repository.organizationContext(client, tenantId);
      const reconciliation = await repository.reconcileAssignments(
        client,
        tenantId,
        organization.operationalDate
      );
      for (const transfer of reconciliation.activatedBranchTransfers) {
        await audit(
          client,
          tenantId,
          transfer.transferredBy,
          'LOAN_BRANCH_TRANSFERRED',
          'loan',
          transfer.loanId,
          {
            previousBranchId: transfer.previousBranchId,
            newBranchId: transfer.newBranchId,
            effectiveDate: organization.operationalDate,
            reason: transfer.reason,
            source: 'SCHEDULED_PORTFOLIO_ASSIGNMENT'
          }
        );
      }
      const pending = await repository.pendingJob(client, tenantId);
      if (pending) {
        await repository.materializeJobItems(
          client,
          tenantId,
          organization.operationalDate,
          {
            ...pending,
            criteria: portfolioCriteriaSchema.parse(pending.criteria)
          }
        );
      }
      const processing = await repository.processingJob(client, tenantId);
      if (!processing) return;
      const job = await repository.jobExecutionData(
        client,
        tenantId,
        processing.id
      );
      if (!job) return;
      if (!job.responsibleActive || !job.targetActive) {
        const reason = !job.responsibleActive
          ? 'El cobrador responsable dejó de estar activo antes de procesar la asignación.'
          : 'El destino dejó de estar activo antes de procesar la asignación.';
        const progress = await repository.abortAssignmentJob(
          client,
          tenantId,
          job.id,
          reason
        );
        await audit(
          client,
          tenantId,
          job.createdBy,
          'PORTFOLIO_ASSIGNMENT_FAILED',
          'portfolio_assignment_job',
          job.id,
          { reason, ...progress }
        );
        return;
      }
      const items = await repository.pendingJobItems(
        client,
        tenantId,
        job.id,
        100
      );
      for (const item of items) {
        await client.query('SAVEPOINT portfolio_assignment_item');
        try {
          await repository.processAssignmentItem(
            client,
            tenantId,
            item.id,
            item.loanId,
            job,
            organization.operationalDate
          );
          await client.query('RELEASE SAVEPOINT portfolio_assignment_item');
        } catch (cause) {
          await client.query('ROLLBACK TO SAVEPOINT portfolio_assignment_item');
          await repository.failAssignmentItem(
            client,
            tenantId,
            item.id,
            cause instanceof Error ? cause.name.slice(0, 80) : 'UNKNOWN'
          );
          await client.query('RELEASE SAVEPOINT portfolio_assignment_item');
        }
      }
      const progress = await repository.refreshJobProgress(
        client,
        tenantId,
        job.id
      );
      if (['COMPLETED', 'PARTIAL', 'FAILED'].includes(progress.status)) {
        await audit(
          client,
          tenantId,
          job.createdBy,
          'PORTFOLIO_ASSIGNMENT_COMPLETED',
          'portfolio_assignment_job',
          job.id,
          {
            status: progress.status,
            totalCount: progress.totalCount,
            processedCount: progress.processedCount,
            failedCount: progress.failedCount,
            responsibleUserId: job.responsibleUserId,
            targetId: job.targetId,
            branchId: job.branchId ?? null,
            reason: job.reason
          }
        );
      }
    }
  );
}
