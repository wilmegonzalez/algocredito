import type { PortfolioAgingBucket } from '../models/portfolio.models';

const COLLECTION_STATUS_LABELS: Readonly<Record<string, string>> = {
  NO_MANAGEMENT: 'Sin gestión',
  MANAGED: 'Gestionado',
  FOLLOW_UP_DUE: 'Seguimiento vencido',
  PROMISE_ACTIVE: 'Promesa activa',
  PROMISE_BROKEN: 'Promesa incumplida'
};

export function normalizeSelectedPortfolioCurrency(
  selectedCurrency: string,
  currencies: readonly string[]
): string {
  return selectedCurrency && currencies.includes(selectedCurrency)
    ? selectedCurrency
    : currencies[0] ?? '';
}

export function normalizePortfolioAgingBuckets(
  buckets: readonly PortfolioAgingBucket[]
): PortfolioAgingBucket[] {
  return buckets.map((bucket, index) => ({
    ...bucket,
    minDays: Number(bucket.minDays),
    maxDays: bucket.maxDays === null || bucket.maxDays === undefined
      ? null
      : Number(bucket.maxDays),
    sortOrder: index + 1
  }));
}

export function portfolioCollectionStatusLabel(status: string): string {
  return COLLECTION_STATUS_LABELS[status] ?? status;
}
