import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { CompliancePage } from './compliance.page';
import { ComplianceApiService } from '../data-access/compliance-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import type { ComplianceOverview, Designation } from '../domain/compliance.models';

const overview: ComplianceOverview = {
  profile: null, pendingProfile: null,
  obligations: [{ code: 'DO-ROS', title: 'Reporte de operación sospechosa', legalReference: 'Ley 155-17, art. 55', kind: 'LEGAL',
    verificationStatus: 'VERIFIED', plannedPhase: 'C6', applicability: 'PROFILE_PENDING', availability: 'PLANNED' }],
  governance: { principal: null, alternate: null, pending: [], activeMembers: 1, independentConfirmationPossible: false },
  confidential: { hasAccess: false, designationRole: null },
  policies: { approved: 0, drafts: 0, reviewDue: 0 },
  retention: { events: 0, chainIntact: true, brokenAt: null, hiddenOrMissing: 0, oldestEventAt: null,
    records: { profiles: 0, designations: 0, policies: 0, evidence: 0 } },
  kyc: { available: false, pendingReviews: null }
};

const designation = (overrides: Partial<Designation>): Designation => ({
  id: 'd1', userId: 'me', userName: 'Ana', designationRole: 'PRINCIPAL', basis: 'Acta sintética', validFrom: '2026-01-01',
  validUntil: null, status: 'PROPOSED', version: 1, proposedBy: 'other', proposedByName: 'Luis', proposedAt: '2026-01-01T10:00:00Z',
  confirmedByName: null, confirmedAt: null, endedByName: null, endedAt: null, endReason: null, confirmerRecentlyAdded: null,
  evidenceCount: 0, canConfirm: false, canReject: true, canWithdraw: false, canRevoke: false, ...overrides
});

describe('Cumplimiento: página', () => {
  let api: jasmine.SpyObj<ComplianceApiService>;
  async function mount(section = 'resumen', permissions: string[] = ['compliance.view']) {
    api = jasmine.createSpyObj<ComplianceApiService>('ComplianceApiService', [
      'overview', 'catalog', 'profiles', 'designations', 'policies', 'retention', 'events', 'confidentialWorkspace',
      'proposeProfile', 'evidence', 'transitionDesignation'
    ]);
    api.overview.and.returnValue(of(overview));
    api.catalog.and.returnValue(of({ jurisdiction: 'DO', supervisors: [], institutionTypes: [], retentionRules: [] }));
    api.evidence.and.returnValue(of({ items: [], canUpload: false }));
    api.profiles.and.returnValue(of({ items: [] }));
    api.designations.and.returnValue(of({ items: [], members: [], summary: overview.governance }));
    api.confidentialWorkspace.and.returnValue(of({ hasAccess: false, designationRole: null, cases: [], reports: [], availableFrom: {} }));
    const query = new BehaviorSubject(convertToParamMap({ seccion: section }));
    await TestBed.configureTestingModule({
      imports: [CompliancePage],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { queryParamMap: query.asObservable() } },
        { provide: ComplianceApiService, useValue: api },
        { provide: SessionService, useValue: { hasPermission: (p: string) => permissions.includes(p), session: () => ({ user: { id: 'me' } }) } },
        { provide: ConfirmationService, useValue: jasmine.createSpyObj('ConfirmationService', ['askReason']) },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['success', 'error']) }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(CompliancePage);
    fixture.detectChanges();
    return fixture;
  }

  it('el resumen no activa obligaciones sin perfil y avisa de la empresa unipersonal', async () => {
    const fixture = await mount();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Falta aprobar el perfil');
    expect(text).toContain('Prevista en la fase C6');
    expect(text).toContain('Falta un confirmante elegible');
    expect(text).not.toContain('PROFILE_PENDING');
  });

  it('el área confidencial muestra el rechazo del servidor sin contenido', async () => {
    const fixture = await mount('confidencial');
    api.confidentialWorkspace.and.returnValue(throwError(() => new HttpErrorResponse({
      status: 403, error: { code: 'COMPLIANCE_CONFIDENTIAL_ACCESS_REQUIRED', message: 'El área confidencial solo está disponible para el oficial de cumplimiento designado.' }
    })));
    fixture.componentInstance.load();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Acceso reservado');
    expect(text).toContain('oficial de cumplimiento designado');
  });

  it('la persona designada no ve «Confirmar» y sabe por qué', async () => {
    const fixture = await mount('gobierno', ['compliance.view', 'compliance.officer.confirm']);
    api.designations.and.returnValue(of({ items: [designation({})], members: [], summary: overview.governance }));
    fixture.componentInstance.load();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const buttons = Array.from(element.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(buttons).not.toContain('Confirmar');
    expect(buttons).toContain('Declinar');
    expect(element.textContent).toContain('Eres la persona designada');
  });

  it('muestra el bloqueo y el acceso a Roles antes del respaldo', async () => {
    const fixture = await mount('gobierno', ['compliance.view', 'roles.view', 'roles.manage']);
    api.designations.and.returnValue(of({
      items: [designation({ userId: 'other', proposedBy: 'me', canWithdraw: true, canReject: false })],
      members: [{ userId: 'me', name: 'Ana', canConfirm: false }],
      summary: overview.governance
    }));
    fixture.componentInstance.load();
    fixture.detectChanges();
    const record = fixture.nativeElement.querySelector('article[data-status="PROPOSED"]') as HTMLElement;
    expect(record.querySelector('.designation-review')?.textContent).toContain('Falta un confirmante autorizado');
    expect(record.querySelector('.designation-review a')?.getAttribute('href')).toBe('/roles');
    expect(record.querySelector('.designation-review')?.textContent).toContain('necesitas el permiso de confirmación');
    expect(record.querySelector('details.designation-evidence')?.hasAttribute('open')).toBeFalse();
  });

  it('ofrece Confirmar al proponente cuando el servidor reconoce una designación de tercero', async () => {
    const fixture = await mount('gobierno', ['compliance.view', 'compliance.officer.manage']);
    api.designations.and.returnValue(of({
      items: [designation({ userId: 'other', proposedBy: 'me', canConfirm: true })],
      members: [{ userId: 'me', name: 'Ana', canConfirm: false, canPropose: true }],
      summary: overview.governance
    }));
    fixture.componentInstance.load();
    fixture.detectChanges();
    const review = fixture.nativeElement.querySelector('.designation-review') as HTMLElement;
    expect(review.textContent).toContain('Lista para tu revisión');
    expect(review.querySelector('button')?.textContent).toContain('Confirmar');
  });

  it('cuenta al proponente para otra persona y excluye a la persona designada', async () => {
    const fixture = await mount('gobierno', ['compliance.view', 'compliance.officer.manage', 'roles.view', 'roles.manage']);
    api.designations.and.returnValue(of({
      items: [],
      members: [{ userId: 'me', name: 'Ana', canConfirm: false, canPropose: true }, { userId: 'other', name: 'Luis', canConfirm: false }],
      summary: overview.governance
    }));
    const page = fixture.componentInstance;
    page.load();
    page.openDesignationForm();
    fixture.detectChanges();
    await fixture.whenStable();
    const person = fixture.nativeElement.querySelector('select[name=userId]') as HTMLSelectElement;
    for (const [userId, text] of [['other', 'Hay 1 cuenta elegible'], ['me', 'Puedes guardarla como pendiente.']]) {
      person.value = userId;
      person.dispatchEvent(new Event('change'));
      await fixture.whenStable();
      fixture.detectChanges();
      expect(page.designationForm.userId).toBe(userId);
      expect(page.designationPreparationMessage).toContain(text);
      expect(fixture.nativeElement.querySelector('form [role=status]').textContent).toContain(text);
    }
    expect(fixture.nativeElement.querySelector('a[href="/roles"]')).not.toBeNull();
  });

  it('el perfil exige elegir la condición; «Por determinar» es una opción explícita', async () => {
    const fixture = await mount('perfil', ['compliance.view', 'compliance.profile.manage']);
    api.profiles.and.returnValue(of({ items: [] }));
    const page = fixture.componentInstance;
    page.openProfileForm();
    page.profileForm.institutionType = 'PRIVATE_LENDER';
    page.profileForm.legalBasis = 'Pendiente de confirmar con asesoría legal.';
    page.submitProfile();
    expect(page.formError).toContain('Por determinar');
    expect(api.proposeProfile).not.toHaveBeenCalled();
    api.proposeProfile.and.returnValue(of({ id: 'p1', version: 1 }));
    page.profileForm.obligatedStatus = 'UNDETERMINED';
    page.submitProfile();
    expect(api.proposeProfile).toHaveBeenCalledWith(jasmine.objectContaining({ obligatedStatus: 'UNDETERMINED', expectedVersion: 0 }));
  });
});
