import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { AccountWithdrawal, CustomerAccountDetail, WithdrawalContext, WithdrawalVoucher } from './accounts.models';
import { AccountWithdrawalComponent } from './components/account-withdrawal.component';

/** Fase 2C (164): la pantalla solo prepara el comando; el servidor decide fondos, aprobación y billetes. */
function detail(overrides: Partial<CustomerAccountDetail> = {}): CustomerAccountDetail {
  return { id: 'acc-1', accountNumber: 'AHO-2026-000001', status: 'ACTIVE', restriction: 'NONE', currency: 'DOP', productId: 'p-1',
    productType: 'SAVINGS_DEMAND', productCode: 'AHO-01', productName: 'Ahorro', productVersion: 1, requiresOpeningApproval: true,
    family: 'AHO', branchName: 'Principal', requestedBy: 'x', requestedAt: '2026-10-19T10:00:00Z', requestReason: null,
    decidedAt: null, decisionReason: null, activatedAt: null, closedAt: null, closeReason: null, version: 2,
    holderClientId: 'c-1', holderFirstName: 'Ana', holderLastName: 'Díaz', ledgerBalance: '10000.00', heldBalance: '0.00',
    minimumBalance: '0.00', availableBalance: '10000.00', balanceSource: 'SUBLEDGER', monetaryOperations: 'CASH_DEPOSITS_WITHDRAWALS_AND_TRANSFERS',
    capabilities: { canApprove: false, canReject: false, canSuspend: true, canReactivate: false, canRestrict: true, canClose: false,
      selfApprovalBlocked: false, canPlaceHold: false, canDeposit: true, canWithdraw: true }, parties: [], events: [], ...overrides };
}
function context(overrides: Partial<WithdrawalContext> = {}): WithdrawalContext {
  return { accountId: 'acc-1', accountNumber: 'AHO-2026-000001', currency: 'DOP', status: 'ACTIVE', restriction: 'NONE',
    holder: { clientId: 'c-1', firstName: 'Ana', lastName: 'Díaz', relationship: 'PRIMARY_HOLDER' },
    balance: { ledgerBalance: '10000.00', heldBalance: '0.00', minimumBalance: '0.00', availableBalance: '10000.00' },
    policy: { approvalThreshold: '5000.00', maxPerOperation: null, maxPerDay: null, withdrawnToday: '0.00', committedPending: '0.00',
      remainingToday: null },
    sessions: [{ id: 's-1', sessionCode: 'CAJ-1', operationalDate: '2026-10-19', branchId: 'b-1', branchName: 'Principal',
      registerCode: 'PRINCIPAL', registerName: 'Caja principal', inventory: [
        { denominationId: 'd2000', faceValue: '2000.00', kind: 'BILL', available: 2 },
        { denominationId: 'd1000', faceValue: '1000.00', kind: 'BILL', available: 5 },
        { denominationId: 'd500', faceValue: '500.00', kind: 'BILL', available: 3 }] }],
    accountingConfigured: true, commercialAvailable: true, authorized: true, canExecute: true, ...overrides };
}
const caps = { canApprove: false, canReject: false, canCancel: true, canExecute: false, selfApprovalBlocked: false, approverExecutionBlocked: false };
const executed = { id: 'w-1', status: 'EXECUTED', effectiveStatus: 'EXECUTED', voucherNumber: 'MOV-2026-000002',
  cashOperationCode: 'EG-000001', amount: '1500.00', currency: 'DOP', version: 1, capabilities: caps } as unknown as AccountWithdrawal;

describe('Cuentas de Clientes — retiro en efectivo', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  function mount(account = detail()) {
    const f = TestBed.createComponent(AccountWithdrawalComponent);
    f.componentRef.setInput('account', account);
    f.detectChanges();
    return f;
  }
  const refresh = (f: ReturnType<typeof mount>) => { f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges(); };

  beforeEach(() => {
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['withdrawals', 'withdrawalContext', 'createWithdrawal', 'withdrawalVoucher',
      'approveWithdrawal', 'rejectWithdrawal', 'cancelWithdrawal', 'executeWithdrawal']);
    api.withdrawals.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    api.withdrawalContext.and.returnValue(of(context()));
    api.withdrawalVoucher.and.returnValue(of({ id: 'v-1', voucherNumber: 'MOV-2026-000002', snapshotSha256: 'a'.repeat(64), issuedAt: '',
      snapshot: { amount: '1500.00', approval: { required: false } } } as unknown as WithdrawalVoucher));
    toast.success.calls.reset();
    TestBed.configureTestingModule({ imports: [AccountWithdrawalComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast }] });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('sin capacidad no hay botón; con capacidad abre el formulario con el titular fijo y el disponible del servidor', () => {
    const blocked = mount(detail({ capabilities: { ...detail().capabilities!, canWithdraw: false } }));
    expect(blocked.nativeElement.querySelector('[data-testid="withdrawal-new"]')).toBeNull();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [AccountWithdrawalComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast }] });
    const f = mount();
    f.nativeElement.querySelector('[data-testid="withdrawal-new"]').click();
    refresh(f);
    expect(api.withdrawalContext).toHaveBeenCalledWith('acc-1');
    expect(f.nativeElement.querySelector('[data-testid="withdrawal-available"]').textContent).toContain('10,000.00');
  });

  it('bajo el umbral exige billetes que sumen el importe y existan en la gaveta', () => {
    const c = mount().componentInstance;
    c.start();
    c.form!.amount = '1500';
    expect(c.needsApproval).toBeFalse();
    expect(c.ready).toBeFalse();
    c.form!.delivered = { d1000: 1, d500: 1 };
    expect(c.deliveredText).toBe('1500.00');
    expect(c.ready).toBeTrue();
    c.form!.amount = '4000'; c.form!.delivered = { d2000: 3 }; // la gaveta solo tiene 2
    expect(c.formShortage).toBeTrue();
    expect(c.ready).toBeFalse();
  });

  it('desde el umbral se solicita aprobación sin billetes; por encima del disponible no se permite', () => {
    const c = mount().componentInstance;
    c.start();
    c.form!.amount = '6000.00';
    expect(c.needsApproval).toBeTrue();
    expect(c.ready).toBeTrue();
    c.form!.amount = '10000.01';
    expect(c.overAvailable).toBeTrue();
    expect(c.ready).toBeFalse();
  });

  it('bloqueos: restricción para devolver fondos, falta de pasivo o falta de licencia', () => {
    for (const [overrides, text] of [[{ authorized: false }, 'Hay una restricción que impide devolver fondos de esta cuenta.'], [{ accountingConfigured: false }, 'pasivo'],
      [{ commercialAvailable: false }, 'habilitado comercialmente']] as const) {
      api.withdrawalContext.and.returnValue(of(context(overrides as Partial<WithdrawalContext>)));
      const f = mount();
      f.componentInstance.start();
      refresh(f);
      expect(f.nativeElement.querySelector('[data-testid="withdrawal-blocker"]').textContent).toContain(text);
      expect(f.componentInstance.ready).toBeFalse();
    }
  });

  it('envía texto exacto, conserva la clave al reintentar y abre el comprobante', () => {
    const c = mount().componentInstance;
    c.start();
    const key = c.form!.key;
    c.form!.amount = '1500.00'; c.form!.delivered = { d1000: 1, d500: 1 };
    c.confirm();
    api.createWithdrawal.and.returnValue(throwError(() => ({ status: 0 })));
    c.submit();
    expect(c.form!.error).toContain('reintentar');
    api.createWithdrawal.and.returnValue(of(executed));
    c.confirm(); c.submit();
    const sent = api.createWithdrawal.calls.allArgs().map(args => args[1]);
    expect(sent.map(input => input.idempotencyKey)).toEqual([key, key]);
    expect(sent[1]).toEqual(jasmine.objectContaining({ holderClientId: 'c-1', amount: '1500.00', cashSessionId: 's-1',
      deliveredLines: [{ denominationId: 'd1000', quantity: 1 }, { denominationId: 'd500', quantity: 1 }] }));
    expect(api.withdrawalVoucher).toHaveBeenCalledWith('w-1');
    expect(c.form).toBeNull();
  });

  it('solicitud con aprobación: no envía caja ni billetes y la entrega posterior exige el importe exacto', () => {
    const c = mount().componentInstance;
    c.start();
    c.form!.amount = '6000.00'; c.form!.delivered = { d2000: 1 };
    c.confirm();
    api.createWithdrawal.and.returnValue(of({ ...executed, status: 'PENDING_APPROVAL', effectiveStatus: 'PENDING_APPROVAL' }));
    c.submit();
    expect(api.createWithdrawal.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ cashSessionId: null, deliveredLines: [] }));
    const approved = { ...executed, status: 'APPROVED', effectiveStatus: 'APPROVED', amount: '4000.00', version: 2,
      capabilities: { ...caps, canExecute: true } } as AccountWithdrawal;
    c.startExecution(approved);
    c.execution!.delivered = { d2000: 1, d1000: 1 };
    expect(c.executionReady).toBeFalse();
    c.execution!.delivered = { d2000: 2 };
    expect(c.executionReady).toBeTrue();
    api.executeWithdrawal.and.returnValue(of(executed));
    c.deliver();
    expect(api.executeWithdrawal).toHaveBeenCalledWith('w-1', jasmine.objectContaining({ version: 2, cashSessionId: 's-1',
      deliveredLines: [{ denominationId: 'd2000', quantity: 2 }] }));
  });

  it('rechazo y cancelación piden motivo; las acciones siguen las capacidades del servidor', () => {
    const pending = { ...executed, id: 'w-2', status: 'PENDING_APPROVAL', effectiveStatus: 'PENDING_APPROVAL', version: 1,
      capabilities: { ...caps, canApprove: true, canReject: true } } as AccountWithdrawal;
    api.withdrawals.and.returnValue(of({ items: [pending], total: 1, page: 1, pageSize: 10 }));
    const f = mount();
    expect(f.nativeElement.querySelector('[data-testid="withdrawal-approve"]')).not.toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="withdrawal-execute"]')).toBeNull();
    const c = f.componentInstance;
    c.askDecision(pending, 'REJECT');
    c.decision!.reason = 'x';
    c.confirmDecision();
    expect(api.rejectWithdrawal).not.toHaveBeenCalled();
    api.rejectWithdrawal.and.returnValue(of({ ...pending, status: 'REJECTED' } as AccountWithdrawal));
    c.decision!.reason = 'Firma distinta';
    c.confirmDecision();
    expect(api.rejectWithdrawal).toHaveBeenCalledWith('w-2', 1, 'Firma distinta');
  });
});
