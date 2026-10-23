import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ConfirmationService } from '../../core/confirmation.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { AccountInterestSummary, CustomerAccountDetail, InterestPosting, InterestTerms, ProductInterestTermsView } from './accounts.models';
import { AccountInterestComponent } from './components/account-interest.component';
import { ProductInterestTermsComponent } from './components/product-interest-terms.component';

/**
 * Intereses de ahorro (173). La pantalla presenta lo que el servidor calcula y
 * nunca suma intereses al saldo: acreditado, devengado por acreditar y estimado
 * son cifras distintas. Las condiciones las decide otra persona y rigen desde
 * hoy o una fecha futura; remunerar exige declarar el tratamiento fiscal.
 */
function terms(overrides: Partial<InterestTerms> = {}): InterestTerms {
  return { id: 't-1', productId: 'p-1', remunerated: true, annualRate: '4.250000', dayCount: 'ACT_365F', balanceBasis: 'LEDGER',
    minBalance: '0.00', postingFrequency: 'MONTHLY', suspendedPolicy: 'ACCRUE', taxTreatment: 'NO_WITHHOLDING_DECLARED',
    taxBasis: 'Dictamen fiscal', effectiveFrom: '2026-08-01', status: 'APPROVED', requestReason: 'Tasa vigente',
    requestedAt: '2026-07-30T12:00:00Z', requestedByName: 'Gestor', decidedAt: '2026-07-31T12:00:00Z', decidedByName: 'Aprobador',
    decisionReason: null, cancelledAt: null, version: 2, capabilities: { canDecide: false, canCancel: false, selfDecisionBlocked: false },
    ...overrides };
}
function posting(overrides: Partial<InterestPosting> = {}): InterestPosting {
  return { id: 'po-1', kind: 'REGULAR', periodStart: '2026-09-01', periodEnd: '2026-09-30', amount: '210.41', currency: 'DOP',
    status: 'CREDITED', creditedOn: '2026-10-01', voucherNumber: 'MOV-2026-000041', movementId: 'm-1', journalEntryNumber: '120',
    createdAt: '2026-10-01T10:00:00Z', reversalId: null, reversalStatus: null, reversalVoucherNumber: null, reversalReason: null,
    reversalVersion: null, capabilities: { canRequestReversal: true, canDecideReversal: false, canCancelReversal: false }, ...overrides };
}
function summary(overrides: Partial<AccountInterestSummary> = {}): AccountInterestSummary {
  return { accountId: 'acc-1', currency: 'DOP', today: '2026-10-23', remunerated: true, firstAccrualDay: '2026-08-01',
    currentTerms: terms(), nextTerms: null, creditedTotal: '420.82', lastCreditedOn: '2026-10-01', accruedPending: '0.00',
    estimatedSinceLastAccrual: '153.12', estimatedFrom: '2026-10-01', nextCreditDate: '2026-11-01', blocked: null,
    history: [posting()], total: 1, page: 1, pageSize: 12, capabilities: { canSettle: true }, ...overrides };
}
const account = { id: 'acc-1', currency: 'DOP', status: 'ACTIVE', ledgerBalance: '50420.82' } as unknown as CustomerAccountDetail;

describe('Cuentas de Clientes — intereses de ahorro', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  const confirmation = { askReason: jasmine.createSpy('askReason'), ask: jasmine.createSpy('ask') };

  beforeEach(() => {
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['accountInterest', 'settleInterest', 'requestInterestReversal',
      'decideInterestReversal', 'interestVoucher', 'productInterestTerms', 'requestInterestTerms', 'decideInterestTerms']);
    api.accountInterest.and.returnValue(of(summary()));
    confirmation.askReason.calls.reset(); confirmation.ask.calls.reset(); toast.success.calls.reset(); toast.error.calls.reset();
    TestBed.configureTestingModule({ imports: [AccountInterestComponent, ProductInterestTermsComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast },
      { provide: ConfirmationService, useValue: confirmation }] });
  });
  afterEach(() => TestBed.resetTestingModule());

  function mountAccount() {
    const f = TestBed.createComponent(AccountInterestComponent);
    f.componentRef.setInput('account', account);
    f.detectChanges();
    return f;
  }
  const text = (f: { nativeElement: HTMLElement }, id: string) =>
    (f.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null)?.textContent?.trim() ?? null;

  it('separa acreditado, devengado por acreditar y estimado; nada se presenta como saldo disponible', () => {
    api.accountInterest.and.returnValue(of(summary({ accruedPending: '39.45' })));
    const f = mountAccount();
    expect(api.accountInterest).toHaveBeenCalledWith('acc-1', 1);
    expect(text(f, 'interest-rate')).toBe('4.25 %');
    expect(text(f, 'interest-credited')).toBe('420.82 DOP');
    expect(text(f, 'interest-accrued')).toBe('39.45');
    expect(text(f, 'interest-estimated')).toBe('153.12');
    expect(f.nativeElement.textContent).toContain('No forman parte del saldo ni del disponible');
    expect(f.nativeElement.querySelectorAll('[data-testid="interest-row"]').length).toBe(1);
    expect(f.nativeElement.textContent).toContain('MOV-2026-000041');
  });

  it('producto sin remuneración: un solo aviso; base sin intereses (503): la sección no aparece', () => {
    api.accountInterest.and.returnValue(of(summary({ remunerated: false, currentTerms: null, history: [], total: 0,
      capabilities: { canSettle: false } })));
    let f = mountAccount();
    expect(f.nativeElement.querySelector('[data-testid="interest-not-remunerated"]')).not.toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="interest-settle"]')).toBeNull();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [AccountInterestComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast }, { provide: ConfirmationService, useValue: confirmation }] });
    api.accountInterest.and.returnValue(throwError(() => ({ status: 503 })));
    f = mountAccount();
    expect(f.nativeElement.querySelector('[data-testid="account-interest"]')).toBeNull();
  });

  it('bloqueo y condiciones programadas se explican sin cifras inventadas', () => {
    api.accountInterest.and.returnValue(of(summary({ blocked: { reason: 'ACCOUNT_NOT_CREDITABLE',
      message: 'La cuenta no admite créditos en este momento (suspendida o restringida).' },
      nextTerms: terms({ id: 't-2', annualRate: '5.000000', effectiveFrom: '2026-11-01' }) })));
    const f = mountAccount();
    expect(text(f, 'interest-blocked')).toContain('no admite créditos');
    expect(text(f, 'interest-next-terms')).toContain('5 %');
  });

  it('liquidar antes de cerrar: pide motivo, conserva la clave al reintentar y avisa del comprobante', async () => {
    const f = mountAccount();
    confirmation.askReason.and.resolveTo('Cierre solicitado por el titular');
    api.settleInterest.and.returnValues(throwError(() => ({ status: 0 })),
      of({ replayed: false, postingId: 'po-9', amount: '12.30', voucherNumber: 'MOV-2026-000050' }));
    await f.componentInstance.settle();
    await f.componentInstance.settle();
    const [first, second] = api.settleInterest.calls.allArgs();
    expect(first![0]).toBe('acc-1');
    expect(first![1]).toBe('Cierre solicitado por el titular');
    expect(second![2]).toBe(first![2], 'mismo intento, misma clave');
    expect(toast.success).toHaveBeenCalledWith('Intereses acreditados: MOV-2026-000050.');
  });

  it('cancelar la confirmación no liquida', async () => {
    const f = mountAccount();
    confirmation.askReason.and.resolveTo(null);
    await f.componentInstance.settle();
    expect(api.settleInterest).not.toHaveBeenCalled();
  });

  it('solicitar reverso pide motivo; aprobarlo lo hace otra persona y sin fondos queda en revisión', async () => {
    const f = mountAccount();
    confirmation.askReason.and.resolveTo('Tasa mal configurada');
    api.requestInterestReversal.and.returnValue(of({ id: 'r-1', replayed: false }));
    await f.componentInstance.requestReversal(posting());
    expect(api.requestInterestReversal).toHaveBeenCalledWith('po-1', 'Tasa mal configurada', jasmine.any(String));
    confirmation.ask.and.resolveTo(true);
    api.decideInterestReversal.and.returnValue(of({ id: 'r-1', status: 'REVIEW_REQUIRED' }));
    await f.componentInstance.decideReversal(posting({ reversalId: 'r-1', reversalStatus: 'PENDING', reversalVersion: 1,
      capabilities: { canRequestReversal: false, canDecideReversal: true, canCancelReversal: false } }), 'approve');
    expect(api.decideInterestReversal).toHaveBeenCalledWith('r-1', 'approve', 1, null);
    expect(toast.success).toHaveBeenCalledWith(jasmine.stringMatching(/queda en revisión, sin mover dinero/));
  });

  it('comprobante MOV: período, tasa e importe del snapshot; lo automático se nombra como tal', () => {
    const f = mountAccount();
    api.interestVoucher.and.returnValue(of({ id: 'v-1', voucherNumber: 'MOV-2026-000041', documentType: 'ACCOUNT_INTEREST_CREDIT',
      snapshotSha256: 'a'.repeat(64), issuedAt: '2026-10-01T10:00:00Z', snapshot: { documentType: 'ACCOUNT_INTEREST_CREDIT',
        voucherNumber: 'MOV-2026-000041', amount: '210.41', currency: 'DOP', company: { name: 'Financiera', taxIdType: 'RNC', taxId: '1' },
        branch: { name: 'Principal' }, operator: { name: 'Intereses de ahorro (AlgoCrédito)', automatic: true }, journalEntryNumber: '120',
        recordedAt: '2026-10-01T10:00:00Z', account: { accountNumber: 'AHO-2026-000001', productName: 'Ahorro', holderName: 'Ana',
          ledgerBalanceAfter: '50210.41' }, period: { start: '2026-09-01', end: '2026-09-30' },
        rates: [{ annualRate: '5.000000', dayCount: 'ACT_365F', days: 30 }], operationalDate: '2026-10-01', postingId: 'po-1' } }));
    (f.nativeElement.querySelector('[data-testid="interest-reprint"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(text(f, 'interest-voucher-amount')).toBe('210.41 DOP');
    const voucher = text(f, 'interest-voucher')!;
    expect(voucher).toContain('Proceso automático');
    expect(voucher).toContain('5 % · 30 día(s)');
  });

  // --- Condiciones por producto ------------------------------------------------------------
  function view(overrides: Partial<ProductInterestTermsView> = {}): ProductInterestTermsView {
    return { product: { id: 'p-1', name: 'Ahorro', accruesInterest: true }, today: '2026-10-23', current: terms(), scheduled: [],
      pending: [], history: [terms()], capabilities: { canRequest: true, canApprove: true }, ...overrides };
  }
  function mountProduct() {
    const f = TestBed.createComponent(ProductInterestTermsComponent);
    f.componentRef.setInput('productId', 'p-1');
    f.detectChanges();
    return f;
  }

  it('condiciones: vigentes e historia; quien solicitó no decide (aviso del servidor)', () => {
    api.productInterestTerms.and.returnValue(of(view({ pending: [terms({ id: 't-3', status: 'PENDING', annualRate: '6.000000',
      effectiveFrom: '2026-11-01', capabilities: { canDecide: false, canCancel: true, selfDecisionBlocked: true } })] })));
    const f = mountProduct();
    expect(text(f, 'interest-terms-current')).toContain('4.25 %');
    expect(f.nativeElement.querySelector('[data-testid="interest-terms-self"]')).not.toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="interest-terms-approve"]')).toBeNull();
    // Con una solicitud pendiente no se ofrece otra.
    expect(f.nativeElement.querySelector('[data-testid="interest-terms-new"]')).toBeNull();
  });

  it('solicitud: tasa, fecha no retroactiva y declaración fiscal obligatoria al remunerar', () => {
    api.productInterestTerms.and.returnValue(of(view()));
    api.requestInterestTerms.and.returnValue(of({ id: 't-9', replayed: false }));
    api.productInterestTerms.calls.reset();
    const f = mountProduct();
    const c = f.componentInstance;
    c.edit();
    c.form.annualRate = '-1'; c.form.reason = 'Ajuste de tasa';
    expect(c.rateValid).toBeFalse();
    c.form.annualRate = '5.5';
    c.form.taxDeclared = false;
    expect(c.ready).toBeFalse();
    c.form.taxDeclared = true; c.form.taxBasis = 'Dictamen fiscal';
    c.form.effectiveFrom = '2026-10-22';
    expect(c.dateValid).toBeFalse();
    c.form.effectiveFrom = '2026-11-01';
    expect(c.ready).toBeTrue();
    c.submit();
    const [productId, input] = api.requestInterestTerms.calls.mostRecent().args;
    expect(productId).toBe('p-1');
    expect(input).toEqual(jasmine.objectContaining({ remunerated: true, annualRate: '5.5', taxTreatment: 'NO_WITHHOLDING_DECLARED',
      taxBasis: 'Dictamen fiscal', effectiveFrom: '2026-11-01', reason: 'Ajuste de tasa' }));
  });

  it('sin remuneración: tasa 0 y sin tratamiento fiscal', () => {
    api.productInterestTerms.and.returnValue(of(view({ current: null, history: [] })));
    api.requestInterestTerms.and.returnValue(of({ id: 't-9', replayed: false }));
    const f = mountProduct();
    const c = f.componentInstance;
    c.edit();
    c.form.remunerated = false; c.form.reason = 'Producto sin remuneración';
    c.submit();
    expect(api.requestInterestTerms.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ remunerated: false, annualRate: '0',
      taxTreatment: null, taxBasis: null }));
  });

  it('aprobar condiciones confirma con resumen; rechazar exige motivo', async () => {
    const pending = terms({ id: 't-4', status: 'PENDING', version: 1, capabilities: { canDecide: true, canCancel: false, selfDecisionBlocked: false } });
    api.productInterestTerms.and.returnValue(of(view({ pending: [pending] })));
    api.decideInterestTerms.and.returnValue(of({ id: 't-4', status: 'APPROVED' }));
    const f = mountProduct();
    confirmation.ask.and.resolveTo(true);
    await f.componentInstance.decide(pending, 'approve');
    expect(api.decideInterestTerms).toHaveBeenCalledWith('t-4', 'approve', 1, null);
    confirmation.askReason.and.resolveTo('Tasa fuera de política');
    await f.componentInstance.decide(pending, 'reject');
    expect(api.decideInterestTerms).toHaveBeenCalledWith('t-4', 'reject', 1, 'Tasa fuera de política');
  });
});
