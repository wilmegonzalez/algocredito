import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import { centsText, moneyCents } from './accounts.labels';
import type { AccountDeposit, AccountVoucher, CustomerAccountDetail, DepositContext } from './accounts.models';
import { AccountDepositComponent } from './components/account-deposit.component';

/** Fase 2B (163): el formulario solo prepara el comando; el servidor decide y registra. */
function detail(overrides: Partial<CustomerAccountDetail> = {}): CustomerAccountDetail {
  return { id: 'acc-1', accountNumber: 'AHO-2026-000001', status: 'ACTIVE', restriction: 'NONE', currency: 'DOP', productId: 'p-1',
    productType: 'SAVINGS_DEMAND', productCode: 'AHO-01', productName: 'Ahorro', productVersion: 1, requiresOpeningApproval: true,
    family: 'AHO', branchName: 'Principal', requestedBy: 'x', requestedAt: '2026-10-18T10:00:00Z', requestReason: null,
    decidedAt: null, decisionReason: null, activatedAt: null, closedAt: null, closeReason: null, version: 2,
    holderClientId: 'c-1', holderFirstName: 'Ana', holderLastName: 'Díaz', ledgerBalance: '0.00', heldBalance: '0.00',
    minimumBalance: '0.00', availableBalance: '0.00', balanceSource: 'SUBLEDGER', monetaryOperations: 'CASH_DEPOSITS_ONLY',
    capabilities: { canApprove: false, canReject: false, canSuspend: true, canReactivate: false, canRestrict: true, canClose: false,
      selfApprovalBlocked: false, canPlaceHold: false, canDeposit: true }, parties: [], events: [], ...overrides };
}
function context(overrides: Partial<DepositContext> = {}): DepositContext {
  return { accountId: 'acc-1', accountNumber: 'AHO-2026-000001', currency: 'DOP', status: 'ACTIVE', restriction: 'NONE',
    depositor: { clientId: 'c-1', firstName: 'Ana', lastName: 'Díaz', relationship: 'PRIMARY_HOLDER' },
    sessions: [{ id: 's-1', sessionCode: 'CJ-000001', operationalDate: '2026-10-18', branchId: 'b-1', branchName: 'Principal',
      registerCode: 'PRINCIPAL', registerName: 'Caja principal' }],
    denominations: [{ id: 'd2000', faceValue: '2000.00', kind: 'BILL' }, { id: 'd1000', faceValue: '1000.00', kind: 'BILL' },
      { id: 'd500', faceValue: '500.00', kind: 'BILL' }, { id: 'd25', faceValue: '25.00', kind: 'COIN' }],
    accountingConfigured: true, commercialAvailable: true, ...overrides };
}
const created = { id: 'dep-1', voucherNumber: 'MOV-2026-000001', cashOperationCode: 'CJ-000002', amount: '1500.00' } as AccountDeposit;

describe('Cuentas de Clientes — depósito en efectivo', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  function mount(account = detail()) {
    const f = TestBed.createComponent(AccountDepositComponent);
    f.componentRef.setInput('account', account);
    f.detectChanges();
    return f;
  }
  const refresh = (f: ReturnType<typeof mount>) => { f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges(); };

  beforeEach(() => {
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['deposits', 'depositContext', 'createDeposit', 'voucher']);
    api.deposits.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    api.depositContext.and.returnValue(of(context()));
    api.voucher.and.returnValue(of({ id: 'v-1', voucherNumber: 'MOV-2026-000001', snapshotSha256: 'a'.repeat(64), issuedAt: '',
      snapshot: { amount: '1500.00' } } as unknown as AccountVoucher));
    toast.success.calls.reset();
    TestBed.configureTestingModule({ imports: [AccountDepositComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast }] });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('centavos exactos con BigInt, también en el máximo admitido', () => {
    expect(moneyCents('9999999999999999.99')).toBe(999999999999999999n);
    expect(centsText(999999999999999999n)).toBe('9999999999999999.99');
    expect(moneyCents('0.1')).toBe(10n);
    expect(moneyCents('1e3')).toBeNull();
    expect(centsText(-50n)).toBe('-0.50');
  });

  it('sin permiso no hay botón; con permiso abre el formulario con el titular fijo', () => {
    const blocked = mount(detail({ capabilities: { ...detail().capabilities!, canDeposit: false } }));
    expect(blocked.nativeElement.querySelector('[data-testid="deposit-new"]')).toBeNull();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [AccountDepositComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast }] });
    const f = mount();
    f.nativeElement.querySelector('[data-testid="deposit-new"]').click();
    refresh(f);
    expect(api.depositContext).toHaveBeenCalledWith('acc-1');
    expect(f.nativeElement.querySelector('[data-testid="deposit-form"]')).not.toBeNull();
  });

  it('recibido − cambio debe igualar el importe antes de revisar', () => {
    const f = mount();
    const c = f.componentInstance;
    c.start();
    c.form!.amount = '1500';
    c.form!.received = { d2000: 1 };
    expect(c.ready).toBeFalse();
    expect(c.differenceText).toBe('500.00');
    c.form!.change = { d500: 1 };
    expect(c.receivedText).toBe('2000.00');
    expect(c.changeText).toBe('500.00');
    expect(c.ready).toBeTrue();
    c.form!.amount = '0';
    expect(c.ready).toBeFalse();
  });

  it('bloqueos: sin jornada, sin pasivo contable o sin licencia no permite registrar', () => {
    for (const [overrides, text] of [[{ sessions: [] }, 'jornada'], [{ accountingConfigured: false }, 'pasivo'],
      [{ commercialAvailable: false }, 'habilitado comercialmente']] as const) {
      api.depositContext.and.returnValue(of(context(overrides as Partial<DepositContext>)));
      const f = mount();
      f.componentInstance.start();
      refresh(f);
      expect(f.nativeElement.querySelector('[data-testid="deposit-blocker"]').textContent).toContain(text);
      expect(f.componentInstance.ready).toBeFalse();
    }
  });

  it('envía texto exacto, conserva la clave al reintentar y abre el comprobante', () => {
    const f = mount();
    const c = f.componentInstance;
    c.start();
    const key = c.form!.key;
    c.form!.amount = '1500.00'; c.form!.received = { d1000: 2 }; c.form!.change = { d500: 1 };
    c.confirm();
    api.createDeposit.and.returnValue(throwError(() => ({ status: 0 })));
    c.submit();
    expect(c.form!.error).toContain('reintentar');
    expect(c.form!.step).toBe('EDIT');
    api.createDeposit.and.returnValue(of(created));
    c.confirm(); c.submit();
    const sent = api.createDeposit.calls.allArgs().map(args => args[1]);
    expect(sent.map(input => input.idempotencyKey)).toEqual([key, key]);
    expect(sent[1]).toEqual(jasmine.objectContaining({ depositorClientId: 'c-1', amount: '1500.00', cashSessionId: 's-1',
      receivedLines: [{ denominationId: 'd1000', quantity: 2 }], changeLines: [{ denominationId: 'd500', quantity: 1 }] }));
    expect(api.voucher).toHaveBeenCalledWith('dep-1');
    expect(toast.success).toHaveBeenCalled();
    expect(c.form).toBeNull();
  });

  it('2H-04: sin respuesta fija el contenido, reintenta con la misma clave y no abre otro depósito hasta comprobarlo', () => {
    const f = mount();
    const c = f.componentInstance;
    c.start();
    const key = c.form!.key;
    c.form!.amount = '1500.00'; c.form!.received = { d1000: 2 }; c.form!.change = { d500: 1 };
    c.confirm();
    api.createDeposit.and.returnValue(throwError(() => ({ status: 0, error: { code: 'OPERATION_UNCERTAIN',
      message: 'No recibimos respuesta del servidor y no sabemos si la operación se procesó. Comprueba el estado antes de repetirla.' } })));
    c.submit();
    refresh(f);
    // Sigue en la confirmación con los mismos datos: no se puede volver a editar ni hay otra clave.
    expect(c.form!.step).toBe('CONFIRM');
    expect(c.form!.uncertain).toBeTrue();
    c.back();
    expect(c.form!.step).toBe('CONFIRM');
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('[data-testid="deposit-error"]')!.textContent).toContain('protegido contra duplicados');
    expect(el.querySelector('[data-testid="deposit-submit"]')!.textContent).toContain('Comprobar y reintentar');
    expect(el.textContent).not.toContain('Comprueba el estado antes de repetirla');
    // Cerrar y volver a abrir conserva el mismo depósito pendiente de comprobar (y refresca la lista).
    const listed = api.deposits.calls.count();
    c.cancel();
    expect(api.deposits.calls.count()).toBe(listed + 1);
    c.start();
    expect(c.form!.key).toBe(key);
    expect(c.form!.amount).toBe('1500.00');
    expect(c.form!.step).toBe('CONFIRM');
    // El reintento es el replay de la misma clave y los mismos datos; al resolverse, el siguiente depósito es nuevo.
    api.createDeposit.and.returnValue(of({ ...created, replayed: true } as AccountDeposit));
    c.submit();
    const sent = api.createDeposit.calls.allArgs().map(args => args[1]);
    expect(sent.map(input => input.idempotencyKey)).toEqual([key, key]);
    expect(sent[1]).toEqual(sent[0]);
    expect(c.form).toBeNull();
    c.start();
    expect(c.form!.key).not.toBe(key);
    expect(c.form!.step).toBe('EDIT');
  });

  it('2H-04: si el servidor responde con un error, el depósito no se registró y se puede corregir conservando la clave', () => {
    const f = mount();
    const c = f.componentInstance;
    c.start();
    const key = c.form!.key;
    c.form!.amount = '1500.00'; c.form!.received = { d1000: 2 }; c.form!.change = { d500: 1 };
    c.confirm();
    api.createDeposit.and.returnValue(throwError(() => ({ status: 409, error: { code: 'CASH_SESSION_CLOSED', message: 'La jornada está cerrada.' } })));
    c.submit();
    expect(c.form!.uncertain).toBeFalse();
    expect(c.form!.step).toBe('EDIT');
    expect(c.form!.key).toBe(key);
  });
});
