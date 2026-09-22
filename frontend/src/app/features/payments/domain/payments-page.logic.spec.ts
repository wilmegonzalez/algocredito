import type {
  Installment,
  Loan
} from '../../loans/models/loans.models';
import type { Payment } from '../models/payments.models';
import {
  apiErrorMessage,
  confirmedPaymentTotals,
  createEmptyPaymentForm,
  createPaymentPayload,
  escapeHtml,
  installmentPaymentStatusLabel,
  loanBalanceForPayment,
  loanCurrencyForPayment,
  loansWithOutstandingBalance,
  nextPendingLoanInstallment,
  operationalTodayPaymentTotals,
  paymentConfirmationDescription,
  paymentConfirmationSummary,
  paymentErrorMessage,
  paymentFieldErrorMessage,
  paymentListTypeLabel,
  paymentMethodLabel,
  paymentReceiptCount,
  paymentRequirementMessage,
  pendingLoanInstallments,
  personInitials,
  principalPaymentBlockMessage,
  receiptClassificationLabel
} from './payments-page.logic';

describe('payments page domain', () => {
  /*
   * El formulario ya no lleva fecha: la pone el servidor al registrar el
   * cobro. Una fecha escrita por quien registra no prueba cuándo se recibió
   * el dinero.
   */
  it('crea formularios nuevos con los identificadores inyectados y sin fecha', () => {
    const seed = {
      idempotencyKey: 'idem-1',
      deviceId: 'device-1'
    };
    const first = createEmptyPaymentForm(seed);
    const second = createEmptyPaymentForm(seed);

    expect(first).toEqual({
      loanId: '',
      amount: null,
      method: 'CASH',
      cashSessionId: '',
      paymentType: 'INSTALLMENT',
      principalStrategy: null,
      reference: '',
      notes: '',
      collectedByUserId: '',
      collectorIsRecorder: true,
      idempotencyKey: seed.idempotencyKey,
      deviceId: seed.deviceId,
      latitude: null,
      longitude: null,
      evidenceUrls: [],
      evidenceIds: []
    });
    expect('paymentDate' in first).toBeFalse();
    expect(first.evidenceUrls).not.toBe(second.evidenceUrls);
    expect(first.evidenceIds).not.toBe(second.evidenceIds);
  });

  it('mapea el formulario al payload sin mutarlo', () => {
    const recorderForm = createEmptyPaymentForm({
      idempotencyKey: 'idem-1',
      deviceId: 'device-1'
    });
    recorderForm.collectedByUserId = 'collector-ignored';
    const recorderPayload = createPaymentPayload(recorderForm);

    expect(recorderPayload).toEqual({
      ...recorderForm,
      cashSessionId: null,
      collectedByUserId: null
    });
    // Nada de fecha en el envío: el servidor la pone y la ignora si llega.
    expect('paymentDate' in recorderPayload).toBeFalse();
    expect(recorderForm.collectedByUserId).toBe('collector-ignored');

    recorderForm.collectorIsRecorder = false;
    recorderForm.collectedByUserId = 'collector-1';
    recorderForm.cashSessionId = 'cash-session-1';
    const attributedPayload = createPaymentPayload(recorderForm);
    expect(attributedPayload.collectedByUserId).toBe('collector-1');
    expect(attributedPayload.cashSessionId).toBe('cash-session-1');
  });

  it('filtra préstamos sin alterar los umbrales existentes', () => {
    // La busqueda de pagos la resuelve el servidor; aqui solo queda el
    // umbral de saldo que decide que prestamos admiten cobro.
    const loans = [
      buildLoan({ id: 'loan-zero', balance: .01 }),
      buildLoan({ id: 'loan-active', balance: .011, currency: 'USD' })
    ];
    expect(loansWithOutstandingBalance(loans)).toEqual([loans[1]]);
    expect(loanBalanceForPayment(null, loans, 'loan-active')).toBe(.011);
    expect(loanCurrencyForPayment(null, loans, 'loan-active', 'DOP')).toBe('USD');
    expect(loanCurrencyForPayment(null, [], '', undefined)).toBe('DOP');
  });

  it('conserva las etiquetas compactas, de recibo y de confirmación', () => {
    expect(personInitials('Ana María Pérez')).toBe('AM');
    expect(paymentMethodLabel('BANK_DEPOSIT')).toBe('Depósito bancario');
    expect(paymentMethodLabel('CUSTOM')).toBe('CUSTOM');
    expect(paymentListTypeLabel(buildPayment({
      paymentType: 'PRINCIPAL',
      classification: 'PRINCIPAL_PREPAYMENT',
      principalStrategy: 'REDUCE_TERM'
    }))).toBe('Capital · plazo');
    expect(paymentListTypeLabel(buildPayment({
      paymentType: 'PRINCIPAL',
      classification: 'PRINCIPAL_PREPAYMENT',
      principalStrategy: 'REDUCE_PAYMENT'
    }))).toBe('Capital · cuota');
    expect(receiptClassificationLabel('PRINCIPAL_PREPAYMENT'))
      .toBe('Abono anticipado a capital');
    expect(paymentConfirmationDescription('INSTALLMENT', null))
      .toBe('Pago de cuota pendiente');
    expect(paymentConfirmationDescription('PRINCIPAL', 'REDUCE_TERM'))
      .toBe('Abono a capital para reducir la cantidad de cuotas');
  });

  it('presenta cuotas según la fecha operativa recibida del backend', () => {
    const paid = buildInstallment({ status: 'PAID' });
    const overdue = buildInstallment({
      id: 'installment-overdue',
      installmentNumber: 2,
      status: 'PARTIAL',
      isOverdue: true
    });
    const dueToday = buildInstallment({
      id: 'installment-today',
      installmentNumber: 3,
      status: 'PARTIAL',
      dueDate: '2026-07-30T00:00:00.000Z'
    });
    const pending = buildInstallment({
      id: 'installment-pending',
      installmentNumber: 4,
      status: 'PENDING'
    });
    const detail = { installments: [paid, overdue, dueToday, pending] };

    expect(pendingLoanInstallments(detail)).toEqual([
      overdue,
      dueToday,
      pending
    ]);
    expect(nextPendingLoanInstallment(detail)).toBe(overdue);
    expect(installmentPaymentStatusLabel(overdue, '2026-07-30'))
      .toBe('VENCIDA');
    expect(installmentPaymentStatusLabel(dueToday, '2026-07-30'))
      .toBe('VENCE HOY');
    expect(installmentPaymentStatusLabel(pending, '2026-07-30'))
      .toBe('PENDIENTE');
  });

  it('bloquea abonos con prioridad para una cuota parcial', () => {
    const overdue = buildInstallment({
      installmentNumber: 2,
      isOverdue: true
    });
    const partial = buildInstallment({
      installmentNumber: 3,
      status: 'PARTIAL'
    });

    expect(principalPaymentBlockMessage(
      'INSTALLMENT',
      { installments: [overdue, partial] }
    )).toBe('');
    expect(principalPaymentBlockMessage(
      'PRINCIPAL',
      { installments: [overdue, partial] }
    )).toContain('La cuota #3 tiene un pago parcial.');
    expect(principalPaymentBlockMessage(
      'PRINCIPAL',
      { installments: [overdue] }
    )).toContain('La cuota #2 está vencida.');
  });

  it('valida jornada, evidencia y capital en el mismo orden', () => {
    const form = createEmptyPaymentForm({
      idempotencyKey: 'idem-1',
      deviceId: 'device-1'
    });
    form.paymentType = 'PRINCIPAL';
    const requirements = {
      cashSessionRequired: true,
      evidenceRequired: true,
      principalBlockMessage: 'Abono bloqueado.'
    };

    expect(paymentRequirementMessage(form, requirements))
      .toContain('jornada de caja');
    form.cashSessionId = 'cash-session-1';
    expect(paymentRequirementMessage(form, requirements))
      .toContain('requiere una evidencia');
    form.evidenceIds = ['evidence-1'];
    expect(paymentRequirementMessage(form, requirements))
      .toBe('Abono bloqueado.');
    requirements.principalBlockMessage = '';
    expect(paymentRequirementMessage(form, requirements)).toBe('');
  });

  it('prioriza errores de campo, globales, mensaje y fallback', () => {
    expect(paymentErrorMessage({
      error: {
        errors: {
          amount: ['', 'Monto inválido.'],
          method: ['Método inválido.']
        },
        globalErrors: ['Error global.'],
        message: 'Error general.'
      }
    })).toBe('Monto inválido.');
    expect(paymentErrorMessage({
      error: { errors: {}, globalErrors: ['', 'Error global.'] }
    })).toBe('Error global.');
    expect(paymentErrorMessage({ error: { message: 'Error general.' } }))
      .toBe('Error general.');
    expect(paymentErrorMessage(null)).toBe('No pudimos registrar el pago.');
    expect(apiErrorMessage(
      { error: { message: 'No autorizado.' } },
      'Fallback.'
    )).toBe('No autorizado.');
    expect(apiErrorMessage({ error: { message: 403 } }, 'Fallback.'))
      .toBe('Fallback.');
  });

  it('agrupa solo pagos confirmados y usa la marca operativa del backend', () => {
    const payments = [
      buildPayment({ amount: 100, currency: 'USD', isOperationalToday: true }),
      buildPayment({
        id: 'payment-2',
        amount: 50,
        currency: 'DOP',
        isOperationalToday: false
      }),
      buildPayment({
        id: 'payment-3',
        amount: 25,
        currency: 'USD',
        isOperationalToday: true
      }),
      buildPayment({
        id: 'payment-4',
        amount: 1000,
        currency: 'DOP',
        status: 'VOIDED',
        isOperationalToday: true
      })
    ];

    expect(confirmedPaymentTotals(payments)).toEqual([
      { currency: 'DOP', amount: 50 },
      { currency: 'USD', amount: 125 }
    ]);
    expect(operationalTodayPaymentTotals(payments)).toEqual([
      { currency: 'USD', amount: 125 }
    ]);
    expect(paymentReceiptCount(payments)).toBe(4);
  });

  it('escapa HTML sin efectos del navegador', () => {
    // La exportacion de pagos la resuelve el servidor: con 25 filas en
    // pantalla, un CSV armado en el navegador seria un archivo incompleto
    // llamado «pagos». El escape sigue haciendo falta para lo que se pinta.
    expect(escapeHtml('<b title="x">A&B</b>'))
      .toBe('&lt;b title=&quot;x&quot;&gt;A&amp;B&lt;/b&gt;');
  });

  it('un error de validación por campo dice qué hacer, nunca «Required»', () => {
    expect(paymentFieldErrorMessage('amount', 'Required')).toBe('Indica el monto recibido: debe ser mayor que cero.');
    expect(paymentFieldErrorMessage('loanId', 'Invalid uuid')).toBe('Selecciona el préstamo al que se aplica el pago.');
    expect(paymentFieldErrorMessage('cashSessionId', 'Expected string, received null')).toBe('Selecciona la jornada de caja en la que entra este cobro.');
    // Un mensaje concreto del servidor manda sobre la traducción.
    expect(paymentFieldErrorMessage('amount', 'El pago supera el saldo pendiente de 500.00.')).toBe('El pago supera el saldo pendiente de 500.00.');
    // Un campo sin traducción se nombra por su etiqueta, no por su nombre técnico.
    expect(paymentFieldErrorMessage('notes', 'Invalid')).toBe('Revisa el campo «Notas».');
    expect(paymentErrorMessage({ error: { code: 'VALIDATION_ERROR', errors: { amount: ['Required'] }, message: 'Datos inválidos' } }))
      .toBe('Indica el monto recibido: debe ser mayor que cero.');
  });

  it('el resumen de confirmación lee cliente, préstamo, cuota, reparto, total y forma de pago del servidor', () => {
    const form = createEmptyPaymentForm({ idempotencyKey: 'k', deviceId: 'd' });
    form.loanId = 'loan-1';
    form.amount = 4000;
    form.method = 'CASH';
    const rows = paymentConfirmationSummary({
      form,
      preview: {
        loanId: 'loan-1', loanNumber: 'PR-000123', clientName: 'Juan Pérez', currency: 'DOP', operationalDate: '2026-09-18',
        amount: 4000, paymentType: 'INSTALLMENT',
        allocation: { capital: 2500, interest: 1200, lateFee: 300, charges: 0, other: 0 },
        balanceBefore: 12000, balanceAfter: 8000, balanceAfterFinal: true, installmentsSettled: 1, installmentsTouched: 1,
        overdueInstallmentsAfter: 0, nextPaymentDate: null, nextPaymentAmount: null, reschedules: false, blockers: []
      },
      clientName: 'Juan Pérez', loanNumber: 'PR-000123', currency: 'DOP',
      dueContext: {
        loanId: 'loan-1', currency: 'DOP', loanStatus: 'DISBURSED', operationalDate: '2026-09-18', balance: 12000,
        kind: 'OVERDUE', amount: 4000, breakdown: { installmentsAmount: 3700, lateFeeAmount: 300, chargesAmount: 0 },
        installments: [{ id: 'i1', installmentNumber: 3, dueDate: '2026-09-01', outstandingAmount: 3700, lateFeeAmount: 300, settlementAmount: 4000 }]
      },
      cashSessionLabel: 'Caja 02 · Sucursal Principal'
    });
    expect(rows.map((row) => row.label)).toEqual([
      'Cliente', 'Préstamo', 'Saldo actual', 'Cuota', 'Capital', 'Interés', 'Mora', 'Saldo después',
      'Total a recibir', 'Forma de pago', 'Jornada'
    ]);
    expect(rows.find((row) => row.label === 'Cuota')?.value).toBe('#3 · vence 2026-09-01');
    expect(rows.find((row) => row.label === 'Mora')?.value).toBe('RD$ 300.00');
    expect(rows.find((row) => row.label === 'Total a recibir')).toEqual({ label: 'Total a recibir', value: 'RD$ 4,000.00', emphasis: true });
    expect(rows.find((row) => row.label === 'Forma de pago')?.value).toBe('Efectivo');

    // Sin resumen del servidor no se inventa el reparto: solo lo que se sabe.
    form.paymentType = 'PRINCIPAL';
    form.principalStrategy = 'REDUCE_PAYMENT';
    form.method = 'TRANSFER';
    form.reference = 'TRF-77';
    const bare = paymentConfirmationSummary({ form, preview: null, clientName: 'Juan Pérez', loanNumber: 'PR-000123', currency: 'DOP', dueContext: null, cashSessionLabel: '' });
    expect(bare.map((row) => row.label)).toEqual(['Cliente', 'Préstamo', 'Abono a capital', 'Total a recibir', 'Forma de pago', 'Referencia']);
    expect(bare.find((row) => row.label === 'Abono a capital')?.value).toBe('Reduce el monto de cada cuota');
  });

});

function buildPayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 'payment-1',
    receiptNumber: 'REC-001',
    amount: 100,
    currency: 'DOP',
    paymentDate: '2026-07-30T18:05:00.000Z',
    method: 'CASH',
    paymentType: 'INSTALLMENT',
    loanId: 'loan-1',
    loanNumber: 'PRE-001',
    clientName: 'Ana Pérez',
    receivedBy: 'Caja 1',
    status: 'CONFIRMED',
    classification: 'INSTALLMENT_REGULAR',
    operationalDate: '2026-07-30',
    isOperationalToday: true,
    balanceBefore: 1000,
    balanceAfter: 900,
    hasReceipt: true,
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
    principal: 1000,
    annualInterestRate: 12,
    installmentCount: 12,
    frequency: 'MONTHLY',
    totalPayable: 1100,
    totalInterest: 100,
    amountPaid: 100,
    balance: 1000,
    status: 'DISBURSED',
    ...overrides
  };
}

function buildInstallment(overrides: Partial<Installment> = {}): Installment {
  return {
    id: 'installment-1',
    installmentNumber: 1,
    dueDate: '2026-08-30',
    principalAmount: 90,
    interestAmount: 10,
    totalAmount: 100,
    paidAmount: 0,
    remainingAmount: 100,
    balanceAfter: 900,
    status: 'PENDING',
    isOverdue: false,
    ...overrides
  };
}
