import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ConfirmationService } from '../../core/confirmation.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { AccountClosing, ClosingContext, CustomerAccountDetail, WithdrawalContext } from './accounts.models';
import { AccountClosingComponent } from './components/account-closing.component';

/** 187: la pantalla prepara el cierre; el servidor liquida intereses, entrega el saldo y cierra. */
function detail(overrides: Partial<CustomerAccountDetail['capabilities']> = {}): CustomerAccountDetail {
  return { id: 'acc-1', accountNumber: 'AHO-2026-000001', status: 'ACTIVE', restriction: 'NONE', currency: 'DOP', ledgerBalance: '2000.00',
    version: 3, capabilities: { canApprove: false, canReject: false, canSuspend: true, canReactivate: false, canRestrict: true,
      canClose: false, selfApprovalBlocked: false, canCloseWithBalance: true, ...overrides } } as unknown as CustomerAccountDetail;
}
function context(overrides: Partial<ClosingContext> = {}): ClosingContext {
  return { accountId: 'acc-1', accountNumber: 'AHO-2026-000001', version: 3, status: 'ACTIVE', restriction: 'NONE', currency: 'DOP',
    holderClientId: 'c-1', ledgerBalance: '1990.00', heldBalance: '0.00', minimumBalance: '500.00', pendingInterest: '10.00',
    expectedAmount: '2000.00', holds: [], blockers: [],
    cash: { allowed: true, canDeliver: true, requiresApproval: false, approvalThreshold: '5000.00', maxPerOperation: null, maxPerDay: null },
    transfer: { allowed: true, enabled: true, canExecute: true, requiresApproval: false, approvalThreshold: null, maxPerOperation: null,
      destinations: [{ id: 'acc-2', accountNumber: 'AHO-2026-000002', productName: 'Ahorro' }] },
    openClosing: null, ...overrides };
}
const sessions = { sessions: [{ id: 's-1', sessionCode: 'CAJ-1', operationalDate: '2026-11-10', branchId: 'b-1', branchName: 'Principal',
  registerCode: 'PRINCIPAL', registerName: 'Caja', inventory: [
    { denominationId: 'd2000', faceValue: '2000.00', kind: 'BILL', available: 1 },
    { denominationId: 'd1000', faceValue: '1000.00', kind: 'BILL', available: 5 }] }] } as unknown as WithdrawalContext;
function closing(overrides: Partial<AccountClosing> = {}): AccountClosing {
  return { id: 'cl-1', accountId: 'acc-1', accountNumber: 'AHO-2026-000001', method: 'CASH', destinationAccountId: null,
    destinationAccountNumber: null, amount: '8000.00', currency: 'DOP', requiresApproval: true, status: 'PENDING',
    stage: 'AWAITING_APPROVAL', withdrawalId: 'w-1', withdrawalStatus: 'PENDING_APPROVAL', transferId: null, transferStatus: null,
    reason: 'Cierre', requestedByName: 'Gestor', requestedAt: '2026-11-10T12:00:00Z', completedAt: null, cancelledAt: null,
    cancelReason: null, version: 2, capabilities: { canComplete: false, canCancel: false, approverCannotDeliver: false }, ...overrides };
}

describe('Cuentas de Clientes — cierre con saldo en un paso', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  const confirmation = { ask: jasmine.createSpy('ask'), askReason: jasmine.createSpy('askReason') };
  function mount(account = detail()) {
    const f = TestBed.createComponent(AccountClosingComponent);
    f.componentRef.setInput('account', account);
    f.detectChanges();
    return f;
  }
  const refresh = (f: ReturnType<typeof mount>) => { f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges(); };

  beforeEach(() => {
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['closings', 'closingContext', 'withdrawalContext', 'createClosing',
      'completeClosing', 'cancelClosing']);
    api.closings.and.returnValue(of({ items: [] }));
    api.closingContext.and.returnValue(of(context()));
    api.withdrawalContext.and.returnValue(of(sessions));
    confirmation.ask.and.resolveTo(true);
    confirmation.askReason.and.resolveTo('Ya no aplica');
    toast.success.calls.reset();
    TestBed.configureTestingModule({ imports: [AccountClosingComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast },
      { provide: ConfirmationService, useValue: confirmation }] });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('sin capacidad ni cierre abierto no se muestra; con capacidad muestra el importe con intereses y el mínimo', () => {
    expect(mount(detail({ canCloseWithBalance: false })).nativeElement.querySelector('[data-testid="account-closing"]')).toBeNull();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [AccountClosingComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast },
      { provide: ConfirmationService, useValue: confirmation }] });
    const f = mount();
    f.nativeElement.querySelector('[data-testid="closing-start"]').click();
    refresh(f);
    expect(f.nativeElement.querySelector('[data-testid="closing-amount"]').textContent).toContain('2,000.00');
    expect(f.nativeElement.textContent).toContain('se entrega al cerrar');
  });

  it('en efectivo exige motivo y billetes que sumen todo el saldo; envía el importe esperado y la misma clave al reintentar', async () => {
    const c = mount().componentInstance;
    c.start();
    expect(c.pending).toContain('motivo');
    c.form!.reason = 'El titular cierra';
    expect(c.pending).toContain('2,000.00');
    c.form!.delivered = { d1000: 2 };
    expect(c.pending).toBe('');
    api.createClosing.and.returnValue(throwError(() => ({ status: 0 })));
    await c.submit();
    const key = api.createClosing.calls.mostRecent().args[1].idempotencyKey;
    api.createClosing.and.returnValue(of(closing({ status: 'COMPLETED', stage: 'COMPLETED' })));
    await c.submit();
    const input = api.createClosing.calls.mostRecent().args[1];
    expect(input.idempotencyKey).toBe(key);
    expect(input).toEqual(jasmine.objectContaining({ method: 'CASH', expectedAmount: '2000.00', cashSessionId: 's-1', version: 3,
      deliveredLines: [{ denominationId: 'd1000', quantity: 2 }] }));
    expect(toast.success).toHaveBeenCalledWith(jasmine.stringContaining('Cuenta cerrada'));
  });

  it('por transferencia no pide billetes; con doble control solicita aprobación sin caja', async () => {
    api.closingContext.and.returnValue(of(context({ cash: { ...context().cash, requiresApproval: true } })));
    const c = mount().componentInstance;
    c.start();
    c.form!.reason = 'Cierre por transferencia';
    c.form!.method = 'TRANSFER';
    expect(c.pending).toBe('');
    expect(c.submitLabel).toBe('Transferir y cerrar');
    c.form!.method = 'CASH';
    expect(c.needsApproval).toBeTrue();
    expect(c.submitLabel).toBe('Solicitar aprobación');
    api.createClosing.and.returnValue(of(closing()));
    await c.submit();
    expect(api.createClosing.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ cashSessionId: null, deliveredLines: [] }));
  });

  it('con bloqueos del servidor no ofrece confirmar', () => {
    api.closingContext.and.returnValue(of(context({ blockers: ['Hay retenciones o reservas activas.'] })));
    const f = mount();
    f.componentInstance.start();
    refresh(f);
    expect(f.nativeElement.querySelector('[data-testid="closing-blockers"]').textContent).toContain('retenciones');
    expect(f.nativeElement.querySelector('[data-testid="closing-submit"]')).toBeNull();
  });

  it('un cierre aprobado se completa entregando exactamente el importe aprobado', () => {
    api.closings.and.returnValue(of({ items: [closing({ amount: '7000.00', stage: 'READY_TO_DELIVER', withdrawalStatus: 'APPROVED',
      capabilities: { canComplete: true, canCancel: false, approverCannotDeliver: false } })] }));
    api.completeClosing.and.returnValue(of(closing({ status: 'COMPLETED', stage: 'COMPLETED' })));
    const f = mount();
    expect(f.nativeElement.querySelector('[data-testid="closing-stage"]').textContent).toContain('Entrega aprobada');
    const c = f.componentInstance;
    c.startCompletion(c.open!);
    expect(c.completionReady).toBeFalse();
    c.completion!.delivered = { d1000: 6, d2000: 0 };
    expect(c.completionReady).toBeFalse(); // la caja solo tiene 5 de 1,000
    c.completion!.delivered = { d2000: 1, d1000: 5 };
    expect(c.completionReady).toBeTrue();
    c.complete();
    expect(api.completeClosing).toHaveBeenCalledWith('cl-1', jasmine.objectContaining({ version: 2, cashSessionId: 's-1',
      deliveredLines: [{ denominationId: 'd2000', quantity: 1 }, { denominationId: 'd1000', quantity: 5 }] }));
  });

  it('cancelar pide motivo y solo se ofrece cuando la entrega terminó', async () => {
    api.closings.and.returnValue(of({ items: [closing({ stage: 'DELIVERY_ENDED',
      capabilities: { canComplete: false, canCancel: true, approverCannotDeliver: false } })] }));
    api.cancelClosing.and.returnValue(of(closing({ status: 'CANCELLED', stage: 'CANCELLED' })));
    const f = mount();
    expect(f.nativeElement.querySelector('[data-testid="closing-cancel"]')).not.toBeNull();
    await f.componentInstance.cancelClosing(f.componentInstance.open!);
    expect(api.cancelClosing).toHaveBeenCalledWith('cl-1', 2, 'Ya no aplica');
  });
});
