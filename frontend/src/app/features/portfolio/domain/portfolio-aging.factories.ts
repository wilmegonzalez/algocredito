import type { PortfolioAgingBucket } from '../models/portfolio.models';
import type { PortfolioAgingFilters } from './portfolio-aging.types';

export function createPortfolioAgingFilters(): PortfolioAgingFilters {
  return {
    bucketCode: '',
    search: '',
    productId: '',
    collectorId: '',
    branchId: '',
    geography: '',
    guaranteeType: '',
    collectionStatus: '',
    dueFrom: '',
    dueTo: '',
    promiseStatus: '',
    minimumBalance: null,
    maximumBalance: null
  };
}

export function createEditablePortfolioBuckets(
  buckets: readonly PortfolioAgingBucket[]
): PortfolioAgingBucket[] {
  return buckets.map((bucket) => ({ ...bucket }));
}
