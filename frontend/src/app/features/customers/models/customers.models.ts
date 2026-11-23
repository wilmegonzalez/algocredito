import type { Loan } from '../../loans/models/loans.models';
import type { CurrencyAmount } from '../../../shared/models/common.models';

export interface Client {
  id: string;
  documentType: 'CEDULA' | 'PASSPORT';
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
