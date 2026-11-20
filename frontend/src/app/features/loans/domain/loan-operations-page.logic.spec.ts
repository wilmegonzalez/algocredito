import type { GeolocationCaptureDraft } from '../../geolocation/models/geolocation.models';
import type {
  LoanDetail,
  LoanDocument,
  LoanGuarantees
} from '../models/loans.models';
import {
  canUploadLoanGuaranteeDocument,
  createEmptyLoanAgreementForm,
  createEmptyLoanCollateralForm,
  createEmptyLoanGuarantorForm,
  createEmptyLoanPromiseForm,
  createEmptyLoanWorkoutForm,
  createLoanWorkoutForm,
  isLoanWorkoutEligible,
  loanAgreementPayload,
  loanCollateralCreatePayload,
  loanCollateralLinkPayload,
  loanGuaranteeDocumentMetadata,
  loanGuaranteeTargets,
  loanGuarantorCreatePayload,
  loanGuarantorLinkPayload,
  loanOperationCodeLabel,
  loanOperationErrorMessage,
  loanOperationReason,
  loanOperationStatusLabel,
  loanPromisePayload,
  loanWorkoutPayload,
  loanWorkoutReviewPayload,
  signedLoanDocuments
} from './loan-operations-page.logic';
import type {
  LoanAgreementForm,
  LoanCollateralForm,
  LoanGuarantorForm,
  LoanPromiseForm,
  LoanWorkoutForm
} from './loan-operations-page.types';

describe('loan operations page domain', () => {
  it('crea formularios independientes con los valores vigentes', () => {
    expect(createEmptyLoanGuarantorForm()).toEqual({
      firstName: '',
      lastName: '',
      documentNumber: '',
      documentType: 'CEDULA',
      issuingCountry: '',
      phone: '',
      monthlyIncome: 0,
      relationshipToClient: ''
    });
    expect(createEmptyLoanCollateralForm()).toEqual({
      assetType: '',
      description: '',
      estimatedValue: 0,
      ownerName: '',
      ownershipReference: ''
    });
    expect(createEmptyLoanPromiseForm()).toEqual({
      promisedAmount: 0,
      promisedDate: '',
      notes: ''
    });
    expect(createEmptyLoanAgreementForm()).toEqual({
      title: '',
      amount: 0,
      dueDate: '',
      notes: '',
      signedDocumentId: ''
    });
    const first = createEmptyLoanWorkoutForm();
    const second = createEmptyLoanWorkoutForm();
    expect(first).toEqual({
      workoutType: 'RESTRUCTURING',
      proposedPrincipal: 0,
      annualInterestRate: 0,
      installmentCount: 1,
      frequency: 'MONTHLY',
      firstPaymentDate: '',
      capitalizeOverdue: false,
      gracePeriodDays: 0,
      reason: ''
    });
    expect(first).not.toBe(second);
  });

  it('inicializa la operación con los valores y fechas del backend', () => {
    const base = buildLoanDetail({
      balance: 8_500,
      annualInterestRate: 18,
      installmentCount: 20,
      frequency: 'BIWEEKLY',
      nextPaymentDate: '2026-08-15',
      plannedFirstPaymentDate: '2026-08-20',
      operationalDate: '2026-08-01'
    });

    expect(createLoanWorkoutForm(base)).toEqual(jasmine.objectContaining({
      proposedPrincipal: 8_500,
      annualInterestRate: 18,
      installmentCount: 20,
      frequency: 'BIWEEKLY',
      firstPaymentDate: '2026-08-15'
    }));
    expect(createLoanWorkoutForm({
      ...base,
      nextPaymentDate: null
    }).firstPaymentDate).toBe('2026-08-20');
    expect(createLoanWorkoutForm({
      ...base,
      nextPaymentDate: null,
      plannedFirstPaymentDate: ''
    }).firstPaymentDate).toBe('2026-08-01');
  });

  it('filtra documentos firmados vigentes', () => {
    const signed = buildDocument({ id: 'document-1' });
    const pending = buildDocument({
      id: 'document-2',
      signatureStatus: 'PENDING'
    });
    const archived = buildDocument({
      id: 'document-3',
      isArchived: true
    });

    expect(signedLoanDocuments([signed, pending, archived])).toEqual([signed]);
  });

  it('proyecta garantes y bienes en el orden vigente', () => {
    expect(loanGuaranteeTargets(null)).toEqual([]);
    expect(loanGuaranteeTargets(buildGuarantees())).toEqual([
      { value: 'GUARANTOR:guarantor-1', label: 'Garante: Ana Pérez' },
      { value: 'COLLATERAL:collateral-1', label: 'Bien: VEHICLE · Ana Pérez' }
    ]);
    const archived = buildGuarantees();
    archived.guarantors[0].isActive = false;
    expect(loanGuaranteeTargets(archived).map(target => target.value)).toEqual(['COLLATERAL:collateral-1']);
  });

  it('limita las operaciones a préstamos desembolsados, activos o en mora', () => {
    expect(isLoanWorkoutEligible(null)).toBeFalse();
    expect(isLoanWorkoutEligible(buildLoanDetail({ status: 'DISBURSED' })))
      .toBeTrue();
    expect(isLoanWorkoutEligible(buildLoanDetail({ status: 'ACTIVE' })))
      .toBeTrue();
    expect(isLoanWorkoutEligible(buildLoanDetail({ status: 'DEFAULTED' })))
      .toBeTrue();
    expect(isLoanWorkoutEligible(buildLoanDetail({
      status: 'READY_FOR_DISBURSEMENT'
    }))).toBeFalse();
  });

  it('mapea la creación y vinculación del garante sin mutar el formulario', () => {
    const form = buildGuarantorForm({ monthlyIncome: 0 });

    expect(loanGuarantorCreatePayload(form)).toEqual({
      firstName: form.firstName,
      lastName: form.lastName,
      documentNumber: form.documentNumber,
      phone: form.phone,
      documentType: 'CEDULA',
      issuingCountry: null,
      email: null,
      address: null,
      occupation: null,
      monthlyIncome: null
    });
    expect(loanGuarantorLinkPayload(form)).toEqual({
      relationshipToClient: 'Hermana',
      conditions: {},
      requiredByProduct: false
    });
    expect(form.monthlyIncome).toBe(0);
    expect(loanGuarantorCreatePayload({
      ...form,
      monthlyIncome: 25_000
    }).monthlyIncome).toBe(25_000);
  });

  it('mapea el bien y su geolocalización solo cuando existe', () => {
    const form = buildCollateralForm({ estimatedValue: 350_000 });
    const location = buildLocation();

    expect(loanCollateralCreatePayload(form, location)).toEqual({
      ...form,
      estimatedValue: 350_000,
      guarantorId: null,
      location
    });
    expect(loanCollateralCreatePayload(form, null)).toEqual({
      ...form,
      estimatedValue: 350_000,
      guarantorId: null
    });
    expect(loanCollateralLinkPayload()).toEqual({
      conditions: {},
      requiredByProduct: false
    });
  });

  it('mapea promesas y acuerdos con la normalización existente', () => {
    const promise = buildPromiseForm({ notes: '' });
    expect(loanPromisePayload(promise)).toEqual({
      promisedAmount: 2_500,
      promisedDate: '2026-08-20',
      notes: null
    });
    expect(loanPromisePayload({ ...promise, notes: '  llamar antes  ' }).notes)
      .toBe('  llamar antes  ');

    const agreement = buildAgreementForm();
    expect(loanAgreementPayload(agreement)).toEqual({
      terms: {
        title: 'Acuerdo especial',
        amount: 4_000,
        dueDate: '2026-09-01',
        notes: null
      },
      signedDocumentId: null
    });
    expect(agreement.title).toBe('  Acuerdo especial  ');
  });

  it('mapea la operación con producto e idempotencia inyectados', () => {
    const form = buildWorkoutForm();
    const payload = loanWorkoutPayload(form, 'product-1', 'idem-1');

    expect(payload).toEqual({
      ...form,
      proposedPrincipal: 9_000,
      annualInterestRate: 16,
      installmentCount: 18,
      gracePeriodDays: 5,
      productId: 'product-1',
      idempotencyKey: 'idem-1'
    });
    expect(payload as LoanWorkoutForm).not.toBe(form);
    expect(form.proposedPrincipal).toBe(9_000);
  });

  it('conserva los motivos y el documento de revisión', () => {
    expect(loanWorkoutReviewPayload('APPROVE', 'document-1')).toEqual({
      action: 'APPROVE',
      reason: 'Aprobación formal desde expediente del préstamo.',
      signedDocumentId: 'document-1'
    });
    expect(loanWorkoutReviewPayload('REJECT', '')).toEqual({
      action: 'REJECT',
      reason: 'Operación rechazada desde expediente del préstamo.',
      signedDocumentId: null
    });
  });

  it('normaliza los metadatos y valida la carga del documento', () => {
    const file = new File(['evidencia'], 'identidad.pdf', {
      type: 'application/pdf'
    });

    expect(loanGuaranteeDocumentMetadata(
      'GUARANTOR:guarantor-1',
      ' identidad ',
      '  Cédula del garante '
    )).toEqual({
      targetType: 'GUARANTOR',
      targetId: 'guarantor-1',
      documentType: 'IDENTIDAD',
      title: 'Cédula del garante'
    });
    expect(canUploadLoanGuaranteeDocument(
      file,
      'GUARANTOR:guarantor-1',
      ' Cédula '
    )).toBeTrue();
    expect(canUploadLoanGuaranteeDocument(null, 'target', 'title')).toBeFalse();
    expect(canUploadLoanGuaranteeDocument(file, '', 'title')).toBeFalse();
    expect(canUploadLoanGuaranteeDocument(file, 'target', '   ')).toBeFalse();
  });

  it('valida motivos, mensajes y etiquetas sin depender del componente', () => {
    expect(loanOperationReason('  razón válida  ')).toBe('razón válida');
    expect(loanOperationReason('12')).toBeNull();
    expect(loanOperationReason(null)).toBeNull();
    expect(loanOperationErrorMessage({
      error: { message: 'Operación bloqueada.' }
    })).toBe('Operación bloqueada.');
    expect(loanOperationErrorMessage({}, 'Error alterno.'))
      .toBe('Error alterno.');
    expect(loanOperationErrorMessage({ error: { message: 403 } }))
      .toBe('No pudimos completar la operación.');
    expect(loanOperationStatusLabel('READY_TO_APPLY')).toBe('Listo para aplicar');
    expect(loanOperationCodeLabel('REFINANCING')).toBe('Refinanciamiento');
  });
});

function buildGuarantorForm(
  overrides: Partial<LoanGuarantorForm> = {}
): LoanGuarantorForm {
  return {
    firstName: 'Ana',
    lastName: 'Pérez',
    documentNumber: '001-0000000-1',
    phone: '809-555-0101',
    monthlyIncome: 25_000,
    relationshipToClient: 'Hermana',
    ...overrides
  };
}

function buildCollateralForm(
  overrides: Partial<LoanCollateralForm> = {}
): LoanCollateralForm {
  return {
    assetType: 'VEHICLE',
    description: 'Vehículo de trabajo',
    estimatedValue: 350_000,
    ownerName: 'Ana Pérez',
    ownershipReference: 'Matrícula 001',
    ...overrides
  };
}

function buildPromiseForm(
  overrides: Partial<LoanPromiseForm> = {}
): LoanPromiseForm {
  return {
    promisedAmount: 2_500,
    promisedDate: '2026-08-20',
    notes: '',
    ...overrides
  };
}

function buildAgreementForm(
  overrides: Partial<LoanAgreementForm> = {}
): LoanAgreementForm {
  return {
    title: '  Acuerdo especial  ',
    amount: 4_000,
    dueDate: '2026-09-01',
    notes: '   ',
    signedDocumentId: '',
    ...overrides
  };
}

function buildWorkoutForm(
  overrides: Partial<LoanWorkoutForm> = {}
): LoanWorkoutForm {
  return {
    workoutType: 'RESTRUCTURING',
    proposedPrincipal: 9_000,
    annualInterestRate: 16,
    installmentCount: 18,
    frequency: 'MONTHLY',
    firstPaymentDate: '2026-09-01',
    capitalizeOverdue: true,
    gracePeriodDays: 5,
    reason: 'Ajuste de capacidad de pago',
    ...overrides
  };
}

function buildLoanDetail(overrides: Partial<LoanDetail> = {}): LoanDetail {
  return {
    id: 'loan-1',
    loanNumber: 'PRE-001',
    clientId: 'client-1',
    clientName: 'Ana Pérez',
    currency: 'DOP',
    principal: 10_000,
    annualInterestRate: 24,
    installmentCount: 12,
    frequency: 'MONTHLY',
    totalPayable: 12_000,
    totalInterest: 2_000,
    amountPaid: 2_000,
    balance: 10_000,
    status: 'ACTIVE',
    productId: 'product-1',
    phone: '809-555-0101',
    plannedFirstPaymentDate: '2026-08-20',
    guarantees: [],
    charges: [],
    termsRevision: 1,
    createdAt: '2026-07-01T12:00:00.000Z',
    operationalDate: '2026-08-01',
    principalRemaining: 8_500,
    installments: [],
    payments: [],
    readiness: null,
    ...overrides
  };
}

function buildDocument(overrides: Partial<LoanDocument> = {}): LoanDocument {
  return {
    id: 'document-1',
    source: 'SIGNED_CONTRACT',
    title: 'Contrato firmado',
    version: 1,
    createdAt: '2026-08-01T12:00:00.000Z',
    signatureStatus: 'SIGNED',
    integritySha256: 'sha256',
    mimeType: 'application/pdf',
    originalName: 'contrato.pdf',
    isArchived: false,
    ...overrides
  };
}

function buildGuarantees(): LoanGuarantees {
  return {
    loanId: 'loan-1',
    guarantors: [{
      linkId: 'link-guarantor-1',
      id: 'guarantor-1',
      firstName: 'Ana',
      lastName: 'Pérez',
      documentType: 'CEDULA',
      documentNumber: '001-0000000-1',
      phone: '809-555-0101',
      relationshipToClient: 'Hermana',
      conditions: {},
      requiredByProduct: false,
      validationStatus: 'VALIDATED',
      isActive: true
    }],
    collateral: [{
      linkId: 'link-collateral-1',
      id: 'collateral-1',
      assetType: 'VEHICLE',
      description: 'Vehículo de trabajo',
      estimatedValue: 350_000,
      ownerName: 'Ana Pérez',
      validationStatus: 'VALIDATED',
      conditions: {},
      requiredByProduct: false,
      isActive: true
    }],
    documents: []
  };
}

function buildLocation(): GeolocationCaptureDraft {
  return {
    locationType: 'VEHICLE',
    locationLabel: 'Ubicación del vehículo',
    latitude: 18.4861,
    longitude: -69.9312,
    accuracyMeters: 10,
    capturedAt: '2026-08-01T12:00:00.000Z',
    source: 'BROWSER_GEOLOCATION',
    consentObtained: true,
    evidenceIds: [],
    offlineId: 'offline-1'
  };
}
