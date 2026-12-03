/** K4-A · contrato de `/clients/:id/business-*` y `/loan-products/:id/party-eligibility`. */
import type { RepresentationAct } from './customers.models';

export type ReadinessStatus = 'PASS' | 'WARN' | 'FAIL' | 'NOT_APPLICABLE';
export interface ReadinessCheck { code: string; status: ReadinessStatus; detail: string }
export interface BusinessLendingReadiness {
  clientId: string; financialOperationsEnabled: boolean; ready: boolean; preparedForK4B: boolean; checks: ReadinessCheck[]; checksSha256: string;
  policy: { versionId: string; version: number } | null;
}

export interface FinancialPeriodInput {
  label: string; endDate: string; months: number; audited: boolean;
  revenue: string; costOfSales: string; operatingExpenses: string; depreciation: string; interestExpense: string; taxes: string;
  currentAssets: string; currentLiabilities: string; totalAssets: string; totalLiabilities: string; equity: string;
}
export interface CashFlowInput { label: string; endDate: string; months: number; kind: 'HISTORICAL' | 'PROJECTED'; operating: string; investing: string; financing: string }
export interface DebtInput { creditor: string; balance: string; monthlyPayment: string; maturityDate: string | null }
export interface ProposalInput { amount: string; termMonths: number; estimatedMonthlyPayment: string }
export interface FinancialAnalysisInput {
  expectedVersion: number; idempotencyKey: string; currency: string; periods: FinancialPeriodInput[]; cashFlows: CashFlowInput[];
  debts: DebtInput[]; proposal: ProposalInput | null; documentIds: string[]; reason: string;
}
export interface PeriodIndicators {
  endDate: string; months: number; audited: boolean; grossProfit: string; operatingIncome: string; ebitda: string; netIncome: string;
  annualizedEbitda: string; grossMargin: string | null; operatingMargin: string | null; netMargin: string | null;
  currentRatio: string | null; debtToEquity: string | null; liabilitiesToAssets: string | null;
}
export interface FinancialIndicators {
  methodology: string; referencePeriod: string; periods: PeriodIndicators[]; existingDebt: string; annualDebtService: string;
  annualDebtServiceWithProposal: string; dscr: string | null; dscrWithProposal: string | null; operatingCashFlowCoverage: string | null;
  debtToAnnualEbitda: string | null;
}
export type PolicyComparison = 'MEETS' | 'DOES_NOT_MEET' | 'NOT_DEFINED' | 'NOT_COMPUTABLE';
export interface FinancialAnalysis {
  id: string; version: number; currency: string; periods: FinancialPeriodInput[]; cashFlows: CashFlowInput[]; debts: DebtInput[];
  proposal: ProposalInput | null; indicators: FinancialIndicators; documentIds: string[]; reason: string; contentSha256: string;
  preparedByName: string; preparedAt: string;
  policyComparison: { dscr: PolicyComparison; debtToEquity: PolicyComparison; currentRatio: PolicyComparison };
}
export interface FinancialAnalysesView {
  versions: FinancialAnalysis[]; latestVersion: number; canPrepare: boolean;
  policy: { versionId: string; version: number; indicators: Record<string, string | null>;
    financialStatements: { minimumPeriods: number; maximumAgeMonths: number; auditedRequired: boolean } } | null;
}

export interface PowerLimit {
  id: string; powerId: string; version: number; acts: RepresentationAct[]; currency: string; maxAmount: string | null;
  maxTermMonths: number | null; notes: string | null; status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'REVOKED';
  preparedById: string; preparedByName: string; preparedAt: string; reviewedByName: string | null; reviewedAt: string | null;
  reviewNotes: string | null; revokedAt: string | null; revokeReason: string | null;
}
export interface PowerLimitsView { items: PowerLimit[]; canPrepare: boolean; canReview: boolean; actorId: string }
export interface PowerLimitInput {
  acts: RepresentationAct[]; currency: string; maxAmount: string | null; maxTermMonths: number | null; notes: string | null; idempotencyKey: string;
}


export const READINESS_LABELS: Record<string, string> = {
  POLICY: 'Política de financiamiento empresarial', PRODUCT_ELIGIBLE: 'Producto para empresas', PRODUCT_AMOUNT: 'Monto dentro del producto',
  KYB_PROFILE: 'Perfil KYB', RISK: 'Evaluación de riesgo', BENEFICIAL_OWNERS: 'Beneficiarios finales', SCREENING: 'Screening y PEP',
  POWER_LOAN_REQUEST: 'Poder para solicitar préstamos', POWER_CONTRACT_SIGN: 'Poder para firmar contratos',
  POWER_GUARANTEE_GRANT: 'Poder para otorgar garantías', LIMITS_LOAN_REQUEST: 'Límites para solicitar',
  LIMITS_CONTRACT_SIGN: 'Límites para firmar', LIMITS_GUARANTEE_GRANT: 'Límites para garantizar',
  DOCUMENTS: 'Documentos exigidos', FINANCIALS: 'Análisis financiero', FINANCIAL_LOCK: 'Habilitación por política', CONTRACT_SIGNATURES: 'Firmas del contrato'
};
export const READINESS_STATUS_LABELS: Record<ReadinessStatus, string> = {
  PASS: 'Cumple', WARN: 'Revisar', FAIL: 'Pendiente', NOT_APPLICABLE: 'No aplica'
};
export const COMPARISON_LABELS: Record<PolicyComparison, string> = {
  MEETS: 'Cumple la política', DOES_NOT_MEET: 'No cumple la política', NOT_DEFINED: 'Sin mínimo en la política', NOT_COMPUTABLE: 'No calculable'
};
