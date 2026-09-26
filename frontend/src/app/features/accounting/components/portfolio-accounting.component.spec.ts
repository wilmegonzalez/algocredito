import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { PortfolioAccountingComponent } from './portfolio-accounting.component';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';

const sessionStub = {
  session: () => ({ role: 'CUSTOM', user: { id: 'u1' } }),
  canWriteModule: () => true,
  moduleWriteMessage: () => '',
  hasRolePermission: () => true
};

const component = (name: string, difference: string) => ({
  component: name, roleCode: 'X', roleConfigured: true, expected: '100.00', recognized: '100.00', ledger: difference === '0.00' ? '100.00' : '40.00',
  ledgerWithoutLoan: '0.00', difference, pendingAccrual: difference, unposted: '0.00', unexplained: '0.00',
  loansWithDifference: difference === '0.00' ? 0 : 1, matches: difference === '0.00'
});

describe('Contabilidad → Cartera en el mayor', () => {
  let fixture: ComponentFixture<PortfolioAccountingComponent>;
  let http: HttpTestingController;
  const element = () => fixture.nativeElement as HTMLElement;
  const button = (label: string) => Array.from(element().querySelectorAll('button'))
    .find((item) => item.textContent?.trim().startsWith(label)) as HTMLButtonElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PortfolioAccountingComponent],
      providers: [
        provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
        { provide: SessionService, useValue: sessionStub },
        { provide: ConfirmationService, useValue: { ask: () => Promise.resolve(true), askReason: () => Promise.resolve('Motivo') } }
      ]
    }).compileComponents();
    fixture = TestBed.createComponent(PortfolioAccountingComponent);
    fixture.autoDetectChanges(true);
    http = TestBed.inject(HttpTestingController);
  });

  it('explica cada diferencia y baja del concepto al préstamo y a sus líneas', async () => {
    http.expectOne((request) => request.url.endsWith('/accounting/reports/portfolio-reconciliation')).flush({
      currency: 'DOP', asOf: '2026-09-26', loans: 3, matches: false, chargedOff: { loans: 1, principal: '500.00' },
      components: [component('PRINCIPAL', '0.00'), component('INTEREST', '60.00'), component('LATE_FEE', '0.00'), component('FEES', '0.00')]
    });
    await fixture.whenStable();
    expect(element().textContent).toContain('hay diferencias que revisar');
    expect(element().textContent).toContain('1 castigados');

    button('Intereses por cobrar').click();
    await fixture.whenStable();
    http.expectOne((request) => request.url.endsWith('/portfolio-reconciliation/loans') && request.params.get('component') === 'INTEREST').flush({
      currency: 'DOP', asOf: '2026-09-26',
      rows: [{ loanId: 'l1', loanNumber: 'PRE-9', status: 'ACTIVE', chargedOff: false, suspended: false, component: 'INTEREST',
        expected: '100.00', recognized: '40.00', ledger: '40.00', difference: '60.00', pendingAccrual: '60.00', unposted: '0.00', unexplained: '0.00' }]
    });
    await fixture.whenStable();
    expect(element().textContent).toContain('falta devengar');

    button('PRE-9').click();
    await fixture.whenStable();
    http.expectOne((request) => request.url.endsWith('/portfolio-reconciliation/loans/l1')).flush({
      loanId: 'l1', loanNumber: 'PRE-9', status: 'ACTIVE', chargedOff: false, currency: 'DOP', asOf: '2026-09-26',
      components: [{ component: 'INTEREST', expected: '100.00', recognized: '40.00', ledger: '40.00', difference: '60.00',
        pendingAccrual: '60.00', unposted: '0.00', unexplained: '0.00',
        lines: [{ lineId: 'x', entryId: 'e1', entryNumber: '31', accountingDate: '2026-09-01', operationType: 'LOAN_INTEREST_ACCRUAL',
          entryType: 'OPERATIONAL', entryStatus: 'POSTED', description: 'Devengo', accountCode: '1210', accountName: 'Intereses por cobrar',
          debit: '40.00', credit: '0.00' }] }],
      deferred: { recognized: '0.00', amortized: '0.00', capitalizationRecognized: '0.00', capitalizationRealized: '0.00', allowance: '0.00' },
      installments: [], adjustments: [], unpostedEvents: [], chargeOffs: []
    });
    await fixture.whenStable();
    expect(element().textContent).toContain('Préstamo PRE-9');
    expect(element().textContent).toContain('Nº 31');
    expect(button('Solicitar castigo')).toBeTruthy();
  });

  it('un castigo lo decide otra persona', async () => {
    http.expectOne((request) => request.url.endsWith('/accounting/reports/portfolio-reconciliation')).flush({
      currency: 'DOP', asOf: '2026-09-26', loans: 0, matches: true, chargedOff: { loans: 0, principal: '0.00' }, components: []
    });
    await fixture.whenStable();
    button('Castigos').click();
    await fixture.whenStable();
    const base = { loanNumber: 'PRE-1', currency: 'DOP', status: 'REQUESTED', requestReason: 'Incobrable', requestedBy: 'Alguien',
      requestedAt: '2026-09-26T10:00:00Z', decidedBy: null, decidedAt: null, decisionReason: null, principalAmount: null,
      interestAmount: null, lateFeeAmount: null, feeAmount: null, allowanceUsed: null, lossAmount: null, entryNumber: null, journalEntryId: null };
    http.expectOne((request) => request.url.endsWith('/accounting/charge-offs')).flush([
      { ...base, id: 'c1', loanId: 'l1', requestedByUserId: 'u1' },
      { ...base, id: 'c2', loanId: 'l2', loanNumber: 'PRE-2', requestedByUserId: 'u2' }
    ]);
    await fixture.whenStable();
    const rows = Array.from(element().querySelectorAll('tbody tr'));
    expect(rows[0]!.textContent).toContain('Lo decide otra persona');
    expect(rows[0]!.textContent).not.toContain('Aplicar');
    expect(rows[1]!.textContent).toContain('Aplicar');
  });
});
