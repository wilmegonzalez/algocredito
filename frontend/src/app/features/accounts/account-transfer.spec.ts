import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { AccountTransfer, CustomerAccountDetail, TransferContext, TransferDestination, TransferVoucher } from './accounts.models';
import { AccountTransferComponent } from './components/account-transfer.component';

/** Fase 2E (169): la pantalla prepara la transferencia; el servidor decide destino, fondos, aprobación y límites. */
function detail(overrides: Partial<CustomerAccountDetail> = {}): CustomerAccountDetail {
  return { id: 'acc-1', accountNumber: 'AHO-2026-000001', status: 'ACTIVE', restriction: 'NONE', currency: 'DOP', productId: 'p-1',
    productType: 'SAVINGS_DEMAND', productCode: 'AHO-01', productName: 'Ahorro', productVersion: 1, requiresOpeningApproval: true,
    family: 'AHO', branchName: 'Principal', requestedBy: 'x', requestedAt: '2026-10-20T10:00:00Z', requestReason: null,
    decidedAt: null, decisionReason: null, activatedAt: null, closedAt: null, closeReason: null, version: 2,
    holderClientId: 'c-1', holderFirstName: 'Ana', holderLastName: 'Díaz', ledgerBalance: '10000.00', heldBalance: '0.00',
    minimumBalance: '0.00', availableBalance: '10000.00', balanceSource: 'SUBLEDGER', monetaryOperations: 'CASH_DEPOSITS_WITHDRAWALS_AND_TRANSFERS',
    capabilities: { canApprove: false, canReject: false, canSuspend: true, canReactivate: false, canRestrict: true, canClose: false,
      selfApprovalBlocked: false, canTransfer: true }, parties: [], events: [], ...overrides };
}
function context(overrides: Partial<TransferContext> = {}): TransferContext {
  return { accountId: 'acc-1', accountNumber: 'AHO-2026-000001', currency: 'DOP', status: 'ACTIVE', restriction: 'NONE',
    branchName: 'Principal', productName: 'Ahorro',
    holder: { clientId: 'c-1', firstName: 'Ana', lastName: 'Díaz', relationship: 'PRIMARY_HOLDER' },
    balance: { ledgerBalance: '10000.00', heldBalance: '0.00', minimumBalance: '0.00', availableBalance: '10000.00' },
    policy: { transfersEnabled: true, approvalThreshold: '5000.00', maxPerOperation: null, maxPerDay: null, transferredToday: '0.00',
      committedPending: '0.00', remainingToday: null },
    accountingConfigured: true, commercialAvailable: true, authorized: true, canRequest: true, canExecute: true, ...overrides };
}
const destination: TransferDestination = { accountId: 'acc-2', accountNumber: 'AHO-2026-000002', productName: 'Ahorro', currency: 'DOP',
  branchId: 'b-1', branchName: 'Principal', sameBranch: true, status: 'ACTIVE', holderName: 'B*** R****', sameHolder: false, eligible: true, reasons: [] };
const caps = { canApprove: false, canReject: false, canCancel: false, canRequestReversal: true, selfApprovalBlocked: false };
const executed = { id: 't-1', status: 'EXECUTED', effectiveStatus: 'EXECUTED', voucherNumber: 'MOV-2026-000007', amount: '1500.00',
  currency: 'DOP', version: 2, originAccountId: 'acc-1', destinationAccountId: 'acc-2', originAccountNumber: 'AHO-2026-000001',
  destinationAccountNumber: 'AHO-2026-000002', concept: 'Pago', requestedAt: '2026-10-20T10:00:00Z', reversalId: null,
  reversalStatus: null, capabilities: caps } as unknown as AccountTransfer;

describe('Cuentas de Clientes — transferencias internas', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  function configure() {
    TestBed.configureTestingModule({ imports: [AccountTransferComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast }] });
  }
  function mount(account = detail()) {
    const f = TestBed.createComponent(AccountTransferComponent);
    f.componentRef.setInput('account', account);
    f.detectChanges();
    return f;
  }
  const refresh = (f: ReturnType<typeof mount>) => { f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges(); };

  beforeEach(() => {
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['transfers', 'transferContext', 'transferDestination', 'createTransfer',
      'transferVoucher', 'transferReversalVoucher', 'decideTransfer', 'requestTransferReversal']);
    api.transfers.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    api.transferContext.and.returnValue(of(context()));
    api.transferDestination.and.returnValue(of(destination));
    api.transferVoucher.and.returnValue(of({ id: 'v-1', voucherNumber: 'MOV-2026-000007', snapshotSha256: 'a'.repeat(64), issuedAt: '',
      snapshot: { documentType: 'ACCOUNT_TRANSFER', voucherNumber: 'MOV-2026-000007', amount: '1500.00', currency: 'DOP',
        company: { name: 'Empresa' }, branch: { name: 'Principal' }, operator: { name: 'Op' },
        origin: { accountNumber: 'AHO-2026-000001', holderName: 'Ana Díaz' }, destination: { accountNumber: 'AHO-2026-000002', holderName: 'B*** R****' },
        approval: { required: false } } } as unknown as TransferVoucher));
    toast.success.calls.reset();
    configure();
  });
  afterEach(() => TestBed.resetTestingModule());

  it('sin capacidad no hay botón; con capacidad muestra el disponible del servidor', () => {
    const blocked = mount(detail({ capabilities: { ...detail().capabilities!, canTransfer: false } }));
    expect(blocked.nativeElement.querySelector('[data-testid="transfer-new"]')).toBeNull();
    TestBed.resetTestingModule(); configure();
    const f = mount();
    f.nativeElement.querySelector('[data-testid="transfer-new"]').click();
    refresh(f);
    expect(api.transferContext).toHaveBeenCalledWith('acc-1');
    expect(f.nativeElement.querySelector('[data-testid="transfer-available"]').textContent).toContain('10,000.00');
  });

  it('exige destino elegible, concepto e importe dentro del disponible; marca la aprobación desde el umbral', () => {
    const c = mount().componentInstance;
    c.start();
    c.form!.amount = '1500'; c.form!.concept = 'Pago de cuota';
    expect(c.ready).toBeFalse();
    c.form!.destinationNumber = 'AHO-2026-000002';
    c.lookup();
    expect(api.transferDestination).toHaveBeenCalledWith('acc-1', 'AHO-2026-000002');
    expect(c.ready).toBeTrue();
    c.form!.amount = '20000';
    expect(c.overAvailable).toBeTrue();
    expect(c.ready).toBeFalse();
    c.form!.amount = '5000';
    expect(c.needsApproval).toBeTrue();
    c.form!.destination = { ...destination, eligible: false, reasons: ['BRANCH_HOLDER'] };
    expect(c.ready).toBeFalse();
  });

  it('sin producto habilitado ni contabilidad configurada no deja transferir', () => {
    api.transferContext.and.returnValue(of(context({ policy: { ...context().policy, transfersEnabled: false } })));
    const c = mount().componentInstance;
    c.start();
    expect(c.blocker).toContain('no admite transferencias');
    api.transferContext.and.returnValue(of(context({ accountingConfigured: false })));
    c.start();
    expect(c.blocker).toContain('pasivo de depósitos');
  });

  it('conserva la clave idempotente al reintentar tras un error y abre el comprobante al ejecutar', () => {
    const c = mount().componentInstance;
    c.start();
    c.form!.destinationNumber = 'AHO-2026-000002'; c.lookup();
    c.form!.amount = '1500'; c.form!.concept = 'Pago';
    const key = c.form!.key;
    api.createTransfer.and.returnValue(throwError(() => ({ status: 0 })));
    c.confirm(); c.submit();
    expect(c.form!.key).toBe(key);
    expect(c.form!.error).toContain('sin duplicarla');
    api.createTransfer.and.returnValue(of(executed));
    c.confirm(); c.submit();
    expect(api.createTransfer.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ idempotencyKey: key,
      destinationAccountId: 'acc-2', holderClientId: 'c-1', amount: '1500', concept: 'Pago' }));
    expect(api.transferVoucher).toHaveBeenCalledWith('t-1');
    expect(c.voucher?.voucherNumber).toBe('MOV-2026-000007');
  });

  it('historial con dirección y contraparte; el reverso exige motivo y evidencia', () => {
    api.transfers.and.returnValue(of({ items: [{ ...executed, direction: 'OUTGOING' } as AccountTransfer], total: 1, page: 1, pageSize: 10 }));
    const f = mount();
    const table = f.nativeElement.querySelector('[data-testid="transfers-table"]');
    expect(table.textContent).toContain('Enviada');
    expect(table.textContent).toContain('AHO-2026-000002');
    expect(table.textContent).toContain('−1,500.00');
    const c = f.componentInstance;
    c.askReversal(c.history[0]!);
    expect(c.reversalReady).toBeFalse();
    c.reversal!.reason = 'Error del operador'; c.reversal!.evidence = 'Solicitud firmada del titular';
    expect(c.reversalReady).toBeTrue();
  });

  it('193: una cuenta de otra sucursal se identifica como tal y la confirmación nombra ambas sucursales', () => {
    const remote = { ...destination, branchId: 'b-2', branchName: 'Norte', sameBranch: false, sameHolder: true };
    api.transferDestination.and.returnValue(of(remote));
    const f = mount(); const c = f.componentInstance;
    c.start(); refresh(f);
    c.form!.destinationNumber = 'AHO-2026-000002'; c.form!.amount = '100'; c.form!.concept = 'Entre sucursales';
    c.lookup(); refresh(f);
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="transfer-destination-branch"]')!.textContent).toContain('Norte');
    expect(el.querySelector('[data-testid="transfer-destination-branch"]')!.textContent).toContain('Otra sucursal');
    expect(c.ready).toBeTrue();
    c.confirm(); refresh(f);
    expect(el.querySelector('[data-testid="transfer-summary"]')!.textContent).toContain('Principal');
    expect(el.querySelector('[data-testid="transfer-summary-destination-branch"]')!.textContent).toContain('Norte');
  });

  it('194: otro titular en otra sucursal permite confirmar beneficiario e importe', () => {
    api.transferDestination.and.returnValue(of({ ...destination, branchId: 'b-2', branchName: 'Norte', sameBranch: false, eligible: true, reasons: [] }));
    const f = mount(); const c = f.componentInstance;
    c.start(); refresh(f);
    c.form!.destinationNumber = 'AHO-2026-000002'; c.form!.amount = '100'; c.form!.concept = 'Otro titular'; c.lookup(); refresh(f);
    expect((f.nativeElement as HTMLElement).textContent).not.toContain('solo a cuentas del mismo titular');
    expect(c.ready).toBeTrue();
    expect((f.nativeElement as HTMLElement).querySelector('[data-testid="transfer-destination-holder"]')!.textContent).toContain('otro titular');
    c.confirm(); refresh(f);
    expect((f.nativeElement as HTMLElement).querySelector('[data-testid="transfer-summary"]')!.textContent).toContain('Norte');
  });
});
