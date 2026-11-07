import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { AccountingCloseComponent } from './accounting-close.component';
import { AccountingCloseApiService } from '../data-access/accounting-close-api.service';
import { AccountingApiService } from '../data-access/accounting-api.service';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { BranchSelectionService } from '../../../core/branch-selection.service';

const accounts = [
  { id: 'a3400', code: '3400', name: 'Resultado del ejercicio', accountType: 'EQUITY', isActive: true, allowsPosting: true, controlledBy: null },
  { id: 'a3300', code: '3300', name: 'Resultados acumulados', accountType: 'EQUITY', isActive: true, allowsPosting: true, controlledBy: null },
  { id: 'a1120', code: '1120', name: 'Bancos', accountType: 'ASSET', isActive: true, allowsPosting: true, controlledBy: 'BANK' },
  { id: 'a2400', code: '2400', name: 'Préstamos por pagar', accountType: 'LIABILITY', isActive: true, allowsPosting: true, controlledBy: null },
  { id: 'a4990', code: '4990', name: 'Otros ingresos', accountType: 'INCOME', isActive: true, allowsPosting: true, controlledBy: null }
];

describe('Contabilidad → Cierre y control (144)', () => {
  function setup(options: { permissions?: boolean; userId?: string; canViewAll?: boolean; scope?: ReturnType<typeof signal<{ canViewAll: boolean } | null>> } = {}) {
    const calls: Record<string, unknown[]> = { close: [], approve: [], prepare: [], run: [], read: [] };
    const api = {
      health: () => of({ status: 'WARNING', checkedAt: '', lastPostingAt: null, checks: [
        { key: 'SCHEMA', status: 'OK', detail: 'Esquema 144; esperado 144' },
        { key: 'RECONCILIATION', status: 'WARNING', detail: 'Sin conciliación ejecutada' }] }),
      latestReconciliation: () => of(null),
      runReconciliation: () => { calls['run']!.push(true); return of({ asOf: '2026-09-30', status: 'OK', sections: [
        { key: 'PORTFOLIO', label: 'Cartera vs mayor', status: 'OK', metric: 'Cuadra' }] }); },
      yearEnd: () => of({ settings: { resultAccountId: 'a3400', retainedEarningsAccountId: 'a3300' }, closes: [],
        fiscalYearStartMonth: 1, baseCurrency: 'DOP', today: '2026-09-30' }),
      previewYearClose: (year: number) => of({ fiscalYear: year, currency: 'DOP', periodStart: `${year}-01-01`, periodEnd: `${year}-12-31`,
        transferDate: `${year + 1}-01-01`, settings: null, periods: [], blockers: [], canClose: true,
        incomeTotal: '3000.00', expenseTotal: '2300.00', result: '700.00', closingLines: 5, resultByBranch: [] }),
      closeYear: (year: number, reason: string) => { calls['close']!.push([year, reason]); return of({ id: 'c1' }); },
      adoptions: () => of({ baseCurrency: 'DOP', today: '2026-09-30', adoptions: [], current: {
        id: 'ad1', strategy: 'OPENING_BALANCE_DATE', currency: 'DOP', cutoverDate: '2026-09-30', status: 'DRAFT',
        integrity: {}, totals: {}, progress: {}, notes: null, preparedBy: 'u-maker', preparedAt: '2026-09-30T10:00:00Z',
        approvedBy: null, approvedAt: null, completedAt: null, cancelReason: null,
        lines: [
          { lineNumber: 1, kind: 'LOAN_POSITION', accountId: 'a1200', accountCode: '1200', direction: 'DEBIT', amount: '6500.00', branchId: 's1', loanId: 'l1', component: 'ADOPTION_PRINCIPAL', evidence: 'Préstamo' },
          { lineNumber: 2, kind: 'EQUITY_OFFSET', accountId: 'a3300', accountCode: '3300', direction: 'CREDIT', amount: '6500.00', branchId: 's1', loanId: null, component: null, evidence: 'Patrimonio' }
        ] } }),
      integrity: () => of({ strategy: 'OPENING_BALANCE_DATE', cutoverDate: '2026-09-30', currency: 'DOP', checkedAt: '', passed: true, blocking: [],
        checks: [{ code: 'UNPOSTED_EVENTS', count: 2, blocks: [], description: 'Hechos sin asiento' }] }),
      approveAdoption: (id: string) => { calls['approve']!.push(id); return of({}); },
      prepareAdoption: (body: unknown) => { calls['prepare']!.push(body); return of({}); },
      retention: () => of({ policy: { retentionYears: 10, legalBasis: 'Ley 11-92', updatedAt: null }, purge: 'Nadie borra.', classes: [] })
    };
    TestBed.configureTestingModule({
      imports: [AccountingCloseComponent],
      providers: [
        { provide: AccountingCloseApiService, useValue: api },
        { provide: AccountingApiService, useValue: { bankAccounts: () => of([{ id: 'b1', name: 'Banco Popular', isActive: true }]) } },
        { provide: AccountingOverviewFacade, useValue: { branches: [{ id: 's1', name: 'Principal' }], accounts, isOwner: false, canWriteAccounting: true } },
        { provide: SessionService, useValue: { session: () => ({ role: 'CUSTOM', user: { id: options.userId ?? 'u-checker' } }),
          hasRolePermission: () => options.permissions ?? true, canWriteModule: () => true, moduleWriteMessage: () => '' } },
        { provide: ToastService, useValue: { success: () => undefined } },
        { provide: ConfirmationService, useValue: { askReason: async () => 'Cierre aprobado por la gerencia' } },
        { provide: BranchSelectionService, useValue: { context: options.scope ?? (() => ({ canViewAll: options.canViewAll ?? true })) } }
      ]
    });
    const health = spyOn(api, 'health').and.callThrough();
    const latest = spyOn(api, 'latestReconciliation').and.callThrough();
    const fixture = TestBed.createComponent(AccountingCloseComponent);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, calls, health, latest };
  }

  it('C-11: con acceso limitado explica el alcance y no pide datos de toda la empresa', () => {
    const { fixture, health, latest } = setup({ canViewAll: false });
    const element = fixture.nativeElement as HTMLElement;
    expect(health).not.toHaveBeenCalled();
    expect(latest).not.toHaveBeenCalled();
    expect(element.querySelector('.form-error')).toBeNull();
    expect(element.querySelector('[role="tablist"]')).toBeNull();
    expect(element.textContent).toContain('toda la empresa');
    expect(element.querySelector('h3')).toBeNull();
  });

  it('C-11: no pide nada hasta conocer el alcance, y entonces carga una sola vez', () => {
    const scope = signal<{ canViewAll: boolean } | null>(null);
    const { fixture, health, latest } = setup({ scope });
    expect(health).not.toHaveBeenCalled();
    expect(latest).not.toHaveBeenCalled();
    scope.set({ canViewAll: true });
    fixture.detectChanges();
    expect(health).toHaveBeenCalledTimes(1);
    expect(latest).toHaveBeenCalledTimes(1);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Esquema 144; esperado 144');
    scope.set({ canViewAll: true });
    fixture.detectChanges();
    expect(health).toHaveBeenCalledTimes(1);
  });

  it('C-11: si el alcance llega limitado después de abrir, no pide nada y lo explica', () => {
    const scope = signal<{ canViewAll: boolean } | null>(null);
    const { fixture, health } = setup({ scope });
    scope.set({ canViewAll: false });
    fixture.detectChanges();
    expect(health).not.toHaveBeenCalled();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('toda la empresa');
  });

  it('C-11: con acceso a todas las sucursales conserva la salud y el tablero', () => {
    const { fixture, health, latest } = setup({ canViewAll: true });
    expect(health).toHaveBeenCalled();
    expect(latest).toHaveBeenCalled();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Esquema 144; esperado 144');
  });

  it('muestra la salud contable y ejecuta la conciliación bajo pedido', () => {
    const { fixture, component, calls } = setup();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Esquema 144; esperado 144');
    expect(text).toContain('Todavía no hay una conciliación ejecutada.');
    component.runReconciliation();
    fixture.detectChanges();
    expect(calls['run']!.length).toBe(1);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Cartera vs mayor');
  });

  it('propone el último ejercicio terminado, solo ofrece hojas de patrimonio y cierra con motivo', async () => {
    const { fixture, component, calls } = setup();
    component.setSection('CIERRE');
    fixture.detectChanges();
    expect(component.fiscalYear).toBe(2025);
    expect(component.equityAccounts.map((account) => account.code)).toEqual(['3400', '3300']);
    await component.closeYear();
    expect(calls['close']).toEqual([[2025, 'Cierre aprobado por la gerencia']]);
  });

  it('sin permiso de cierre anual no cierra', async () => {
    const { component, calls } = setup({ permissions: false });
    component.setSection('CIERRE');
    await component.closeYear();
    expect(calls['close']).toEqual([]);
  });

  it('la adopción la aprueba otra persona y los saldos declarados no usan cuentas controladas ni de resultados', () => {
    const maker = setup({ userId: 'u-maker' });
    maker.component.setSection('ADOPCION');
    maker.fixture.detectChanges();
    const text = (maker.fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Tú la preparaste: la aprueba otra persona.');
    expect(text).not.toContain('Aprobar y asentar');
    expect(maker.component.balanceAccounts.map((account) => account.code)).toEqual(['3400', '3300', '2400']);
    expect(maker.component.adoptionForm.bankBalances).toEqual([{ bankAccountId: 'b1', balance: '', evidence: '' }]);
    TestBed.resetTestingModule();
    const checker = setup();
    checker.component.setSection('ADOPCION');
    checker.fixture.detectChanges();
    checker.component.approveAdoption('ad1');
    expect(checker.calls['approve']).toEqual(['ad1']);
  });
});
