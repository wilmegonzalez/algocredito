import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AccountingBooksComponent } from './accounting-books.component';
import { SessionService } from '../../../core/session.service';

const sessionStub = {
  session: () => ({ role: 'OWNER', user: { id: 'u1' } }),
  canWriteModule: () => true,
  moduleWriteMessage: () => '',
  hasRolePermission: () => true
};

describe('Contabilidad → Libros: balance → cuenta → asiento → líneas', () => {
  let fixture: ComponentFixture<AccountingBooksComponent>;
  let http: HttpTestingController;
  const element = () => fixture.nativeElement as HTMLElement;
  const button = (label: string) => Array.from(element().querySelectorAll('button'))
    .find((item) => item.textContent?.trim().startsWith(label)) as HTMLButtonElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AccountingBooksComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), { provide: SessionService, useValue: sessionStub }]
    }).compileComponents();
    fixture = TestBed.createComponent(AccountingBooksComponent);
    fixture.autoDetectChanges(true);
    http = TestBed.inject(HttpTestingController);
  });

  function flushOthers(): void {
    for (const request of http.match(() => true)) request.flush([]);
  }

  it('baja del balance jerárquico al mayor, al asiento y a sus líneas', async () => {
    http.expectOne((request) => request.url.endsWith('/accounting/reports/trial-balance')).flush({
      from: '2026-09-01', to: '2026-09-26', accounts: [],
      totals: [{ currency: 'DOP', periodDebits: '100.00', periodCredits: '100.00', openingBalance: '0.00', closingBalance: '0.00', balanced: true, interbranchPosition: '0.00' }],
      hierarchy: [
        { accountId: 'g1', accountCode: '1', accountName: 'Activo', accountType: 'ASSET', normalBalance: 'DEBIT', parentId: null, level: 1, isGroup: true,
          currency: 'DOP', openingBalance: '0.00', periodDebits: '100.00', periodCredits: '0.00', closingBalance: '100.00', closingDebit: '100.00', closingCredit: '0.00' },
        { accountId: 'a1210', accountCode: '1210', accountName: 'Intereses por cobrar', accountType: 'ASSET', normalBalance: 'DEBIT', parentId: 'g1', level: 3, isGroup: false,
          currency: 'DOP', openingBalance: '0.00', periodDebits: '100.00', periodCredits: '0.00', closingBalance: '100.00', closingDebit: '100.00', closingCredit: '0.00' }
      ]
    });
    flushOthers();
    await fixture.whenStable();
    expect(element().textContent).toContain('1 · Activo');
    expect(element().textContent).toContain('cuadra');

    button('1210 · Intereses por cobrar').click();
    await fixture.whenStable();
    http.expectOne((request) => request.url.endsWith('/accounting/ledger') && request.params.get('accountId') === 'a1210' && request.params.get('currency') === 'DOP').flush({
      currency: 'DOP',
      account: { id: 'a1210', code: '1210', name: 'Intereses por cobrar' }, openingBalance: '0.00',
      lines: [{ lineId: 'l1', entryId: 'e7', entryNumber: '7', businessDate: '2026-09-10', operationType: 'LOAN_INTEREST_ACCRUAL',
        sourceType: 'loan_accounting_adjustment', description: 'Devengo de interés', lineDescription: null, entryStatus: 'POSTED',
        loanNumber: 'PRE-1', debit: '100.00', credit: '0.00', runningBalance: '100.00', currency: 'DOP' }]
    });
    await fixture.whenStable();
    expect(element().textContent).toContain('Devengo de interés');
    expect(element().textContent).toContain('PRE-1');

    button('7').click();
    await fixture.whenStable();
    http.expectOne((request) => request.url.endsWith('/accounting/entries/e7')).flush({
      id: 'e7', entryNumber: '7', operationalDate: '2026-09-10', entryType: 'OPERATIONAL', sourceModule: 'LOANS',
      operationType: 'LOAN_INTEREST_ACCRUAL', sourceType: 'loan_accounting_adjustment', status: 'POSTED', currency: 'DOP',
      description: 'Devengo de interés del préstamo PRE-1.', totalDebit: '100.00', totalCredit: '100.00', balanced: true,
      reversalOf: null, reversedBy: null,
      lines: [
        { accountId: 'a1210', accountCode: '1210', accountName: 'Intereses por cobrar', direction: 'DEBIT', amount: '100.00', debit: '100.00', credit: '0.00', loanNumber: 'PRE-1' },
        { accountId: 'a4100', accountCode: '4100', accountName: 'Ingresos por intereses', direction: 'CREDIT', amount: '100.00', debit: '0.00', credit: '100.00', loanNumber: 'PRE-1' }
      ]
    });
    await fixture.whenStable();
    expect(element().textContent).toContain('Asiento Nº 7');
    expect(element().textContent).toContain('4100 · Ingresos por intereses');
    expect(element().textContent).toContain('Cuadra');

    button('Volver').click();
    await fixture.whenStable();
    expect(element().textContent).toContain('Libro mayor');
    expect(element().textContent).not.toContain('Asiento Nº 7');
  });

  it('mantiene USD al consultar el mayor y presenta su saldo inicial en USD', async () => {
    http.expectOne(request => request.url.endsWith('/accounting/reports/trial-balance'))
      .flush({ totals: [], hierarchy: [], accounts: [] });
    flushOthers();
    fixture.componentInstance.openLedger('expense-usd', 'USD');
    http.expectOne(request => request.url.endsWith('/accounting/ledger') &&
      request.params.get('currency') === 'USD').flush({ currency: 'USD',
      account: { id: 'expense-usd', code: '5300', name: 'Gastos' }, openingBalance: '3.00', lines: [] });
    await fixture.whenStable();
    expect(element().querySelector('.books-total')?.textContent).toContain('USD');
    expect(element().querySelector('.books-total')?.textContent).not.toContain('RD$');
    http.verify();
  });

  it('consulta y rotula el total del diario en la moneda elegida', async () => {
    http.expectOne(request => request.url.endsWith('/accounting/reports/trial-balance'))
      .flush({ totals: [], hierarchy: [], accounts: [] });
    flushOthers();
    fixture.componentInstance.currency.set('USD');
    fixture.componentInstance.setView('DIARIO');
    http.expectOne(request => request.url.endsWith('/accounting/journal') &&
      request.params.get('currency') === 'USD').flush({ currency: 'USD', from: '2026-09-01', to: '2026-09-26',
      page: 1, limit: 50, totalEntries: 1, totalPages: 1, totalDebit: '3.00', totalCredit: '3.00', balanced: true, entries: [] });
    await fixture.whenStable();
    expect(element().querySelector('.books-total')?.textContent).toContain('USD');
    expect(element().querySelector('.books-total')?.textContent).not.toContain('RD$');
    http.verify();
  });
});
