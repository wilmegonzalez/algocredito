import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { PaymentsPage } from './payments.page';
import { CashApiService } from '../../cash/data-access/cash-api.service';
import { DenominationsApiService } from '../../../shared/data-access/denominations-api.service';
import { CollectionGoalsApiService } from '../../collection-goals/data-access/collection-goals-api.service';
import { LoansApiService } from '../../loans/data-access/loans-api.service';
import { PaymentsApiService } from '../data-access/payments-api.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { BrandService } from '../../../core/brand.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { PaymentReceiptPrinterService } from '../application/payment-receipt-printer.service';
import type { EligibleCashSessions } from '../../cash/models/cash.models';

describe('PaymentsPage · denominations follow the backend cash context', () => {
  async function setup(context: EligibleCashSessions | Subject<EligibleCashSessions>) {
    const denominations = jasmine.createSpy('forCurrency').and.returnValue(of([]));
    await TestBed.configureTestingModule({ imports: [PaymentsPage], providers: [
      ...[CollectionGoalsApiService, LoansApiService, PaymentsApiService, ConfirmationService,
        ToastService, BrowserFileService, BrandService, OperationalContextService,
        PaymentReceiptPrinterService, Router].map(provide => ({ provide, useValue: {} })),
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
      { provide: SessionService, useValue: { session: () => ({ organization: { currency: 'DOP' } }) } },
      { provide: CashApiService, useValue: { eligibleCashSessions: () => context instanceof Subject ? context : of(context) } },
      { provide: DenominationsApiService, useValue: { forCurrency: denominations } }
    ] }).overrideComponent(PaymentsPage, { set: { template: '', imports: [] } }).compileComponents();
    const fixture = TestBed.createComponent(PaymentsPage);
    const page = fixture.componentInstance;
    spyOn(page, 'ngOnInit').and.stub();
    page.model.loanId = 'fixture-loan'; page.model.method = 'CASH';
    return { page, denominations };
  }
  const direct = { items: [], sessionRequired: false, canOperateDirect: true } as unknown as EligibleCashSessions;
  const physical = { items: [{ id: 'session-fixture' }], sessionRequired: true, canOperateDirect: false } as unknown as EligibleCashSessions;
  it('direct CASH without Caja never requests its disabled denomination endpoint', async () => {
    const { page, denominations } = await setup(direct);
    denominations.and.returnValue(throwError(() => ({ status: 409, error: { code: 'CASH_MODULE_DISABLED' } })));
    page.paymentMethodChanged();
    expect(denominations).not.toHaveBeenCalled(); expect(page.error).toBe('');
    expect(page.eligibleCash?.canOperateDirect).toBeTrue(); expect(page.loadingCashContext).toBeFalse();
  });
  it('physical CASH still requests the denomination catalog', async () => {
    const { page, denominations } = await setup(physical);
    page.paymentMethodChanged();
    expect(denominations).toHaveBeenCalledOnceWith('DOP'); expect(page.model.cashSessionId).toBe('session-fixture');
  });
  it('bank transfer never requests physical denominations', async () => {
    const { page, denominations } = await setup(direct);
    page.model.method = 'TRANSFER'; page.paymentMethodChanged();
    expect(denominations).not.toHaveBeenCalled();
  });
  it('a superseded CASH context cannot select a session or request denominations for TRANSFER', async () => {
    const pending = new Subject<EligibleCashSessions>();
    const { page, denominations } = await setup(pending);
    page.paymentMethodChanged(); page.model.method = 'TRANSFER';
    pending.next(physical); pending.complete();
    expect(denominations).not.toHaveBeenCalled(); expect(page.model.cashSessionId).toBe('');
  });
});
