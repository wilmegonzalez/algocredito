import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ConfirmationService } from '../../core/confirmation.service';
import { OperationalContextService } from '../../core/operational-context.service';
import { SessionService } from '../../core/session.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { AccountBankDepositsView, BankDeposit, BankDepositContext, CustomerAccountDetail } from './accounts.models';
import { AccountBankDepositsComponent } from './components/account-bank-deposits.component';

/**
 * Depósitos por transferencia bancaria y cheque (189). Registrar no acredita: queda en tránsito, fuera del saldo,
 * hasta que otra persona lo confirma en el banco. La pantalla muestra lo que cada quien puede hacer; el servidor decide.
 */
function deposit(overrides: Partial<BankDeposit> = {}): BankDeposit {
  return { id: 'd-1', accountId: 'acc-1', accountNumber: 'AHO-000001', channel: 'TRANSFER', status: 'RECEIVED', bankAccountId: 'b-1',
    bankName: 'Banco Principal', amount: '2500.00', currency: 'DOP', bankReference: 'AB-1234', valueDate: '2026-11-10', payerName: 'Lucía Banca',
    payerDocument: '•••5678', payerBank: null, checkAccount: null, checkNumber: null, note: null, representedOf: null,
    expiresAt: '2099-12-10T00:00:00Z', registeredAt: '2026-11-10T14:00:00Z', registeredByName: 'Registro', confirmedAt: null,
    confirmedByName: null, bankConfirmation: null, closedAt: null, closedByName: null, closeReason: null, operationalDate: null,
    voucherNumber: null, version: 1, holderName: null, reversalId: null, reversalStatus: null, reversalVersion: null,
    reversalReviewReason: null, reversalVoucherNumber: null,
    capabilities: { canConfirm: true, selfConfirmationBlocked: false, canReject: true, canReturn: false, canRequestReversal: false,
      canDecideReversal: false, canCancelReversal: false, selfReversalDecisionBlocked: false }, ...overrides };
}
function view(overrides: Partial<AccountBankDepositsView> = {}): AccountBankDepositsView {
  return { total: 1, page: 1, pageSize: 10, inTransit: { count: 1, amount: '2500.00' }, items: [deposit()], ...overrides };
}
const context: BankDepositContext = { accountId: 'acc-1', accountNumber: 'AHO-000001', currency: 'DOP', branchId: 'br-1', branchName: 'Principal',
  holderClientId: 'c-1', pendingDays: 30, bankAccounts: [{ id: 'b-1', name: 'Banco Principal', glAccountCode: '1120' }], returnedChecks: [] };
const account = { id: 'acc-1', currency: 'DOP', status: 'ACTIVE' } as unknown as CustomerAccountDetail;

describe('Cuentas de Clientes — depósitos por transferencia y cheque', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  const confirmation = { askReason: jasmine.createSpy('askReason'), ask: jasmine.createSpy('ask') };
  let permissions: string[];

  beforeEach(() => {
    permissions = ['accounts.deposits.create', 'accounts.deposits.approve'];
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['accountBankDeposits', 'bankDepositContext', 'registerBankDeposit',
      'confirmBankDeposit', 'closeBankDeposit', 'requestBankDepositReversal', 'decideBankDepositReversal', 'bankDepositVoucher']);
    api.accountBankDeposits.and.returnValue(of(view()));
    api.bankDepositContext.and.returnValue(of(context));
    confirmation.askReason.calls.reset(); confirmation.ask.calls.reset(); toast.success.calls.reset(); toast.error.calls.reset();
    TestBed.configureTestingModule({ imports: [AccountBankDepositsComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast },
      { provide: ConfirmationService, useValue: confirmation },
      { provide: OperationalContextService, useValue: { operationalDate: () => '2026-11-10' } },
      { provide: SessionService, useValue: { hasPermission: (key: string) => permissions.includes(key) } }] });
  });
  afterEach(() => TestBed.resetTestingModule());

  function mount() {
    const f = TestBed.createComponent(AccountBankDepositsComponent);
    f.componentRef.setInput('account', account);
    f.detectChanges();
    return f;
  }
  const text = (host: HTMLElement, id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  it('lo pendiente se muestra en tránsito, fuera del saldo, y quien no lo registró puede confirmarlo', () => {
    const f = mount(); const host = f.nativeElement as HTMLElement;
    expect(text(host, 'bank-deposits-in-transit')).toContain('2,500.00');
    expect(text(host, 'bank-deposits-in-transit')).toContain('No forma parte del saldo');
    expect(text(host, 'bank-deposit-row')).toContain('En tránsito: por confirmar');
    expect(host.querySelector('[data-testid="bank-deposit-confirm"]')).not.toBeNull();
  });

  it('quien lo registró no ve el botón de confirmar y se le explica', () => {
    api.accountBankDeposits.and.returnValue(of(view({ items: [deposit({ capabilities: { ...deposit().capabilities, canConfirm: false,
      selfConfirmationBlocked: true } })] })));
    const f = mount(); const host = f.nativeElement as HTMLElement;
    expect(host.querySelector('[data-testid="bank-deposit-confirm"]')).toBeNull();
    expect(text(host, 'bank-deposit-row')).toContain('Lo registraste: lo confirma otra persona.');
  });

  it('registrar una transferencia exige banco, importe, referencia y ordenante; envía una clave estable', () => {
    api.registerBankDeposit.and.returnValue(of({ ...deposit(), replayed: false }));
    const f = mount(); const c = f.componentInstance;
    c.openForm('TRANSFER');
    expect(c.form.bankAccountId).toBe('b-1');
    c.submit();
    expect(api.registerBankDeposit).not.toHaveBeenCalled();
    expect(c.formError).toContain('importe');
    c.form = { ...c.form, amount: '2500.00', bankReference: 'AB-1234', payerName: 'Lucía Banca' };
    c.submit();
    const [, input] = api.registerBankDeposit.calls.mostRecent().args;
    expect(input).toEqual(jasmine.objectContaining({ channel: 'TRANSFER', bankAccountId: 'b-1', amount: '2500.00', bankReference: 'AB-1234',
      checkAccount: null, checkNumber: null, representedOf: null }));
    expect(input.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(toast.success.calls.mostRecent().args[0]).toContain('otra persona debe confirmarlo');
  });

  it('un cheque pide banco librado, cuenta y número; un error del servidor queda en el formulario', () => {
    api.registerBankDeposit.and.returnValue(throwError(() => ({ status: 409, error: { code: 'ACCOUNT_BANK_DEPOSIT_DUPLICATE',
      message: 'Ese cheque ya está registrado.' } })));
    const f = mount(); const c = f.componentInstance;
    c.openForm('CHECK');
    c.form = { ...c.form, amount: '900.00', payerName: 'Librador SRL' };
    c.submit();
    expect(c.formError).toContain('banco, la cuenta y el número');
    c.form = { ...c.form, payerBank: 'Banco Popular', checkAccount: '7001-55', checkNumber: '000123' };
    c.submit();
    expect(api.registerBankDeposit).toHaveBeenCalled();
    expect(c.formError).toContain('Ese cheque ya está registrado');
  });

  it('confirmar pide dónde se verificó en el banco y avisa del comprobante', async () => {
    confirmation.askReason.and.resolveTo('Extracto BP línea 3');
    api.confirmBankDeposit.and.returnValue(of({ ...deposit({ status: 'CREDITED', voucherNumber: 'MOV-2026-000100' }), replayed: false }));
    const f = mount();
    await f.componentInstance.confirm(deposit());
    expect(api.confirmBankDeposit).toHaveBeenCalledWith('d-1', 1, 'Extracto BP línea 3');
    expect(toast.success).toHaveBeenCalledWith('Depósito acreditado: MOV-2026-000100.');
  });

  it('un reverso sin fondos se informa como revisión, no como éxito', async () => {
    confirmation.askReason.and.resolveTo('Cheque devuelto tarde por el banco');
    api.requestBankDepositReversal.and.returnValue(of({ id: 'r-1', status: 'REVIEW_REQUIRED', reviewReason: 'La cuenta no tiene disponible suficiente.',
      replayed: false }));
    const f = mount();
    await f.componentInstance.requestReversal(deposit({ status: 'CREDITED' }));
    expect(toast.error.calls.mostRecent().args[0]).toContain('Reverso en revisión');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('sin la versión de la base (503) la sección no se muestra; sin permiso de registrar no hay botones', () => {
    permissions = ['accounts.view'];
    api.accountBankDeposits.and.returnValue(throwError(() => ({ status: 503 })));
    const f = mount(); const host = f.nativeElement as HTMLElement;
    expect(host.querySelector('[data-testid="account-bank-deposits"]')).toBeNull();
  });
});
