import type { PortfolioCriteria } from '../models/portfolio.models';
import type { PortfolioTargetDraft } from './portfolio-management.types';

export function createPortfolioCriteria(): PortfolioCriteria {
  return {
    search: '',
    originalAmountMin: null,
    originalAmountMax: null,
    principalBalanceMin: null,
    principalBalanceMax: null,
    overdueAmountMin: null,
    overdueAmountMax: null,
    agingBucketCodes: [],
    productIds: [],
    guaranteeTypes: [],
    guaranteeMode: 'ANY',
    collateralValueMin: null,
    collateralValueMax: null,
    balanceToCollateralRatioMin: null,
    balanceToCollateralRatioMax: null,
    province: '',
    municipality: '',
    sector: '',
    collectorIds: [],
    loanStatuses: [],
    riskLevels: [],
    currencies: [],
    disbursedFrom: null,
    disbursedTo: null,
    nextDueFrom: null,
    nextDueTo: null,
    promiseStatus: 'ANY',
    contactStatus: 'ANY',
    noManagementDays: 30,
    branchId: null,
    routeId: null,
    campaignId: null
  };
}

export function clonePortfolioCriteria(
  criteria: PortfolioCriteria
): PortfolioCriteria {
  return structuredClone(criteria);
}

export function createPortfolioTargetDraft(): PortfolioTargetDraft {
  return { type: 'TEAM', name: '', code: '', memberIds: [] };
}
