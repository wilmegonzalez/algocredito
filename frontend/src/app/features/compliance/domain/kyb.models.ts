/** K3 · KYB. Contrato de `/compliance/kyb`. */
export type KybFlag = 'KYB_PROFILE_MISSING' | 'KYB_PROFILE_PENDING' | 'KYB_PROFILE_RETURNED' | 'KYB_REVIEW_DUE'
  | 'RISK_MISSING' | 'RISK_PENDING' | 'RISK_REVIEW_DUE' | 'RISK_PROFILE_CHANGED'
  | 'BENEFICIAL_OWNER_MISSING' | 'BENEFICIAL_OWNER_STALE' | 'STRUCTURE_INCONSISTENT'
  | 'POWER_EXPIRED' | 'POWER_EXPIRING' | 'REGISTRY_EXPIRED'
  | 'SCREENING_MISSING' | 'SCREENING_PENDING_REVIEW' | 'PEP_IN_STRUCTURE' | 'PEP_REQUIRES_ENHANCED';

export interface KybScreening { checkedAt: string; candidates: number; pending: number; incomplete: boolean }
export interface KybPep { observation: string; observedAt: string; decision: string | null }
export interface KybCounterpart {
  kind: 'CLIENT' | 'RELATED_PERSON' | 'RELATED_ENTITY'; id: string; name: string; partyType: string | null;
  visible: boolean; relationships: string[]; screening: KybScreening | null; pep: KybPep | null;
}
export interface KybDossier {
  clientId: string;
  company: { name: string; rnc: string | null; today: string; profileStatus: string | null; legalForm: string | null;
    economicActivity: string | null; relationshipPurpose: string | null; registryValidUntil: string | null };
  kybProfile: { id: string; version: number; pepStatus: string; riskRating: string; dueDiligenceLevel: string;
    sourceOfFunds: string; expectedMonthlyBand: string; nextReviewOn: string; decision: string | null } | null;
  risk: { id: string; version: number; band: string | null; procedure: string | null; decision: string | null; nextReviewOn: string | null } | null;
  companyPep: boolean;
  flags: KybFlag[];
  beneficialOwners: { approvedVersion: number | null; pending: boolean; stale: boolean; method: string; blocking: boolean;
    owners: { kind: string; id: string; name: string }[]; issues: string[] };
  powers: { id: string; representative: string; validUntil: string | null; expired: boolean; expiring: boolean }[];
  screening: KybScreening | null;
  pep: KybPep | null;
  counterparts: KybCounterpart[];
  financialOperationsEnabled: false;
  canScreen: boolean;
  canObservePep: boolean;
}
export interface KybListItem {
  clientId: string; name: string; rnc: string | null; kybDecision: string | null; kybNextReviewOn: string | null;
  riskDecision: string | null; riskBand: string | null; determinationStatus: string | null;
  powerAttention: boolean; pepInStructure: boolean; screeningMissing: boolean;
}

export const KYB_FLAG_LABELS: Record<KybFlag, string> = {
  KYB_PROFILE_MISSING: 'Sin perfil de debida diligencia',
  KYB_PROFILE_PENDING: 'Perfil pendiente de revisión',
  KYB_PROFILE_RETURNED: 'Perfil devuelto',
  KYB_REVIEW_DUE: 'Revisión del perfil vencida',
  RISK_MISSING: 'Sin evaluación de riesgo',
  RISK_PENDING: 'Evaluación de riesgo pendiente',
  RISK_REVIEW_DUE: 'Revisión de riesgo vencida',
  RISK_PROFILE_CHANGED: 'El perfil cambió después de la evaluación',
  BENEFICIAL_OWNER_MISSING: 'Sin determinación de beneficiarios aprobada',
  BENEFICIAL_OWNER_STALE: 'La estructura cambió después de la determinación',
  STRUCTURE_INCONSISTENT: 'La estructura tiene bloqueos',
  POWER_EXPIRED: 'Hay poderes vencidos',
  POWER_EXPIRING: 'Hay poderes por vencer',
  REGISTRY_EXPIRED: 'Registro mercantil vencido',
  SCREENING_MISSING: 'Personas o la empresa sin verificar en listas',
  SCREENING_PENDING_REVIEW: 'Coincidencias pendientes de revisión',
  PEP_IN_STRUCTURE: 'Persona expuesta políticamente en la estructura',
  PEP_REQUIRES_ENHANCED: 'La evaluación de riesgo no es reforzada pese a una PEP'
};
export const KYB_RELATIONSHIP_LABELS: Record<string, string> = {
  LEGAL_REPRESENTATIVE: 'Representante legal', ATTORNEY_IN_FACT: 'Apoderado', SHAREHOLDER: 'Accionista', PARTNER: 'Socio',
  DIRECTOR: 'Directivo', SENIOR_MANAGER: 'Alta gerencia', CONTROLLER_OTHER_MEANS: 'Control por otros medios'
};
export const KYB_PEP_LABELS: Record<string, string> = { PEP: 'PEP', PEP_RELATED: 'Vinculado a PEP', NOT_PEP: 'Sin indicios PEP', UNKNOWN: 'Sin confirmar' };
export const KYB_KIND_LABELS: Record<string, string> = { CLIENT: 'Cliente', RELATED_PERSON: 'Persona relacionada', RELATED_ENTITY: 'Entidad relacionada' };
/** Avisos que exigen acción antes que los informativos. */
export const KYB_ATTENTION: ReadonlySet<KybFlag> = new Set<KybFlag>(['PEP_REQUIRES_ENHANCED', 'STRUCTURE_INCONSISTENT', 'POWER_EXPIRED',
  'REGISTRY_EXPIRED', 'BENEFICIAL_OWNER_STALE', 'KYB_REVIEW_DUE', 'RISK_REVIEW_DUE', 'SCREENING_PENDING_REVIEW']);
