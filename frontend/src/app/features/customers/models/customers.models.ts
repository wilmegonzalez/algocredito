import type { Loan } from '../../loans/models/loans.models';
import type { CurrencyAmount } from '../../../shared/models/common.models';

/** K1: persona natural o empresa. Las respuestas antiguas no traen el campo: es persona. */
export type ClientPartyType = 'PERSON' | 'COMPANY';

export interface Client {
  id: string;
  partyType?: ClientPartyType;
  /** Razón social y nombre comercial de una empresa; nulos para una persona. */
  legalName?: string | null;
  tradeName?: string | null;
  documentType: 'CEDULA' | 'PASSPORT' | 'RNC';
  documentNumber?: string;
  issuingCountry?: string;
  firstName: string;
  lastName: string;
  phone: string;
  email?: string;
  address?: string;
  province?: string;
  municipality?: string;
  sector?: string;
  occupation?: string;
  notes?: string;
  status: 'ACTIVE' | 'INACTIVE';
  isArchived?: boolean;
  isAnonymized?: boolean;
  archivedAt?: string;
  archiveReason?: string;
  approvalStatus: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'RETURNED_FOR_CORRECTION';
  createdById: string;
  createdByName?: string;
  reviewedById?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  reviewNotes?: string;
  assignedToId?: string;
  assignedToName?: string;
  originBranchId?: string;
  originBranchName?: string;
  servicingBranchId?: string;
  servicingBranchName?: string;
  createdAt: string;
  activeLoanCount?: number;
  closedLoanCount?: number;
  applicationCount?: number;
  pendingInstallmentCount?: number;
  overdueInstallmentCount?: number;
  loanCount: number;
  activeCreditByCurrency: CurrencyAmount[];
}

export interface ClientLifecycleEligibility {
  clientId: string;
  approvalStatus: Client['approvalStatus'];
  isArchived: boolean;
  isAnonymized: boolean;
  archivedAt?: string;
  archiveReason?: string;
  canArchive: boolean;
  canRestore: boolean;
  canAnonymize: boolean;
  canPurge: boolean;
  archiveRestriction?: string | null;
  destructiveReasons: string[];
  retentionUntil: string;
  dependencies: {
    loans: number;
    payments: number;
    contracts: number;
    identityDocuments: number;
    collectionActions: number;
    paymentPromises: number;
    paymentAgreements: number;
    guarantors: number;
    collateralAssets: number;
  };
}

export interface ClientIdentityDocument {
  id: string;
  documentType: 'CEDULA' | 'PASSPORT';
  side: 'FRONT' | 'BACK';
  issuingCountry?: string;
  expiresOn?: string;
  version: number;
  isActive: boolean;
  createdAt: string;
  supersededAt?: string;
  originalName: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  malwareScanStatus: 'CLEAN' | 'SKIPPED_DEVELOPMENT';
  createdBy: string;
}

/** Descripción de página que devuelven todos los listados del servidor. */
export interface PageInfo {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ClientLoansResponse {
  items: Loan[];
  pagination: PageInfo;
}

export interface ClientsPage {
  items: Client[];
  pagination: PageInfo;
}

export interface ClientApprovalEvent {
  id: string;
  previousStatus?: Client['approvalStatus'];
  newStatus: Client['approvalStatus'];
  action: string;
  reason?: string;
  actorId: string;
  actorName: string;
  createdAt: string;
}

/**
 * Candidato a responsable de un cliente.
 *
 * La lista la resuelve el backend con la función operativa **Oficial de
 * negocios** y las sucursales autorizadas. Ya no trae el nombre del rol: el
 * rol no decide quién puede recibir cartera, y mostrarlo aquí invitaba a
 * confundir las dos cosas.
 */
export interface ClientAssignee {
  id: string;
  name: string;
  email: string;
  username: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  branches: { branchId: string; branchName: string; isPrimary: boolean }[];
}

export interface ClientGuaranteesPage {
  page: number;
  hasMore: boolean;
  items: Array<{
    id: string;
    kind: 'GUARANTOR' | 'COLLATERAL';
    matchesHolder: boolean;
    label: string;
    loanId: string;
    loanNumber: string;
    status: Loan['status'];
    isActive: boolean;
  }>;
}

/** K1: versión del perfil societario de un cliente empresa. */
export interface CompanyProfileVersion {
  id: string;
  version: number;
  status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'SUPERSEDED';
  legalForm: string;
  incorporationDate: string | null;
  incorporationCountry: string;
  commercialRegistryNumber: string | null;
  commercialRegistryValidUntil: string | null;
  economicActivity: string;
  fiscalAddress: string;
  mainOfficeAddress: string | null;
  relationshipPurpose: string;
  beneficialOwnersReportedOn: string | null;
  preparedById: string;
  preparedByName: string;
  preparedAt: string;
  reviewedById: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
}

export interface CompanyProfileView {
  current: CompanyProfileVersion | null;
  pending: CompanyProfileVersion | null;
  versions: CompanyProfileVersion[];
  latestVersion: number;
  canPrepare: boolean;
  canReview: boolean;
}

export type CompanyProfileInput = Pick<CompanyProfileVersion,
  'legalForm' | 'incorporationDate' | 'incorporationCountry' | 'commercialRegistryNumber'
  | 'commercialRegistryValidUntil' | 'economicActivity' | 'fiscalAddress' | 'mainOfficeAddress'
  | 'relationshipPurpose' | 'beneficialOwnersReportedOn'>;

export type CompanyDocumentCategory =
  'INCORPORATION' | 'BYLAWS' | 'COMMERCIAL_REGISTRY' | 'TAX_REGISTRATION' | 'MINUTES' | 'POWER_OF_ATTORNEY' | 'OTHER';

export interface CompanyDocument {
  id: string;
  category: CompanyDocumentCategory;
  title: string;
  sha256: string;
  createdAt: string;
  uploadedByName: string;
  fileName: string;
  mimeType: string;
  byteSize: string;
}

/* K2 — estructura societaria, representación y beneficiarios finales. */
export type CompanyRelationshipType = 'LEGAL_REPRESENTATIVE' | 'ATTORNEY_IN_FACT' | 'SHAREHOLDER' | 'PARTNER'
  | 'DIRECTOR' | 'SENIOR_MANAGER' | 'CONTROLLER_OTHER_MEANS';
export type StructurePartyKind = 'PERSON_CLIENT' | 'RELATED_PERSON' | 'RELATED_ENTITY' | 'COMPANY_CLIENT';
export type RepresentationAct = 'LOAN_REQUEST' | 'CONTRACT_SIGN' | 'ACCOUNT_OPEN' | 'ACCOUNT_WITHDRAW'
  | 'ACCOUNT_TRANSFER' | 'AUTODEBIT_AUTHORIZE' | 'GUARANTEE_GRANT' | 'ACCOUNT_CLOSE';

export interface CompanyRelationship {
  id: string;
  type: CompanyRelationshipType;
  status: 'ACTIVE' | 'ENDED';
  holderEntityId: string | null;
  holderName: string | null;
  counterpart: {
    kind: StructurePartyKind; id: string; name: string;
    document: { type: string | null; number: string | null; country: string | null };
    taxId: string | null; taxResidenceCountry: string | null; nationality: string | null; address: string | null;
  };
  ownershipPercent: string | null;
  controlBasis: string | null;
  positionTitle: string | null;
  managementRank: number | null;
  validFrom: string | null;
  validUntil: string | null;
  evidenceDocumentId: string | null;
  evidenceTitle: string | null;
  notes: string | null;
  createdAt: string;
  createdByName: string;
  endedAt: string | null;
  endedByName: string | null;
  endReason: string | null;
}

export interface CompanyStructureView { relationships: CompanyRelationship[]; canManage: boolean; canViewDocuments: boolean }

export interface RelatedPersonInput {
  fullName: string; documentType: 'CEDULA' | 'PASSPORT' | 'FOREIGN_ID'; documentNumber: string; documentCountry: string;
  taxId?: string; taxResidenceCountry?: string; nationality?: string; address?: string;
}
export interface RelatedEntityInput { legalName: string; taxId: string; taxCountry: string; address?: string }

export type RelationshipCounterpartInput =
  | { kind: 'CLIENT'; clientId: string }
  | { kind: 'CLIENT_BY_DOCUMENT'; documentType: 'CEDULA' | 'PASSPORT' | 'RNC'; country: string; number: string }
  | { kind: 'PERSON'; personId?: string; person?: RelatedPersonInput }
  | { kind: 'ENTITY'; entityId?: string; entity?: RelatedEntityInput };

export interface CompanyRelationshipInput {
  type: CompanyRelationshipType;
  holderEntityId?: string | null;
  counterpart: RelationshipCounterpartInput;
  ownershipPercent?: string | null;
  controlBasis?: string;
  positionTitle?: string;
  managementRank?: number | null;
  validFrom?: string;
  validUntil?: string;
  evidenceDocumentId?: string | null;
  notes?: string;
  idempotencyKey: string;
}

export interface CompanyPartyLookup {
  client: { id: string; name: string; partyType: ClientPartyType } | null;
  related: { id: string; name: string } | null;
  /** K3: hay un cliente con ese documento en una sucursal que no ves; no se revela quién es. */
  clientElsewhere?: boolean;
}

export type PowerEffect = 'PENDING_REVIEW' | 'REJECTED' | 'REVOKED' | 'RELATIONSHIP_ENDED' | 'NOT_YET_VALID' | 'EXPIRED' | 'EFFECTIVE';

export interface RepresentationPower {
  id: string; relationshipId: string; relationshipType: CompanyRelationshipType; relationshipStatus: 'ACTIVE' | 'ENDED';
  representativeName: string; acts: RepresentationAct[]; limits: string | null;
  signatureMode: 'INDIVIDUAL' | 'JOINT'; requiredSignatures: number; validFrom: string; validUntil: string | null;
  documentId: string; documentTitle: string; status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'REVOKED';
  preparedById: string; preparedByName: string; preparedAt: string; reviewedByName: string | null; reviewedAt: string | null;
  reviewNotes: string | null; revokedByName: string | null; revokedAt: string | null; revokeReason: string | null;
  effect: PowerEffect; reason: string | null; expiresInDays: number | null; expiresSoon: boolean; canReview: boolean;
}

export interface RepresentationPowerInput {
  relationshipId: string; acts: RepresentationAct[]; limits?: string; signatureMode: 'INDIVIDUAL' | 'JOINT';
  requiredSignatures: number; validFrom: string; validUntil?: string; documentId: string; idempotencyKey: string;
}

export interface RepresentationCheck {
  act: RepresentationAct;
  financialOperationsEnabled: boolean;
  representationAvailable: boolean;
  representatives: Array<{ powerId: string; name: string; signatureMode: 'INDIVIDUAL' | 'JOINT'; requiredSignatures: number; validUntil: string | null; limits: string | null }>;
  blockedReasons: string[];
}

export interface BeneficialOwnerEntry {
  party: { kind: 'PERSON_CLIENT' | 'RELATED_PERSON'; id: string; name: string };
  basis: 'OWNERSHIP' | 'CONTROL' | 'SENIOR_MANAGEMENT';
  effectivePercent: string | null;
  exact: boolean;
  paths: Array<{ steps: Array<{ name: string; percent: string }> }>;
  detail: string | null;
}
export interface StructureIssue {
  code: 'CYCLE' | 'INCOMPLETE_CHAIN' | 'OVER_100' | 'PARTIAL_DECLARATION' | 'MANAGEMENT_RANK_MISSING' | 'NO_BENEFICIAL_OWNER' | 'DEPTH_LIMIT'
    | 'UNIDENTIFIED_SHARE' | 'NO_SHARE_CAPITAL';
  blocking: boolean; holder: string; detail: string;
}
export type BeneficialOwnerMethod = 'OWNERSHIP' | 'CONTROL' | 'SENIOR_MANAGEMENT' | 'UNDETERMINED';

export interface BeneficialOwnerDetermination {
  id: string; version: number; status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'SUPERSEDED';
  ruleCode: string; thresholdPercent: string; method: BeneficialOwnerMethod; owners: BeneficialOwnerEntry[];
  issues: StructureIssue[]; blocking: boolean; structureFingerprint: string; justification: string;
  preparedById: string; preparedByName: string; preparedAt: string; reviewedByName: string | null;
  reviewedAt: string | null; reviewNotes: string | null; stale: boolean;
}

export interface BeneficialOwnersView {
  preview: { rule: { code: string; thresholdPercent: string }; method: BeneficialOwnerMethod; owners: BeneficialOwnerEntry[];
    ownership: BeneficialOwnerEntry[]; issues: StructureIssue[]; blocking: boolean; fingerprint: string };
  current: BeneficialOwnerDetermination | null;
  pending: BeneficialOwnerDetermination | null;
  versions: BeneficialOwnerDetermination[];
  latestVersion: number;
  canPrepare: boolean;
  canReview: boolean;
}
