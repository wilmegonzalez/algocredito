import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { BranchSelectionService } from '../../core/branch-selection.service';
import { OperationalContextService } from '../../core/operational-context.service';
import { BrowserFileService } from '../../shared/services/browser-file.service';
import { AccountsApi } from './accounts-api.service';
import type { AccountMovementsDetail, AccountMovementsDetailItem, AccountMovementsSummary } from './accounts.models';
import { AccountMovementsReportComponent } from './components/account-movements-report.component';

/** Reporte de movimientos por período: lee el resumen del servidor y no calcula importes. */
describe('Reporte de movimientos de cuentas', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  let files: jasmine.SpyObj<BrowserFileService>;
  const summary = (): AccountMovementsSummary => ({ from: '2026-11-01', to: '2026-11-10',
    totals: [{ currency: 'DOP', movements: 3, credits: '1500.00', debits: '2300.50', net: '-800.50', accounts: 2,
      openingBalance: '5000.00', closingBalance: '4199.50' }],
    groups: [
      { currency: 'DOP', group: 'DEPOSIT', kind: 'DEPOSIT', concept: 'Depósito en efectivo', reversal: false, count: 1, credits: '1500.00', debits: '0.00', net: '1500.00' },
      { currency: 'DOP', group: 'DEPOSIT_REVERSAL', kind: 'DEPOSIT_REVERSAL', concept: 'Reverso de depósito', reversal: true, count: 1, credits: '0.00', debits: '800.00', net: '-800.00' },
      { currency: 'DOP', group: 'LOAN_PAYMENT:AUTO', kind: 'LOAN_PAYMENT', concept: 'Débito automático de cuota', reversal: false, count: 1, credits: '0.00', debits: '1500.50', net: '-1500.50' }] });

  const item = (overrides: Partial<AccountMovementsDetailItem> = {}): AccountMovementsDetailItem => ({ id: 'm-1', accountId: 'a-1',
    operationalDate: '2026-11-03', recordedAt: '2026-11-03 10:15', accountNumber: 'AHO-000001', holderName: 'Ana Pérez', product: 'Ahorro',
    branch: 'Principal', movementType: 'CASH_DEPOSIT', kind: 'DEPOSIT', concept: 'Depósito en efectivo', direction: 'CREDIT',
    amount: '1500.00', currency: 'DOP', balanceAfter: '6500.00', state: 'ORIGINAL', closing: false, voucher: 'MOV-2026-000010',
    cashOperation: 'CJ-000004', counterpart: null, loan: null, correctsVoucher: null, correctsDate: null, reversedByVoucher: null,
    reversedOn: null, ...overrides });
  const detail = (overrides: Partial<AccountMovementsDetail> = {}): AccountMovementsDetail => ({ from: '2026-11-01', to: '2026-11-10',
    total: 3, page: 1, pageSize: 25, holderNamesIncluded: true, items: [item(),
      item({ id: 'm-2', operationalDate: '2026-11-05', concept: 'Reverso de depósito', kind: 'DEPOSIT_REVERSAL', direction: 'DEBIT',
        amount: '800.00', balanceAfter: '5700.00', state: 'CORRECTION', correctsVoucher: 'MOV-2026-000002', correctsDate: '2026-10-20' }),
      item({ id: 'm-3', operationalDate: '2026-11-07', concept: 'Retiro en efectivo · cierre de cuenta', kind: 'WITHDRAWAL',
        direction: 'DEBIT', amount: '1500.50', balanceAfter: '0.00', state: 'REVERSED', closing: true,
        reversedByVoucher: 'MOV-2026-000020', reversedOn: '2026-11-09' })], ...overrides });

  function create(canExport = true) {
    TestBed.configureTestingModule({
      imports: [AccountMovementsReportComponent],
      providers: [provideRouter([]), { provide: AccountsApi, useValue: api }, { provide: BrowserFileService, useValue: files },
        { provide: OperationalContextService, useValue: { operationalDate: () => '2026-11-10' } },
        { provide: BranchSelectionService, useValue: { context: () => ({ branches: [{ id: 'b-1', name: 'Principal' }, { id: 'b-2', name: 'Norte' }] }) } }]
    });
    const fixture = TestBed.createComponent(AccountMovementsReportComponent);
    fixture.componentInstance.canExport = canExport;
    fixture.componentInstance.products = [{ id: 'p-1', code: 'AHO-01', name: 'Ahorro', currency: 'DOP' } as never,
      { id: 'p-2', code: 'AHO-US', name: 'Ahorro dólares', currency: 'USD' } as never];
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(() => {
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['accountMovementsSummary', 'accountMovementsDetail', 'exportAccountMovements']);
    files = jasmine.createSpyObj<BrowserFileService>('BrowserFileService', ['download']);
    api.accountMovementsSummary.and.returnValue(of(summary()));
    api.accountMovementsDetail.and.returnValue(of(detail()));
  });
  afterEach(() => TestBed.resetTestingModule());

  it('parte del mes de la fecha operativa y muestra saldos, neto y cada tipo con sus correcciones', () => {
    const fixture = create(); const host = fixture.nativeElement as HTMLElement;
    expect(api.accountMovementsSummary).toHaveBeenCalledWith({ from: '2026-11-01', to: '2026-11-10' });
    const totals = host.querySelector('[data-testid="movements-total-DOP"]')!.textContent!;
    expect(totals).toContain('5,000.00 DOP');
    expect(totals).toContain('4,199.50 DOP');
    expect(totals).toContain('-800.50');
    expect(totals).toContain('3 movimientos');
    expect(totals).toContain('2 cuentas');
    const rows = [...host.querySelectorAll('[data-testid="movements-group"]')].map(row => row.textContent!.replace(/\s+/g, ' ').trim());
    expect(rows.length).toBe(3);
    expect(rows[1]).toContain('Reverso de depósito');
    expect(rows[1]).toContain('Corrección');
    expect(rows[0]).not.toContain('Corrección');
    expect(rows[2]).toContain('Débito automático de cuota');
  });

  it('filtra por período y producto en el servidor; un período al revés no consulta', () => {
    const fixture = create(); const component = fixture.componentInstance;
    component.filters = { from: '2026-10-01', to: '2026-10-31', productId: 'p-1', branchId: 'b-2', account: ' aho-000001 ', currency: 'USD' };
    component.load();
    const expected = { from: '2026-10-01', to: '2026-10-31', productId: 'p-1', branchId: 'b-2', account: 'aho-000001', currency: 'USD' };
    expect(api.accountMovementsSummary.calls.mostRecent().args[0]).toEqual(expected);
    expect(api.accountMovementsDetail.calls.mostRecent().args[0]).toEqual({ ...expected, page: 1, pageSize: 25 });
    const calls = api.accountMovementsSummary.calls.count();
    component.filters = { ...component.filters, from: '2026-11-05', to: '2026-11-01' }; component.load();
    expect(api.accountMovementsSummary.calls.count()).toBe(calls);
    expect(component.error).toContain('período válido');
  });

  it('una consulta nueva descarta la anterior que no ha respondido', () => {
    const slow = new Subject<AccountMovementsSummary>();
    api.accountMovementsSummary.and.returnValues(slow, of({ ...summary(), from: '2026-10-01' }));
    const fixture = create(); const component = fixture.componentInstance;
    component.load();
    slow.next({ ...summary(), from: '2026-09-01' });
    expect(component.summary!.from).toBe('2026-10-01');
  });

  it('sin movimientos lo dice y no ofrece exportar; un error del servidor se muestra', () => {
    api.accountMovementsSummary.and.returnValue(of({ from: '2026-11-01', to: '2026-11-10', groups: [],
      totals: [{ currency: 'DOP', movements: 0, credits: '0.00', debits: '0.00', net: '0.00', accounts: 2, openingBalance: '10.00', closingBalance: '10.00' }] }));
    api.accountMovementsDetail.and.returnValue(of(detail({ total: 0, items: [] })));
    const fixture = create(); const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('[data-testid="movements-empty"]')!.textContent).toContain('Sin movimientos');
    expect(host.querySelector('[data-testid="movements-detail-empty"]')!.textContent).toContain('Sin movimientos en el período');
    expect((host.querySelector('[data-testid="movements-export"]') as HTMLButtonElement).disabled).toBeTrue();
    api.accountMovementsSummary.and.returnValue(throwError(() => ({ status: 422, error: { code: 'ACCOUNT_MOVEMENTS_PERIOD_FUTURE',
      message: 'El período no puede terminar después de hoy (fecha de la empresa).' } })));
    fixture.componentInstance.load(); fixture.detectChanges();
    expect(host.querySelector('[data-testid="movements-error"]')!.textContent).toContain('después de hoy');
  });

  it('detalle: fecha, cuenta, estado, enlaces de corrección y cierre; sucursal y moneda solo si hay opciones', () => {
    const fixture = create(); const host = fixture.nativeElement as HTMLElement;
    expect(api.accountMovementsDetail).toHaveBeenCalledWith({ from: '2026-11-01', to: '2026-11-10', page: 1, pageSize: 25 });
    const rows = [...host.querySelectorAll('[data-testid="movements-detail-row"]')].map(row => row.textContent!.replace(/\s+/g, ' ').trim());
    expect(rows.length).toBe(3);
    expect(rows[0]).toContain('AHO-000001');
    expect(rows[0]).toContain('Ana Pérez');
    expect(rows[0]).toContain('6,500.00');
    expect(rows[0]).toContain('CJ-000004');
    expect(rows[1]).toContain('Corrección');
    expect(rows[1]).toContain('Corrige MOV-2026-000002');
    expect(rows[2]).toContain('cierre de cuenta');
    expect(rows[2]).toContain('Revertido por MOV-2026-000020');
    expect(host.querySelector('[data-testid="movements-detail-count"]')!.textContent).toContain('3 movimientos');
    expect(host.querySelector('[data-testid="movements-branch"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-testid="movements-currency"] option').length).toBe(3);
  });

  it('tipo y estado acotan el detalle y el archivo, no el resumen; paginación en el servidor', () => {
    api.accountMovementsDetail.and.returnValue(of(detail({ total: 60 })));
    const fixture = create(); const component = fixture.componentInstance;
    const summaries = api.accountMovementsSummary.calls.count();
    component.detailFilters = { type: 'FEE_DEBIT', state: 'CORRECTION' }; component.loadDetail(1);
    expect(api.accountMovementsDetail.calls.mostRecent().args[0]).toEqual({ from: '2026-11-01', to: '2026-11-10', type: 'FEE_DEBIT',
      state: 'CORRECTION', page: 1, pageSize: 25 });
    expect(api.accountMovementsSummary.calls.count()).toBe(summaries);
    expect(component.lastPage).toBe(3);
    component.go(1);
    expect(api.accountMovementsDetail.calls.mostRecent().args[0].page).toBe(2);
    api.exportAccountMovements.and.returnValue(of(new Blob(['x'])));
    component.exportFile();
    expect(api.exportAccountMovements).toHaveBeenCalledWith({ from: '2026-11-01', to: '2026-11-10', type: 'FEE_DEBIT', state: 'CORRECTION' });
    component.clearDetailFilters();
    expect(api.accountMovementsDetail.calls.mostRecent().args[0]).toEqual({ from: '2026-11-01', to: '2026-11-10', page: 1, pageSize: 25 });
  });

  it('un número de cuenta inválido no consulta; una página tardía no pisa la vigente', () => {
    const slow = new Subject<AccountMovementsDetail>();
    const fixture = create(); const component = fixture.componentInstance;
    const calls = api.accountMovementsDetail.calls.count();
    component.filters = { ...component.filters, account: '1;DROP' }; component.load();
    expect(api.accountMovementsDetail.calls.count()).toBe(calls);
    expect(component.error).toContain('número de cuenta');
    component.filters = { ...component.filters, account: '' };
    api.accountMovementsDetail.and.returnValues(slow, of(detail({ page: 2 })));
    component.loadDetail(1); component.loadDetail(2);
    slow.next(detail({ page: 1 }));
    expect(component.detail!.page).toBe(2);
  });

  it('exporta el mismo período; sin permiso no hay botón y un archivo grande pide acotar', async () => {
    const fixture = create(); const component = fixture.componentInstance;
    api.exportAccountMovements.and.returnValue(of(new Blob(['x'])));
    component.exportFile();
    expect(api.exportAccountMovements).toHaveBeenCalledWith({ from: '2026-11-01', to: '2026-11-10' });
    expect(files.download.calls.mostRecent().args[1]).toBe('movimientos-cuentas-2026-11-01-a-2026-11-10.csv');
    api.exportAccountMovements.and.returnValue(throwError(() => ({ status: 422, error: new Blob([JSON.stringify({
      code: 'ACCOUNT_MOVEMENTS_EXPORT_TOO_LARGE', message: 'El período tiene 12000 movimientos y el archivo admite 10000: acota las fechas o el producto.' })],
      { type: 'application/json' }) })));
    component.exportFile();
    for (let i = 0; i < 50 && !component.exportError; i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(component.exportError).toContain('acota las fechas');
    TestBed.resetTestingModule();
    api.accountMovementsSummary.and.returnValue(of(summary()));
    const viewer = create(false);
    expect(viewer.nativeElement.querySelector('[data-testid="movements-export"]')).toBeNull();
  });
});
