import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { resolvePortfolioLoanIds } from '../portfolio-management/portfolio-management.service.js';
import * as repository from './portfolio-rates.repository.js';
import {
  portfolioRateHistoryQuerySchema,
  portfolioRateQuerySchema,
  type PortfolioRateFilters
} from './portfolio-rates.schemas.js';

function filtersFor(
  req: Request,
  organization: { operationalDate: string },
  query: ReturnType<typeof portfolioRateQuerySchema.parse>,
  segmentLoanIds: string[] | null
): PortfolioRateFilters {
  const auth = authOf(req);
  return {
    ...query,
    operationalDate: organization.operationalDate,
    assignedOnly: assignedPortfolioOnly(req),
    currentUserId: auth.userId,
    segmentLoanIds
  };
}

function numericRow(row: Record<string, unknown>) {
  const numericKeys = new Set([
    'weightedRate', 'simpleRate', 'weightTotal', 'principalBalance',
    'annualInterestRate', 'rateFrom', 'rateTo'
  ]);
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      numericKeys.has(key) && value !== null ? Number(value) : value
    ])
  );
}

async function segmentLoans(
  client: PoolClient,
  tenantId: string,
  operationalDate: string,
  userId: string,
  segmentId: string
): Promise<string[] | null> {
  if (!segmentId) return null;
  const criteria = await repository.segmentCriteria(client, tenantId, segmentId);
  if (!criteria) {
    throw {
      status: 404,
      code: 'PORTFOLIO_SEGMENT_NOT_FOUND',
      message: 'No se encontró el segmento de cartera.'
    };
  }
  return resolvePortfolioLoanIds(
    client,
    { tenantId, operationalDate, userId },
    criteria
  );
}

export async function getOptions(req: Request) {
  const auth = authOf(req);
  return repository.portfolioRatesRepository.withTenant(
    auth.tenantId,
    (client) => repository.rateOptions(client, auth.tenantId)
  );
}

export async function getSummary(req: Request) {
  const auth = authOf(req);
  const query = portfolioRateQuerySchema.parse(req.query);
  return repository.portfolioRatesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const loanIds = await segmentLoans(
        client,
        auth.tenantId,
        organization.operationalDate,
        auth.userId,
        query.segmentId
      );
      const analysis = await repository.currentRateAnalysis(
        client,
        auth.tenantId,
        filtersFor(req, organization, query, loanIds)
      );
      return {
        organization,
        operationalDate: organization.operationalDate,
        weightingBasis: query.weightingBasis,
        includePaid: query.includePaid,
        explanation:
          'La tasa ponderada refleja la tasa promedio de la cartera dando mayor importancia a los préstamos con mayor saldo pendiente.',
        comparability:
          'Las tasas se agrupan por moneda, método de cálculo, tipo, base y periodicidad. No se convierten silenciosamente.',
        historicalPaidRule:
          query.includePaid
            ? 'Los préstamos pagados se incluyen únicamente al ponderar por monto originalmente desembolsado.'
            : 'Los préstamos pagados no forman parte del cálculo actual.',
        segmentCohortBasis: query.segmentId
          ? 'Selección actual del segmento guardado.'
          : null,
        groups: analysis.groups.map(numericRow),
        distribution: analysis.distribution.map(numericRow),
        exclusions: analysis.exclusions.map(numericRow),
        excludedLoans: analysis.excludedLoans.map(numericRow)
      };
    }
  );
}

export async function getHistory(req: Request) {
  const auth = authOf(req);
  const query = portfolioRateHistoryQuerySchema.parse(req.query);
  return repository.portfolioRatesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const loanIds = await segmentLoans(
        client,
        auth.tenantId,
        organization.operationalDate,
        auth.userId,
        query.segmentId
      );
      const series = await repository.rateHistory(
        client,
        auth.tenantId,
        filtersFor(req, organization, query, loanIds),
        query.months
      );
      return {
        operationalDate: organization.operationalDate,
        weightingBasis: query.weightingBasis,
        months: query.months,
        segmentCohortBasis: query.segmentId
          ? 'El historial usa los préstamos que coinciden hoy con el segmento; no reescribe snapshots.'
          : null,
        series: series.map(numericRow)
      };
    }
  );
}

export async function createSnapshot(req: Request) {
  const auth = authOf(req);
  return repository.portfolioRatesRepository.withTenant(
    auth.tenantId,
    async (client) => {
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
          'PORTFOLIO_RATE_SNAPSHOT_CREATED',
          'portfolio_rate_snapshot',
          result.runId,
          {
            snapshotDate: organization.operationalDate,
            loanCount: result.loanCount
          }
        );
      }
      return { ...result, snapshotDate: organization.operationalDate };
    }
  );
}

export async function captureTenantRateSnapshot(tenantId: string) {
  await repository.portfolioRatesRepository.withTenant(
    tenantId,
    async (client) => {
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
