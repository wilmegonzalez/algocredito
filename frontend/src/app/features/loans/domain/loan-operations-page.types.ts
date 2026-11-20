import type { GeolocationCaptureDraft } from '../../geolocation/models/geolocation.models';
import type { LoanFrequency } from '../models/loans.models';

export type LoanGuarantorForm = {
  firstName: string;
  lastName: string;
  documentNumber: string;
  documentType?: 'CEDULA' | 'PASSPORT' | 'OTHER';
  issuingCountry?: string;
  email?: string;
  address?: string;
  occupation?: string;
  phone: string;
  monthlyIncome: number;
  relationshipToClient: string;
};

export type LoanCollateralForm = {
  assetType: string;
  description: string;
  estimatedValue: number;
  ownerName: string;
  ownershipReference: string;
  guarantorId?: string;
};

export type LoanPromiseForm = {
  promisedAmount: number;
  promisedDate: string;
  notes: string;
};

export type LoanAgreementForm = {
  title: string;
  amount: number;
  dueDate: string;
  notes: string;
  signedDocumentId: string;
};

export type LoanWorkoutForm = {
  workoutType: 'RESTRUCTURING' | 'REFINANCING';
  proposedPrincipal: number;
  annualInterestRate: number;
  installmentCount: number;
  frequency: LoanFrequency;
  firstPaymentDate: string;
  capitalizeOverdue: boolean;
  gracePeriodDays: number;
  reason: string;
};

export type LoanGuaranteeTarget = {
  value: string;
  label: string;
};

export type LoanGuarantorCreatePayload = Record<string, unknown> & {
  firstName: string;
  lastName: string;
  documentNumber: string;
  phone: string;
  monthlyIncome: number | null;
  documentType: 'CEDULA' | 'PASSPORT' | 'OTHER';
  issuingCountry: string | null;
  email: string | null;
  address: string | null;
  occupation: string | null;
};

export type LoanGuarantorLinkPayload = Record<string, unknown> & {
  relationshipToClient: string;
  conditions: Record<string, unknown>;
  requiredByProduct: false;
};

export type LoanCollateralCreatePayload = Record<string, unknown> & {
  assetType: string;
  description: string;
  estimatedValue: number;
  ownerName: string;
  ownershipReference: string;
  guarantorId: string | null;
  location?: GeolocationCaptureDraft;
};

export type LoanCollateralLinkPayload = Record<string, unknown> & {
  conditions: Record<string, unknown>;
  requiredByProduct: false;
};

export type LoanPromisePayload = Record<string, unknown> & {
  promisedAmount: number;
  promisedDate: string;
  notes: string | null;
};

export type LoanAgreementPayload = Record<string, unknown> & {
  terms: {
    title: string;
    amount: number;
    dueDate: string;
    notes: string | null;
  };
  signedDocumentId: string | null;
};

export type LoanWorkoutPayload = Record<string, unknown> & LoanWorkoutForm & {
  productId: string | null;
  idempotencyKey: string;
};

export type LoanWorkoutReviewAction = 'APPROVE' | 'REJECT';

export type LoanWorkoutReviewPayload = {
  action: LoanWorkoutReviewAction;
  reason: string;
  signedDocumentId: string | null;
};

export type LoanGuaranteeDocumentMetadata = {
  targetType: 'GUARANTOR' | 'COLLATERAL';
  targetId: string;
  documentType: string;
  title: string;
};
