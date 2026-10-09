import { of } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { OperationsPage } from './operations.page';
import { OperationsApiService } from '../data-access/operations-api.service';
import { SessionService } from '../../../core/session.service';
import type { OperationalDay } from '../models/operations.models';

describe('Corte diario: importes por moneda del backend', () => {
  async function mount(totals: OperationalDay['activity']['collectedAmounts'], canAct = true) {
    const day: OperationalDay = {
      operationalDate: '2001-01-15', closure: null, blockers: [],
      capabilities: { canClose: canAct, canReopen: canAct },
      activity: { confirmedPayments: totals.length, collectedAmount: totals.length === 1 ? totals[0].amount : null,
        collectedCurrency: totals.length === 1 ? totals[0].currency : null, collectedAmounts: totals,
        voidedPayments: 0, confirmedDisbursements: 0, cashSessions: 0, openCashSessions: 0,
        pendingReviewSessions: 0, unresolvedDifferences: 0, criticalFindings: 0 }
    };
    await TestBed.configureTestingModule({
      imports: [OperationsPage], providers: [provideRouter([]), provideHttpClient(),
        { provide: OperationsApiService, useValue: { operationalDay: () => of(day) } },
        { provide: ActivatedRoute, useValue: { queryParamMap: of(convertToParamMap({ vista: 'operational-day' })) } },
        { provide: SessionService, useValue: { hasPermission: () => true, current: () => null } }]
    }).compileComponents();
    const fixture = TestBed.createComponent(OperationsPage);
    fixture.detectChanges();
    expect(fixture.componentInstance.canCloseDay).toBe(canAct);
    expect(fixture.componentInstance.canReopenDay).toBe(canAct);
    if (!canAct) {
      await fixture.componentInstance.closeDay();
      await fixture.componentInstance.reopenDay();
      expect(fixture.componentInstance.closing).toBeFalse();
    }
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('.day-facts')?.textContent as string;
  }
  it('presenta DOP y USD separados, sin suma ni RD$ como moneda ajena', async () => {
    const text = await mount([{ currency: 'DOP', amount: '100.00', payments: 1 }, { currency: 'USD', amount: '100.00', payments: 1 }]);
    expect(text).toContain('DOP 100.00'); expect(text).toContain('USD 100.00');
    expect(text).not.toContain('200.00'); expect(text).not.toContain('RD$');
  });
  it('una única moneda conserva el importe y su código real', async () => {
    expect(await mount([{ currency: 'USD', amount: '75.25', payments: 1 }])).toContain('USD 75.25');
  });
  it('día vacío no inventa un cobro ni una moneda', async () => {
    expect(await mount([])).toContain('Sin cobros');
  });
  it('lectura empresarial no concede acciones aunque la sesión muestre permisos', async () => {
    await mount([], false);
  });
});
