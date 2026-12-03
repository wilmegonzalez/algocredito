import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { CustomersApiService } from '../data-access/customers-api.service';
import type { CompanyRelationship, CompanyStructureView } from '../models/customers.models';
import { ClientCompanyStructureComponent, ownershipTree } from './client-company-structure.component';

let seq = 0;
function rel(overrides: Partial<CompanyRelationship> & { name?: string; kind?: CompanyRelationship['counterpart']['kind'] }): CompanyRelationship {
  const { name = 'Persona', kind = 'RELATED_PERSON', ...rest } = overrides;
  return {
    id: `r${++seq}`, type: 'SHAREHOLDER', status: 'ACTIVE', holderEntityId: null, holderName: null,
    counterpart: { kind, id: `p${seq}`, name, document: { type: 'CEDULA', number: '•••1234', country: 'DO' },
      taxId: null, taxResidenceCountry: null, nationality: null, address: null },
    ownershipPercent: '50', controlBasis: null, positionTitle: null, managementRank: null, validFrom: null, validUntil: null,
    evidenceDocumentId: null, evidenceTitle: null, notes: null, createdAt: '2026-11-26T10:00:00Z', createdByName: 'Oficial',
    endedAt: null, endedByName: null, endReason: null, ...rest
  };
}

describe('ownershipTree (K2)', () => {
  it('anida los socios de una entidad bajo ella y omite lo terminado y lo que no es propiedad', () => {
    const entity = rel({ name: 'Holding', kind: 'RELATED_ENTITY' });
    const tree = ownershipTree([
      entity,
      rel({ name: 'Carla', holderEntityId: entity.counterpart.id, ownershipPercent: '40' }),
      rel({ name: 'Ana' }),
      rel({ name: 'Ended', status: 'ENDED' }),
      rel({ name: 'Rep', type: 'LEGAL_REPRESENTATIVE', ownershipPercent: null })
    ]);
    expect(tree.map((n) => n.relationship.counterpart.name)).toEqual(['Holding', 'Ana']);
    expect(tree[0]!.children.map((n) => n.relationship.counterpart.name)).toEqual(['Carla']);
  });

  it('no entra en bucle con una entidad que se contiene a sí misma', () => {
    const entity = rel({ name: 'E', kind: 'RELATED_ENTITY' });
    const loop = rel({ name: 'E', kind: 'RELATED_ENTITY', holderEntityId: entity.counterpart.id });
    loop.counterpart.id = entity.counterpart.id;
    expect(() => ownershipTree([entity, loop])).not.toThrow();
  });
});

describe('ClientCompanyStructureComponent (K2)', () => {
  let api: jasmine.SpyObj<CustomersApiService>;

  async function render(view: CompanyStructureView) {
    api = jasmine.createSpyObj('CustomersApiService', ['companyStructure', 'companyDocuments', 'companyPartyLookup', 'addCompanyRelationship', 'endCompanyRelationship']);
    api.companyStructure.and.returnValue(of(view));
    api.companyDocuments.and.returnValue(of({ items: [], canUpload: true }));
    api.addCompanyRelationship.and.returnValue(of({ id: 'new' }));
    await TestBed.configureTestingModule({
      imports: [ClientCompanyStructureComponent],
      providers: [{ provide: CustomersApiService, useValue: api }, { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['success', 'error']) }]
    }).compileComponents();
    const fixture = TestBed.createComponent(ClientCompanyStructureComponent);
    fixture.componentRef.setInput('clientId', 'c1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }
  const validForm = { invalid: false, control: { markAllAsTouched() {} } } as never;

  it('muestra el árbol y avisa de una entidad sin socios', async () => {
    const fixture = await render({ relationships: [rel({ name: 'Holding Ltd.', kind: 'RELATED_ENTITY', ownershipPercent: '60' })], canManage: true, canViewDocuments: false });
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Holding Ltd.');
    expect(text).toContain('Sin socios declarados');
    expect(text).toContain('Agregar socio');
  });

  it('un cliente encontrado se relaciona por su ficha, sin registrar otra persona', async () => {
    const fixture = await render({ relationships: [], canManage: true, canViewDocuments: true });
    const component = fixture.componentInstance;
    api.companyPartyLookup.and.returnValue(of({ client: { id: 'client-9', name: 'Ana Cliente', partyType: 'PERSON' }, related: null }));
    component.startAdding();
    component.draft.number = '00112345678';
    component.draft.ownershipPercent = '25,5';
    component.search();
    expect(component.choice).toBe('CLIENT');
    component.submit(validForm);
    const body = api.addCompanyRelationship.calls.mostRecent().args[1];
    expect(body.counterpart).toEqual({ kind: 'CLIENT', clientId: 'client-9' });
    expect(body.ownershipPercent).toBe('25.5');
  });

  it('una empresa cliente no puede ser representante', async () => {
    const fixture = await render({ relationships: [], canManage: true, canViewDocuments: true });
    const component = fixture.componentInstance;
    api.companyPartyLookup.and.returnValue(of({ client: { id: 'co', name: 'Otra S.A.', partyType: 'COMPANY' }, related: null }));
    component.startAdding();
    component.draft.type = 'LEGAL_REPRESENTATIVE';
    component.typeChanged();
    component.draft.number = '101000015';
    component.search();
    expect(component.clientMatchUsable).toBeFalse();
  });

  it('sin coincidencias registra a la persona nueva con los datos mínimos', async () => {
    const fixture = await render({ relationships: [], canManage: true, canViewDocuments: true });
    const component = fixture.componentInstance;
    api.companyPartyLookup.and.returnValue(of({ client: null, related: null }));
    component.startAdding();
    component.draft.number = '40212345671';
    component.draft.ownershipPercent = '20';
    component.search();
    component.draft.person.fullName = 'Bruno Relacionado';
    component.submit(validForm);
    const body = api.addCompanyRelationship.calls.mostRecent().args[1];
    expect(body.counterpart.kind).toBe('PERSON');
    expect((body.counterpart as { person: { documentNumber: string } }).person.documentNumber).toBe('40212345671');
    expect(JSON.stringify(body.counterpart)).not.toContain('""');
  });

  it('sin permiso de gestión no ofrece agregar ni terminar', async () => {
    const fixture = await render({ relationships: [rel({ name: 'Ana' })], canManage: false, canViewDocuments: false });
    const text = fixture.nativeElement.textContent as string;
    expect(text).not.toContain('Agregar relación');
    expect(text).not.toContain('Terminar');
  });
});
