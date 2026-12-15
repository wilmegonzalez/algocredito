import { By } from '@angular/platform-browser';
import { RoleMembershipsComponent } from '../components/role-memberships.component';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { of } from 'rxjs';
import { RolesPage } from './roles.page';
import { SecurityApiService } from '../data-access/security-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { ROLE_LIST_VIEW_STORAGE_KEY } from '../domain/roles-page.logic';
import type { PermissionGroup, RoleDefinition, TeamMember } from '../models/security.models';

/*
 * La pantalla de roles, con el mismo comportamiento que la cartera de
 * préstamos —buscar, filtrar, tres vistas— y con el catálogo de permisos
 * buscable: eran ciento cuarenta y seis repartidos en diecisiete grupos y la
 * única forma de encontrar uno era bajar leyendo.
 */

const CATALOGO: PermissionGroup[] = [
  {
    group: 'Clientes',
    permissions: [
      { key: 'clients.view', label: 'Ver clientes' },
      { key: 'clients.create', label: 'Crear clientes' },
      { key: 'clients.anonymize', label: 'Anonimizar clientes elegibles' }
    ]
  },
  {
    group: 'Pagos',
    permissions: [
      { key: 'payments.view', label: 'Ver pagos' },
      { key: 'payments.void', label: 'Anular pagos confirmados' }
    ]
  }
];

function rol(patch: Partial<RoleDefinition> = {}): RoleDefinition {
  return {
    id: 'rol-1',
    code: 'ADMIN',
    name: 'Administrador',
    description: 'Administra clientes y cobros.',
    permissions: ['clients.view', 'payments.void'],
    isSystem: true,
    isOwner: false,
    userCount: 2,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...patch
  } as RoleDefinition;
}

const ROLES: RoleDefinition[] = [
  rol({ id: 'propietario', name: 'Propietario', isOwner: true, permissions: [], userCount: 1 }),
  rol(),
  rol({ id: 'personalizado', name: 'Supervisor de cobros', isSystem: false, userCount: 0, permissions: ['payments.view'] })
];

const MEMBERS: TeamMember[] = [{
  id: 'membership-1', userId: 'user-1', name: 'Ana Pérez', firstName: 'Ana', lastName: 'Pérez',
  username: 'ana', email: 'ana@example.com', role: 'COLLECTOR', roleId: 'role-primary',
  roleCode: 'COLLECTOR', roleName: 'Cobrador', permissions: [], createdAt: '2026-01-01T00:00:00Z',
  isActive: true, mustChangePassword: false, mfaEnabled: false,
  bypassScheduleRestrictions: false, operationalType: 'GENERAL',
  roles: [
    { roleId: 'role-primary', roleCode: 'COLLECTOR', roleName: 'Cobrador', isPrimary: true },
    { roleId: 'existing-extra', roleCode: 'AUDITOR', roleName: 'Auditor', isPrimary: false }
  ]
} as TeamMember];

async function montar(): Promise<ComponentFixture<RolesPage>> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [RolesPage],
    providers: [
      {
        provide: SecurityApiService,
        useValue: {
          roles: jasmine.createSpy('roles').and.returnValue(of({ roles: ROLES, permissionCatalog: CATALOGO,
            permissionDependencies: { 'payments.void': ['loans.view'], 'loans.view': ['clients.view'] } })),
          users: jasmine.createSpy('users').and.returnValue(of(MEMBERS)),
          rolePeople: jasmine.createSpy('rolePeople').and.callFake((role, group, _status, search) => {
            const assigned = MEMBERS.filter(member => member.roles?.some(item => item.roleId === role));
            const items = (group === 'AVAILABLE' ? MEMBERS : assigned)
              .filter(member => member.email.includes(search));
            return of({ items, total: items.length, page: 1, pageSize: 25,
              counts: { ASSIGNED: assigned.length, AVAILABLE: MEMBERS.length - assigned.length, UNAVAILABLE: 0 } });
          }),
          updateMember: jasmine.createSpy('updateMember').and.returnValue(of(MEMBERS[0])),
          changeMemberRole: jasmine.createSpy('changeMemberRole').and.returnValue(of(MEMBERS[0]))
        }
      },
      {
        provide: SessionService,
        useValue: {
          hasPermission: () => true,
          hasRolePermission: () => true,
          session: () => ({ roleCode: 'OWNER' })
        }
      },
      { provide: ConfirmationService, useValue: { ask: jasmine.createSpy('ask').and.resolveTo(false) } },
      { provide: ToastService, useValue: { success: () => {}, error: () => {} } }
    ]
  });
  const fixture = TestBed.createComponent(RolesPage);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture;
}

function apiOf(): jasmine.SpyObj<SecurityApiService> {
  return TestBed.inject(SecurityApiService) as jasmine.SpyObj<SecurityApiService>;
}

function texto(fixture: ComponentFixture<RolesPage>): string {
  return ((fixture.nativeElement as HTMLElement).textContent ?? '')
    .replace(/\s+/g, ' ');
}

/** Escribe en un campo como lo haría quien usa la pantalla. */
function escribir(
  fixture: ComponentFixture<RolesPage>, selector: string, valor: string
): void {
  const campo = (fixture.nativeElement as HTMLElement)
    .querySelector<HTMLInputElement>(selector)!;
  campo.value = valor;
  campo.dispatchEvent(new Event('input'));
  fixture.detectChanges();
}

function pulsar(fixture: ComponentFixture<RolesPage>, selector: string, contiene: string): void {
  const botones = (fixture.nativeElement as HTMLElement)
    .querySelectorAll<HTMLButtonElement>(selector);
  const boton = [...botones].find((item) => item.textContent?.includes(contiene));
  if (!boton) throw new Error(`No existe el botón ${contiene}`);
  boton.click();
  fixture.detectChanges();
}

describe('roles y permisos', () => {
  beforeEach(() => localStorage.removeItem(ROLE_LIST_VIEW_STORAGE_KEY));
  afterAll(() => localStorage.removeItem(ROLE_LIST_VIEW_STORAGE_KEY));

  it('encuentra roles por el identificador exacto de un permiso', async () => {
    const fixture = await montar();
    const page = fixture.componentInstance;
    page.roleSearch = 'payments.void';
    expect(page.visibleRoles.map(role => role.id)).toEqual(['rol-1']);
  });

  it('duplica un rol administrable sin alterar sus permisos ni asignar usuarios', async () => {
    const fixture = await montar();
    const page = fixture.componentInstance;
    page.duplicateRole(ROLES[2]);
    expect(page.showForm).toBeTrue();
    expect(page.editingRole).toBeNull();
    expect(page.model.name).toBe('Copia de Supervisor de cobros');
    expect(page.model.permissions).toEqual(['payments.view']);
    page.model.permissions.push('clients.view');
    expect(ROLES[2].permissions).toEqual(['payments.view']);
  });

  it('ofrece las mismas tres vistas que la cartera de préstamos', async () => {
    const fixture = await montar();
    const vistas = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll('.view-switch button')].map((b) => b.textContent?.trim());
    expect(vistas).toEqual(['Fichas', 'Tabla', 'Lista']);
    expect((fixture.nativeElement as HTMLElement)
      .querySelectorAll('.role-card').length).toBe(3);
  });

  it('la tabla y la lista enseñan los mismos roles', async () => {
    const fixture = await montar();
    pulsar(fixture, '.view-switch button', 'Tabla');
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelectorAll('.roles-table tbody tr').length).toBe(3);
    expect(element.querySelectorAll('.role-card').length).toBe(0);

    pulsar(fixture, '.view-switch button', 'Lista');
    expect(element.querySelectorAll('.role-row').length).toBe(3);
  });

  it('permite iniciar la asignación del rol desde la propia sección', async () => {
    const fixture = await montar();
    pulsar(fixture, '.role-stats button', '2 usuarios');
    expect(apiOf().rolePeople).toHaveBeenCalledWith('rol-1', 'MEMBERS', 'ALL', '', 1);
    expect(apiOf().users).not.toHaveBeenCalled();
    expect(fixture.componentInstance.detailRole?.name).toBe('Administrador');
    expect(texto(fixture)).toContain('Usuarios asignados');
    const panel = fixture.debugElement.query(By.directive(RoleMembershipsComponent)).componentInstance as RoleMembershipsComponent;
    panel.openPicker();
    expect(panel.candidates.map(m => m.id)).toContain('membership-1');
    fixture.componentInstance.membershipsChanged({members: MEMBERS, roles: ROLES.map(r => r.id === 'rol-1' ? {...r,userCount:3} : r)});
    expect(fixture.componentInstance.roles.find(r => r.id === 'rol-1')?.userCount).toBe(3);
    expect(apiOf().updateMember).not.toHaveBeenCalled();
  });

  it('el propietario puede asignar todo rol no protegido sin filtros del plan', async () => {
    const fixture = await montar();
    const component = fixture.componentInstance;
    expect(ROLES.filter((role) => !role.isOwner).every((role) => component.canAssignRole(role)))
      .toBeTrue();
    expect(component.canManageRole(ROLES[1])).toBeTrue();
  });

  it('filtra usuarios dentro del modal de asignación', async () => {
    const fixture = await montar();
    pulsar(fixture, '.role-stats button', '2 usuarios');
    await fixture.whenStable();
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    const panel = fixture.debugElement.query(By.directive(RoleMembershipsComponent)).componentInstance as RoleMembershipsComponent;
    panel.search = 'ana@';
    // Miembro asignado a Auditor: el buscador de la relación usa la misma identidad.
    panel.role = { ...ROLES[1], id: 'existing-extra' };
    await panel.loadPage(1);
    expect(panel.assignedMembers.map(item => item.id)).toEqual(['membership-1']);
    panel.search = 'no existe';
    await panel.loadPage(1);
    expect(panel.assignedMembers).toEqual([]);
  });

  it('la vista elegida se recuerda para la próxima visita', async () => {
    const primera = await montar();
    pulsar(primera, '.view-switch button', 'Lista');
    expect(localStorage.getItem(ROLE_LIST_VIEW_STORAGE_KEY)).toBe('COMPACT');
    const segunda = await montar();
    expect(segunda.componentInstance.listView).toBe('COMPACT');
  });

  /*
   * La pregunta real de esta pantalla: quién puede anular pagos. Antes había
   * que abrir los roles uno por uno.
   */
  it('busca roles por el permiso que tienen', async () => {
    const fixture = await montar();
    escribir(fixture, 'input[name="roleSearch"]', 'anular pagos');
    expect(fixture.componentInstance.visibleRoles.map((item) => item.id))
      .toEqual(['rol-1']);
  });

  it('filtra por rol base, personalizado y con usuarios', async () => {
    const fixture = await montar();
    pulsar(fixture, '.filter-tabs button', 'Personalizados');
    expect(fixture.componentInstance.visibleRoles.map((item) => item.id))
      .toEqual(['personalizado']);
    pulsar(fixture, '.filter-tabs button', 'Con usuarios');
    expect(fixture.componentInstance.visibleRoles.map((item) => item.id))
      .toEqual(['propietario', 'rol-1']);
  });

  it('sin coincidencias explica que son los filtros, no la falta de roles', async () => {
    const fixture = await montar();
    escribir(fixture, 'input[name="roleSearch"]', 'no existe nada así');
    expect(texto(fixture)).toContain('No hay roles con estos filtros');
  });

  // -------------------------------------------------------------------------

  it('el formulario busca permisos por nombre y por clave', async () => {
    const fixture = await montar();
    const componente = fixture.componentInstance;
    componente.openEdit(ROLES[1]);
    fixture.detectChanges();

    componente.permissionSearch = 'anonimizar';
    fixture.detectChanges();
    expect(componente.visiblePermissionCount).toBe(1);

    componente.permissionSearch = 'payments.void';
    fixture.detectChanges();
    expect(componente.visiblePermissionCount).toBe(1);
  });

  it('se puede ver solo lo que falta por asignar', async () => {
    const fixture = await montar();
    const componente = fixture.componentInstance;
    componente.openEdit(ROLES[1]);
    componente.permissionScope = 'UNSELECTED';
    fixture.detectChanges();
    // El rol tiene dos de cinco: faltan tres.
    expect(componente.visiblePermissionCount).toBe(3);
  });

  /*
   * Doce permisos de caja dados uno a uno son doce clics y una oportunidad de
   * saltarse uno sin notarlo.
   */
  it('pide todos los requisitos del grupo de una vez y cancela sin marcar permisos', async () => {
    const fixture = await montar();
    const page = fixture.componentInstance;
    const confirmation = TestBed.inject(ConfirmationService) as jasmine.SpyObj<ConfirmationService>;
    page.openCreate();
    const group = page.catalogSummary.find((item) => item.group === 'Pagos')!;
    await page.toggleGroup(group, true);
    expect(confirmation.ask).toHaveBeenCalledOnceWith(jasmine.objectContaining({
      summary: [{ label: 'loans.view', value: 'Requerido' }, { label: 'Ver clientes', value: 'Requerido' }]
    }));
    expect(page.model.permissions).toEqual([]);

    confirmation.ask.and.resolveTo(true);
    await page.toggleGroup(group, true);
    expect(page.model.permissions).toEqual(['payments.view', 'payments.void', 'loans.view', 'clients.view']);
    await page.togglePermission('clients.view', false);
    expect(page.model.permissions).toEqual(['payments.view']);
  });

  it('explica un requisito que el administrador no puede conceder', async () => {
    const fixture = await montar();
    const page = fixture.componentInstance;
    spyOn(page, 'canGrantPermission').and.callFake((permission) => permission !== 'clients.view');
    page.openCreate();
    await page.togglePermission('payments.void', true);
    fixture.detectChanges();
    expect(page.model.permissions).toEqual([]);
    expect(fixture.nativeElement.querySelector('.modal-actions [role=alert]').textContent).toContain('Ver clientes');
  });

  it('la navegación por grupos acota a uno solo', async () => {
    const fixture = await montar();
    const componente = fixture.componentInstance;
    componente.openCreate();
    componente.openGroup('Pagos');
    fixture.detectChanges();
    expect(componente.filteredCatalog.map((g) => g.group)).toEqual(['Pagos']);
    // Volver a pulsarlo lo suelta: nadie queda atrapado en un grupo.
    componente.openGroup('Pagos');
    expect(componente.filteredCatalog.length).toBe(2);
  });

  it('abrir el formulario no arrastra la búsqueda anterior', async () => {
    const fixture = await montar();
    const componente = fixture.componentInstance;
    componente.openEdit(ROLES[1]);
    componente.permissionSearch = 'anonimizar';
    componente.permissionScope = 'SELECTED';
    componente.openGroup('Pagos');
    componente.closeForm();

    componente.openCreate();
    fixture.detectChanges();
    expect(componente.permissionSearch).toBe('');
    expect(componente.permissionScope).toBe('ALL');
    expect(componente.activeGroup).toBe('');
  });
  it('el contador abre miembros y los permisos abren su propia pestaña', async () => {
    const fixture = await montar();
    pulsar(fixture, '.role-stats button', '2 usuarios');
    expect(fixture.componentInstance.detailSection).toBe('users');
    expect(fixture.componentInstance.detailRole?.id).toBe('rol-1');
    fixture.componentInstance.openDetail(ROLES[1], 'permissions');
    expect(fixture.componentInstance.detailSection).toBe('permissions');
  });
  it('el menú consolida acciones y mantiene propietario y rol en uso protegidos', async () => {
    const c = (await montar()).componentInstance;
    expect(c.roleActions(ROLES[0]).map(a => a.id)).toEqual(['members', 'permissions']);
    const inUse = {...ROLES[2], userCount: 2};
    expect(c.roleActions(inUse).find(a => a.id === 'delete')?.disabled).toBeTrue();
    expect(c.roleActions(ROLES[2]).find(a => a.id === 'delete')?.disabled).toBeFalse();
  });

  it('el perfil inicial de Oficial de negocios es un borrador de mínimos, sin asignaciones ni cobros', async () => {
    const c = (await montar()).componentInstance;
    c.openCreate(); c.rolePreset = 'BUSINESS_OFFICER'; c.applyRolePreset(c.rolePreset);
    expect(c.model.name).toBe('Oficial de negocios');expect(c.model.permissions).toContain('portfolio.assigned');
    for (const key of ['*','payments.create','loans.approve','portfolio.officers.manage','cash.sessions.operate']) expect(c.model.permissions).not.toContain(key);
    expect(apiOf().updateMember).not.toHaveBeenCalled();expect(apiOf().changeMemberRole).not.toHaveBeenCalled();
  });

  it('el perfil de Cumplimiento solo prepara permisos de consulta', async () => {
    const c = (await montar()).componentInstance;
    c.openCreate();
    c.applyRolePreset('COMPLIANCE_CONSULTATION');
    expect(c.model.permissions).toEqual(['compliance.view', 'clients.view', 'clients.scope.branches', 'clients.compliance.view', 'branches.view']);
    expect(apiOf().changeMemberRole).not.toHaveBeenCalled();
  });

});
