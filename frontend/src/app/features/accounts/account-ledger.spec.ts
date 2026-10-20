import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ConfirmationService } from '../../core/confirmation.service';
import { SessionService } from '../../core/session.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import { formatMoneyText } from './accounts.labels';
import type { AccountHold, CustomerAccountDetail, MovementPage } from './accounts.models';
import { AccountLedgerComponent } from './components/account-ledger.component';

/** Fase 2A (162): la pantalla muestra saldos del servidor y nunca ofrece dinero. */
const MONEY = /depositar|retirar|transferir|ajustar saldo|editar saldo/i;

function detail(overrides: Partial<CustomerAccountDetail> = {}): CustomerAccountDetail {
  return { id: 'acc-1', accountNumber: 'AHO-2026-000001', status: 'ACTIVE', restriction: 'NONE', currency: 'DOP', productId: 'p-1',
    productType: 'SAVINGS_DEMAND', productCode: 'AHO-01', productName: 'Ahorro', productVersion: 1, requiresOpeningApproval: true,
    family: 'AHO', branchName: 'Principal', requestedBy: 'x', requestedAt: '2026-10-18T10:00:00Z', requestReason: null,
    decidedAt: null, decisionReason: null, activatedAt: null, closedAt: null, closeReason: null, version: 2,
    holderClientId: 'c-1', holderFirstName: 'Ana', holderLastName: 'Díaz', ledgerBalance: '1234567.50', heldBalance: '40.00',
    minimumBalance: '0.00', availableBalance: '1234527.50', balanceSource: 'SUBLEDGER', monetaryOperations: 'NOT_IMPLEMENTED',
    capabilities: { canApprove: false, canReject: false, canSuspend: true, canReactivate: false, canRestrict: true, canClose: false,
      selfApprovalBlocked: false, canPlaceHold: true }, parties: [], events: [], ...overrides };
}
function page(overrides: Partial<MovementPage> = {}): MovementPage {
  return { total: 2, page: 1, pageSize: 20, balanceSource: 'SUBLEDGER', monetaryOperations: 'NOT_IMPLEMENTED',
    period: { from: null, to: null, openingBalance: null, credits: '0.00', debits: '0.00' },
    items: [
      { id: 'm2', sequence: '2', movementType: 'X', movementLabel: 'Débito', direction: 'DEBIT', amount: '0.50', currency: 'DOP',
        operationalDate: '2026-10-18', recordedAt: '2026-10-18T12:00:00Z', sourceModule: 'cash', sourceType: 't',
        documentReferences: [], description: null, reversalOf: null, reversedBy: null, balanceAfter: '1234567.50' },
      { id: 'm1', sequence: '1', movementType: 'Y', movementLabel: 'Crédito', direction: 'CREDIT', amount: '1234568.00', currency: 'DOP',
        operationalDate: '2026-10-18', recordedAt: '2026-10-18T11:00:00Z', sourceModule: 'cash', sourceType: 't',
        documentReferences: [], description: null, reversalOf: null, reversedBy: null, balanceAfter: '1234568.00' }
    ], ...overrides };
}
const hold = (overrides: Partial<AccountHold> = {}): AccountHold => ({ id: 'h1', kind: 'ADMINISTRATIVE', amount: '40.00', currency: 'DOP',
  reason: 'Orden', status: 'ACTIVE', expiresAt: null, effective: true, createdByName: 'Gestor', createdAt: '2026-10-18T10:00:00Z',
  closedByName: null, closedAt: null, closeReason: null, version: 1, canRelease: true, ...overrides });

describe('Cuentas de Clientes — subledger', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  const confirmation = { askReason: jasmine.createSpy('askReason') };
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  function mount(account = detail()) {
    const f = TestBed.createComponent(AccountLedgerComponent);
    f.componentRef.setInput('account', account);
    f.detectChanges();
    return f;
  }
  const refresh = (f: ReturnType<typeof mount>) => { f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges(); };

  beforeEach(() => {
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['movements', 'holds', 'placeHold', 'releaseHold']);
    api.movements.and.returnValue(of(page()));
    api.holds.and.returnValue(of({ items: [hold()] }));
    confirmation.askReason.calls.reset(); toast.success.calls.reset(); toast.error.calls.reset();
    TestBed.configureTestingModule({ imports: [AccountLedgerComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api },
      { provide: SessionService, useValue: { hasPermission: () => true } },
      { provide: ConfirmationService, useValue: confirmation },
      { provide: ToastService, useValue: toast }] });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('formatea importes como texto exacto sin pasar por Number', () => {
    expect(formatMoneyText('9999999999999999.99')).toBe('9,999,999,999,999,999.99');
    expect(formatMoneyText('-50.00')).toBe('-50.00');
    expect(formatMoneyText('0.1')).toBe('0.10');
    expect(formatMoneyText(null)).toBe('—');
  });

  it('muestra los cuatro saldos del servidor, el historial con saldo corrido y ningún botón de dinero', () => {
    const f = mount();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('[data-testid="account-balance"]')!.textContent).toContain('1,234,567.50 DOP');
    expect(el.querySelector('[data-testid="account-available"]')!.textContent).toContain('1,234,527.50');
    expect(el.querySelector('[data-testid="account-held"]')!.textContent).toContain('40.00');
    expect(el.querySelector('[data-testid="movements-table"]')!.textContent).toContain('1,234,568.00');
    expect([...el.querySelectorAll('button')].some(b => MONEY.test(b.textContent ?? ''))).toBeFalse();
    expect(api.movements).toHaveBeenCalledWith('acc-1', jasmine.objectContaining({ page: 1, pageSize: 20 }));
  });

  it('cuenta nueva: saldo 0.00 y aviso de historial vacío', () => {
    api.movements.and.returnValue(of(page({ items: [], total: 0 })));
    api.holds.and.returnValue(of({ items: [] }));
    const f = mount(detail({ ledgerBalance: '0.00', heldBalance: '0.00', availableBalance: '0.00' }));
    expect(f.nativeElement.querySelector('[data-testid="account-balance"]').textContent).toContain('0.00 DOP');
    expect(f.nativeElement.querySelector('[data-testid="movements-empty"]')).not.toBeNull();
  });

  it('un disponible negativo se muestra tal cual con su aviso', () => {
    const f = mount(detail({ availableBalance: '-50.00' }));
    expect(f.nativeElement.querySelector('[data-testid="account-available"]').textContent).toContain('-50.00');
    expect(f.nativeElement.querySelector('[data-testid="available-negative"]')).not.toBeNull();
  });

  it('filtros y paginación piden al servidor; sin permiso de retención no hay botón', () => {
    api.movements.and.returnValue(of(page({ total: 45 })));
    const f = mount(detail({ capabilities: { ...detail().capabilities!, canPlaceHold: false } }));
    f.componentInstance.filters.direction = 'DEBIT'; f.componentInstance.applyFilters();
    expect(api.movements.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ direction: 'DEBIT', page: 1 }));
    f.componentInstance.page(1);
    expect(api.movements.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ page: 2 }));
    f.componentInstance.page(5);
    expect(api.movements.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ page: 3 }));
    refresh(f);
    expect(f.nativeElement.querySelector('[data-testid="hold-new"]')).toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="hold-release"]')).toBeNull();
  });

  it('la retención valida importe exacto y conserva la clave idempotente al reintentar', () => {
    const f = mount();
    const c = f.componentInstance;
    c.startHold();
    const key = c.holdForm!.key;
    c.holdForm!.amount = '1e3'; c.holdForm!.reason = 'Orden judicial';
    expect(c.holdAmountValid).toBeFalse();
    c.holdForm!.amount = '0'; expect(c.holdAmountValid).toBeFalse();
    c.holdForm!.amount = '25.5'; expect(c.holdAmountValid).toBeTrue();
    api.placeHold.and.returnValue(throwError(() => ({ error: { message: 'ACCOUNT_CONFLICT_OF_INTEREST' } })));
    c.submitHold();
    expect(c.holdForm!.error).toContain('ACCOUNT_CONFLICT_OF_INTEREST');
    api.placeHold.and.returnValue(of(hold()));
    c.submitHold();
    expect(api.placeHold.calls.allArgs().map(args => args[4])).toEqual([key, key]);
    expect(api.placeHold.calls.argsFor(0).slice(0, 3)).toEqual(['acc-1', '25.5', 'Orden judicial']);
  });

  it('liberar pide motivo y envía la versión; cancelar no envía nada', async () => {
    const f = mount();
    confirmation.askReason.and.resolveTo(null);
    await f.componentInstance.release(hold());
    expect(api.releaseHold).not.toHaveBeenCalled();
    confirmation.askReason.and.resolveTo('Orden levantada');
    api.releaseHold.and.returnValue(of(hold({ status: 'RELEASED' })));
    await f.componentInstance.release(hold());
    expect(api.releaseHold).toHaveBeenCalledWith('acc-1', 'h1', 1, 'Orden levantada');
  });
});
