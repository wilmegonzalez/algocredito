import { TestBed } from '@angular/core/testing';
import { createEmptyPaymentForm } from '../domain/payments-page.logic';
import type { LoanDetail } from '../../loans/models/loans.models';
import type { PaymentDueContext } from '../models/payments.models';
import { PaymentFormDialogComponent } from './payment-form-dialog.component';

describe('formulario de pago · modalidades del pago de cuotas', () => {
  /*
   * Las modalidades del pago de cuotas son formas de elegir el monto: cada
   * importe sale del acumulado que da el servidor, y la pantalla no habla
   * de «servidor» ni de cálculos internos a quien cobra.
   */
  it('ofrece las modalidades con el importe acumulado del servidor', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentFormDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentFormDialogComponent);
    configurePaymentForm(fixture);
    fixture.componentInstance.model.loanId = 'loan-1';
    fixture.componentInstance.model.paymentType = 'INSTALLMENT';
    fixture.componentRef.setInput('dueContext', overdueContext());
    fixture.componentRef.setInput('selectedLoanDetail', loanDetail());
    fixture.componentRef.setInput('installmentSelection', { kind: 'INSTALLMENTS', count: 1 });
    fixture.detectChanges();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const texto = (element.textContent ?? '').replace(/\s+/g, ' ');
    const opciones = element.querySelectorAll('.amount-options [role="radio"]');

    expect(opciones.length).toBe(3);
    expect(texto).toContain('Cuota más antigua');
    expect(texto).toContain('1,557.00');
    expect(texto).toContain('Varias cuotas');
    expect(texto).toContain('3,103.42');
    expect(texto).toContain('Todo lo vencido');
    expect(texto).toContain('6,174.17');
    expect(texto).toContain('Otro importe');
    expect(opciones[0]?.getAttribute('aria-checked')).toBe('true');
    expect(texto).not.toContain('Importe calculado por el servidor');
    expect(texto).not.toContain('servidor');

    const emitidas: unknown[] = [];
    fixture.componentInstance.installmentSelectionChanged
      .subscribe((value) => emitidas.push(value));
    (opciones[1] as HTMLButtonElement).click();
    (opciones[2] as HTMLButtonElement).click();
    const varias = element.querySelector('select[name="installmentCount"]') as HTMLSelectElement;
    varias.value = varias.options[1]!.value;
    varias.dispatchEvent(new Event('change'));
    expect(emitidas).toEqual([
      { kind: 'INSTALLMENTS', count: 4 },
      { kind: 'CUSTOM' },
      { kind: 'INSTALLMENTS', count: 3 }
    ]);
  });

  it('con una sola cuota exigible ofrece la cuota y otro importe', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentFormDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentFormDialogComponent);
    configurePaymentForm(fixture);
    fixture.componentInstance.model.loanId = 'loan-1';
    fixture.componentInstance.model.paymentType = 'INSTALLMENT';
    const context = overdueContext();
    fixture.componentRef.setInput('dueContext', {
      ...context, kind: 'DUE_TODAY', amount: 1557,
      installments: context.installments.slice(0, 1)
    });
    fixture.componentRef.setInput('selectedLoanDetail', loanDetail());
    fixture.componentRef.setInput('installmentSelection', { kind: 'INSTALLMENTS', count: 1 });
    fixture.detectChanges();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const texto = (element.textContent ?? '').replace(/\s+/g, ' ');

    expect(element.querySelectorAll('.amount-options [role="radio"]').length).toBe(2);
    expect(texto).toContain('Cuota pendiente');
    expect(texto).toContain('Total de la cuota con su mora');
    expect(element.querySelector('select[name="installmentCount"]')).toBeNull();
  });

  it('abonar a capital no ofrece modalidades de cuotas', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentFormDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentFormDialogComponent);
    configurePaymentForm(fixture);
    fixture.componentInstance.model.loanId = 'loan-1';
    fixture.componentInstance.model.paymentType = 'PRINCIPAL';
    fixture.componentRef.setInput('dueContext', overdueContext());
    fixture.componentRef.setInput('selectedLoanDetail', loanDetail());
    fixture.detectChanges();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('.amount-options')).toBeNull();
  });
});

function configurePaymentForm(
  fixture: ReturnType<typeof TestBed.createComponent<PaymentFormDialogComponent>>
): void {
  fixture.componentRef.setInput('model', createEmptyPaymentForm({
    idempotencyKey: 'idem-1',
    deviceId: 'device-1'
  }));
  fixture.componentRef.setInput('loans', [{
    id: 'loan-1', loanNumber: 'PRE-001', clientId: 'client-1',
    clientName: 'Ana Martínez', currency: 'DOP', principal: 1000,
    annualInterestRate: 20, installmentCount: 2, frequency: 'MONTHLY',
    totalPayable: 1100, totalInterest: 100, amountPaid: 100,
    balance: 1000, status: 'DISBURSED'
  }]);
  fixture.componentRef.setInput('collectors', []);
  fixture.componentRef.setInput('selectedLoanDetail', null);
  fixture.componentRef.setInput('dueContext', null);
  fixture.componentRef.setInput('eligibleCash', null);
  fixture.componentRef.setInput('loadingLoanDetail', false);
  fixture.componentRef.setInput('loadingCashContext', false);
  fixture.componentRef.setInput('uploadingEvidence', false);
  fixture.componentRef.setInput('saving', false);
  fixture.componentRef.setInput('error', '');
  fixture.componentRef.setInput('allowPrincipalPrepayments', true);
  fixture.componentRef.setInput('principalBlockMessage', '');
  fixture.componentRef.setInput('defaultCurrency', 'DOP');
}

/** Detalle mínimo: el bloque de cobro solo se pinta con el préstamo cargado. */
function loanDetail(): LoanDetail {
  return {
    id: 'loan-1', loanNumber: 'PRE-001', currency: 'DOP', status: 'DISBURSED',
    principalRemaining: 6000, operationalDate: '2026-06-01', installments: []
  } as unknown as LoanDetail;
}

/** Préstamo con cuatro cuotas vencidas; cifras del acumulado del servidor. */
function overdueContext(): PaymentDueContext {
  const cuota = (n: number, outstanding: number, lateFee: number, cumulative: number) => ({
    id: `inst-${n}`, installmentNumber: n, dueDate: `2026-0${n}-01`,
    outstandingAmount: outstanding, lateFeeAmount: lateFee,
    settlementAmount: Number((outstanding + lateFee).toFixed(2)),
    cumulativeSettlementAmount: cumulative
  });
  return {
    loanId: 'loan-1', currency: 'DOP', loanStatus: 'DISBURSED',
    operationalDate: '2026-06-01', balance: 9000, kind: 'OVERDUE', amount: 6174.17,
    breakdown: { installmentsAmount: 6125.28, lateFeeAmount: 48.89, chargesAmount: 0 },
    installments: [
      cuota(2, 1531.32, 25.68, 1557),
      cuota(3, 1531.32, 15.1, 3103.42),
      cuota(4, 1531.32, 4.53, 4639.27),
      cuota(5, 1531.32, 3.58, 6174.17)
    ]
  };
}

