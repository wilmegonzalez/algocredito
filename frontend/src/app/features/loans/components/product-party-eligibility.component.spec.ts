import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { LoanProductEligibility } from '../models/loans.models';
import { ProductPartyEligibilityComponent } from './product-party-eligibility.component';

const view = (types: ('PERSON' | 'COMPANY')[]): LoanProductEligibility => ({
  current: { revision: types.includes('COMPANY') ? 1 : 0, partyTypes: types, reason: null, changedAt: null, changedByName: null },
  history: [], canManage: true, companyLoansEnabled: false
});

describe('ProductPartyEligibilityComponent (K4-A)', () => {
  const setup = (types: ('PERSON' | 'COMPANY')[], canManage: boolean) => {
    TestBed.configureTestingModule({ imports: [ProductPartyEligibilityComponent], providers: [provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(ProductPartyEligibilityComponent);
    fixture.componentRef.setInput('productId', 'prod1');
    fixture.componentRef.setInput('canManage', canManage);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne((r) => r.url.endsWith('/loan-products/prod1/party-eligibility')).flush(view(types));
    fixture.detectChanges();
    return { fixture, http };
  };

  it('sin revisión el producto es solo para personas y no ofrece cambiar sin permiso', () => {
    const { fixture } = setup(['PERSON'], false);
    expect(fixture.nativeElement.textContent).toContain('Personas naturales');
    expect(fixture.nativeElement.textContent).not.toContain('Cambiar');
  });

  it('admitir empresas advierte que aún no está habilitado', () => {
    const { fixture } = setup(['PERSON', 'COMPANY'], false);
    expect(fixture.nativeElement.textContent).toContain('Personas y empresas');
    expect(fixture.nativeElement.textContent).toContain('aún no habilitado');
  });

  it('guarda con la revisión esperada y el motivo', () => {
    const { fixture, http } = setup(['PERSON'], true);
    const component = fixture.componentInstance;
    component.start();
    component.company = true;
    component.reason = 'Producto para pymes formales';
    component.save({ invalid: false } as never);
    const request = http.expectOne((r) => r.method === 'POST');
    expect(request.request.body).toEqual({ partyTypes: ['PERSON', 'COMPANY'], expectedRevision: 0, reason: 'Producto para pymes formales' });
  });
});
