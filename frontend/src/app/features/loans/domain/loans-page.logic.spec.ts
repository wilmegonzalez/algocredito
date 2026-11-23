import type {
  Loan,
  LoanClientOption,
  LoanProduct
} from '../models/loans.models';
import {
  LOAN_STATUS_FILTERS,
  addLoanCalendarDays,
  allowedLoanReturnPath,
  createEmptyLoanForm,
  loanApiErrorMessage,
  loanBorrowerInitials,
  loanClientInitials,
  loanCreatePayload,
  loanSimulationRequest,
  loanFormForProduct,
  loanFrequencyLabel,
  loanProductById,
  loanProgress,
  loanStatusLabel,
  loansAfterCreate,
  maximumLoanAmount,
  minimumLoanAmount,
  projectLoanClientOptions,
  loanHasMoneyOut,
  pendingLoanStepLabel,
  LOAN_LIST_VIEWS,
  loanHeadlineAmount,
  loanSecondaryLine,
  readLoanListView
} from './loans-page.logic';
import type { LoanForm } from './loans-page.types';

describe('loans page domain', () => {
  it('conserva los filtros y crea formularios independientes', () => {
    expect(LOAN_STATUS_FILTERS).toEqual([
      { label: 'Todos', value: '' },
      { label: 'En aprobación', value: 'PENDING_APPROVAL' },
      { label: 'Documentos', value: 'APPROVED_PENDING_DOCUMENTS' },
      { label: 'Listos', value: 'READY_FOR_DISBURSEMENT' },
      { label: 'Desembolsados', value: 'DISBURSED' },
      { label: 'Pagados', value: 'PAID' },
      { label: 'En mora', value: 'OVERDUE' }
    ]);

    const seed = {
      minimumAmount: 200_000,
      maximumAmount: 300_000,
      defaultInterestRate: 18,
      defaultFrequency: 'WEEKLY' as const
    };
    const first = createEmptyLoanForm(seed);
    const second = createEmptyLoanForm(seed);

    expect(first).toEqual({
      productId: '',
      clientId: '',
      principal: 200_000,
      annualInterestRate: 18,
      interestRateReason: '',
      installmentCount: 12,
      frequency: 'WEEKLY',
      firstPaymentDate: '',
      purpose: ''
    });
    expect(first).not.toBe(second);
  });

  it('prioriza los límites de producto, políticas y fallback', () => {
    const product = buildProduct({ minimumAmount: 5_000, maximumAmount: 50_000 });
    const policies = {
      minimumLoanAmount: 1_000,
      maximumLoanAmount: 100_000,
      defaultInterestRate: 20,
      defaultPaymentFrequency: 'BIWEEKLY' as const
    };

    expect(minimumLoanAmount(product, policies)).toBe(5_000);
    expect(maximumLoanAmount(product, policies)).toBe(50_000);
    expect(minimumLoanAmount(null, policies)).toBe(1_000);
    expect(maximumLoanAmount(null, policies)).toBe(100_000);
    expect(minimumLoanAmount(null, undefined)).toBe(100);
    expect(maximumLoanAmount(null, undefined)).toBe(999_999_999);
  });

  it('encuentra el producto y aplica sus límites sin mutar el formulario', () => {
    const product = buildProduct({
      id: 'product-2',
      minimumAmount: 1_000,
      maximumAmount: 10_000,
      annualInterestRate: 30,
      minimumInstallments: 6,
      maximumInstallments: 24,
      allowedFrequencies: ['MONTHLY'],
      gracePeriodDays: 10
    });
    const products = [buildProduct(), product];
    const form = buildForm({
      productId: 'old-product',
      principal: 50,
      installmentCount: 99,
      frequency: 'WEEKLY',
      firstPaymentDate: '2026-08-02'
    });

    expect(loanProductById(products, 'product-2')).toBe(product);
    expect(loanProductById(products, 'missing')).toBeNull();
    expect(loanFormForProduct(form, product, '2026-08-01')).toEqual({
      ...form,
      productId: 'product-2',
      principal: 1_000,
      annualInterestRate: 30,
      installmentCount: 24,
      frequency: 'MONTHLY',
      firstPaymentDate: '2026-08-11'
    });
    expect(form).toEqual(jasmine.objectContaining({
      productId: 'old-product',
      principal: 50,
      installmentCount: 99,
      frequency: 'WEEKLY',
      firstPaymentDate: '2026-08-02'
    }));
    expect(loanFormForProduct(form, null, '2026-08-01')).toEqual({
      ...form,
      productId: ''
    });
  });

  it('mantiene fechas posteriores y normaliza valores numéricos vacíos', () => {
    const product = buildProduct({
      minimumAmount: 2_000,
      maximumAmount: 9_000,
      minimumInstallments: 3,
      maximumInstallments: 18,
      gracePeriodDays: 5
    });
    const form = buildForm({
      principal: Number.NaN,
      installmentCount: 0,
      firstPaymentDate: '2026-09-01'
    });

    expect(loanFormForProduct(form, product, '2026-08-01')).toEqual({
      ...form,
      productId: product.id,
      principal: 2_000,
      annualInterestRate: product.annualInterestRate,
      installmentCount: 3
    });
  });

  it('suma días de calendario con la misma regla local', () => {
    expect(addLoanCalendarDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addLoanCalendarDays('2024-02-28', 2)).toBe('2024-03-01');
    expect(addLoanCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addLoanCalendarDays('2026-08-01', 2.9)).toBe('2026-08-03');
    expect(addLoanCalendarDays('2026-08-01', -5)).toBe('2026-08-01');
    expect(addLoanCalendarDays('01/08/2026', 1)).toBe('');
  });

  it('proyecta las opciones paginadas y respeta la fecha sugerida y la gracia', () => {
    const existing = [buildClientOption({ id: 'client-1', firstName: 'Ana' })];
    const incoming = buildClientOption({ id: 'client-2', firstName: 'Luis' });
    const response = {
      items: [incoming],
      page: 2,
      pageSize: 15,
      hasMore: true,
      selected: null,
      operationalDate: '2026-08-01',
      suggestedFirstPaymentDate: '2026-08-03'
    };

    expect(projectLoanClientOptions(existing, '', response, true, 5)).toEqual({
      clientOptions: [existing[0], incoming],
      page: 2,
      hasMore: true,
      operationalDate: '2026-08-01',
      firstPaymentDate: '2026-08-06'
    });
    expect(projectLoanClientOptions(
      existing,
      '2026-09-01',
      response,
      false,
      undefined
    )).toEqual({
      clientOptions: [incoming],
      page: 2,
      hasMore: true,
      operationalDate: '2026-08-01',
      firstPaymentDate: '2026-09-01'
    });
  });

  /*
   * La simulación del alta la calcula el servidor con el motor del
   * cronograma; la pantalla solo arma la petición. Antes había aquí una
   * fórmula propia (francesa y plana) que podía enseñar una cuota distinta
   * de la que después se cobraba.
   */
  it('arma la simulación con lo que hay y sin tasa cuando el producto no deja elegirla', () => {
    const form = buildForm({ principal: 12_000, annualInterestRate: 24, installmentCount: 12, frequency: 'MONTHLY' });
    expect(loanSimulationRequest(form, buildProduct())).toEqual({
      productId: 'product-1', principal: 12_000, installmentCount: 12, frequency: 'MONTHLY'
    });
    expect(loanSimulationRequest(form, buildProduct({ minimumInterestRate: 18, maximumInterestRate: 30 }))).toEqual({
      productId: 'product-1', principal: 12_000, annualInterestRate: 24, installmentCount: 12, frequency: 'MONTHLY'
    });
  });

  it('envía la tasa excepcional de un producto fijo solo con permiso de excepción', () => {
    const form = buildForm({ annualInterestRate: 31.25 });
    expect(loanSimulationRequest(form, buildProduct(), true)?.annualInterestRate).toBe(31.25);
    expect(loanSimulationRequest(form, buildProduct())?.annualInterestRate).toBeUndefined();
    expect(loanSimulationRequest(buildForm({ productId: 'otro' }), buildProduct(), true)).toBeNull();
  });

  it('no simula sin producto, capital o plazo', () => {
    expect(loanSimulationRequest(buildForm({ principal: 0 }), buildProduct())).toBeNull();
    expect(loanSimulationRequest(buildForm({ installmentCount: 0 }), buildProduct())).toBeNull();
    expect(loanSimulationRequest(buildForm(), null)).toBeNull();
    expect(loanSimulationRequest(buildForm({ productId: '' }), buildProduct())).toBeNull();
  });

  it('mapea creación, inserción y progreso sin cambiar el orden', () => {
    const form = buildForm();
    const payload = loanCreatePayload(form);
    const first = buildLoan({ id: 'loan-1' });
    const created = buildLoan({ id: 'loan-2' });

    expect(payload).toEqual(form);
    expect(payload).not.toBe(form);
    expect(loansAfterCreate([first], created)).toEqual([created, first]);
    expect(loanProgress(buildLoan({ totalPayable: 0, amountPaid: 50 }))).toBe(0);
    expect(loanProgress(buildLoan({ totalPayable: 1_000, amountPaid: 250 })))
      .toBe(25);
    expect(loanProgress(buildLoan({ totalPayable: 1_000, amountPaid: 2_000 })))
      .toBe(100);
  });

  it('limita el retorno al cliente solicitado y conserva etiquetas e iniciales', () => {
    const clientPath = '/clientes/123e4567-e89b-12d3-a456-426614174000';
    expect(allowedLoanReturnPath('client-1', '/clientes')).toBe('/clientes');
    expect(allowedLoanReturnPath('client-1', clientPath)).toBe(clientPath);
    expect(allowedLoanReturnPath('', clientPath)).toBe('');
    expect(allowedLoanReturnPath('client-1', '/clientes?tab=1')).toBe('');
    expect(allowedLoanReturnPath('client-1', '/pagos')).toBe('');

    expect(loanStatusLabel('READY_FOR_DISBURSEMENT'))
      .toBe('Listo para desembolso');
    expect(loanFrequencyLabel('BIWEEKLY')).toBe('Quincenal');
    expect(loanBorrowerInitials('Ana María Pérez')).toBe('AM');
    expect(loanClientInitials(buildClientOption({
      firstName: 'Luis',
      lastName: 'Díaz'
    }))).toBe('LD');
  });

  it('prioriza el mensaje del API y usa el fallback', () => {
    expect(loanApiErrorMessage(
      { error: { message: 'Producto no disponible.' } },
      'Error alterno.'
    )).toBe('Producto no disponible.');
    expect(loanApiErrorMessage({}, 'Error alterno.')).toBe('Error alterno.');
  });
});

function buildForm(overrides: Partial<LoanForm> = {}): LoanForm {
  return {
    productId: 'product-1',
    clientId: 'client-1',
    principal: 10_000,
    annualInterestRate: 24,
    installmentCount: 12,
    frequency: 'MONTHLY',
    firstPaymentDate: '2026-09-01',
    purpose: 'Capital de trabajo',
    interestRateReason: '',
    ...overrides
  };
}

function buildProduct(overrides: Partial<LoanProduct> = {}): LoanProduct {
  return {
    id: 'product-1',
    name: 'Préstamo comercial',
    description: 'Producto de prueba',
    minimumAmount: 500,
    maximumAmount: 100_000,
    annualInterestRate: 24,
    // Sin rango por defecto: es como están todos los productos existentes.
    minimumInterestRate: null,
    maximumInterestRate: null,
    calculationMethod: 'FRENCH_AMORTIZATION',
    minimumInstallments: 1,
    maximumInstallments: 36,
    allowedFrequencies: ['WEEKLY', 'BIWEEKLY', 'MONTHLY'],
    gracePeriodDays: 0,
    lateFeePercent: 2,
    fixedPenalty: 0,
    charges: [],
    requiredGuarantees: [],
    requiredDocuments: [],
    approvalRules: { minimumApprovals: 1 },
    isActive: true,
    version: 1,
    createdAt: '2026-08-01T12:00:00.000Z',
    updatedAt: '2026-08-01T12:00:00.000Z',
    ...overrides
  };
}

function buildClientOption(
  overrides: Partial<LoanClientOption> = {}
): LoanClientOption {
  return {
    id: 'client-1',
    firstName: 'Ana',
    lastName: 'Pérez',
    documentNumber: '001-0000000-1',
    phone: '809-555-0101',
    ...overrides
  };
}

function buildLoan(overrides: Partial<Loan> = {}): Loan {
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
    amountPaid: 0,
    balance: 12_000,
    status: 'PENDING_APPROVAL',
    ...overrides
  };
}

describe('estado del préstamo en la tarjeta', () => {
  it('solo hay saldo y avance cuando ya se entregó el dinero', () => {
    for (const status of ['DISBURSED', 'ACTIVE', 'PAID', 'DEFAULTED']) {
      expect(loanHasMoneyOut(status)).toBeTrue();
    }
  });

  it('antes de desembolsar no hay saldo que seguir', () => {
    for (const status of [
      'DRAFT',
      'PENDING_APPROVAL',
      'APPROVED_PENDING_DOCUMENTS',
      'READY_FOR_DISBURSEMENT',
      'REJECTED',
      'CANCELED'
    ]) {
      expect(loanHasMoneyOut(status)).toBeFalse();
    }
  });

  it('un estado ausente no se toma por vivo', () => {
    expect(loanHasMoneyOut(null)).toBeFalse();
    expect(loanHasMoneyOut(undefined)).toBeFalse();
    expect(loanHasMoneyOut('')).toBeFalse();
  });

  it('la vista guardada solo se acepta si existe', () => {
    for (const view of LOAN_LIST_VIEWS) {
      expect(readLoanListView(view.value)).toBe(view.value);
    }
    // Lo que hay en el navegador lo puede editar cualquiera: un valor
    // inventado no puede dejar la pantalla sin ninguna vista dibujada.
    expect(readLoanListView('TARJETAS')).toBe('CARDS');
    expect(readLoanListView('')).toBe('CARDS');
    expect(readLoanListView(null)).toBe('CARDS');
    expect(readLoanListView(undefined)).toBe('CARDS');
  });

  it('las tres vistas encabezan el préstamo con el mismo importe', () => {
    const desembolsado = loanHeadlineAmount(
      buildLoan({ status: 'ACTIVE', balance: 700, principal: 1_000 })
    );
    expect(desembolsado).toEqual({
      label: 'Saldo pendiente', amount: 700, isBalance: true
    });
    // Sin desembolsar no hay saldo: enseñar uno sería inventarlo.
    const pendiente = loanHeadlineAmount(
      buildLoan({ status: 'PENDING_APPROVAL', balance: 0, principal: 1_000 })
    );
    expect(pendiente).toEqual({
      label: 'Monto solicitado', amount: 1_000, isBalance: false
    });
  });

  it('la línea de apoyo cambia según el préstamo ya haya salido', () => {
    expect(loanSecondaryLine(buildLoan({
      status: 'ACTIVE', installmentCount: 12, frequency: 'MONTHLY'
    }))).toBe('12 cuotas · Mensual');
    expect(loanSecondaryLine(buildLoan({ status: 'APPROVED_PENDING_DOCUMENTS' })))
      .toBe('Aprobado · faltan documentos');
  });

  it('cada estado previo dice qué se espera', () => {
    expect(pendingLoanStepLabel('DRAFT')).toContain('aprobación');
    expect(pendingLoanStepLabel('APPROVED_PENDING_DOCUMENTS'))
      .toContain('documentos');
    expect(pendingLoanStepLabel('READY_FOR_DISBURSEMENT'))
      .toContain('desembolsar');
    expect(pendingLoanStepLabel('CUALQUIER_COSA')).toBe('Sin desembolsar');
  });
});
