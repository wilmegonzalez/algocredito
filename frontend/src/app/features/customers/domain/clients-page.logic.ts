import { formatMoneyBreakdown } from '../../../shared/utils/currency';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { statusLabel } from '../../../shared/utils/ui-language';
import type { Client } from '../models/customers.models';
import type {
  ClientCreatePayload,
  ClientDestructiveAction,
  ClientDestructiveInput,
  ClientDestructivePayload,
  ClientForm,
  ClientLoanPolicies,
  ClientReviewDecision,
  ClientUpdatePayload
} from './clients-page.types';
import { clientDisplayName, clientInitials as initialsOf } from '../../../shared/format/client-name';

const CLIENT_DESTRUCTIVE_CONFIRMATIONS: Record<
  ClientDestructiveAction,
  string
> = {
  ANONYMIZE: 'ANONIMIZAR',
  PURGE: 'ELIMINAR DEFINITIVAMENTE'
};

export function createEmptyClientForm(partyType: ClientForm['partyType'] = 'PERSON'): ClientForm {
  return {
    partyType,
    legalName: '',
    tradeName: '',
    firstName: '',
    lastName: '',
    documentType: partyType === 'COMPANY' ? 'RNC' : 'CEDULA',
    documentNumber: '',
    issuingCountry: '',
    phone: '',
    email: '',
    occupation: '',
    address: '',
    province: '',
    municipality: '',
    sector: '',
    notes: '',
    status: 'ACTIVE'
  };
}

export function createClientForm(client: Client): ClientForm {
  return {
    partyType: client.partyType ?? 'PERSON',
    legalName: client.legalName ?? '',
    tradeName: client.tradeName ?? '',
    firstName: client.firstName,
    lastName: client.lastName,
    documentType: client.documentType ?? 'CEDULA',
    documentNumber: client.documentNumber ?? '',
    issuingCountry: client.issuingCountry ?? '',
    phone: client.phone,
    email: client.email ?? '',
    occupation: client.occupation ?? '',
    address: client.address ?? '',
    province: client.province ?? '',
    municipality: client.municipality ?? '',
    sector: client.sector ?? '',
    notes: client.notes ?? '',
    status: client.status
  };
}

export function normalizeClientDocumentFields(
  form: ClientForm
): Pick<ClientForm, 'documentNumber' | 'issuingCountry'> {
  return {
    documentNumber: '',
    issuingCountry: form.documentType === 'PASSPORT'
      ? form.issuingCountry
      : ''
  };
}

/** Cuerpo de una empresa: sin nombre de persona, ocupación ni pasaporte. */
function companyPayload(form: ClientForm): Record<string, unknown> {
  return {
    documentNumber: form.documentNumber, legalName: form.legalName, tradeName: form.tradeName,
    phone: form.phone, email: form.email, address: form.address, province: form.province,
    municipality: form.municipality, sector: form.sector, notes: form.notes
  };
}

export function createClientPayload(form: ClientForm): ClientCreatePayload {
  if (form.partyType === 'COMPANY') return { partyType: 'COMPANY', documentType: 'RNC', ...companyPayload(form) };
  // Persona: el cuerpo de siempre, sin los campos de empresa.
  const { status: _status, partyType: _party, legalName: _legal, tradeName: _trade, ...clientData } = form;
  return clientData;
}

export function updateClientPayload(form: ClientForm): ClientUpdatePayload {
  if (form.partyType === 'COMPANY') return { ...companyPayload(form), status: form.status };
  const { status, partyType: _party, legalName: _legal, tradeName: _trade, ...clientData } = form;
  return { ...clientData, status };
}

export function clientsAfterSave(
  clients: readonly Client[],
  saved: Client,
  editing: boolean
): Client[] {
  return editing
    ? clients.map((client) => client.id === saved.id ? saved : client)
    : [saved, ...clients];
}

export function clientsWithChanges(
  clients: readonly Client[],
  clientId: string,
  changes: Partial<Client>
): Client[] {
  return clients.map((client) => (
    client.id === clientId ? { ...client, ...changes } : client
  ));
}

export function canAssignLoanToClient(
  client: Client,
  canCreateLoan: boolean,
  policies?: ClientLoanPolicies
): boolean {
  if (
    !canCreateLoan
    || client.status !== 'ACTIVE'
    || client.approvalStatus !== 'APPROVED'
    || client.isArchived
    || client.isAnonymized
  ) return false;
  if (!policies) return true;
  return (!policies.requireClientDocument || Boolean(client.documentNumber))
    && (!policies.requireClientEmail || Boolean(client.email))
    && (!policies.requireClientAddress || Boolean(client.address));
}

export function canReviewClient(
  client: Client,
  canApprove: boolean,
  reviewerRole: string | undefined,
  reviewerId: string | undefined
): boolean {
  if (
    !canApprove
    || client.isArchived
    || client.isAnonymized
    || !['PENDING_APPROVAL', 'RETURNED_FOR_CORRECTION'].includes(
      client.approvalStatus
    )
  ) return false;
  return reviewerRole === 'OWNER' || reviewerId !== client.createdById;
}

export function canReopenClient(
  client: Client,
  hasReopenPermission: boolean
): boolean {
  return hasReopenPermission
    && client.approvalStatus === 'REJECTED'
    && !client.isArchived
    && !client.isAnonymized;
}

export function normalizeClientLifecycleReason(
  value: string | null | undefined
): string {
  return value?.trim() ?? '';
}

export function clientLifecycleReasonRequirement(reason: string): string {
  return !reason || reason.length < REASON_MIN_LENGTH
    ? `Escribe un motivo de al menos ${REASON_MIN_LENGTH} caracteres.`
    : '';
}

export function clientDestructiveConfirmation(
  action: ClientDestructiveAction
): string {
  return CLIENT_DESTRUCTIVE_CONFIRMATIONS[action];
}

export function clientDestructiveRequirement(
  action: ClientDestructiveAction,
  input: ClientDestructiveInput
): string {
  const expected = clientDestructiveConfirmation(action);
  return input.reason.trim().length < 10
    || !input.currentPassword
    || input.confirmation.trim() !== expected
    ? `Completa los datos y escribe exactamente “${expected}”.`
    : '';
}

export function createClientDestructivePayload(
  action: ClientDestructiveAction,
  input: ClientDestructiveInput
): ClientDestructivePayload {
  return {
    reason: input.reason.trim(),
    currentPassword: input.currentPassword,
    confirmation: clientDestructiveConfirmation(action)
  };
}

export function clientFormFullName(form: ClientForm): string {
  return clientDisplayName(form);
}

export function clientApprovalLabel(
  value: Client['approvalStatus']
): string {
  return statusLabel(value);
}

export function clientInitials(client: Client): string {
  return initialsOf(client);
}

export function clientActiveCreditLabel(
  client: Client,
  organizationCurrency: string | undefined
): string {
  return formatMoneyBreakdown(
    client.activeCreditByCurrency,
    organizationCurrency ?? 'DOP'
  );
}

export function clientSaveSuccessMessage(
  editing: boolean,
  approvalStatus: Client['approvalStatus']
): string {
  return editing
    ? approvalStatus === 'PENDING_APPROVAL'
      ? 'Cliente corregido y enviado nuevamente a aprobación.'
      : 'Cliente actualizado correctamente.'
    : approvalStatus === 'APPROVED'
      ? 'Cliente creado y aprobado automáticamente como propietario.'
      : 'Cliente creado y enviado para aprobación.';
}

export function clientReviewSuccessMessage(
  action: ClientReviewDecision
): string {
  return action === 'APPROVE'
    ? 'Cliente aprobado y habilitado correctamente.'
    : action === 'REJECT'
      ? 'Cliente rechazado.'
      : 'Cliente devuelto para corrección.';
}

export function clientDestructiveSuccessMessage(
  action: ClientDestructiveAction
): string {
  return action === 'ANONYMIZE'
    ? 'Cliente anonimizado permanentemente.'
    : 'Cliente eliminado definitivamente.';
}

export function clientApiErrorMessage(
  errorResponse: unknown,
  fallback: string
): string {
  const response = errorResponse as { error?: { message?: string } };
  return response?.error?.message ?? fallback;
}

export function clientSaveErrorMessage(errorResponse: unknown): string {
  const response = errorResponse as {
    error?: {
      errors?: Record<string, string[]>;
      globalErrors?: unknown;
      message?: string;
    };
  };
  const fieldErrors = Object.values(response?.error?.errors ?? {}).flat();
  const globalErrors = Array.isArray(response?.error?.globalErrors)
    ? response.error.globalErrors as string[]
    : [];
  return [...fieldErrors, ...globalErrors][0]
    ?? response?.error?.message
    ?? 'No pudimos guardar el cliente.';
}

export function clientDestructiveErrorMessage(errorResponse: unknown): string {
  const response = errorResponse as {
    error?: { reasons?: unknown; message?: string };
  };
  const reasons = Array.isArray(response?.error?.reasons)
    ? response.error.reasons.join(' ')
    : '';
  return reasons
    || response?.error?.message
    || 'No pudimos completar la operación.';
}
