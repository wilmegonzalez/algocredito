import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionService } from '../../../core/session.service';
import { ClientKybSummaryComponent } from './client-kyb-summary.component';

describe('ClientKybSummaryComponent (K3)', () => {
  const setup = (allowed: boolean) => {
    TestBed.configureTestingModule({
      imports: [ClientKybSummaryComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
        { provide: SessionService, useValue: { hasPermission: () => allowed } }]
    });
    const fixture = TestBed.createComponent(ClientKybSummaryComponent);
    fixture.componentRef.setInput('clientId', 'c1');
    fixture.detectChanges();
    return { fixture, http: TestBed.inject(HttpTestingController) };
  };

  it('sin permiso de cumplimiento no consulta ni muestra nada', () => {
    const { fixture, http } = setup(false);
    http.expectNone(() => true);
    expect(fixture.nativeElement.textContent.trim()).toBe('');
  });

  it('muestra primero los avisos que exigen acción y enlaza al expediente', () => {
    const { fixture, http } = setup(true);
    http.expectOne(r => r.url.endsWith('/compliance/kyb/c1')).flush({ flags: ['SCREENING_MISSING', 'PEP_REQUIRES_ENHANCED'] });
    fixture.detectChanges();
    const items = Array.from(fixture.nativeElement.querySelectorAll('li')).map((li) => (li as HTMLElement).textContent?.trim());
    expect(items[0]).toContain('reforzada');
    expect(fixture.nativeElement.querySelector('a').textContent).toContain('Abrir expediente KYB');
  });
});
