import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ConfirmationService } from '../../core/confirmation.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { AccountFeesView, CustomerAccountDetail, FeeCharge, FeeTerms, ProductFeeTermsView } from './accounts.models';
import { AccountFeesComponent } from './components/account-fees.component';
import { ProductFeeTermsComponent } from './components/product-fee-terms.component';

/**
 * Comisión de mantenimiento mensual (188). El cobro lo hace solo el proceso
 * automático: la pantalla presenta lo que registró (cobrada, exenta por saldo,
 * no cobrada), reimprime comprobantes y pide o decide devoluciones. La tarifa
 * rige desde el primer día de un mes, la decide otra persona y cobrar exige
 * declarar la exención fiscal con su respaldo.
 */
function terms(overrides: Partial<FeeTerms> = {}): FeeTerms {
  return { id: 'f-1', productId: 'p-1', monthlyFee: '50.00', waiverBalance: '5000.00', taxTreatment: 'EXEMPT_DOCUMENTED',
    taxBasis: 'Ley 253-12 art. 344', effectiveFrom: '2026-11-01', status: 'APPROVED', requestReason: 'Comisión', requestedAt: '2026-10-20T12:00:00Z',
    requestedByName: 'Gestor', decidedAt: '2026-10-21T12:00:00Z', decidedByName: 'Aprobador', decisionReason: null, version: 2,
    capabilities: { canDecide: false, canCancel: false, selfDecisionBlocked: false }, ...overrides };
}
function charge(overrides: Partial<FeeCharge> = {}): FeeCharge {
  return { id: 'c-1', periodStart: '2026-10-01', periodEnd: '2026-10-31', fee: '50.00', amount: '50.00', currency: 'DOP', status: 'CHARGED',
    closingBalance: '1200.00', chargedOn: '2026-11-01', voucherNumber: 'MOV-2026-000088', refundId: null, refundStatus: null, refundReason: null,
    refundVersion: null, refundRequestedByName: null, refundVoucherNumber: null,
    capabilities: { canRequestRefund: true, canDecideRefund: false, canCancelRefund: false, selfDecisionBlocked: false }, ...overrides };
}
function feesView(overrides: Partial<AccountFeesView> = {}): AccountFeesView {
  return { terms: { monthlyFee: '50.00', waiverBalance: '5000.00', effectiveFrom: '2026-10-01' }, total: 1, page: 1, pageSize: 12,
    items: [charge()], ...overrides };
}
function productView(overrides: Partial<ProductFeeTermsView> = {}): ProductFeeTermsView {
  return { today: '2026-11-10', firstAllowed: '2026-12-01', current: terms(), next: null, pending: [], history: [terms()],
    capabilities: { canRequest: true }, ...overrides };
}
const account = { id: 'acc-1', currency: 'DOP', status: 'ACTIVE', ledgerBalance: '1150.00' } as unknown as CustomerAccountDetail;

describe('Cuentas de Clientes — comisión de mantenimiento', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  const confirmation = { askReason: jasmine.createSpy('askReason'), ask: jasmine.createSpy('ask') };

  beforeEach(() => {
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['accountFees', 'requestFeeRefund', 'decideFeeRefund', 'feeVoucher',
      'productFeeTerms', 'requestFeeTerms', 'decideFeeTerms']);
    api.accountFees.and.returnValue(of(feesView()));
    api.productFeeTerms.and.returnValue(of(productView()));
    confirmation.askReason.calls.reset(); confirmation.ask.calls.reset(); toast.success.calls.reset(); toast.error.calls.reset();
    TestBed.configureTestingModule({ imports: [AccountFeesComponent, ProductFeeTermsComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast },
      { provide: ConfirmationService, useValue: confirmation }] });
  });
  afterEach(() => TestBed.resetTestingModule());

  function mountAccount() {
    const f = TestBed.createComponent(AccountFeesComponent);
    f.componentRef.setInput('account', account);
    f.detectChanges();
    return f;
  }
  function mountProduct() {
    const f = TestBed.createComponent(ProductFeeTermsComponent);
    f.componentRef.setInput('productId', 'p-1');
    f.componentRef.setInput('productName', 'Ahorro');
    f.detectChanges();
    return f;
  }
  const el = (f: { nativeElement: HTMLElement }, id: string) => f.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

  it('historial: tarifa vigente, estado y comprobante de cada mes; ninguna acción cobra', () => {
    api.accountFees.and.returnValue(of(feesView({ total: 3, items: [charge(),
      charge({ id: 'c-2', periodStart: '2026-09-01', status: 'WAIVED', amount: '0.00', voucherNumber: null,
        capabilities: { canRequestRefund: false, canDecideRefund: false, canCancelRefund: false, selfDecisionBlocked: false } }),
      charge({ id: 'c-3', periodStart: '2026-08-01', status: 'NOT_CHARGED_FUNDS', amount: '0.00', voucherNumber: null,
        capabilities: { canRequestRefund: false, canDecideRefund: false, canCancelRefund: false, selfDecisionBlocked: false } })] })));
    const f = mountAccount();
    expect(api.accountFees).toHaveBeenCalledWith('acc-1', 1);
    const text = f.nativeElement.textContent!;
    expect(el(f, 'fees-terms')!.textContent).toContain('50.00 al mes');
    expect(text).toContain('Cobrada');
    expect(text).toContain('Exenta por saldo');
    expect(text).toContain('No cobrada: sin fondos');
    expect(text).toContain('MOV-2026-000088');
    expect(f.nativeElement.querySelectorAll('[data-testid="fee-row"]').length).toBe(3);
    expect(f.nativeElement.querySelectorAll('[data-testid="fee-refund"]').length).toBe(1);
  });

  it('producto sin comisión ni historia, o base sin 188 (503): la sección no aparece', () => {
    api.accountFees.and.returnValue(of(feesView({ terms: null, total: 0, items: [] })));
    let f = mountAccount();
    expect(el(f, 'account-fees')).toBeNull();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [AccountFeesComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast }, { provide: ConfirmationService, useValue: confirmation }] });
    api.accountFees.and.returnValue(throwError(() => ({ status: 503 })));
    f = mountAccount();
    expect(el(f, 'account-fees')).toBeNull();
  });

  it('devolución: pide motivo; quien la pidió no la decide; aprobarla avisa del comprobante', async () => {
    const f = mountAccount();
    confirmation.askReason.and.resolveTo('Cobro indebido');
    api.requestFeeRefund.and.returnValue(of({ id: 'r-1', replayed: false, status: 'PENDING' }));
    await f.componentInstance.requestRefund(charge());
    expect(api.requestFeeRefund).toHaveBeenCalledWith('c-1', 'Cobro indebido', jasmine.any(String));
    expect(toast.success).toHaveBeenCalledWith('Devolución solicitada: debe aprobarla otra persona.');

    api.accountFees.and.returnValue(of(feesView({ items: [charge({ refundId: 'r-1', refundStatus: 'PENDING', refundVersion: 1,
      capabilities: { canRequestRefund: false, canDecideRefund: false, canCancelRefund: true, selfDecisionBlocked: true } })] })));
    f.componentInstance.load(1); f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Pediste la devolución: la decide otra persona.');
    expect(el(f, 'fee-refund-approve')).toBeNull();

    confirmation.ask.and.resolveTo(true);
    api.decideFeeRefund.and.returnValue(of({ id: 'r-1', status: 'EXECUTED', voucherNumber: 'MOV-2026-000090' }));
    const changed = spyOn(f.componentInstance.changed, 'emit');
    await f.componentInstance.decideRefund(charge({ refundId: 'r-1', refundStatus: 'PENDING', refundVersion: 1 }), 'approve');
    expect(api.decideFeeRefund).toHaveBeenCalledWith('r-1', 'approve', 1, null);
    expect(toast.success).toHaveBeenCalledWith('Comisión devuelta: MOV-2026-000090.');
    expect(changed).toHaveBeenCalled();
  });

  it('rechazar o cancelar una devolución exige motivo; sin motivo no se envía nada', async () => {
    const f = mountAccount();
    confirmation.askReason.and.resolveTo(null);
    await f.componentInstance.decideRefund(charge({ refundId: 'r-1', refundStatus: 'PENDING', refundVersion: 1 }), 'reject');
    expect(api.decideFeeRefund).not.toHaveBeenCalled();
    confirmation.askReason.and.resolveTo('No procede');
    api.decideFeeRefund.and.returnValue(of({ id: 'r-1', status: 'REJECTED' }));
    await f.componentInstance.decideRefund(charge({ refundId: 'r-1', refundStatus: 'PENDING', refundVersion: 1 }), 'reject');
    expect(api.decideFeeRefund).toHaveBeenCalledWith('r-1', 'reject', 1, 'No procede');
  });

  it('comprobante: cobro y devolución del snapshot; lo automático se nombra como tal', () => {
    const snapshot = { voucherNumber: 'MOV-2026-000088', amount: '50.00', currency: 'DOP', company: { name: 'Financiera', taxIdType: 'RNC', taxId: '130862346' },
      branch: { name: 'Principal' }, journalEntryNumber: '77', account: { accountNumber: 'AHO-1', productName: 'Ahorro', holderName: 'Carmen',
        ledgerBalanceAfter: '1150.00' }, operationalDate: '2026-11-01' };
    api.feeVoucher.and.returnValue(of({ items: [
      { documentType: 'ACCOUNT_FEE_CHARGE', voucherNumber: 'MOV-2026-000088', snapshotSha256: 'x', issuedAt: '2026-11-01T10:00:00Z',
        snapshot: { ...snapshot, documentType: 'ACCOUNT_FEE_CHARGE', operator: { name: null, automatic: true },
          period: { start: '2026-10-01', end: '2026-10-31' }, fiscal: 'Exenta (respaldo declarado en la tarifa)' } },
      { documentType: 'ACCOUNT_FEE_REFUND', voucherNumber: 'MOV-2026-000090', snapshotSha256: 'y', issuedAt: '2026-11-05T10:00:00Z',
        snapshot: { ...snapshot, voucherNumber: 'MOV-2026-000090', documentType: 'ACCOUNT_FEE_REFUND', operator: { name: 'Aprobador', automatic: false },
          period: { start: '2026-10-01' }, originalVoucherNumber: 'MOV-2026-000088', reason: 'Cobro indebido' } }] }));
    const f = mountAccount();
    f.componentInstance.openVoucher(charge()); f.detectChanges();
    const docs = f.nativeElement.querySelectorAll('[data-testid="fee-voucher"]');
    expect(docs.length).toBe(2);
    expect(docs[0].textContent).toContain('Comprobante de comisión');
    expect(docs[0].textContent).toContain('Proceso automático');
    expect(docs[0].textContent).toContain('Exenta');
    expect(docs[1].textContent).toContain('Comprobante de devolución de comisión');
    expect(docs[1].textContent).toContain('MOV-2026-000088');
    expect(docs[1].textContent).toContain('Cobro indebido');
  });

  it('tarifa: vigente e historia; quien solicitó no decide (aviso del servidor)', () => {
    api.productFeeTerms.and.returnValue(of(productView({ pending: [terms({ id: 'f-2', status: 'PENDING', effectiveFrom: '2026-12-01',
      capabilities: { canDecide: false, canCancel: true, selfDecisionBlocked: true } })] })));
    const f = mountProduct();
    expect(el(f, 'fee-terms-current')!.textContent).toContain('50.00 al mes');
    expect(el(f, 'fee-terms-current')!.textContent).toContain('Ley 253-12');
    expect(el(f, 'fee-terms-self')).not.toBeNull();
    expect(el(f, 'fee-terms-approve')).toBeNull();
    expect(el(f, 'fee-terms-new')).toBeNull();
  });

  it('solicitud: mes futuro, monto válido y exención fiscal declarada cuando se cobra', () => {
    const f = mountProduct();
    const c = f.componentInstance;
    c.edit();
    expect(c.form.effectiveFrom).toBe('2026-12-01');
    expect(c.months[0]).toBe('2026-12-01');
    expect(c.form.monthlyFee).toBe('50.00');
    Object.assign(c.form, { taxDeclared: false, reason: 'Ajuste anual' });
    expect(c.ready).toBeFalse();
    c.form.taxDeclared = true;
    expect(c.ready).toBeTrue();
    c.form.effectiveFrom = '2026-11-01';
    expect(c.dateValid).toBeFalse();
    c.form.effectiveFrom = '2026-12-15';
    expect(c.dateValid).toBeFalse();
    c.form.effectiveFrom = '2027-01-01';
    c.form.waiverBalance = '0';
    expect(c.waiverValid).toBeFalse();
    c.form.waiverBalance = '';
    api.requestFeeTerms.and.returnValue(of({ id: 'f-3', replayed: false }));
    c.submit();
    expect(api.requestFeeTerms).toHaveBeenCalledWith('p-1', jasmine.objectContaining({ monthlyFee: '50.00', waiverBalance: null,
      taxTreatment: 'EXEMPT_DOCUMENTED', taxBasis: 'Ley 253-12 art. 344', effectiveFrom: '2027-01-01', reason: 'Ajuste anual' }));
    expect(toast.success).toHaveBeenCalledWith('Comisión solicitada: debe aprobarla otra persona.');
  });

  it('dejar de cobrar: 0 sin exención ni tratamiento fiscal', () => {
    const f = mountProduct();
    const c = f.componentInstance;
    c.edit();
    Object.assign(c.form, { monthlyFee: '0', waiverBalance: '5000.00', taxDeclared: false, taxBasis: '', reason: 'Ya no cobramos' });
    expect(c.charges).toBeFalse();
    expect(c.ready).toBeTrue();
    api.requestFeeTerms.and.returnValue(of({ id: 'f-4', replayed: false }));
    c.submit();
    expect(api.requestFeeTerms).toHaveBeenCalledWith('p-1', jasmine.objectContaining({ monthlyFee: '0', waiverBalance: null,
      taxTreatment: null, taxBasis: null }));
  });

  it('aprobar confirma con resumen; rechazar exige motivo', async () => {
    api.productFeeTerms.and.returnValue(of(productView({ pending: [terms({ id: 'f-2', status: 'PENDING', version: 1,
      capabilities: { canDecide: true, canCancel: false, selfDecisionBlocked: false } })] })));
    const f = mountProduct();
    expect(el(f, 'fee-terms-approve')).not.toBeNull();
    const pending = f.componentInstance.view!.pending[0]!;
    confirmation.ask.and.resolveTo(true);
    api.decideFeeTerms.and.returnValue(of({ id: 'f-2', status: 'APPROVED' }));
    await f.componentInstance.decide(pending, 'approve');
    expect(api.decideFeeTerms).toHaveBeenCalledWith('f-2', 'approve', 1, null);
    expect(confirmation.ask.calls.mostRecent().args[0].summary![0]!.value).toBe('50.00 al mes');
    confirmation.askReason.and.resolveTo(null);
    api.decideFeeTerms.calls.reset();
    await f.componentInstance.decide(pending, 'reject');
    expect(api.decideFeeTerms).not.toHaveBeenCalled();
  });
});
