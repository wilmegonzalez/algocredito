import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { CustomersApiService } from '../data-access/customers-api.service';
import type { BeneficialOwnerDetermination, BeneficialOwnersView, RepresentationPower } from '../models/customers.models';
import { ClientBeneficialOwnersComponent } from './client-beneficial-owners.component';
import { ClientRepresentationPowersComponent } from './client-representation-powers.component';

const toast = () => ({ provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['success', 'error']) });

function power(overrides: Partial<RepresentationPower>): RepresentationPower {
  return {
    id: 'w1', relationshipId: 'r1', relationshipType: 'LEGAL_REPRESENTATIVE', relationshipStatus: 'ACTIVE',
    representativeName: 'Ana Cliente', acts: ['LOAN_REQUEST'], limits: null, signatureMode: 'INDIVIDUAL', requiredSignatures: 1,
    validFrom: '2026-01-01', validUntil: '2026-12-10', documentId: 'd1', documentTitle: 'Poder', status: 'APPROVED',
    preparedById: 'u1', preparedByName: 'Oficial', preparedAt: '2026-01-01', reviewedByName: 'Dueña', reviewedAt: '2026-01-02',
    reviewNotes: null, revokedByName: null, revokedAt: null, revokeReason: null, effect: 'EFFECTIVE', reason: null,
    expiresInDays: 14, expiresSoon: true, canReview: false, ...overrides
  };
}

describe('ClientRepresentationPowersComponent (K2)', () => {
  let api: jasmine.SpyObj<CustomersApiService>;
  async function render(items: RepresentationPower[]) {
    api = jasmine.createSpyObj('CustomersApiService', ['representationPowers', 'companyStructure', 'companyDocuments', 'representationCheck',
      'reviewRepresentationPower', 'revokeRepresentationPower', 'prepareRepresentationPower']);
    api.representationPowers.and.returnValue(of({ items, canManage: true }));
    api.companyStructure.and.returnValue(of({ relationships: [], canManage: true, canViewDocuments: false }));
    api.companyDocuments.and.returnValue(of({ items: [], canUpload: true }));
    api.representationCheck.and.returnValue(of({ act: 'LOAN_REQUEST', financialOperationsEnabled: false, representationAvailable: true,
      representatives: [{ powerId: 'w1', name: 'Ana Cliente', signatureMode: 'INDIVIDUAL', requiredSignatures: 1, validUntil: '2026-12-10', limits: null }],
      blockedReasons: ['Las operaciones financieras para empresas todavía no están disponibles.'] }));
    await TestBed.configureTestingModule({ imports: [ClientRepresentationPowersComponent],
      providers: [{ provide: CustomersApiService, useValue: api }, toast()] }).compileComponents();
    const fixture = TestBed.createComponent(ClientRepresentationPowersComponent);
    fixture.componentRef.setInput('clientId', 'c1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  it('avisa del vencimiento próximo y explica que no hay operaciones financieras', async () => {
    const text = (await render([power({})])).nativeElement.textContent as string;
    expect(text).toContain('vence en 14 día(s)');
    expect(text).toContain('Vigente');
    expect(text).toContain('todavía no están disponibles');
  });

  it('un poder vencido se muestra con su motivo', async () => {
    const text = (await render([power({ effect: 'EXPIRED', reason: 'El poder de Ana Cliente venció el 2025-03-03.', expiresSoon: false })])).nativeElement.textContent as string;
    expect(text).toContain('Vencido');
    expect(text).toContain('venció el 2025-03-03');
  });

  it('quien preparó no ve los botones de decisión; rechazar exige motivo', async () => {
    const pending = power({ status: 'PENDING_REVIEW', effect: 'PENDING_REVIEW', canReview: false, expiresSoon: false });
    const fixture = await render([pending]);
    expect(fixture.nativeElement.textContent).toContain('Lo revisa una persona distinta');
    expect(fixture.nativeElement.textContent).not.toContain('Aprobar');
    fixture.componentInstance.startDecision(pending, 'REJECT');
    fixture.componentInstance.confirmDecision();
    expect(api.reviewRepresentationPower).not.toHaveBeenCalled();
  });
});

function determination(overrides: Partial<BeneficialOwnerDetermination>): BeneficialOwnerDetermination {
  return {
    id: 'b1', version: 1, status: 'PENDING_REVIEW', ruleCode: 'DO-L155-17-R408-17', thresholdPercent: '20', method: 'OWNERSHIP',
    owners: [], issues: [], blocking: false, structureFingerprint: 'f'.repeat(64), justification: 'Acta revisada.',
    preparedById: 'u1', preparedByName: 'Oficial', preparedAt: '2026-11-26', reviewedByName: null, reviewedAt: null,
    reviewNotes: null, stale: false, ...overrides
  };
}

describe('ClientBeneficialOwnersComponent (K2)', () => {
  let api: jasmine.SpyObj<CustomersApiService>;
  async function render(view: BeneficialOwnersView) {
    api = jasmine.createSpyObj('CustomersApiService', ['beneficialOwners', 'prepareBeneficialOwners', 'reviewBeneficialOwners']);
    api.beneficialOwners.and.returnValue(of(view));
    api.prepareBeneficialOwners.and.returnValue(of({ id: 'b2', version: 2 }));
    await TestBed.configureTestingModule({ imports: [ClientBeneficialOwnersComponent],
      providers: [{ provide: CustomersApiService, useValue: api }, toast()] }).compileComponents();
    const fixture = TestBed.createComponent(ClientBeneficialOwnersComponent);
    fixture.componentRef.setInput('clientId', 'c1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }
  const owner = { party: { kind: 'RELATED_PERSON' as const, id: 'p1', name: 'Carla Indirecta' }, basis: 'OWNERSHIP' as const,
    effectivePercent: '20', exact: true, detail: null,
    paths: [{ steps: [{ name: 'Holding Ltd.', percent: '50' }, { name: 'Carla Indirecta', percent: '40' }] }] };
  const view = (over: Partial<BeneficialOwnersView> = {}): BeneficialOwnersView => ({
    preview: { rule: { code: 'X', thresholdPercent: '20' }, method: 'OWNERSHIP', owners: [owner], ownership: [owner], issues: [],
      blocking: false, fingerprint: 'a'.repeat(64) },
    current: null, pending: null, versions: [], latestVersion: 0, canPrepare: true, canReview: false, ...over
  });

  it('muestra la cadena de participación y envía la huella y la versión esperadas', async () => {
    const fixture = await render(view());
    expect(fixture.nativeElement.textContent).toContain('Holding Ltd. (50 %) → Carla Indirecta (40 %)');
    const component = fixture.componentInstance;
    component.startPreparation();
    component.justification = 'Acta de accionistas revisada.';
    component.submit({ invalid: false, control: { markAllAsTouched() {} } } as never);
    const body = api.prepareBeneficialOwners.calls.mostRecent().args[1];
    expect(body.expectedFingerprint).toBe('a'.repeat(64));
    expect(body.expectedVersion).toBe(0);
  });

  it('con bloqueos lo explica y no deja aprobar', async () => {
    const pending = determination({ blocking: true, issues: [{ code: 'CYCLE', blocking: true, holder: 'E', detail: 'La cadena vuelve a E.' }] });
    const fixture = await render(view({
      preview: { ...view().preview, issues: pending.issues, blocking: true }, pending, versions: [pending], latestVersion: 1,
      canPrepare: false, canReview: true }));
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Ciclo en la propiedad');
    expect(text).toContain('solo puede rechazarse');
    const approve = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>).find((b) => b.textContent?.trim() === 'Aprobar');
    expect(approve?.disabled).toBeTrue();
  });

  it('una determinación desactualizada avisa que hay que preparar otra', async () => {
    const current = determination({ status: 'APPROVED', reviewedByName: 'Dueña', stale: true });
    const text = (await render(view({ current, versions: [current], latestVersion: 1 }))).nativeElement.textContent as string;
    expect(text).toContain('La estructura cambió después de esta determinación');
  });
});
