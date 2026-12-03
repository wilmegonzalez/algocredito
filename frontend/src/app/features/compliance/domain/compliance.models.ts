/** Contratos de Cumplimiento (197). Fechas `AAAA-MM-DD`; marcas de tiempo ISO. */
export type ObligatedStatus = 'OBLIGATED' | 'NOT_OBLIGATED' | 'UNDETERMINED';
export type DesignationRole = 'PRINCIPAL' | 'ALTERNATE';

export interface ComplianceProfile {
  id: string; version: number; jurisdiction: string; institutionType: string; institutionTypeLabel: string | null;
  supervisorCode: string | null; supervisorName: string | null; obligatedStatus: ObligatedStatus; legalBasis: string;
  effectiveFrom: string; effectiveUntil: string | null; status: string;
  proposedByName: string; proposedAt: string; decidedByName: string | null; decidedAt: string | null; decisionReason: string | null;
  statutoryStatus: 'LISTED' | 'NOT_LISTED' | null; statutoryReference: string | null; statutoryVerification: string | null;
  evidenceCount: number; notices: string[]; canApprove?: boolean; canWithdraw?: boolean;
}

export interface ComplianceObligation {
  code: string; title: string; legalReference: string; kind: 'LEGAL' | 'SECTORIAL' | 'PRACTICE';
  verificationStatus: 'VERIFIED' | 'PENDING_CONFIRMATION'; plannedPhase: string;
  applicability: 'PROFILE_PENDING' | 'PENDING_DETERMINATION' | 'NOT_APPLICABLE_DECLARED' | 'NOT_APPLICABLE' | 'PENDING_CONFIRMATION' | 'APPLICABLE';
  availability: 'AVAILABLE' | 'PLANNED';
}

export interface Designation {
  id: string; userId: string; userName: string; designationRole: DesignationRole; basis: string;
  validFrom: string; validUntil: string | null; status: string; version: number;
  proposedBy: string; proposedByName: string; proposedAt: string; confirmedByName: string | null; confirmedAt: string | null;
  endedByName: string | null; endedAt: string | null; endReason: string | null;
  confirmerRecentlyAdded: boolean | null; evidenceCount: number;
  canConfirm?: boolean; canReject?: boolean; canWithdraw?: boolean; canRevoke?: boolean;
}

export interface GovernanceSummary {
  principal: Designation | null; alternate: Designation | null; pending: Designation[];
  activeMembers: number; independentConfirmationPossible: boolean; confirmationPossible?: boolean;
}

export interface ConfidentialAccess { hasAccess: boolean; designationRole: DesignationRole | null }

export interface RetentionStatus {
  events: number; chainIntact: boolean; brokenAt: number | null; hiddenOrMissing: number; oldestEventAt: string | null;
  records: { profiles: number; designations: number; policies: number; evidence: number };
}

export interface ComplianceOverview {
  profile: ComplianceProfile | null; pendingProfile: ComplianceProfile | null; obligations: ComplianceObligation[];
  governance: GovernanceSummary; confidential: ConfidentialAccess;
  policies: { approved: number; drafts: number; reviewDue: number };
  retention: RetentionStatus; kyc: { available: boolean; pendingReviews: number | null };
}

export interface ComplianceCatalog {
  jurisdiction: string;
  supervisors: Array<{ code: string; name: string; scope: string; legalReference: string }>;
  institutionTypes: Array<{ code: string; label: string; statutoryStatus: 'LISTED' | 'NOT_LISTED'; supervisorCode: string | null;
    legalReference: string; verificationStatus: string; note: string }>;
  retentionRules: RetentionRule[];
}

export interface RetentionRule { recordClass: string; label: string; minimumYears: number; startsAt: string; legalReference: string; verificationStatus: string }

export interface PolicyVersion {
  id: string; policyId: string; version: number; title: string; summary: string; content: string; contentSha256: string;
  effectiveFrom: string; reviewDueOn: string | null; status: string;
  preparedByName: string; preparedAt: string; decidedByName: string | null; decidedAt: string | null; decisionReason: string | null;
  endedByName: string | null; endedAt: string | null; endReason: string | null; evidenceCount: number;
  canApprove: boolean; canReject: boolean; canWithdraw: boolean; canRevoke: boolean;
}

export interface CompliancePolicy {
  id: string; code: string; category: string; current: PolicyVersion | null; draft: PolicyVersion | null;
  latestVersion: number; versions: PolicyVersion[];
}

export interface EvidenceItem {
  id: string; title: string; sha256: string; targetStatusAtUpload: string; createdAt: string;
  uploadedByName: string; fileName: string; mimeType: string; byteSize: string;
}

export interface ComplianceEvent {
  seq: number; confidential: boolean; occurredAt: string; action: string; entityType: string; entityId: string | null;
  detail: Record<string, unknown>; recordClass: string; hash: string; actorName: string | null;
}
