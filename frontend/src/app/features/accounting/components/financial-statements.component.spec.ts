import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { FinancialStatementsComponent } from './financial-statements.component';
import { FinancialReportingApiService } from '../data-access/financial-reporting-api.service';
import { LoansApiService } from '../../loans/data-access/loans-api.service';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import { OperationalContextService } from '../../../core/operational-context.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';

const sheet = {
  statement: 'BALANCE_SHEET', from: '2026-04-01', to: '2026-04-30', comparative: null, currency: 'DOP',
  source: 'Líneas de asientos asentados', columns: [{ key: 'current', label: 'Al 2026-04-30' }],
  rows: [
    { kind: 'LINE', section: 'ASSET', lineId: 'cash', lineKey: 'CASH', label: 'Efectivo', amounts: { current: '62000.00' } },
    { kind: 'LINE', section: 'ASSET', lineId: 'ppe', lineKey: 'PPE', label: 'Activo fijo', amounts: { current: '-500.00' } },
    { kind: 'SECTION_TOTAL', section: 'ASSET', lineId: null, lineKey: null, label: 'Total activo', amounts: { current: '61500.00' } }
  ],
  validations: [{ code: 'EQUATION_MISMATCH', severity: 'ERROR', message: 'Activo − (pasivo + patrimonio) = 1.00.' }]
};

describe('Contabilidad → Estados financieros (143)', () => {
  function setup() {
    const calls: { statement: unknown[]; line: unknown[]; account: unknown[] } = { statement: [], line: [], account: [] };
    TestBed.configureTestingModule({
      imports: [FinancialStatementsComponent],
      providers: [
        provideRouter([]),
        { provide: FinancialReportingApiService, useValue: {
          statement: (code: string, filters: unknown) => { calls.statement.push([code, filters]); return of(sheet); },
          lineAccounts: (code: string, lineId: string) => { calls.line.push([code, lineId]);
            return of({ line: { id: lineId, label: 'Efectivo' }, columns: sheet.columns,
              accounts: [{ accountId: 'a1', accountCode: '1101', accountName: 'Caja general', amounts: { current: '62000.00' } }] }); },
          accountLines: (accountId: string) => { calls.account.push(accountId);
            return of({ account: { id: 'a1', code: '1101', name: 'Caja general', accountType: 'ASSET' }, total: 1,
              rows: [{ lineId: 'l1', entryId: 'e1', entryNumber: '7', date: '2026-04-05', description: 'Cobro', operationType: 'LOAN_PAYMENT',
                entryStatus: 'POSTED', reversalOfEntryId: null, branchName: null, debit: '100.00', credit: '0.00',
                source: { kind: 'PAYMENT', label: 'Recibo R-1', loanId: 'loan-1' } }] }); },
          configuration: () => of({ lines: [], mappings: [], cashFlowRules: [], cashEquivalents: [], unmapped: {} })
        } },
        { provide: LoansApiService, useValue: { loanProducts: () => of([{ id: 'p1', name: 'Personal' }]) } },
        { provide: AccountingOverviewFacade, useValue: { branches: [{ id: 's1', name: 'Principal' }], accounts: [], isOwner: true, canWriteAccounting: true } },
        { provide: OperationalContextService, useValue: { operationalDate: () => '2026-04-30' } },
        { provide: SessionService, useValue: { hasRolePermission: () => true, session: () => ({ role: 'OWNER' }), canWriteModule: () => true } },
        { provide: ToastService, useValue: { success: () => undefined } },
        { provide: BrowserFileService, useValue: { download: () => undefined } }
      ]
    });
    const fixture = TestBed.createComponent(FinancialStatementsComponent);
    fixture.detectChanges();
    return { fixture, calls, element: fixture.nativeElement as HTMLElement };
  }

  it('pide el estado con filtros y muestra las validaciones de la base', () => {
    const { element, calls } = setup();
    expect(calls.statement[0]).toEqual(['BALANCE_SHEET', jasmine.objectContaining({ to: '2026-04-30', comparison: 'PREVIOUS_PERIOD', scale: 'CENTS' })]);
    expect(element.textContent).toContain('Activo − (pasivo + patrimonio) = 1.00.');
    expect(element.querySelector('td.negative')?.textContent?.trim()).toBe('-500.00');
  });

  it('drill-down: línea → cuenta → línea de diario → operación original', () => {
    const { fixture, element, calls } = setup();
    (Array.from(element.querySelectorAll('button.link-button')).find((button) => button.textContent?.trim() === 'Efectivo') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(calls.line).toEqual([['BALANCE_SHEET', 'cash']]);
    (Array.from(element.querySelectorAll('button.link-button')).find((button) => button.textContent?.includes('1101')) as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(calls.account).toEqual(['a1']);
    const link = Array.from(element.querySelectorAll('a')).find((anchor) => anchor.textContent?.includes('Recibo R-1')) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/loans/loan-1');
  });
});
