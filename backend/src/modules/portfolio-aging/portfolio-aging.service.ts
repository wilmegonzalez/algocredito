import type { Request } from 'express';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import * as repository from './portfolio-aging.repository.js';
import {
  agingHistoryQuerySchema,
  agingLoansQuerySchema,
  updateAgingBucketsSchema
} from './portfolio-aging.schemas.js';

function moneyFields<Row extends Record<string, unknown>>(row: Row) {
  const moneyKeys = [
    'principalBalance', 'overdueAmount', 'overdueInterest', 'overdueCharges',
    'lateFeeAmount', 'totalOutstanding', 'portfolioPercentage',
    'averageDaysOverdue', 'recoveredPrincipal', 'recoveredInterest',
    'recoveredLateFee', 'recoveredCharges'
  ];
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      moneyKeys.includes(key) && value !== null ? Number(value) : value
    ])
  );
}

export async function getBuckets(req: Request) {
  const auth = authOf(req);
  return repository.portfolioAgingRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await repository.ensureDefaultBuckets(client, auth.tenantId);
      return repository.bucketRows(client, auth.tenantId);
    }
  );
}

export async function getSummary(req: Request) {
  const auth = authOf(req);
  return repository.portfolioAgingRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await repository.ensureDefaultBuckets(client, auth.tenantId);
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const buckets = await repository.bucketRows(client, auth.tenantId);
      const rows = await repository.currentSummary(
        client,
        auth.tenantId,
        organization.operationalDate,
        assignedPortfolioOnly(req),
        auth.userId
      );
      return {
        organization,
        operationalDate: organization.operationalDate,
        dateBasis:
          'Fecha de la cuota más antigua con saldo pendiente, comparada con la fecha operativa de la empresa.',
        buckets,
        currencies: rows.map(moneyFields),
        capabilities: {
          products: true,
          collectors: true,
          geography: true,
          guarantees: true,
          branches: true
        }
      };
    }
  );
}

export async function getLoans(req: Request) {
  const auth = authOf(req);
  const filters = agingLoansQuerySchema.parse(req.query);
  return repository.portfolioAgingRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await repository.ensureDefaultBuckets(client, auth.tenantId);
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const rows = await repository.currentLoans(
        client,
        auth.tenantId,
        organization.operationalDate,
        assignedPortfolioOnly(req),
        auth.userId,
        filters
      );
      const total = Number(rows[0]?.total ?? 0);
      return {
        operationalDate: organization.operationalDate,
        items: rows.map(({ total: _total, ...row }) => moneyFields(row)),
        pagination: {
          page: filters.page,
          limit: filters.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / filters.limit))
        }
      };
    }
  );
}

export async function getHistory(req: Request) {
  const auth = authOf(req);
  const query = agingHistoryQuerySchema.parse(req.query);
  return repository.portfolioAgingRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const history = await repository.agingHistory(
        client,
        auth.tenantId,
        organization.operationalDate,
        query.months,
        query.currency,
        { assignedOnly: assignedPortfolioOnly(req), userId: auth.userId }
      );
      return {
        operationalDate: organization.operationalDate,
        currency: query.currency || null,
        months: query.months,
        series: history.series.map(moneyFields),
        migrations: history.migrations,
        recovery: history.recovery.map(moneyFields)
      };
    }
  );
}

export async function updateBuckets(req: Request) {
  const auth = authOf(req);
  const data = updateAgingBucketsSchema.parse(req.body);
  return repository.portfolioAgingRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await repository.ensureDefaultBuckets(client, auth.tenantId);
      const previous = await repository.bucketRows(client, auth.tenantId);
      await repository.replaceBuckets(
        client,
        auth.tenantId,
        auth.userId,
        data.buckets
      );
      const current = await repository.bucketRows(client, auth.tenantId);
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'PORTFOLIO_AGING_BUCKETS_UPDATED',
        'organization',
        auth.tenantId,
        { reason: data.reason, previous, current }
      );
      return current;
    }
  );
}

export async function createSnapshot(req: Request) {
  const auth = authOf(req);
  return repository.portfolioAgingRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await repository.ensureDefaultBuckets(client, auth.tenantId);
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const result = await repository.captureSnapshot(
        client,
        auth.tenantId,
        organization.operationalDate,
        organization.timezone,
        auth.userId
      );
      if (result.created) {
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'PORTFOLIO_AGING_SNAPSHOT_CREATED',
          'portfolio_aging_snapshot',
          result.runId,
          {
            snapshotDate: organization.operationalDate,
            loanCount: result.loanCount
          }
        );
      }
      return {
        ...result,
        snapshotDate: organization.operationalDate
      };
    }
  );
}

export async function captureTenantDailySnapshot(
  tenantId: string
): Promise<void> {
  await repository.portfolioAgingRepository.withTenant(
    tenantId,
    async (client) => {
      await repository.ensureDefaultBuckets(client, tenantId);
      const organization = await repository.organizationContext(client, tenantId);
      await repository.captureSnapshot(
        client,
        tenantId,
        organization.operationalDate,
        organization.timezone,
        null
      );
    }
  );
}
