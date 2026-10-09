import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { LoansApiService } from '../data-access/loans-api.service';
import { AmortizationScheduleComponent } from './amortization-schedule.component';
import type { AmortizationResponse } from '../models/loans.models';
import { SessionService } from '../../../core/session.service';

/*
 * «Mora causada» es la historia de la mora de cada cuota (también la cobrada
 * o condonada); lo que falta cobrar es «Mora pendiente», y «Pendiente de
 * cuota» no la incluye. Sumar la causada de una cuota pagada daba una mora
 * que el formulario de cobro nunca pedía.
 */
describe('cuadro de amortización · mora causada y mora pendiente', () => {
  const item = (patch: Partial<AmortizationResponse['items'][number]>) => ({
    id: 'item', installmentNumber: 1, dueDate: '2026-09-07',
    openingPrincipalBalance: 1000, scheduledPrincipal: 1300, scheduledInterest: 231.32,
    scheduledCharges: 0, lateFeeAccrued: 0, lateFeeOutstanding: 0, scheduledTotal: 1531.32,
    paidAmount: 0, paidPrincipal: 0, paidInterest: 0, paidLateFee: 0, paidCharges: 0,
    remainingAmount: 1531.32, principalBalanceAfter: 0, lastPaymentAt: null, daysOverdue: 0,
    status: 'OVERDUE', isPartial: false, isOverdue: true, movements: [],
    ...patch
  }) as AmortizationResponse['items'][number];

  const response = {
    loan: {
      id: 'loan-1', loanNumber: 'PRE-2026-TEST', clientId: 'client-1', clientName: 'Ana Martínez',
      currency: 'DOP', status: 'ACTIVE', operationalDate: '2026-09-30', termsRevision: 1
    },
    view: 'EXECUTION',
    availableViews: [{ code: 'EXECUTION', label: 'Ejecución real', description: 'Pagos confirmados.' }],
    filters: { status: null, from: null, to: null },
    items: [
      // Pagada con su mora: causada 36.25, pendiente 0.
      item({ id: 'i3', installmentNumber: 3, lateFeeAccrued: 36.25, lateFeeOutstanding: 0,
        paidAmount: 1567.57, paidLateFee: 36.25, remainingAmount: 0, status: 'PAID', isOverdue: false }),
      item({ id: 'i4', installmentNumber: 4, lateFeeAccrued: 25.68, lateFeeOutstanding: 25.68 }),
      item({ id: 'i5', installmentNumber: 5, lateFeeAccrued: 15.1, lateFeeOutstanding: 15.1 })
    ],
    totals: {
      scheduledPrincipal: 3900, scheduledInterest: 693.96, scheduledCharges: 0,
      lateFeeAccrued: 77.03, lateFeeOutstanding: 40.78, scheduledTotal: 4593.96,
      paidAmount: 1567.57, paidPrincipal: 1300, paidInterest: 231.32, paidLateFee: 36.25,
      paidCharges: 0, remainingAmount: 3062.64
    },
    unfilteredTotals: {},
    versions: [],
    loanMovements: []
  } as unknown as AmortizationResponse;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AmortizationScheduleComponent],
      providers: [
        provideRouter([]),
        { provide: LoansApiService, useValue: {
          loanAmortization: () => of(response),
          loanAmortizationPdf: () => of(new Blob())
        } },
        { provide: SessionService, useValue: {
          session: () => ({ organization: { timezone: 'America/Santo_Domingo' } }),
          hasPermission: () => false
        } }
      ]
    }).compileComponents();
  });

  it('separa la mora causada de la pendiente y el pendiente de cuota de la mora', () => {
    const fixture = TestBed.createComponent(AmortizationScheduleComponent);
    fixture.componentRef.setInput('loanId', 'loan-1');
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const headers = Array.from(element.querySelectorAll('thead th'))
      .map((th) => (th.textContent ?? '').trim());

    expect(headers).toContain('MORA CAUSADA');
    expect(headers).toContain('PENDIENTE DE CUOTA');
    expect(headers).toContain('MORA PENDIENTE');
    expect(headers).not.toContain('PENDIENTE');
    expect(headers.indexOf('MORA PENDIENTE')).toBe(headers.indexOf('PENDIENTE DE CUOTA') + 1);

    const pendingCells = Array.from(element.querySelectorAll('td[data-label="Mora pendiente"]'))
      .map((td) => (td.textContent ?? '').trim());
    expect(pendingCells.length).toBe(3);
    expect(pendingCells[0]).toContain('0.00');
    expect(pendingCells[1]).toContain('25.68');
    expect(pendingCells[2]).toContain('15.10');

    const footer = (element.querySelector('tfoot')?.textContent ?? '').replace(/\s+/g, ' ');
    // Los totales los da el backend: causada 77.03 (historia), pendiente 40.78.
    expect(footer).toContain('77.03');
    expect(footer).toContain('40.78');

    const tooltip = element.querySelector('thead abbr[title*="incluida la ya cobrada"]');
    expect(tooltip?.textContent?.trim()).toBe('MORA CAUSADA');
  });
});
