import { TestBed } from '@angular/core/testing';
import type { NgForm } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { of } from 'rxjs';
import { PaymentsPage } from './payments.page';
import { CashApiService } from '../../cash/data-access/cash-api.service';
import { DenominationsApiService } from '../../../shared/data-access/denominations-api.service';
import { CollectionGoalsApiService } from '../../collection-goals/data-access/collection-goals-api.service';
import { LoansApiService } from '../../loans/data-access/loans-api.service';
import { PaymentsApiService } from '../data-access/payments-api.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { BrandService } from '../../../core/brand.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { PaymentReceiptPrinterService } from '../application/payment-receipt-printer.service';
import type { PaymentDueContext, PaymentPreview } from '../models/payments.models';

/*
 * Cuánto cobrar en un pago de cuotas lo decide la página con los importes
 * acumulados del servidor. Elegir una modalidad pone ese importe; escribir
 * otro lo convierte en monto libre; abonar a capital no arrastra la
 * selección; y una previsualización que ya no completa lo prometido no se
 * confirma: se vuelve a pedir el contexto.
 */
describe('PaymentsPage · modalidades del pago de cuotas', () => {
  function context(): PaymentDueContext {
    const cuota = (n: number, outstanding: number, lateFee: number, cumulative: number) => ({
      id: `inst-${n}`, installmentNumber: n, dueDate: `2026-09-0${n}`,
      outstandingAmount: outstanding, lateFeeAmount: lateFee,
      settlementAmount: Number((outstanding + lateFee).toFixed(2)),
      cumulativeSettlementAmount: cumulative
    });
    return {
      loanId: 'loan-1', currency: 'DOP', loanStatus: 'DISBURSED', operationalDate: '2026-09-30',
      balance: 9000, kind: 'OVERDUE', amount: 4639.27,
      breakdown: { installmentsAmount: 4593.96, lateFeeAmount: 45.31, chargesAmount: 0 },
      installments: [
        cuota(4, 1531.32, 25.68, 1557),
        cuota(5, 1531.32, 15.1, 3103.42),
        cuota(6, 1531.32, 4.53, 4639.27)
      ]
    };
  }

  function preview(installmentsSettled: number): PaymentPreview {
    return {
      loanId: 'loan-1', loanNumber: 'PRE-001', clientName: 'Ana Martínez', currency: 'DOP',
      operationalDate: '2026-09-30', amount: 3103.42, paymentType: 'INSTALLMENT',
      allocation: { capital: 2000, interest: 1062.64, lateFee: 40.78, charges: 0, other: 0 },
      balanceBefore: 9045.31, balanceAfter: 5941.89, balanceAfterFinal: true,
      installmentsSettled, installmentsTouched: 2, overdueInstallmentsAfter: 1,
      nextPaymentDate: '2026-10-05', nextPaymentAmount: 1531.32, reschedules: false, blockers: []
    };
  }

  async function setup() {
    const dueContext = jasmine.createSpy('dueContext').and.returnValue(of(context()));
    await TestBed.configureTestingModule({ imports: [PaymentsPage], providers: [
      ...[CollectionGoalsApiService, LoansApiService, ConfirmationService, ToastService,
        BrowserFileService, BrandService, OperationalContextService, PaymentReceiptPrinterService,
        Router, DenominationsApiService].map((provide) => ({ provide, useValue: {} })),
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
      { provide: SessionService, useValue: { session: () => ({ organization: { currency: 'DOP', policies: { allowPrincipalPrepayments: true } } }) } },
      { provide: CashApiService, useValue: { eligibleCashSessions: () => of({ items: [], sessionRequired: false, canOperateDirect: true }) } },
      { provide: PaymentsApiService, useValue: { dueContext } }
    ] }).overrideComponent(PaymentsPage, { set: { template: '', imports: [] } }).compileComponents();
    const fixture = TestBed.createComponent(PaymentsPage);
    const page = fixture.componentInstance;
    spyOn(page, 'ngOnInit').and.stub();
    page.model.loanId = 'loan-1';
    page.model.method = 'TRANSFER';
    page.model.paymentType = 'INSTALLMENT';
    page.paymentDueContext = context();
    return { page, dueContext };
  }

  it('cada modalidad pone el importe acumulado del servidor', async () => {
    const { page } = await setup();
    page.usePendingInstallmentAmount();
    expect(page.installmentSelection).toEqual({ kind: 'INSTALLMENTS', count: 1 });
    expect(page.model.amount).toBe(1557);

    page.selectInstallments({ kind: 'INSTALLMENTS', count: 2 });
    expect(page.model.amount).toBe(3103.42);
    page.selectInstallments({ kind: 'INSTALLMENTS', count: 3 });
    expect(page.model.amount).toBe(4639.27);
    page.selectInstallments({ kind: 'CUSTOM' });
    expect(page.model.amount).toBeNull();
  });

  it('un importe escrito a mano solo cuenta como cuotas si coincide al centavo', async () => {
    const { page } = await setup();
    page.model.amount = 3103.41;
    page.amountChanged();
    expect(page.installmentSelection).toEqual({ kind: 'CUSTOM' });
    page.model.amount = 3103.42;
    page.amountChanged();
    expect(page.installmentSelection).toEqual({ kind: 'INSTALLMENTS', count: 2 });
    page.model.amount = 500;
    page.amountChanged();
    expect(page.installmentSelection).toEqual({ kind: 'CUSTOM' });
  });

  it('abonar a capital deja el monto libre y volver a cuotas propone la más antigua', async () => {
    const { page } = await setup();
    page.selectInstallments({ kind: 'INSTALLMENTS', count: 3 });
    page.setPaymentType('PRINCIPAL');
    expect(page.installmentSelection).toEqual({ kind: 'CUSTOM' });
    expect(page.model.amount).toBeNull();
    // Con abono a capital las modalidades de cuotas no cambian nada.
    page.selectInstallments({ kind: 'INSTALLMENTS', count: 2 });
    expect(page.model.amount).toBeNull();
    page.setPaymentType('INSTALLMENT');
    expect(page.installmentSelection).toEqual({ kind: 'INSTALLMENTS', count: 1 });
    expect(page.model.amount).toBe(1557);
  });

  it('no confirma un importe que ya no completa las cuotas elegidas', async () => {
    const { page, dueContext } = await setup();
    page.selectInstallments({ kind: 'INSTALLMENTS', count: 2 });
    page.paymentPreview = preview(1);
    // La mora creció: el contexto nuevo pide más por las mismas dos cuotas.
    const nuevo = context();
    nuevo.installments[0]!.cumulativeSettlementAmount = 1560;
    nuevo.installments[1]!.cumulativeSettlementAmount = 3106.42;
    dueContext.and.returnValue(of(nuevo));

    await page.save({ invalid: false, control: { markAllAsTouched() {} } } as unknown as NgForm);

    expect(page.error).toBe('El importe del préstamo cambió. Revisa el nuevo monto antes de confirmar.');
    expect(page.confirming).toBeFalse();
    expect(dueContext).toHaveBeenCalledOnceWith('loan-1');
    expect(page.installmentSelection).toEqual({ kind: 'INSTALLMENTS', count: 2 });
    expect(page.model.amount).toBe(3106.42);
  });
});
