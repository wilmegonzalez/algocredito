export const RISK_FACTORS = [
  { key: 'client', label: 'Cliente' }, { key: 'product', label: 'Producto' },
  { key: 'channel', label: 'Canal' }, { key: 'jurisdiction', label: 'Jurisdicción' },
  { key: 'activity', label: 'Actividad económica' }
] as const;
export type RiskFactor = typeof RISK_FACTORS[number]['key'];
export type RiskRating = 'LOW' | 'MEDIUM' | 'HIGH';
export type RiskProcedure = 'SIMPLIFIED' | 'STANDARD' | 'ENHANCED';
export const RISK_RATINGS = { LOW: 'Bajo', MEDIUM: 'Medio', HIGH: 'Alto' } as const;
export const RISK_PROCEDURES = { SIMPLIFIED: 'Simplificada', STANDARD: 'Estándar', ENHANCED: 'Reforzada' } as const;
export interface RiskOption { key: string; label: string; points: number }
export interface RiskBand {
  maxScore: number; rating: RiskRating; procedure: RiskProcedure; reviewDays: number; requirements: string; minimumEvidence: number;
}
export interface RiskMatrix {
  schema: 'compliance-risk-v1'; factors: Record<RiskFactor, RiskOption[]>; bands: RiskBand[];
}
/** K3: matriz KYB de clientes empresa; los factores y sus nombres los define la institución. */
export interface KybRiskMatrix {
  schema: 'compliance-kyb-risk-v1'; factors: Record<string, RiskOption[]>; labels?: Record<string, string>; bands: RiskBand[];
}
export type AnyRiskMatrix = RiskMatrix | KybRiskMatrix;
/** Factores a evaluar según la matriz vigente: los cinco de C2 o los que define la matriz KYB. */
export function riskFactorsOf(matrix: AnyRiskMatrix | null | undefined): { key: string; label: string }[] {
  if (matrix?.schema !== 'compliance-kyb-risk-v1') return RISK_FACTORS.map(f => ({ key: f.key, label: f.label }));
  return Object.keys(matrix.factors).sort().map(key => ({ key, label: matrix.labels?.[key] ?? key }));
}
/** Reads approved and draft KYB definitions without changing their factor keys. */
export function parseKybMatrixContent(content: string): KybRiskMatrix | null {
  try {
    const value = JSON.parse(content) as KybRiskMatrix | null;
    if (value?.schema !== 'compliance-kyb-risk-v1' || !value.factors || Array.isArray(value.factors)
      || typeof value.factors !== 'object' || !Object.values(value.factors).every(Array.isArray)
      || !Array.isArray(value.bands)) return null;
    return value;
  } catch {
    return null;
  }
}
export interface RiskDocument { id: string; type: string; side: string | null; version: number | null; expiresOn: string | null; title?: string; category?: string }
export interface RiskAssessment {
  id: string; version: number; profileId: string; profileVersion: number; policyVersionId: string; matrixVersion: number;
  result: { score: number; factors: Record<string, RiskOption>; band: RiskBand };
  reason: string; preparedBy: string; preparedByName: string; preparedAt: string; evidence: RiskDocument[];
  decision: 'APPROVED' | 'RETURNED' | null; reviewReason: string | null; reviewedByName: string | null; nextReviewOn: string | null;
}
export interface RiskDossier {
  matrix: { id: string; title: string; version: number; matrix: AnyRiskMatrix } | null;
  partyType?: 'PERSON' | 'COMPANY'; companyPep?: boolean;
  profile: { id: string; version: number; pepStatus: string; nextReviewOn: string } | null;
  history: RiskAssessment[]; documents: RiskDocument[]; hasMore: boolean; canPrepare: boolean; canReview: boolean;
}
export interface RiskFollowUp {
  clientId: string; clientName: string; partyType?: 'PERSON' | 'COMPANY'; pendingReview: boolean; kycPendingReview?: boolean; riskReviewDue: boolean; kycReviewDue: boolean;
  profileChanged: boolean; returned: boolean; matrixChanged: boolean; documentExpired: boolean; nextRiskReviewOn: string | null; nextKycReviewOn: string;
}

/** The policy archive can include versions created before the structured format. */
export function parseMatrixContent(content: string): RiskMatrix | null {
  try {
    const value = JSON.parse(content) as RiskMatrix | null;
    if (value?.schema !== 'compliance-risk-v1' || !value.factors || !Array.isArray(value.bands)
      || !RISK_FACTORS.every(({key}) => Array.isArray(value.factors[key]))) return null;
    return value;
  } catch {
    return null;
  }
}
