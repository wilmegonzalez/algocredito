import { roundMoney } from '../../../shared/format/number-format';
import type { TeamMember } from '../../security/models/security.models';
import type {
  PortfolioAgingHistory,
  PortfolioAgingMetric,
  PortfolioAgingSummary
} from '../models/portfolio.models';
import type {
  PortfolioAgingCurrencyTotals,
  PortfolioAgingFilters,
  PortfolioAgingLoansQuery
} from './portfolio-aging.types';

export function portfolioAgingCurrencies(
  summary: Pick<PortfolioAgingSummary, 'currencies'> | null
): string[] {
  return [...new Set(summary?.currencies.map((item) => item.currency) ?? [])];
}

export function activePortfolioCollectors(
  team: readonly TeamMember[]
): TeamMember[] {
  return team.filter((member) => member.isActive);
}

export function portfolioAgingBucketMetrics(
  summary: Pick<PortfolioAgingSummary, 'buckets' | 'currencies'> | null,
  selectedCurrency: string
): PortfolioAgingMetric[] {
  if (!summary || !selectedCurrency) return [];
  const metrics = new Map(
    summary.currencies
      .filter((metric) => metric.currency === selectedCurrency)
      .map((metric) => [metric.bucketCode, metric])
  );
  return summary.buckets.map((bucket) => metrics.get(bucket.code) ?? {
    currency: selectedCurrency,
    bucketCode: bucket.code,
    bucketName: bucket.name,
    minDays: bucket.minDays,
    maxDays: bucket.maxDays,
    sortOrder: bucket.sortOrder,
    loanCount: 0,
    clientCount: 0,
    principalBalance: 0,
    overdueAmount: 0,
    overdueInterest: 0,
    lateFeeAmount: 0,
    totalOutstanding: 0,
    averageDaysOverdue: 0,
    activePromises: 0,
    brokenPromises: 0,
    portfolioPercentage: 0
  });
}

export function portfolioAgingCurrencyTotals(
  metrics: readonly PortfolioAgingMetric[]
): PortfolioAgingCurrencyTotals {
  return metrics.reduce<PortfolioAgingCurrencyTotals>((total, metric) => ({
    principalBalance: roundMoney(total.principalBalance + metric.principalBalance),
    overdueAmount: roundMoney(total.overdueAmount + metric.overdueAmount),
    overdueInterest: roundMoney(total.overdueInterest + metric.overdueInterest),
    lateFeeAmount: roundMoney(total.lateFeeAmount + metric.lateFeeAmount),
    activePromises: total.activePromises + metric.activePromises,
    brokenPromises: total.brokenPromises + metric.brokenPromises
  }), {
    principalBalance: 0,
    overdueAmount: 0,
    overdueInterest: 0,
    lateFeeAmount: 0,
    activePromises: 0,
    brokenPromises: 0
  });
}

export function latestPortfolioAgingSeries(
  history: Pick<PortfolioAgingHistory, 'series'> | null
): PortfolioAgingHistory['series'] {
  return (history?.series ?? []).slice(-12).reverse();
}

export function latestPortfolioAgingMigrations(
  history: Pick<PortfolioAgingHistory, 'migrations'> | null
): PortfolioAgingHistory['migrations'] {
  return (history?.migrations ?? []).slice(-8).reverse();
}

export function latestPortfolioAgingRecovery(
  history: Pick<PortfolioAgingHistory, 'recovery'> | null
): PortfolioAgingHistory['recovery'] {
  return (history?.recovery ?? []).slice(-8).reverse();
}

export function portfolioAgingLoansQuery(
  filters: PortfolioAgingFilters,
  currency: string,
  page: number,
  limit = 25
): PortfolioAgingLoansQuery {
  return { ...filters, currency, page, limit };
}
