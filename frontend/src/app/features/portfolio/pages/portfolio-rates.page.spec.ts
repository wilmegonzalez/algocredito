import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { PortfolioApiService } from '../data-access/portfolio-api.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { PortfolioRatesPage } from './portfolio-rates.page';

describe('PortfolioRatesPage', () => {
  const api = {
    portfolioRateOptions: jasmine.createSpy().and.returnValue(of({
      products: [],
      collectors: [],
      branches: [],
      segments: [],
      agingBuckets: [],
      currencies: ['DOP', 'USD'],
      guaranteeTypes: []
    })),
    portfolioRateSummary: jasmine.createSpy().and.returnValue(of({
      organization: {
        name: 'Finanzas Demo',
        currency: 'DOP',
        timezone: 'America/Santo_Domingo'
      },
      operationalDate: '2026-07-30',
      weightingBasis: 'OUTSTANDING_PRINCIPAL',
      includePaid: false,
      explanation:
        'La tasa ponderada refleja la tasa promedio de la cartera dando mayor importancia a los préstamos con mayor saldo pendiente.',
      comparability:
        'Las tasas se separan por moneda, método, base anual y convención de días.',
      historicalPaidRule: 'Los préstamos pagados se excluyen de la vista actual.',
      segmentCohortBasis: null,
      groups: [{
        currency: 'DOP',
        calculationMethod: 'FRENCH_AMORTIZATION',
        rateType: 'FIXED',
        rateBasis: 'NOMINAL_ANNUAL',
        ratePeriodicity: 'ANNUAL',
        dayCountBasis: 'ACTUAL_365',
        weightedRate: 21.81818182,
        simpleRate: 30,
        weightTotal: 110000,
        principalBalance: 110000,
        loanCount: 2
      }],
      distribution: [{
        currency: 'DOP',
        calculationMethod: 'FRENCH_AMORTIZATION',
        rateBasis: 'NOMINAL_ANNUAL',
        dayCountBasis: 'ACTUAL_365',
        rateFrom: 20,
        rateTo: 25,
        loanCount: 2,
        weightTotal: 110000
      }],
      exclusions: [{
        reason: 'PAID_EXCLUDED',
        currency: 'DOP',
        loanCount: 1,
        principalBalance: 0
      }],
      excludedLoans: []
    })),
    portfolioRateHistory: jasmine.createSpy().and.returnValue(of({
      operationalDate: '2026-07-30',
      weightingBasis: 'OUTSTANDING_PRINCIPAL',
      months: 12,
      segmentCohortBasis: null,
      series: [{
        month: '2026-07-01',
        currency: 'DOP',
        calculationMethod: 'FRENCH_AMORTIZATION',
        rateBasis: 'NOMINAL_ANNUAL',
        dayCountBasis: 'ACTUAL_365',
        weightedRate: 21.81818182,
        simpleRate: 30,
        weightTotal: 110000,
        loanCount: 2
      }]
    })),
    createPortfolioRateSnapshot: jasmine.createSpy().and.returnValue(of({
      created: true,
      runId: '11111111-1111-4111-8111-111111111111',
      loanCount: 2
    }))
  };

  beforeEach(async () => {
    Object.values(api).forEach((spy) => spy.calls.reset());
    await TestBed.configureTestingModule({
      imports: [PortfolioRatesPage],
      providers: [
        provideRouter([]),
        { provide: PortfolioApiService, useValue: api },
        {
          provide: SessionService,
          useValue: { hasPermission: () => true, canWriteModule: () => true }
        },
        {
          provide: ToastService,
          useValue: {
            success: jasmine.createSpy(),
            error: jasmine.createSpy()
          }
        }
      ]
    }).compileComponents();
  });

  it('presenta la tasa calculada por backend y explica el ponderador', () => {
    const fixture = TestBed.createComponent(PortfolioRatesPage);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;

    expect(api.portfolioRateSummary).toHaveBeenCalled();
    expect(text).toContain('21.8182');
    expect(text).toContain('Promedio simple');
    expect(text).toContain('Saldo ponderado');
    expect(text).toContain('Saldo de capital pendiente');
    expect(text).toContain('America/Santo_Domingo');
  });

  it('mantiene monedas separadas y explica exclusiones sin conversiones silenciosas', () => {
    const fixture = TestBed.createComponent(PortfolioRatesPage);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;

    expect(text).toContain('Todas, separadas');
    expect(text).toContain('Préstamos excluidos');
    expect(text).toContain('Préstamo pagado');
    expect(text).toContain('ninguna conversión se realiza en silencio');
  });

  it('permite monto desembolsado, pero desactiva pagados al volver a saldo pendiente', () => {
    const fixture = TestBed.createComponent(PortfolioRatesPage);
    fixture.detectChanges();
    fixture.componentInstance.filters.weightingBasis = 'ORIGINAL_DISBURSED';
    fixture.componentInstance.filters.includePaid = true;

    fixture.componentInstance.filters.weightingBasis = 'OUTSTANDING_PRINCIPAL';
    fixture.componentInstance.weightingChanged();

    expect(fixture.componentInstance.filters.includePaid).toBeFalse();
  });
});
