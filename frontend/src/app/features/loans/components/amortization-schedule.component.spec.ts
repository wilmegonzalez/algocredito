import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { LoansApiService } from '../data-access/loans-api.service';
import {
  AmortizationScheduleComponent
} from './amortization-schedule.component';
import type { AmortizationResponse } from '../models/loans.models';
import { SessionService } from '../../../core/session.service';

describe('AmortizationScheduleComponent', () => {
  const response: AmortizationResponse = {
    loan: {
      id: '4b3f1d6b-41bd-4e22-9ae0-df9694695d80',
      loanNumber: 'PRE-2026-TEST',
      clientId: 'ff9b92a5-e412-4f31-ae56-fd156680d1c0',
      clientName: 'Ana Martínez',
      currency: 'DOP',
      status: 'ACTIVE',
      operationalDate: '2026-07-29',
      termsRevision: 1
    },
    view: 'EXECUTION',
    availableViews: [
      {
        code: 'ORIGINAL',
        label: 'Cronograma contractual original',
        description: 'Condiciones pactadas.'
      },
      {
        code: 'CURRENT',
        label: 'Cronograma vigente',
        description: 'Condiciones vigentes.'
      },
      {
        code: 'EXECUTION',
        label: 'Ejecución real',
        description: 'Pagos confirmados.'
      }
    ],
    filters: { status: null, from: null, to: null },
    items: [{
      id: 'b239bbf2-9ea4-4054-b293-bef493496795',
      installmentNumber: 1,
      dueDate: '2026-07-24',
      openingPrincipalBalance: 1000,
      scheduledPrincipal: 900,
      scheduledInterest: 80,
      scheduledCharges: 20,
      lateFeeAccrued: 10,
      lateFeeOutstanding: 10,
      scheduledTotal: 1000,
      paidAmount: 500,
      paidPrincipal: 400,
      paidInterest: 80,
      paidLateFee: 0,
      paidCharges: 20,
      remainingAmount: 500,
      principalBalanceAfter: 100,
      lastPaymentAt: '2026-07-25T14:00:00.000Z',
      daysOverdue: 5,
      status: 'OVERDUE',
      isPartial: true,
      isOverdue: true,
      movements: [{
        id: 'e89a3ac1-7606-4246-82aa-19364af6242c',
        paymentId: 'a4b0d00d-2f1d-47aa-86b5-6fb1ee2ed842',
        receiptNumber: 'REC-001',
        paymentDate: '2026-07-25T14:00:00.000Z',
        operationalDate: '2026-07-25',
        paymentType: 'INSTALLMENT',
        classification: 'INSTALLMENT_PARTIAL',
        status: 'CONFIRMED',
        amount: 500,
        principalAmount: 400,
        interestAmount: 80,
        lateFeeAmount: 0,
        chargesAmount: 20,
        otherAmount: 0,
        receivedBy: 'Usuario Demo'
      }]
    }],
    totals: {
      scheduledPrincipal: 900,
      scheduledInterest: 80,
      scheduledCharges: 20,
      lateFeeAccrued: 10,
      lateFeeOutstanding: 10,
      scheduledTotal: 1000,
      paidAmount: 500,
      paidPrincipal: 400,
      paidInterest: 80,
      paidLateFee: 0,
      paidCharges: 20,
      remainingAmount: 500
    },
    unfilteredTotals: {},
    versions: [{
      id: 'original',
      version: 1,
      type: 'ORIGINAL',
      label: 'Cronograma contractual original',
      effectiveAt: '2026-07-01T12:00:00.000Z'
    }],
    loanMovements: []
  };

  let api: {
    loanAmortization: jasmine.Spy;
    loanAmortizationPdf: jasmine.Spy;
  };

  beforeEach(async () => {
    api = {
      loanAmortization: jasmine.createSpy().and.returnValue(of(response)),
      loanAmortizationPdf: jasmine.createSpy().and.returnValue(
        of(new Blob(['pdf'], { type: 'application/pdf' }))
      )
    };
    await TestBed.configureTestingModule({
      imports: [AmortizationScheduleComponent],
      providers: [
        provideRouter([]),
        { provide: LoansApiService, useValue: api },
        {
          provide: SessionService,
          useValue: {
            session: () => ({
              organization: { timezone: 'America/Santo_Domingo' }
            }),
            // Sin permiso de condonación: el cuadro debe leerse igual para
            // quien solo puede mirarlo.
            hasPermission: () => false
          }
        }
      ]
    }).compileComponents();
  });

  it('muestra desglose completo, estado comprensible y moneda única', () => {
    const fixture = TestBed.createComponent(AmortizationScheduleComponent);
    fixture.componentRef.setInput('loanId', response.loan.id);
    fixture.detectChanges();
    const text = (fixture.nativeElement.textContent as string).toLocaleLowerCase('es');

    expect(text).toContain('saldo inicial');
    expect(text).toContain('capital pagado');
    expect(text).toContain('mora pagada');
    expect(text).toContain('cargos pagados');
    expect(text).toContain('vencida');
    expect(text).toContain('pago parcial');
    expect(text).toContain('moneda: dop');
  });

  it('cambia de vista, aplica filtros y expande movimientos', () => {
    const fixture = TestBed.createComponent(AmortizationScheduleComponent);
    fixture.componentRef.setInput('loanId', response.loan.id);
    fixture.detectChanges();
    const component = fixture.componentInstance;

    component.selectView('ORIGINAL');
    expect(api.loanAmortization).toHaveBeenCalledWith(
      response.loan.id,
      jasmine.objectContaining({ view: 'ORIGINAL' })
    );

    component.status = 'OVERDUE';
    component.from = '2026-07-01';
    component.to = '2026-07-31';
    component.load();
    expect(api.loanAmortization).toHaveBeenCalledWith(
      response.loan.id,
      {
        view: 'ORIGINAL',
        status: 'OVERDUE',
        from: '2026-07-01',
        to: '2026-07-31'
      }
    );

    const toggle = fixture.nativeElement.querySelector('.expand-button') as HTMLButtonElement;
    toggle.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('REC-001');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });
});
