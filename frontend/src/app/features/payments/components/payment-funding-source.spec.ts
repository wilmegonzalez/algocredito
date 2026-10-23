import { TestBed } from '@angular/core/testing';
import type { NgForm } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import type { AccountLoanPayment, LoanPaymentContext } from '../../accounts/accounts.models';
import { AccountsApi } from '../../accounts/accounts-api.service';
import { CashApiService } from '../../cash/data-access/cash-api.service';
import { CollectionGoalsApiService } from '../../collection-goals/data-access/collection-goals-api.service';
import { LoansApiService } from '../../loans/data-access/loans-api.service';
import { BrandService } from '../../../core/brand.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { DenominationsApiService } from '../../../shared/data-access/denominations-api.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { PaymentReceiptPrinterService } from '../application/payment-receipt-printer.service';
import { PaymentsApiService } from '../data-access/payments-api.service';
import type { Payment, PaymentDueContext, PaymentPreview, PaymentsPage as PaymentsResult } from '../models/payments.models';
import { createEmptyAccountFunding } from '../domain/account-funding';
import { createEmptyPaymentForm } from '../domain/payments-page.logic';
import { PaymentsPage } from '../pages/payments.page';
import { PaymentFormDialogComponent } from './payment-form-dialog.component';

/*
 * Fuente de pago (170). La cuenta del cliente es otra fuente de los mismos
 * fondos, no otro cobro: solo aparece con las cuentas del servidor, oculta el
 * método y la Caja, pide la autorización presencial del titular y envía el pago
 * a Cuentas, que usa el cobro canónico. Sin contexto, el formulario es el de siempre.
 */
function accountContext(overrides: Partial<LoanPaymentContext> = {}): LoanPaymentContext {
  return {
    loanId: 'loan-1', loanNumber: 'PRE-001', currency: 'DOP', clientId: 'client-1', holderIdentified: true,
    commercialAvailable: true, loanPayable: true, canRequest: true,
    accounts: [
      { accountId: 'a-1', accountNumber: 'AHO-000001', productName: 'Ahorro a la vista', currency: 'DOP', branchName: 'Principal',
        status: 'ACTIVE', restriction: 'NONE', availableBalance: '10000.00', approvalThreshold: '7000.00', eligible: true, reasons: [] },
      { accountId: 'a-2', accountNumber: 'AHO-000002', productName: 'Ahorro a la vista', currency: 'DOP', branchName: 'Principal',
        status: 'ACTIVE', restriction: 'NO_DEBITS', availableBalance: '300.00', approvalThreshold: null, eligible: false, reasons: ['RESTRICTED'] }
    ],
    ...overrides
  };
}

describe('Fuente de pago · formulario', () => {
  async function render(context: LoanPaymentContext | null, source: 'METHOD' | 'ACCOUNT' = 'METHOD') {
    await TestBed.configureTestingModule({ imports: [PaymentFormDialogComponent] }).compileComponents();
    const fixture = TestBed.createComponent(PaymentFormDialogComponent);
    const model = { ...createEmptyPaymentForm({ idempotencyKey: 'k', deviceId: 'd' }), loanId: 'loan-1', amount: 6000 };
    const inputs: Record<string, unknown> = {
      model, loans: [], collectors: [], selectedLoanDetail: null, dueContext: null, eligibleCash: null,
      loadingLoanDetail: false, loadingCashContext: false, uploadingEvidence: false, saving: false, error: '',
      allowPrincipalPrepayments: true, principalBlockMessage: '', defaultCurrency: 'DOP', mode: 'FULL',
      quickModeAvailable: false, quickModeUnavailableReason: '', preview: null, previewLoading: false,
      fundingSource: source, accountContext: context, accountFunding: createEmptyAccountFunding('key-1')
    };
    Object.entries(inputs).forEach(([name, value]) => fixture.componentRef.setInput(name, value));
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    return fixture;
  }

  it('sin cuentas del servidor no ofrece la fuente y conserva el método de siempre', async () => {
    const fixture = await render(null);
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.funding-source')).toBeNull();
    expect(element.querySelector('select[name="method"]')).not.toBeNull();
    expect(element.textContent).not.toContain('Cuenta del cliente');
  });

  it('sin permiso o sin llave comercial no ofrece la fuente aunque haya cuentas', async () => {
    const fixture = await render(accountContext({ canRequest: false }));
    expect((fixture.nativeElement as HTMLElement).querySelector('.funding-source')).toBeNull();
  });

  it('con cuentas ofrece la fuente y emite la elección', async () => {
    const fixture = await render(accountContext());
    const element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain('FUENTE DE PAGO');
    const chosen = jasmine.createSpy('source');
    fixture.componentInstance.fundingSourceChanged.subscribe(chosen);
    (element.querySelector('[data-funding="ACCOUNT"]') as HTMLButtonElement).click();
    expect(chosen).toHaveBeenCalledOnceWith('ACCOUNT');
  });

  it('pagando con cuenta oculta método y Caja, muestra cuentas y exige la autorización del titular', async () => {
    const fixture = await render(accountContext(), 'ACCOUNT');
    const element = fixture.nativeElement as HTMLElement;
    const component = fixture.componentInstance;
    expect(element.querySelector('select[name="method"]')).toBeNull();
    expect(element.querySelector('select[name="cashSessionId"]')).toBeNull();
    expect(element.textContent).toContain('Cuenta y autorización del titular');
    expect(element.textContent).toContain('AHO-000001');
    expect(element.textContent).toContain('10,000.00');
    const restricted = element.querySelector('[data-account="AHO-000002"]') as HTMLButtonElement;
    expect(restricted.disabled).toBeTrue();
    expect(restricted.textContent).toContain('restricción de débitos');
    expect(component.methodLabel).toBe('Débito a cuenta del cliente');
    expect(component.physicalCashRequired).toBeFalse();
    const submit = element.querySelector('.modal-actions .button.primary') as HTMLButtonElement;
    expect(component.accountRequirement).toContain('Selecciona la cuenta');
    expect(submit.disabled).toBeTrue();

    const accountChosen = jasmine.createSpy('account');
    component.fundingAccountChanged.subscribe(accountChosen);
    (element.querySelector('[data-account="AHO-000001"]') as HTMLButtonElement).click();
    expect(accountChosen).toHaveBeenCalledOnceWith('a-1');
    component.accountFunding!.accountId = 'a-1';
    fixture.detectChanges();
    expect(component.accountRequirement).toContain('identidad');
    component.accountFunding!.identityVerified = true;
    component.accountFunding!.authorizationReference = 'FORM-0001';
    fixture.detectChanges();
    expect(component.accountRequirement).toBe('');
    // Desde el umbral del producto queda como solicitud que aprueba otra persona.
    fixture.componentRef.setInput('model', { ...component.model, amount: 7000 }); fixture.detectChanges();
    expect(element.textContent).toContain('otra persona debe aprobarlo');
  });
});

describe('Fuente de pago · página', () => {
  function created(patch: Partial<AccountLoanPayment> = {}): AccountLoanPayment {
    return {
      id: 'lp-1', accountId: 'a-1', accountNumber: 'AHO-000001', loanId: 'loan-1', loanNumber: 'PRE-001', clientId: 'client-1',
      status: 'EXECUTED', paymentId: 'payment-1', receiptNumber: 'REC-2026-000001', voucherNumber: 'MOV-2026-000001',
      ...patch
    } as AccountLoanPayment;
  }

  async function setup(permissions: string[], context: LoanPaymentContext | null = accountContext()) {
    const accountsApi = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['loanPaymentContext', 'createLoanPayment']);
    accountsApi.loanPaymentContext.and.returnValue(of(context!));
    accountsApi.createLoanPayment.and.returnValue(of(created()));
    const paymentsApi = jasmine.createSpyObj<PaymentsApiService>('PaymentsApiService',
      ['createPayment', 'dueContext', 'payments', 'paymentReceipt', 'paymentReceiptHtml']);
    paymentsApi.payments.and.returnValue(of({ items: [], total: 0, page: 1, limit: 1 } as unknown as PaymentsResult));
    paymentsApi.dueContext.and.returnValue(of({ loanId: 'loan-1', currency: 'DOP', loanStatus: 'DISBURSED', operationalDate: '2026-10-22',
      balance: 12000, kind: 'DUE_TODAY', amount: 6000, breakdown: { installmentsAmount: 6000, lateFeeAmount: 0, chargesAmount: 0 },
      installments: [] } as PaymentDueContext));
    const toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'info', 'error']);
    const confirmation = jasmine.createSpyObj<ConfirmationService>('ConfirmationService', ['ask']);
    confirmation.ask.and.resolveTo(true);
    await TestBed.configureTestingModule({ imports: [PaymentsPage], providers: [
      ...[CollectionGoalsApiService, BrowserFileService, BrandService, OperationalContextService, PaymentReceiptPrinterService,
        Router, DenominationsApiService].map((provide) => ({ provide, useValue: {} })),
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
      { provide: SessionService, useValue: {
        session: () => ({ organization: { currency: 'DOP', policies: { allowPrincipalPrepayments: true } } }),
        hasPermission: (key: string) => permissions.includes(key)
      } },
      { provide: LoansApiService, useValue: { loanDetail: () => of(null), activeLoans: () => of({ items: [], total: 0 }) } },
      { provide: CashApiService, useValue: { eligibleCashSessions: () => of({ items: [], sessionRequired: false, canOperateDirect: true }) } },
      { provide: PaymentsApiService, useValue: paymentsApi },
      { provide: AccountsApi, useValue: accountsApi },
      { provide: ToastService, useValue: toast },
      { provide: ConfirmationService, useValue: confirmation }
    ] }).overrideComponent(PaymentsPage, { set: { template: '', imports: [] } }).compileComponents();
    const page = TestBed.createComponent(PaymentsPage).componentInstance;
    spyOn(page, 'ngOnInit').and.stub();
    spyOn(page as unknown as { loadLoans(): void }, 'loadLoans').and.stub();
    page.model.loanId = 'loan-1';
    page.model.amount = 6000;
    page.model.paymentType = 'INSTALLMENT';
    // Cierre 2H: lo que el cajero revisó con el titular, con la huella que calcula el servidor.
    page.paymentPreview = { loanId: 'loan-1', loanNumber: 'PRE-001', clientName: 'Ana Titular', currency: 'DOP',
      operationalDate: '2026-10-22', amount: 6000, paymentType: 'INSTALLMENT',
      allocation: { capital: 6000, interest: 0, lateFee: 0, charges: 0, other: 0 }, balanceBefore: 12000, balanceAfter: 6000,
      balanceAfterFinal: true, installmentsSettled: 1, installmentsTouched: 1, overdueInstallmentsAfter: 0,
      nextPaymentDate: '2026-11-22', nextPaymentAmount: 6000, reschedules: false, blockers: [],
      intentToken: INTENT, intentTargets: [{ installmentNumber: 1, amount: '6000.00', newStatus: 'PAID' }] } satisfies PaymentPreview;
    return { page, accountsApi, paymentsApi, toast };
  }

  const form = { invalid: false, control: { markAllAsTouched() {} } } as unknown as NgForm;
  const INTENT = 'c'.repeat(64);

  it('sin permiso de Cuentas no consulta cuentas y el cobro sigue siendo el de siempre', async () => {
    const { page, accountsApi } = await setup(['payments.create']);
    (page as unknown as { loadAccountContext(id: string): void }).loadAccountContext('loan-1');
    expect(accountsApi.loanPaymentContext).not.toHaveBeenCalled();
    page.setFundingSource('ACCOUNT');
    expect(page.fundingSource).toBe('METHOD');
  });

  it('si Cuentas no responde el formulario no se bloquea', async () => {
    const { page, accountsApi } = await setup(['payments.create', 'accounts.loan-payments.create']);
    accountsApi.loanPaymentContext.and.returnValue(throwError(() => new Error('Cuentas no disponible')));
    (page as unknown as { loadAccountContext(id: string): void }).loadAccountContext('loan-1');
    expect(page.accountContext).toBeNull();
    page.setFundingSource('ACCOUNT');
    expect(page.fundingSource).toBe('METHOD');
  });

  it('paga con la cuenta: envía a Cuentas, nunca al cobro en efectivo, y conserva la clave al reintentar', async () => {
    const { page, accountsApi, paymentsApi, toast } = await setup(['payments.create', 'accounts.loan-payments.create']);
    (page as unknown as { loadAccountContext(id: string): void }).loadAccountContext('loan-1');
    page.setFundingSource('ACCOUNT');
    expect(page.accountFunding.accountId).toBe('a-1');
    // Sin la autorización del titular no se envía nada.
    await page.save(form);
    expect(page.error).toContain('identidad');
    expect(accountsApi.createLoanPayment).not.toHaveBeenCalled();

    page.accountFunding.identityVerified = true;
    page.accountFunding.authorizationReference = 'FORM-0001';
    const key = page.accountFunding.idempotencyKey;
    accountsApi.createLoanPayment.and.returnValue(of(created({ status: 'PENDING', paymentId: null, receiptNumber: null, voucherNumber: null })));
    await page.save(form);
    expect(paymentsApi.createPayment).not.toHaveBeenCalled();
    expect(accountsApi.createLoanPayment).toHaveBeenCalledOnceWith('a-1', jasmine.objectContaining({
      loanId: 'loan-1', amount: '6000.00', paymentType: 'INSTALLMENT', idempotencyKey: key, expectedIntent: INTENT,
      authorization: { identityVerified: true, method: 'SIGNED_FORM', reference: 'FORM-0001', notes: null }
    }));
    const body = accountsApi.createLoanPayment.calls.mostRecent().args[1] as unknown as Record<string, unknown>;
    expect(body['method']).toBeUndefined();
    expect(body['cashSessionId']).toBeUndefined();
    expect(toast.info).toHaveBeenCalledWith(jasmine.stringContaining('otra persona debe aprobarla'));
  });

  it('un pago ejecutado anuncia el REC y el MOV y abre el recibo', async () => {
    const { page, paymentsApi, toast } = await setup(['payments.create', 'accounts.loan-payments.create']);
    (page as unknown as { loadAccountContext(id: string): void }).loadAccountContext('loan-1');
    page.setFundingSource('ACCOUNT');
    page.accountFunding.identityVerified = true;
    page.accountFunding.authorizationReference = 'FORM-0002';
    const receipt = { id: 'payment-1', receiptNumber: 'REC-2026-000001' };
    paymentsApi.payments.and.returnValue(of({ items: [receipt as unknown as Payment], total: 1, page: 1, limit: 1 } as unknown as PaymentsResult));
    const open = spyOn(page, 'openReceipt').and.stub();
    await page.save(form);
    expect(toast.success).toHaveBeenCalledWith(jasmine.stringMatching(/REC-2026-000001.*MOV-2026-000001/));
    expect(paymentsApi.payments).toHaveBeenCalledWith('REC-2026-000001', 1, 1);
    expect(open).toHaveBeenCalledOnceWith(receipt as unknown as Payment);
    expect(page.fundingSource).toBe('METHOD');
  });

  it('2H-01: sin el resumen vigente de este importe no confirma; pide revisarlo', async () => {
    const { page, accountsApi } = await setup(['payments.create', 'accounts.loan-payments.create']);
    (page as unknown as { loadAccountContext(id: string): void }).loadAccountContext('loan-1');
    page.setFundingSource('ACCOUNT');
    page.accountFunding.identityVerified = true;
    page.accountFunding.authorizationReference = 'FORM-0003';
    page.model.amount = 6500; // el resumen era de 6000
    await page.save(form);
    expect(accountsApi.createLoanPayment).not.toHaveBeenCalled();
    expect(page.error).toContain('Revisa el resumen');
    page.paymentPreviewLoading = true;
    page.model.amount = 6000;
    await page.save(form);
    expect(accountsApi.createLoanPayment).not.toHaveBeenCalled();
    expect(page.error).toContain('Espera el resumen');
  });

  it('2H-01: un 409 de intención no registra, explica qué cambió y no reenvía solo', async () => {
    const { page, accountsApi } = await setup(['payments.create', 'accounts.loan-payments.create']);
    (page as unknown as { loadAccountContext(id: string): void }).loadAccountContext('loan-1');
    page.setFundingSource('ACCOUNT');
    page.accountFunding.identityVerified = true;
    page.accountFunding.authorizationReference = 'FORM-0004';
    accountsApi.createLoanPayment.and.returnValue(throwError(() => new HttpErrorResponse({ status: 409, error: {
      code: 'PAYMENT_INTENT_STALE', message: 'El estado del préstamo cambió desde que revisaste el pago.',
      details: { current: { operationalDate: '2026-10-22', balance: '3000.00',
        targets: [{ installmentNumber: 2, amount: '6000.00', newStatus: 'PAID' }] } } } })));
    await page.save(form);
    expect(accountsApi.createLoanPayment).toHaveBeenCalledTimes(1);
    expect(page.intentChange).toContain('Revisaste: cuota 1 completa');
    expect(page.intentChange).toContain('iría a: cuota 2 completa');
    expect(page.intentChange).toContain('No se registró nada');
    expect(page.accountFunding.authorizationReference).toBe('FORM-0004', 'el formulario conserva lo escrito');
  });
});

describe('2H-02 · aviso de débito automático en el cobro', () => {
  it('avisa sin bloquear cuando el préstamo tiene un mandato activo', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentFormDialogComponent] }).compileComponents();
    const fixture = TestBed.createComponent(PaymentFormDialogComponent);
    const due = { loanId: 'loan-1', currency: 'DOP', loanStatus: 'DISBURSED', operationalDate: '2026-10-22', balance: 6000,
      kind: 'DUE_TODAY', amount: 3000, breakdown: { installmentsAmount: 3000, lateFeeAmount: 0, chargesAmount: 0 }, installments: [],
      autoDebit: { active: true, pendingExecution: true, lastChargedOn: '2026-09-22' } } as unknown as PaymentDueContext;
    for (const [key, value] of Object.entries({ model: createEmptyPaymentForm({ idempotencyKey: 'k', deviceId: 'd' }), loans: [],
      collectors: [], selectedLoanDetail: null, dueContext: due, eligibleCash: null, loadingLoanDetail: false, loadingCashContext: false,
      uploadingEvidence: false, saving: false, error: '', allowPrincipalPrepayments: true, principalBlockMessage: '', defaultCurrency: 'DOP',
      mode: 'FULL', quickModeAvailable: false, quickModeUnavailableReason: '', preview: null, previewLoading: false })) {
      fixture.componentRef.setInput(key, value);
    }
    fixture.detectChanges();
    const notice = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="payment-autodebit-notice"]');
    expect(notice?.textContent).toContain('Este préstamo tiene un débito automático activo');
    expect(notice?.textContent).toContain('Comprueba los pagos recientes');
    expect(notice?.textContent).toContain('programado o en reintento');
    expect(notice?.textContent).not.toMatch(/AHO-|cuenta \d/);
    fixture.componentRef.setInput('dueContext', { ...due, autoDebit: { active: false, pendingExecution: false, lastChargedOn: null } });
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="payment-autodebit-notice"]')).toBeNull();
    fixture.componentRef.setInput('intentChange', 'El préstamo cambió desde que revisaste el pago.');
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="payment-intent-change"]')?.textContent)
      .toContain('El préstamo cambió');
  });
});
