export interface PortfolioAgingFilters {
  bucketCode: string;
  search: string;
  productId: string;
  collectorId: string;
  branchId: string;
  geography: string;
  guaranteeType: string;
  collectionStatus: string;
  dueFrom: string;
  dueTo: string;
  promiseStatus: string;
  minimumBalance: number | null;
  maximumBalance: number | null;
}

export interface PortfolioAgingLoansQuery extends PortfolioAgingFilters {
  currency: string;
  page: number;
  limit: number;
}

export interface PortfolioAgingCurrencyTotals {
  principalBalance: number;
  overdueAmount: number;
  overdueInterest: number;
  lateFeeAmount: number;
  activePromises: number;
  brokenPromises: number;
}
