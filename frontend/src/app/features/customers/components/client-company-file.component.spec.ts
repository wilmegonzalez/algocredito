import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { CustomersApiService } from '../data-access/customers-api.service';
import type { CompanyProfileVersion, CompanyProfileView } from '../models/customers.models';
import { ClientCompanyFileComponent } from './client-company-file.component';

function version(overrides: Partial<CompanyProfileVersion>): CompanyProfileVersion {
  return {
    id: 'v1', version: 1, status: 'APPROVED', legalForm: 'S.R.L.', incorporationDate: '2015-03-02',
    incorporationCountry: 'DO', commercialRegistryNumber: '123', commercialRegistryValidUntil: null,
    economicActivity: 'Distribución', fiscalAddress: 'Av. Principal 1', mainOfficeAddress: null,
    relationshipPurpose: 'Crédito comercial', beneficialOwnersReportedOn: null, preparedById: 'u1',
    preparedByName: 'Oficial', preparedAt: '2026-11-25T10:00:00Z', reviewedById: 'u2', reviewedByName: 'Dueña',
    reviewedAt: '2026-11-25T11:00:00Z', reviewNotes: null, ...overrides
  };
}

describe('ClientCompanyFileComponent (K1)', () => {
  let api: jasmine.SpyObj<CustomersApiService>;

  async function render(view: CompanyProfileView) {
    api = jasmine.createSpyObj('CustomersApiService', ['companyProfile', 'companyDocuments', 'prepareCompanyProfile', 'reviewCompanyProfile']);
    api.companyProfile.and.returnValue(of(view));
    api.companyDocuments.and.returnValue(of({ items: [], canUpload: true }));
    api.prepareCompanyProfile.and.returnValue(of({ id: 'v2', version: 2 }));
    await TestBed.configureTestingModule({
      imports: [ClientCompanyFileComponent],
      providers: [{ provide: CustomersApiService, useValue: api }, { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['success', 'error']) }]
    }).compileComponents();
    const fixture = TestBed.createComponent(ClientCompanyFileComponent);
    fixture.componentRef.setInput('clientId', 'c1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  it('muestra el perfil vigente y explica que no hay operaciones financieras', async () => {
    const fixture = await render({ current: version({}), pending: null, versions: [version({})], latestVersion: 1, canPrepare: true, canReview: false });
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('operaciones financieras para empresas todavía no están disponibles');
    expect(text).toContain('Distribución');
    expect(text).toContain('Preparar una versión nueva');
  });

  it('una versión nueva parte de la vigente y envía la versión esperada', async () => {
    const fixture = await render({ current: version({}), pending: null, versions: [version({})], latestVersion: 1, canPrepare: true, canReview: false });
    const component = fixture.componentInstance;
    component.startPreparation();
    expect(component.draft.economicActivity).toBe('Distribución');
    component.submitProfile({ invalid: false, control: { markAllAsTouched() {} } } as never);
    const body = api.prepareCompanyProfile.calls.mostRecent().args[1];
    expect(body.expectedVersion).toBe(1);
    expect(body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('quien preparó no ve los botones de decisión', async () => {
    const pending = version({ id: 'v2', version: 2, status: 'PENDING_REVIEW', reviewedById: null, reviewedByName: null, reviewedAt: null });
    const fixture = await render({ current: null, pending, versions: [pending], latestVersion: 2, canPrepare: false, canReview: false });
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Versión 2 pendiente de revisión');
    expect(text).not.toContain('Aprobar versión');
    expect(text).toContain('La revisa una persona distinta');
  });

  it('rechazar exige un motivo antes de llamar al servidor', async () => {
    const pending = version({ id: 'v2', version: 2, status: 'PENDING_REVIEW', reviewedById: null, reviewedByName: null, reviewedAt: null });
    const fixture = await render({ current: null, pending, versions: [pending], latestVersion: 2, canPrepare: false, canReview: true });
    fixture.componentInstance.review('REJECT');
    expect(api.reviewCompanyProfile).not.toHaveBeenCalled();
    expect(fixture.componentInstance.reviewError).toContain('Explica');
  });
});
