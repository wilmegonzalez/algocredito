import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import {
  codeLabel,
  statusLabel
} from '../../../shared/utils/ui-language';
import type { GeolocationCaptureDraft } from '../../geolocation/models/geolocation.models';
import type {
  LoanDetail,
  LoanDocument,
  LoanGuarantees
} from '../models/loans.models';
import type {
  LoanAgreementForm,
  LoanAgreementPayload,
  LoanCollateralCreatePayload,
  LoanCollateralForm,
  LoanCollateralLinkPayload,
  LoanGuaranteeDocumentMetadata,
  LoanGuaranteeTarget,
  LoanGuarantorCreatePayload,
  LoanGuarantorForm,
  LoanGuarantorLinkPayload,
  LoanPromiseForm,
  LoanPromisePayload,
  LoanWorkoutForm,
  LoanWorkoutPayload,
  LoanWorkoutReviewAction,
  LoanWorkoutReviewPayload
} from './loan-operations-page.types';
import { isLiveLoanStatus } from '../../../shared/utils/loan-status';

export function createEmptyLoanGuarantorForm(): LoanGuarantorForm {
  return {
    firstName: '',
    lastName: '',
    documentNumber: '',
    documentType: 'CEDULA',
    issuingCountry: '',
    phone: '',
    monthlyIncome: 0,
    relationshipToClient: ''
  };
}

export function createEmptyLoanCollateralForm(): LoanCollateralForm {
  return {
    assetType: '',
    description: '',
    estimatedValue: 0,
    ownerName: '',
    ownershipReference: ''
  };
}

export function createEmptyLoanPromiseForm(): LoanPromiseForm {
  return { promisedAmount: 0, promisedDate: '', notes: '' };
}

export function createEmptyLoanAgreementForm(): LoanAgreementForm {
  return {
    title: '',
    amount: 0,
    dueDate: '',
    notes: '',
    signedDocumentId: ''
  };
}

export function createEmptyLoanWorkoutForm(): LoanWorkoutForm {
  return {
    workoutType: 'RESTRUCTURING',
    proposedPrincipal: 0,
    annualInterestRate: 0,
    installmentCount: 1,
    frequency: 'MONTHLY',
    firstPaymentDate: '',
    capitalizeOverdue: false,
    gracePeriodDays: 0,
    reason: ''
  };
}

export function createLoanWorkoutForm(loan: LoanDetail): LoanWorkoutForm {
  return {
    ...createEmptyLoanWorkoutForm(),
    proposedPrincipal: loan.balance,
    annualInterestRate: loan.annualInterestRate,
    installmentCount: loan.installmentCount,
    frequency: loan.frequency,
    firstPaymentDate: loan.nextPaymentDate
      || loan.plannedFirstPaymentDate
      || loan.operationalDate
  };
}

export function signedLoanDocuments(
  documents: readonly LoanDocument[]
): LoanDocument[] {
  return documents.filter((document) => (
    document.signatureStatus === 'SIGNED' && !document.isArchived
  ));
}

export function loanGuaranteeTargets(
  guarantees: LoanGuarantees | null
): LoanGuaranteeTarget[] {
  return [
    ...(guarantees?.guarantors || []).filter(guarantor => guarantor.isActive !== false).map((guarantor) => ({
      value: `GUARANTOR:${guarantor.id}`,
      label: `Garante: ${guarantor.firstName} ${guarantor.lastName}`
    })),
    ...(guarantees?.collateral || []).filter(collateral => collateral.isActive !== false).map((collateral) => ({
      value: `COLLATERAL:${collateral.id}`,
      label: `Bien: ${collateral.assetType} · ${collateral.ownerName}`
    }))
  ];
}

export function isLoanWorkoutEligible(loan: LoanDetail | null): boolean {
  return Boolean(
    loan && isLiveLoanStatus(loan.status)
  );
}

export function loanGuarantorCreatePayload(
  form: LoanGuarantorForm
): LoanGuarantorCreatePayload {
  return {
    firstName: form.firstName,
    lastName: form.lastName,
    documentNumber: form.documentNumber,
    phone: form.phone,
    documentType: form.documentType ?? 'CEDULA',
    issuingCountry: form.issuingCountry?.trim().toUpperCase() || null,
    email: form.email?.trim() || null,
    address: form.address?.trim() || null,
    occupation: form.occupation?.trim() || null,
    monthlyIncome: Number(form.monthlyIncome) || null
  };
}

export function loanGuarantorLinkPayload(
  form: LoanGuarantorForm
): LoanGuarantorLinkPayload {
  return {
    relationshipToClient: form.relationshipToClient,
    conditions: {},
    requiredByProduct: false
  };
}

export function loanCollateralCreatePayload(
  form: LoanCollateralForm,
  location: GeolocationCaptureDraft | null
): LoanCollateralCreatePayload {
  return {
    ...form,
    estimatedValue: Number(form.estimatedValue),
    guarantorId: form.guarantorId || null,
    ...(location ? { location } : {})
  };
}

export function loanCollateralLinkPayload(): LoanCollateralLinkPayload {
  return { conditions: {}, requiredByProduct: false };
}

export function loanPromisePayload(
  form: LoanPromiseForm
): LoanPromisePayload {
  return {
    promisedAmount: Number(form.promisedAmount),
    promisedDate: form.promisedDate,
    notes: form.notes || null
  };
}

export function loanAgreementPayload(
  form: LoanAgreementForm
): LoanAgreementPayload {
  return {
    terms: {
      title: form.title.trim(),
      amount: Number(form.amount),
      dueDate: form.dueDate,
      notes: form.notes.trim() || null
    },
    signedDocumentId: form.signedDocumentId || null
  };
}

export function loanWorkoutPayload(
  form: LoanWorkoutForm,
  productId: string | null,
  idempotencyKey: string
): LoanWorkoutPayload {
  return {
    ...form,
    proposedPrincipal: Number(form.proposedPrincipal),
    annualInterestRate: Number(form.annualInterestRate),
    installmentCount: Number(form.installmentCount),
    gracePeriodDays: Number(form.gracePeriodDays),
    productId,
    idempotencyKey
  };
}

export function loanWorkoutReviewPayload(
  action: LoanWorkoutReviewAction,
  documentId: string
): LoanWorkoutReviewPayload {
  return {
    action,
    reason: action === 'APPROVE'
      ? 'Aprobación formal desde expediente del préstamo.'
      : 'Operación rechazada desde expediente del préstamo.',
    signedDocumentId: documentId || null
  };
}

export function loanGuaranteeDocumentMetadata(
  target: string,
  documentType: string,
  title: string
): LoanGuaranteeDocumentMetadata {
  const [targetType, targetId] = target.split(':');
  return {
    targetType: targetType as 'GUARANTOR' | 'COLLATERAL',
    targetId,
    documentType: documentType.trim().toUpperCase(),
    title: title.trim()
  };
}

export function canUploadLoanGuaranteeDocument(
  file: File | null,
  target: string,
  title: string
): boolean {
  return Boolean(file && target && title.trim());
}

export function loanOperationReason(
  value: string | null | undefined
): string | null {
  const reason = value?.trim();
  return reason && reason.length >= REASON_MIN_LENGTH ? reason : null;
}

export function loanOperationErrorMessage(
  error: unknown,
  fallback = 'No pudimos completar la operación.'
): string {
  const payload = typeof error === 'object'
    && error !== null
    && 'error' in error
    ? error.error
    : null;
  return typeof payload === 'object'
    && payload !== null
    && 'message' in payload
    && typeof payload.message === 'string'
    ? payload.message
    : fallback;
}

export function loanOperationStatusLabel(value: string): string {
  return statusLabel(value);
}

export function loanOperationCodeLabel(value: string): string {
  return codeLabel(value);
}

/** Formulario del cambio de tasa sobre un préstamo vivo. */
export type LoanRateChangeForm = {
  annualInterestRate: number;
  effectiveFrom: string;
  reason: string;
};

export function createEmptyRateChangeForm(): LoanRateChangeForm {
  return { annualInterestRate: 0, effectiveFrom: '', reason: '' };
}

/**
 * Propone la tasa actual y la fecha operativa.
 *
 * La vigencia arranca en hoy porque el backend rechaza fechas pasadas: un
 * cambio retroactivo reescribiría cuotas ya comunicadas al cliente.
 */
export function createRateChangeForm(loan: LoanDetail): LoanRateChangeForm {
  return {
    annualInterestRate: loan.annualInterestRate,
    effectiveFrom: loan.operationalDate ?? '',
    reason: ''
  };
}

/**
 * Estados en los que la tasa se puede cambiar.
 *
 * Son los mismos que el backend llama vivos: DISBURSED, ACTIVE y DEFAULTED.
 * No se reutiliza `loanHasMoneyOut` porque aquel incluye PAID, y un préstamo
 * pagado no tiene ninguna cuota futura que recalcular.
 */
const ESTADOS_CON_TASA_CAMBIABLE = new Set([
  'DISBURSED',
  'ACTIVE',
  'DEFAULTED'
]);

export function loanRateChangeAllowed(status: string | null | undefined): boolean {
  return Boolean(status && ESTADOS_CON_TASA_CAMBIABLE.has(status));
}
