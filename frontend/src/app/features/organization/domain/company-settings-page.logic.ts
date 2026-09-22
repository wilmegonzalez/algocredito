import { money } from '../../../shared/format/number-format';
import type { Session } from '../../../shared/models/auth-session.models';
import type { CompanySettings } from '../models/organization.models';
import type {
  CompanyMfaPolicyRequest,
  CompanySettingsConfirmation,
  CompanySettingsForm,
  CompanySettingsUpdatePayload
} from './company-settings-page.types';

export const COMPANY_ACCESS_DAY_OPTIONS = [
  { value: 1, short: 'Lun' },
  { value: 2, short: 'Mar' },
  { value: 3, short: 'Mié' },
  { value: 4, short: 'Jue' },
  { value: 5, short: 'Vie' },
  { value: 6, short: 'Sáb' },
  { value: 7, short: 'Dom' }
] as const;

export const COMPANY_SETTINGS_VALIDATION_ERROR =
  'Revisa los campos marcados, el rango de préstamos y el horario de acceso.';

export function createEmptyCompanySettingsForm(): CompanySettingsForm {
  return {
    name: '',
    legalName: '',
    // Por omisión, empresa: es lo que el formulario venía asumiendo y evita
    // cambiar el comportamiento de quien ya lo tenía así.
    entityType: 'COMPANY',
    taxIdType: null,
    taxId: '',
    contactEmail: '',
    contactPhone: '',
    address: '',
    province: '',
    municipality: '',
    sector: '',
    logoUrl: '',
    receiptFooter: '',
    receiptPaperSize: 'A4' as 'A4' | 'LETTER',
    contractFooter: '',
    cashModuleEnabled: false,
    emailEnabled: false,
    // La aplicación opera en RD: DOP y hora de Santo Domingo, sin elección.
    currency: 'DOP',
    timezone: 'America/Santo_Domingo',
    requireClientDocument: false,
    requireClientEmail: false,
    requireClientAddress: false,
    requireClientApproval: true,
    ownerAutoApproveClients: true,
    rejectedClientRetentionDays: 30,
    minimumLoanAmount: 100,
    maximumLoanAmount: 1_000_000,
    defaultInterestRate: 24,
    defaultPaymentFrequency: 'MONTHLY',
    allowPrincipalPrepayments: true,
    requireLoanApproval: true,
    ownerAutoApproveLoans: true,
    minimumLoanApprovals: 1,
    doubleApprovalAbove: null,
    requireOwnerApprovalAbove: null,
    requireIdentityDocumentForDisbursement: true,
    requireSignedContractForDisbursement: true,
    requireSignedContractCopyForDisbursement: false,
    maxSessionDurationMinutes: 240,
    passwordMinimumLength: 12,
    passwordRequireLowercase: true,
    passwordRequireUppercase: true,
    passwordRequireNumber: true,
    passwordRequireSpecial: true,
    accessScheduleEnabled: false,
    accessStartTime: '08:00',
    accessEndTime: '18:00',
    accessDays: [1, 2, 3, 4, 5],
    requireMfaForAllUsers: false,
    policyChangeReason: ''
  };
}

export function createCompanySettingsForm(
  settings: CompanySettings
): CompanySettingsForm {
  return {
    name: settings.name,
    legalName: settings.legalName ?? '',
    entityType: settings.entityType ?? 'COMPANY',
    taxIdType: settings.taxIdType ?? null,
    taxId: settings.taxId ?? '',
    contactEmail: settings.contactEmail ?? '',
    contactPhone: settings.contactPhone ?? '',
    address: settings.address ?? '',
    province: settings.province ?? '',
    municipality: settings.municipality ?? '',
    sector: settings.sector ?? '',
    logoUrl: settings.logoUrl ?? '',
    receiptFooter: settings.receiptFooter ?? '',
    receiptPaperSize: settings.receiptPaperSize ?? 'A4',
    contractFooter: settings.contractFooter ?? '',
    cashModuleEnabled: settings.cashModuleEnabled ?? false,
    emailEnabled: settings.emailEnabled ?? false,
    currency: settings.currency,
    timezone: settings.timezone,
    requireClientDocument: settings.requireClientDocument,
    requireClientEmail: settings.requireClientEmail,
    requireClientAddress: settings.requireClientAddress,
    requireClientApproval: settings.requireClientApproval,
    ownerAutoApproveClients: settings.ownerAutoApproveClients,
    rejectedClientRetentionDays:
      settings.rejectedClientRetentionDays ?? 30,
    minimumLoanAmount: settings.minimumLoanAmount,
    maximumLoanAmount: settings.maximumLoanAmount,
    defaultInterestRate: settings.defaultInterestRate,
    defaultPaymentFrequency: settings.defaultPaymentFrequency,
    allowPrincipalPrepayments: settings.allowPrincipalPrepayments,
    requireLoanApproval: settings.requireLoanApproval,
    ownerAutoApproveLoans: settings.ownerAutoApproveLoans,
    minimumLoanApprovals: settings.minimumLoanApprovals,
    doubleApprovalAbove: settings.doubleApprovalAbove,
    requireOwnerApprovalAbove: settings.requireOwnerApprovalAbove,
    requireIdentityDocumentForDisbursement:
      settings.requireIdentityDocumentForDisbursement ?? true,
    requireSignedContractForDisbursement:
      settings.requireSignedContractForDisbursement ?? true,
    requireSignedContractCopyForDisbursement:
      settings.requireSignedContractCopyForDisbursement ?? false,
    maxSessionDurationMinutes: settings.maxSessionDurationMinutes,
    passwordMinimumLength: settings.passwordMinimumLength,
    passwordRequireLowercase: settings.passwordRequireLowercase,
    passwordRequireUppercase: settings.passwordRequireUppercase,
    passwordRequireNumber: settings.passwordRequireNumber,
    passwordRequireSpecial: settings.passwordRequireSpecial,
    accessScheduleEnabled: settings.accessScheduleEnabled,
    accessStartTime: settings.accessStartTime,
    accessEndTime: settings.accessEndTime,
    accessDays: [...settings.accessDays],
    requireMfaForAllUsers: settings.requireMfaForAllUsers,
    policyChangeReason: ''
  };
}

export function companySettingsValidationError(
  formInvalid: boolean | null,
  model: CompanySettingsForm
): string {
  return formInvalid
    || Number(model.maximumLoanAmount) < Number(model.minimumLoanAmount)
    || (model.accessScheduleEnabled && (
      !model.accessDays.length
      || model.accessStartTime === model.accessEndTime
    ))
    ? COMPANY_SETTINGS_VALIDATION_ERROR
    : '';
}

export function companySettingsConfirmation(
  settings: CompanySettings | null,
  model: CompanySettingsForm
): CompanySettingsConfirmation {
  const currencyChanged = Boolean(
    settings && settings.currency !== model.currency
  );
  return {
    title: '¿Guardar políticas de la empresa?',
    message: 'Las reglas se aplicarán a las próximas operaciones.',
    detail: currencyChanged
      ? `La moneda predeterminada cambiará de ${settings?.currency} a ${model.currency}. Los préstamos y pagos anteriores conservarán ${settings?.currency}; no se convertirán ni se renombrarán.`
      : model.accessScheduleEnabled
        ? `Las sesiones se limitarán a ${sessionDurationLabel(model.maxSessionDurationMinutes)} y al horario ${model.accessStartTime}–${model.accessEndTime}. Si ahora estás fuera de ese horario, tu próxima solicitud cerrará la sesión.`
        : `Las sesiones se limitarán a ${sessionDurationLabel(model.maxSessionDurationMinutes)}. Los demás controles también se aplicarán de forma segura.`,
    confirmLabel: 'Guardar configuración'
  };
}

export function companySettingsUpdatePayload(
  model: CompanySettingsForm
): CompanySettingsUpdatePayload {
  const {
    requireMfaForAllUsers: _mfaPolicy,
    ...organizationSettings
  } = model;
  return organizationSettings;
}

export function sessionWithCompanySettings(
  current: Session,
  settings: CompanySettings
): Session {
  return {
    ...current,
    organization: {
      ...current.organization,
      name: settings.name,
      currency: settings.currency,
      timezone: settings.timezone,
      cashModuleEnabled: settings.cashModuleEnabled ?? false,
      policies: {
        requireClientDocument: settings.requireClientDocument,
        requireClientEmail: settings.requireClientEmail,
        requireClientAddress: settings.requireClientAddress,
        requireClientApproval: settings.requireClientApproval,
        ownerAutoApproveClients: settings.ownerAutoApproveClients,
        rejectedClientRetentionDays: settings.rejectedClientRetentionDays,
        minimumLoanAmount: settings.minimumLoanAmount,
        maximumLoanAmount: settings.maximumLoanAmount,
        defaultInterestRate: settings.defaultInterestRate,
        defaultPaymentFrequency: settings.defaultPaymentFrequency,
        allowPrincipalPrepayments: settings.allowPrincipalPrepayments,
        requireLoanApproval: settings.requireLoanApproval,
        ownerAutoApproveLoans: settings.ownerAutoApproveLoans,
        minimumLoanApprovals: settings.minimumLoanApprovals,
        doubleApprovalAbove: settings.doubleApprovalAbove,
        requireOwnerApprovalAbove: settings.requireOwnerApprovalAbove,
        requireIdentityDocumentForDisbursement:
          settings.requireIdentityDocumentForDisbursement,
        requireSignedContractForDisbursement:
          settings.requireSignedContractForDisbursement,
        requireSignedContractCopyForDisbursement:
          settings.requireSignedContractCopyForDisbursement,
        maxSessionDurationMinutes: settings.maxSessionDurationMinutes,
        passwordMinimumLength: settings.passwordMinimumLength,
        passwordRequireLowercase: settings.passwordRequireLowercase,
        passwordRequireUppercase: settings.passwordRequireUppercase,
        passwordRequireNumber: settings.passwordRequireNumber,
        passwordRequireSpecial: settings.passwordRequireSpecial,
        accessScheduleEnabled: settings.accessScheduleEnabled,
        accessStartTime: settings.accessStartTime,
        accessEndTime: settings.accessEndTime,
        accessDays: [...settings.accessDays],
        requireMfaForAllUsers: settings.requireMfaForAllUsers
      }
    },
    sessionDurationMinutes: Math.min(
      current.sessionDurationMinutes,
      settings.maxSessionDurationMinutes
    )
  };
}

export function sessionDurationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutos`;
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? 'hora' : 'horas'}`;
  }
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function companySettingsAfterMfaPolicy(
  settings: CompanySettings,
  requireMfaForAllUsers: boolean
): CompanySettings {
  return { ...settings, requireMfaForAllUsers };
}

export function hasCompanyAccessDay(
  accessDays: readonly number[],
  day: number
): boolean {
  return accessDays.includes(day);
}

export function companyAccessDaysAfterToggle(
  accessDays: readonly number[],
  day: number,
  checked: boolean
): number[] {
  return checked
    ? [...new Set([...accessDays, day])].sort((a, b) => a - b)
    : accessDays.filter((value) => value !== day);
}

export function canSaveCompanyMfaPolicy(
  settings: CompanySettings | null,
  canManageMfa: boolean,
  formInvalid: boolean | null,
  savingMfaPolicy: boolean,
  target: boolean
): boolean {
  return Boolean(
    settings
    && canManageMfa
    && !formInvalid
    && !savingMfaPolicy
    && target !== settings.requireMfaForAllUsers
  );
}

export function companyMfaPolicyConfirmation(
  target: boolean
): CompanySettingsConfirmation {
  return {
    title: target
      ? '¿Exigir MFA a toda la empresa?'
      : '¿Dejar de exigir MFA?',
    message: target
      ? 'Los usuarios sin MFA no podrán entrar al sistema hasta completar su enrolamiento.'
      : 'Los factores individuales permanecerán activos.',
    detail: 'Las sesiones que no cumplan la nueva política se cerrarán y el cambio quedará registrado en auditoría.',
    confirmLabel: 'Aplicar política'
  };
}

export function companyMfaPolicyRequest(
  target: boolean,
  currentPassword: string,
  code: string
): CompanyMfaPolicyRequest {
  return {
    requireMfaForAllUsers: target,
    currentPassword,
    ...(code ? { code } : {})
  };
}

export function companySettingsMoney(
  value: number,
  currency: string
): string {
  return money(Number(value) || 0, currency || 'DOP');
}

export function companySettingsErrorMessage(
  errorResponse: unknown,
  fallback: string
): string {
  const response = errorResponse as { error?: { message?: string } };
  return response?.error?.message ?? fallback;
}
