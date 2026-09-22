import type { Session } from '../../../shared/models/auth-session.models';
import type { CompanySettings } from '../models/organization.models';
import {
  COMPANY_ACCESS_DAY_OPTIONS,
  COMPANY_SETTINGS_VALIDATION_ERROR,
  canSaveCompanyMfaPolicy,
  companyAccessDaysAfterToggle,
  companyMfaPolicyConfirmation,
  companyMfaPolicyRequest,
  companySettingsAfterMfaPolicy,
  companySettingsConfirmation,
  companySettingsErrorMessage,
  companySettingsMoney,
  companySettingsUpdatePayload,
  companySettingsValidationError,
  createCompanySettingsForm,
  createEmptyCompanySettingsForm,
  hasCompanyAccessDay,
  sessionWithCompanySettings
} from './company-settings-page.logic';

describe('company settings page domain', () => {
  it('conserva los días y crea formularios independientes', () => {
    expect(COMPANY_ACCESS_DAY_OPTIONS).toEqual([
      { value: 1, short: 'Lun' },
      { value: 2, short: 'Mar' },
      { value: 3, short: 'Mié' },
      { value: 4, short: 'Jue' },
      { value: 5, short: 'Vie' },
      { value: 6, short: 'Sáb' },
      { value: 7, short: 'Dom' }
    ]);

    const first = createEmptyCompanySettingsForm();
    const second = createEmptyCompanySettingsForm();
    expect(first).toEqual({
      name: '',
      legalName: '',
      // Empresa por omisión: es lo que el formulario venía asumiendo.
      entityType: 'COMPANY',
      // Identificación y ubicación dominicanas de la empresa.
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
      // A4 por defecto: es lo estándar en RD y lo que el recibo ya producía.
      receiptPaperSize: 'A4',
      contractFooter: '',
      // Modalidad operativa: ambas apagadas por defecto.
      cashModuleEnabled: false,
      emailEnabled: false,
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
    });
    first.accessDays.push(7);
    expect(second.accessDays).toEqual([1, 2, 3, 4, 5]);
  });

  it('mapea la configuración y aplica solo los fallbacks vigentes', () => {
    const settings = buildCompanySettings({
      legalName: undefined,
      taxId: undefined,
      contactEmail: undefined,
      contactPhone: undefined,
      address: undefined,
      rejectedClientRetentionDays: undefined as unknown as number,
      requireIdentityDocumentForDisbursement: undefined,
      requireSignedContractForDisbursement: undefined,
      requireSignedContractCopyForDisbursement: undefined,
      accessDays: [2, 4, 6]
    });
    const model = createCompanySettingsForm(settings);

    expect(model).toEqual(jasmine.objectContaining({
      name: 'AlgoCredito Demo',
      legalName: '',
      taxId: '',
      contactEmail: '',
      contactPhone: '',
      address: '',
      rejectedClientRetentionDays: 30,
      requireIdentityDocumentForDisbursement: true,
      requireSignedContractForDisbursement: true,
      requireSignedContractCopyForDisbursement: false,
      accessDays: [2, 4, 6],
      policyChangeReason: ''
    }));
    expect(model.accessDays).not.toBe(settings.accessDays);
  });

  it('valida formulario, rango y horario con el mismo mensaje', () => {
    const model = createEmptyCompanySettingsForm();
    expect(companySettingsValidationError(true, model))
      .toBe(COMPANY_SETTINGS_VALIDATION_ERROR);
    expect(companySettingsValidationError(null, model)).toBe('');
    expect(companySettingsValidationError(false, {
      ...model,
      minimumLoanAmount: 2_000,
      maximumLoanAmount: 1_000
    })).toBe(COMPANY_SETTINGS_VALIDATION_ERROR);
    expect(companySettingsValidationError(false, {
      ...model,
      accessScheduleEnabled: true,
      accessDays: []
    })).toBe(COMPANY_SETTINGS_VALIDATION_ERROR);
    expect(companySettingsValidationError(false, {
      ...model,
      accessScheduleEnabled: true,
      accessStartTime: '08:00',
      accessEndTime: '08:00'
    })).toBe(COMPANY_SETTINGS_VALIDATION_ERROR);
    expect(companySettingsValidationError(false, {
      ...model,
      accessScheduleEnabled: true,
      accessStartTime: '18:00',
      accessEndTime: '08:00'
    })).toBe('');
    expect(companySettingsValidationError(false, {
      ...model,
      accessScheduleEnabled: false,
      accessDays: [],
      accessStartTime: '08:00',
      accessEndTime: '08:00'
    })).toBe('');
  });

  it('construye la confirmación para moneda, horario o sesión', () => {
    const settings = buildCompanySettings({ currency: 'DOP' });
    const model = createCompanySettingsForm(settings);

    expect(companySettingsConfirmation(settings, {
      ...model,
      currency: 'USD'
    })).toEqual({
      title: '¿Guardar políticas de la empresa?',
      message: 'Las reglas se aplicarán a las próximas operaciones.',
      detail: 'La moneda predeterminada cambiará de DOP a USD. Los préstamos y pagos anteriores conservarán DOP; no se convertirán ni se renombrarán.',
      confirmLabel: 'Guardar configuración'
    });
    expect(companySettingsConfirmation(settings, {
      ...model,
      accessScheduleEnabled: true,
      maxSessionDurationMinutes: 360,
      accessStartTime: '08:00',
      accessEndTime: '18:00'
    }).detail).toBe(
      'Las sesiones se limitarán a 6 horas y al horario 08:00–18:00. Si ahora estás fuera de ese horario, tu próxima solicitud cerrará la sesión.'
    );
    expect(companySettingsConfirmation(settings, {
      ...model,
      accessScheduleEnabled: false,
      maxSessionDurationMinutes: 120
    }).detail).toBe(
      'Las sesiones se limitarán a 2 horas. Los demás controles también se aplicarán de forma segura.'
    );
  });

  it('excluye MFA del payload general sin mutar el modelo', () => {
    const model = createCompanySettingsForm(buildCompanySettings());
    const payload = companySettingsUpdatePayload(model);

    expect('requireMfaForAllUsers' in payload).toBeFalse();
    expect(payload.name).toBe(model.name);
    expect(payload.policyChangeReason).toBe('');
    expect(model.requireMfaForAllUsers).toBeFalse();
  });

  it('actualiza la sesión con las políticas canónicas y limita su duración', () => {
    const current = buildSession({ sessionDurationMinutes: 480 });
    const settings = buildCompanySettings({
      name: 'Empresa Actualizada',
      currency: 'USD',
      timezone: 'America/Puerto_Rico',
      maxSessionDurationMinutes: 240,
      accessDays: [1, 3, 5],
      requireMfaForAllUsers: true
    });
    const updated = sessionWithCompanySettings(current, settings);

    expect(updated).not.toBe(current);
    expect(updated.organization).toEqual(jasmine.objectContaining({
      id: current.organization.id,
      slug: current.organization.slug,
      name: 'Empresa Actualizada',
      currency: 'USD',
      timezone: 'America/Puerto_Rico'
    }));
    expect(updated.organization.policies).toEqual({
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
      maxSessionDurationMinutes: 240,
      passwordMinimumLength: 12,
      passwordRequireLowercase: true,
      passwordRequireUppercase: true,
      passwordRequireNumber: true,
      passwordRequireSpecial: true,
      accessScheduleEnabled: settings.accessScheduleEnabled,
      accessStartTime: settings.accessStartTime,
      accessEndTime: settings.accessEndTime,
      accessDays: [1, 3, 5],
      requireMfaForAllUsers: true
    });
    expect(updated.organization.policies.accessDays)
      .not.toBe(settings.accessDays);
    expect(updated.sessionDurationMinutes).toBe(240);
    expect(sessionWithCompanySettings(
      buildSession({ sessionDurationMinutes: 120 }),
      settings
    ).sessionDurationMinutes).toBe(120);
  });

  it('consulta y alterna días sin mutar el arreglo recibido', () => {
    const days = [1, 3, 5];
    expect(hasCompanyAccessDay(days, 3)).toBeTrue();
    expect(hasCompanyAccessDay(days, 2)).toBeFalse();
    expect(companyAccessDaysAfterToggle(days, 2, true)).toEqual([1, 2, 3, 5]);
    expect(companyAccessDaysAfterToggle(days, 3, true)).toEqual([1, 3, 5]);
    expect(companyAccessDaysAfterToggle(days, 3, false)).toEqual([1, 5]);
    expect(days).toEqual([1, 3, 5]);
  });

  it('mantiene la elegibilidad, confirmación y request de MFA', () => {
    const settings = buildCompanySettings({ requireMfaForAllUsers: false });
    expect(canSaveCompanyMfaPolicy(settings, true, false, false, true))
      .toBeTrue();
    expect(canSaveCompanyMfaPolicy(null, true, false, false, true))
      .toBeFalse();
    expect(canSaveCompanyMfaPolicy(settings, false, false, false, true))
      .toBeFalse();
    expect(canSaveCompanyMfaPolicy(settings, true, true, false, true))
      .toBeFalse();
    expect(canSaveCompanyMfaPolicy(settings, true, false, true, true))
      .toBeFalse();
    expect(canSaveCompanyMfaPolicy(settings, true, false, false, false))
      .toBeFalse();

    expect(companyMfaPolicyConfirmation(true)).toEqual({
      title: '¿Exigir MFA a toda la empresa?',
      message: 'Los usuarios sin MFA no podrán entrar al sistema hasta completar su enrolamiento.',
      detail: 'Las sesiones que no cumplan la nueva política se cerrarán y el cambio quedará registrado en auditoría.',
      confirmLabel: 'Aplicar política'
    });
    expect(companyMfaPolicyConfirmation(false).title)
      .toBe('¿Dejar de exigir MFA?');
    expect(companyMfaPolicyRequest(true, 'secret', '')).toEqual({
      requireMfaForAllUsers: true,
      currentPassword: 'secret'
    });
    expect(companyMfaPolicyRequest(false, 'secret', ' 123456 ')).toEqual({
      requireMfaForAllUsers: false,
      currentPassword: 'secret',
      code: ' 123456 '
    });
  });

  it('actualiza solo la marca MFA y conserva formato y errores', () => {
    const settings = buildCompanySettings();
    const updated = companySettingsAfterMfaPolicy(settings, true);
    expect(updated).toEqual({ ...settings, requireMfaForAllUsers: true });
    expect(updated).not.toBe(settings);

    // Se compara contra el valor escrito, no contra la misma llamada a `Intl`
    // que hace la implementación: así comprobaba el formato consigo misma y
    // habría dado por bueno cualquier cambio.
    expect(companySettingsMoney(1_250, 'DOP')).toBe('RD$ 1,250.00');
    expect(companySettingsErrorMessage(
      { error: { message: 'Política inválida.' } },
      'Error alterno.'
    )).toBe('Política inválida.');
    expect(companySettingsErrorMessage({}, 'Error alterno.'))
      .toBe('Error alterno.');
  });
});

function buildCompanySettings(
  overrides: Partial<CompanySettings> = {}
): CompanySettings {
  return {
    id: 'organization-1',
    name: 'AlgoCredito Demo',
    legalName: 'AlgoCredito SRL',
    taxId: '1-01-00000-1',
    contactEmail: 'contacto@example.com',
    contactPhone: '809-555-0101',
    address: 'Santo Domingo',
    currency: 'DOP',
    timezone: 'America/Santo_Domingo',
    requireClientDocument: true,
    requireClientEmail: false,
    requireClientAddress: true,
    requireClientApproval: true,
    ownerAutoApproveClients: true,
    rejectedClientRetentionDays: 30,
    minimumLoanAmount: 1_000,
    maximumLoanAmount: 500_000,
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
    maxSessionDurationMinutes: 480,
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
    policyChangeReason: 'Actualización de políticas',
    updatedAt: '2026-08-01T12:00:00.000Z',
    ...overrides
  };
}

function buildSession(overrides: Partial<Session> = {}): Session {
  const settings = buildCompanySettings();
  return {
    accessToken: 'access-token',
    accessTokenExpiresAt: '2026-08-01T13:00:00.000Z',
    dpopNonce: 'nonce',
    user: {
      id: 'user-1',
      name: 'Ana Pérez',
      username: 'ana',
      email: 'ana@example.com'
    },
    organization: {
      id: settings.id,
      name: settings.name,
      slug: 'algocredito-demo',
      currency: settings.currency,
      timezone: settings.timezone,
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
        accessScheduleEnabled: settings.accessScheduleEnabled,
        accessStartTime: settings.accessStartTime,
        accessEndTime: settings.accessEndTime,
        accessDays: [...settings.accessDays],
        requireMfaForAllUsers: settings.requireMfaForAllUsers
      }
    },
    membershipId: 'membership-1',
    role: 'OWNER',
    roleId: 'role-1',
    roleCode: 'OWNER',
    roleName: 'Propietario',
    permissions: ['*'],
    authVersion: 1,
    requiresPasswordChange: false,
    currentSessionId: 'session-1',
    sessionDurationMinutes: 480,
    sessionExpiresAt: '2026-08-01T20:00:00.000Z',
    deployment: {
      deploymentMode: 'CLOUD',
      tenancyMode: 'MULTI_TENANT',
      publicRegistrationEnabled: true,
      organizationSelectionEnabled: true,
      subscriptionsEnabled: true
    },
    ...overrides
  };
}
