import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionService } from '../../../core/session.service';
import type { BusinessLendingReadiness, FinancialAnalysesView } from '../models/business-lending.models';
import { ClientBusinessFinancingComponent } from './client-business-financing.component';

const readiness = (prepared: boolean): BusinessLendingReadiness => ({
  clientId: 'c1', financialOperationsEnabled: false, ready: false, preparedForK4B: prepared, policy: null, checksSha256: 'a'.repeat(64),
  checks: [
    { code: 'KYB_PROFILE', status: prepared ? 'PASS' : 'FAIL', detail: 'Perfil KYB' },
    { code: 'FINANCIAL_LOCK', status: 'FAIL', detail: 'El préstamo a empresas no está habilitado.' }
  ]
});
const emptyAnalyses: FinancialAnalysesView = { versions: [], latestVersion: 0, canPrepare: true, policy: null };

describe('ClientBusinessFinancingComponent (K4-A)', () => {
  const setup = () => {
    TestBed.configureTestingModule({
      imports: [ClientBusinessFinancingComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: SessionService, useValue: { hasPermission: () => false } }]
    });
    const fixture = TestBed.createComponent(ClientBusinessFinancingComponent);
    fixture.componentRef.setInput('clientId', 'c1');
    fixture.detectChanges();
    return { fixture, http: TestBed.inject(HttpTestingController) };
  };

  it('muestra el bloqueo aun cuando los requisitos preparatorios se cumplen', () => {
    const { fixture, http } = setup();
    http.expectOne((r) => r.url.endsWith('/clients/c1/business-financials')).flush(emptyAnalyses);
    http.expectOne((r) => r.url.endsWith('/clients/c1/business-lending/readiness')).flush(readiness(true));
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('está apagado');
    expect(text).toContain('los requisitos se cumplen, pero el financiamiento a empresas está apagado'.replace(/^l/, 'L'));
    expect(text).toContain('Habilitación por política');
    expect(text).toContain('Todavía no hay análisis financiero');
  });

  it('envía cifras sin separadores, con la versión esperada y una clave estable', () => {
    const { fixture, http } = setup();
    http.expectOne((r) => r.url.endsWith('/business-financials')).flush(emptyAnalyses);
    http.expectOne((r) => r.url.includes('/readiness')).flush(readiness(false));
    const component = fixture.componentInstance;
    component.startPreparation();
    Object.assign(component.draft.periods[0], { label: 'Ejercicio 2025', endDate: '2025-12-31', revenue: '1,000,000.00',
      costOfSales: '400000.00', operatingExpenses: '300000.00', currentAssets: '500000.00', currentLiabilities: '250000.00',
      totalAssets: '900000.00', totalLiabilities: '400000.00', equity: '500000.00' });
    component.draft.reason = 'Estados auditados';
    component.submit({ invalid: false, control: { markAllAsTouched: () => undefined } } as never);
    const request = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/business-financials'));
    expect(request.request.body.expectedVersion).toBe(0);
    expect(request.request.body.periods[0].revenue).toBe('1000000.00');
    expect(request.request.body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(request.request.body.proposal).toBeNull();
  });

  it('sin permiso de preparación no ofrece registrar análisis', () => {
    const { fixture, http } = setup();
    http.expectOne((r) => r.url.endsWith('/business-financials')).flush({ ...emptyAnalyses, canPrepare: false });
    http.expectOne((r) => r.url.includes('/readiness')).flush(readiness(false));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Registrar análisis');
    expect(fixture.nativeElement.textContent).toContain('Hay requisitos pendientes');
  });
});
