import {ChangeDetectorRef} from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of, throwError, Subject, type Observable } from 'rxjs';
import type { NgForm } from '@angular/forms';
import { UsersPage } from './users.page';
import { SecurityApiService } from '../data-access/security-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { TEAM_LIST_VIEW_STORAGE_KEY, visibleTeamMembers, type TeamFilter } from '../domain/users-page.list';
import type { TeamRosterPage, TeamRosterQuery } from '../data-access/security-api.service';
import { ListStateService } from '../../../shared/services/list-state.service';
import type { RoleDefinition, TeamMember } from '../models/security.models';

/*
 * El listado de Usuarios, con la misma mecánica que la cartera de préstamos y
 * que Roles y permisos: buscar, filtrar y tres vistas. Antes solo había una
 * tabla de diez columnas y ninguna forma de buscar a nadie.
 */

function persona(patch: Partial<TeamMember> = {}): TeamMember {
  return {
    id: 'membresia-1',
    userId: 'usuario-1',
    name: 'Ana Pérez',
    firstName: 'Ana',
    lastName: 'Pérez',
    username: 'ana.perez',
    email: 'ana@empresa.test',
    roleId: 'rol-1',
    roleCode: 'CASHIER',
    roleName: 'Cajero',
    permissions: [],
    createdAt: '2026-01-01T00:00:00Z',
    isActive: true,
    mustChangePassword: false,
    mfaEnabled: false,
    bypassScheduleRestrictions: false,
    operationalType: 'GENERAL',
    primaryBranchName: 'Sucursal Norte',
    ...patch
  } as TeamMember;
}

const EQUIPO: TeamMember[] = [
  persona(),
  persona({
    id: 'membresia-2', userId: 'usuario-2', name: 'Luis Gómez',
    username: 'luis.gomez', email: 'luis@empresa.test',
    roleCode: 'ADMIN', roleName: 'Administrador',
    primaryBranchName: 'Sucursal Principal', isActive: false
  }),
  persona({
    id: 'membresia-3', userId: 'usuario-3', name: 'Rosa Díaz',
    username: 'rosa.diaz', email: 'rosa@empresa.test',
    roleCode: 'OWNER', roleName: 'Propietario',
    primaryBranchName: 'Sucursal Principal', mustChangePassword: true
  })
];

const ROLES: RoleDefinition[] = [
  {
    id: 'rol-1', code: 'ADMIN', name: 'Administrador',
    permissions: ['accounting.accounts.manage'],
    isSystem: true, isOwner: false, userCount: 1,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z'
  },
  {
    id: 'rol-custom', code: 'CUSTOM_SUPERVISOR', name: 'Supervisor de caja',
    permissions: ['payroll.manage'], isSystem: false, isOwner: false, userCount: 0,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z'
  }
];

/** Servidor de mentira: filtra y pagina como el real, con la regla de dominio vigente. */
function servidor(equipo: TeamMember[], query: TeamRosterQuery): TeamRosterPage {
  const filtered = visibleTeamMembers({ members: equipo, filter: query.filter as TeamFilter, search: query.search });
  const start = (query.page - 1) * query.pageSize;
  return {
    items: filtered.slice(start, start + query.pageSize), total: filtered.length,
    page: query.page, pageSize: query.pageSize,
    counts: {
      ALL: equipo.length, ACTIVE: equipo.filter(m => m.isActive).length,
      INACTIVE: equipo.filter(m => !m.isActive).length,
      PENDING_PASSWORD: equipo.filter(m => m.mustChangePassword).length
    }
  };
}

let consultas: TeamRosterQuery[] = [];
let responder: (query: TeamRosterQuery) => Observable<TeamRosterPage>;
let equipoActual: TeamMember[] = EQUIPO;
let parametros: Record<string, string> = {};

async function montar(recordado?: Record<string, unknown>): Promise<ComponentFixture<UsersPage>> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [UsersPage],
    providers: [
      {
        provide: SecurityApiService,
        useValue: {
          users: () => of(equipoActual),
          teamPage: (query: TeamRosterQuery) => { consultas.push(query); return responder(query); },
          memberByUserId: (userId: string) => of(equipoActual.filter(m => m.userId === userId)),
          memberById: (id: string) => of(equipoActual.filter(m => m.id === id)),
          roles: () => of({ roles: ROLES, permissionCatalog: [] }),
          accessSchedules: () => of([])
        }
      },
      { provide: OrganizationApiService, useValue: {
        branches: () => of({
          items: [{
            id: 'branch-1', code: 'PRI', name: 'Sucursal principal',
            isMain: true, isPrimary: true, status: 'ACTIVE', currency: 'DOP',
            timezone: 'America/Santo_Domingo',
            createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z'
          }],
          pagination: { page: 1, limit: 100, total: 1, totalPages: 1 }
        })
      } },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { queryParamMap: convertToParamMap(parametros) } }
      },
      {
        provide: SessionService,
        useValue: {
          // Los entitlements pueden bloquear la operación del módulo, pero
          // no deben borrar roles que el actor sí puede administrar por RBAC.
          hasPermission: (permission: string) =>
            !permission.startsWith('accounting.') && !permission.startsWith('payroll.'),
          hasRolePermission: () => true,
          session: () => ({ roleCode: 'ADMIN' }),
          cashModuleEnabled: () => false
        }
      },
      { provide: ConfirmationService, useValue: { ask: async () => false } },
      { provide: ToastService, useValue: { success: () => {}, error: () => {} } },
      ...(recordado ? [{ provide: ListStateService, useValue: { restore: () => recordado, remember: () => {} } }] : [])
    ]
  });
  const fixture = TestBed.createComponent(UsersPage);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture;
}

function texto(fixture: ComponentFixture<UsersPage>): string {
  return ((fixture.nativeElement as HTMLElement).textContent ?? '')
    .replace(/\s+/g, ' ');
}

/** Escribe en un campo como lo haría quien usa la pantalla. */
function escribir(
  fixture: ComponentFixture<UsersPage>, selector: string, valor: string
): void {
  const campo = (fixture.nativeElement as HTMLElement)
    .querySelector<HTMLInputElement>(selector)!;
  campo.value = valor;
  campo.dispatchEvent(new Event('input'));
  fixture.detectChanges();
}

function pulsar(
  fixture: ComponentFixture<UsersPage>, selector: string, contiene: string
): void {
  const botones = (fixture.nativeElement as HTMLElement)
    .querySelectorAll<HTMLButtonElement>(selector);
  const boton = [...botones].find((item) => item.textContent?.includes(contiene));
  if (!boton) throw new Error(`No existe el botón ${contiene}`);
  boton.click();
  fixture.detectChanges();
}

/** La búsqueda espera una pausa al escribir antes de consultar. */
async function pausa(fixture: ComponentFixture<UsersPage>): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 350));
  fixture.detectChanges();
}

describe('usuarios', () => {
  beforeEach(() => {
    localStorage.removeItem(TEAM_LIST_VIEW_STORAGE_KEY);
    consultas = [];
    equipoActual = EQUIPO;
    parametros = {};
    responder = query => of(servidor(equipoActual, query));
  });
  afterAll(() => localStorage.removeItem(TEAM_LIST_VIEW_STORAGE_KEY));

  it('abre en la tabla y ofrece las mismas tres vistas', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;
    const vistas = [...element.querySelectorAll('.view-switch button')]
      .map((boton) => boton.textContent?.trim());
    expect(vistas).toEqual(['Fichas', 'Tabla', 'Lista']);
    // La tabla es la de partida: Usuarios se mira para comparar entre personas.
    expect(element.querySelectorAll('.data-table tbody tr').length).toBe(3);
  });

  it('las fichas y la lista enseñan a las mismas personas', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;

    pulsar(fixture, '.view-switch button', 'Fichas');
    expect(element.querySelectorAll('.member-card').length).toBe(3);
    expect(element.querySelectorAll('.data-table tbody tr').length).toBe(0);

    pulsar(fixture, '.view-switch button', 'Lista');
    expect(element.querySelectorAll('.member-row').length).toBe(3);
    expect([...element.querySelectorAll('.member-list-header span')]
      .map((item) => item.textContent?.trim()).filter(Boolean)).toEqual([
        'Usuario', 'Sucursal', 'Función operativa', 'Roles',
        'Estado en caja', 'Cartera', 'Estado'
    ]);
    expect(texto(fixture)).toContain('Sucursal Norte');
  });

  it('la vista elegida se recuerda para la próxima visita', async () => {
    const primera = await montar();
    pulsar(primera, '.view-switch button', 'Fichas');
    expect(localStorage.getItem(TEAM_LIST_VIEW_STORAGE_KEY)).toBe('CARDS');
    const segunda = await montar();
    expect(segunda.componentInstance.listView).toBe('CARDS');
  });

  /*
   * La pregunta real de esta pantalla: quién está en una sucursal. Antes
   * había que recorrer la tabla entera leyendo fila por fila.
   */
  it('busca por sucursal, no solo por nombre', async () => {
    const fixture = await montar();
    escribir(fixture, '.team-search input', 'Norte');
    await pausa(fixture);
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelectorAll('.data-table tbody tr').length).toBe(1);
    expect(texto(fixture)).toContain('Ana Pérez');
    expect(texto(fixture)).not.toContain('Luis Gómez');
  });

  it('separa activos, inactivos y clave pendiente', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;

    pulsar(fixture, '.filter-tabs button', 'Inactivos');
    expect(element.querySelectorAll('.data-table tbody tr').length).toBe(1);
    expect(texto(fixture)).toContain('Luis Gómez');

    pulsar(fixture, '.filter-tabs button', 'Clave pendiente');
    expect(element.querySelectorAll('.data-table tbody tr').length).toBe(1);
    expect(texto(fixture)).toContain('Rosa Díaz');
  });

  it('dice cuántas personas se ven de cuántas hay', async () => {
    const fixture = await montar();
    expect(texto(fixture)).toContain('3 personas en esta empresa');
    // Con un filtro puesto, «1 persona en esta empresa» sería falso.
    pulsar(fixture, '.filter-tabs button', 'Inactivos');
    expect(texto(fixture)).toContain('1 persona de 3 en esta empresa');
  });

  it('el listado vacío por filtros se puede deshacer desde el propio aviso', async () => {
    const fixture = await montar();
    escribir(fixture, '.team-search input', 'nadie con este nombre');
    await pausa(fixture);
    expect(texto(fixture)).toContain('No hay personas con estos filtros');

    pulsar(fixture, '.empty-state button', 'Limpiar filtros');
    expect((fixture.nativeElement as HTMLElement)
      .querySelectorAll('.data-table tbody tr').length).toBe(3);
  });

  it('consulta al servidor una sola vez por pausa al escribir, desde la primera página', async () => {
    const fixture = await montar();
    consultas = [];
    for (const parcial of ['A', 'An', 'Ana']) escribir(fixture, '.team-search input', parcial);
    expect(consultas.length).toBe(0);
    await pausa(fixture);
    expect(consultas).toEqual([{ page: 1, pageSize: 25, search: 'Ana', filter: '' }]);
  });

  it('una respuesta tardía de una consulta anterior no pinta otro filtro', async () => {
    const fixture = await montar();
    const lenta = new Subject<TeamRosterPage>();
    responder = query => query.filter === 'INACTIVE' ? lenta : of(servidor(equipoActual, query));
    pulsar(fixture, '.filter-tabs button', 'Inactivos');
    pulsar(fixture, '.filter-tabs button', 'Clave pendiente');
    lenta.next(servidor(equipoActual, { page: 1, pageSize: 25, search: '', filter: 'INACTIVE' }));
    fixture.detectChanges();
    expect(texto(fixture)).toContain('Rosa Díaz');
    expect(texto(fixture)).not.toContain('Luis Gómez');
  });

  it('pagina en el servidor y conserva búsqueda, filtro y página al volver', async () => {
    equipoActual = Array.from({ length: 60 }, (_, n) => persona({
      id: `m-${n}`, userId: `u-${n}`, name: `Persona ${String(n).padStart(2, '0')}`,
      username: `persona${n}`, email: `p${n}@empresa.test`
    }));
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelectorAll('.data-table tbody tr').length).toBe(25);
    expect(texto(fixture)).toContain('Página 1 de 3');
    pulsar(fixture, '.page-number', '3');
    expect(consultas.at(-1)).toEqual({ page: 3, pageSize: 25, search: '', filter: '' });
    expect(element.querySelectorAll('.data-table tbody tr').length).toBe(10);
    const tamano = element.querySelector<HTMLSelectElement>('select[name="teamPageSize"]')!;
    tamano.value = tamano.options[2].value;
    tamano.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(consultas.at(-1)).toEqual({ page: 1, pageSize: 50, search: '', filter: '' });
    pulsar(fixture, '.page-number', '2');
    // Volver de la ficha: ListStateService (solo en memoria y con sesión) devuelve lo recordado.
    const recordado = fixture.componentInstance as unknown as { teamPage: number; teamPageSize: number };
    expect([recordado.teamPage, recordado.teamPageSize]).toEqual([2, 50]);
    consultas = [];
    await montar({ search: 'Persona', filter: 'ACTIVE', page: 2, pageSize: 50 });
    expect(consultas[0]).toEqual({ page: 2, pageSize: 50, search: 'Persona', filter: 'ACTIVE' });
  });

  it('descarta lo recordado que no es una opción válida', async () => {
    await montar({ search: 'x'.repeat(500), filter: 'OWNER', page: -4, pageSize: 1000 });
    expect(consultas[0]).toEqual({ page: 1, pageSize: 25, search: 'x'.repeat(120), filter: '' });
  });

  it('si la página recordada ya no existe, va a la última que sí existe', async () => {
    const otra = await montar({ search: '', filter: '', page: 9, pageSize: 25 });
    expect(consultas.map(q => q.page)).toEqual([9, 1]);
    expect((otra.nativeElement as HTMLElement).querySelectorAll('.data-table tbody tr').length).toBe(3);
  });

  it('?member= abre la ficha aunque esa persona no esté en la página visible', async () => {
    parametros = { member: 'usuario-2' };
    responder = query => of({ ...servidor(equipoActual, query), items: [] , total: 3 });
    const fixture = await montar();
    expect(fixture.componentInstance.profileMember?.name).toBe('Luis Gómez');
  });

  it('el alta carga roles del sistema, personalizados y sucursales reales', async () => {
    const fixture = await montar();
    pulsar(fixture, '.heading-actions button', 'Agregar usuario');
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const roleText = [...element.querySelectorAll<HTMLSelectElement>('select[name="roleId"] option')]
      .map((option) => option.textContent?.trim());
    expect(roleText).toEqual([
      'Administrador · Sistema',
      'Supervisor de caja · Personalizado'
    ]);
    expect(element.querySelector('select[name="primaryBranchId"]')?.textContent)
      .toContain('Sucursal principal');
    expect(texto(fixture)).toContain('Roles adicionales');
    expect(texto(fixture)).toContain('Rol personalizado');
  });

  it('muestra todo rol del tenant y bloquea solo el que produciría escalación', async () => {
    const fixture = await montar();
    const session = TestBed.inject(SessionService) as unknown as {
      hasRolePermission: (permission: string) => boolean;
    };
    session.hasRolePermission = (permission) => permission.startsWith('accounting.');

    pulsar(fixture, '.heading-actions button', 'Agregar usuario');
    fixture.detectChanges();

    const options = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll<HTMLOptionElement>('select[name="roleId"] option')];
    expect(options.map((option) => option.textContent?.trim())).toEqual([
      'Administrador · Sistema',
      'Supervisor de caja · Personalizado · Requiere permisos superiores'
    ]);
    expect(options[0].disabled).toBeFalse();
    expect(options[1].disabled).toBeTrue();
  });

  it('Lista conserva función, rol, caja, cartera, sucursal y estado', async () => {
    const fixture = await montar();
    pulsar(fixture, '.view-switch button', 'Lista');
    const content = texto(fixture);
    expect(content).toContain('Sucursal Norte');
    expect(content).toContain('General');
    expect(content).toContain('Cajero');
    expect((fixture.nativeElement as HTMLElement)
      .querySelector('[data-label="Cartera"]')?.textContent).toContain('No aplica');
    expect(content).toContain('ACTIVO');
  });
  it('ofrece función operativa sin Caja, separada de la edición protegida del propietario', async () => {
    const f = await montar();const c = f.componentInstance;
    const api = TestBed.inject(SecurityApiService) as unknown as {memberOperationalProfile: jasmine.Spy};
    api.memberOperationalProfile = jasmine.createSpy().and.returnValue(of({operationalType:'GENERAL',cashierAssignments:[],officerAssignments:[]}));
    const owner = EQUIPO[2];expect(c.canEdit(owner)).toBeFalse();
    for (const view of ['CARDS', 'TABLE', 'COMPACT'] as const) {
      c.listView = view;f.changeDetectorRef.markForCheck();f.detectChanges();
      expect(f.nativeElement.querySelector('button[aria-label^="Cambiar función operativa de"]')).not.toBeNull();
    }
    expect(c.actionsFor(owner).find(a => a.id === 'operational')?.disabled).toBeFalse();
    c.openOperational(owner);expect(c.editingOperationalOnly).toBeTrue();expect(c.editingMember?.id).toBe(owner.id);
    expect(c.operationalTypeDraft).toBe('GENERAL');expect(c.branchAssignmentChanged).toBeFalse();
    f.changeDetectorRef.markForCheck();f.detectChanges();
    expect(f.nativeElement.querySelector('select[name=operationalType]')).not.toBeNull();
    expect(f.nativeElement.querySelector('select[name=operationalType] option[value=BUSINESS_OFFICER]')).not.toBeNull();
    expect(f.nativeElement.querySelector('input[name=editEmail]')).toBeNull();
  });
  it('no ofrece ni abre gestión de función operativa sin autorización', async () => {
    const f = await montar();const c = f.componentInstance;
    const session = TestBed.inject(SessionService) as unknown as {hasPermission:(key:string)=>boolean};session.hasPermission=key=>key==='team.view';
    expect(c.actionsFor(EQUIPO[0]).some(a=>a.id==='operational')).toBeFalse();c.openOperational(EQUIPO[0]);expect(c.editingMember).toBeNull();
  });

  it('conserva la función canónica de Caja en las tres vistas aunque el módulo esté apagado', async () => {
    const f=await montar(),c=f.componentInstance;
    for(const type of ['GENERAL','CASHIER','CASH_OFFICER','BUSINESS_OFFICER'] as const){
      const m={...EQUIPO[0],operationalType:type};
      expect(c.memberOperationalFunctions(m)).toEqual([type]);
      c.members=[m];
      for(const view of ['CARDS','TABLE','COMPACT'] as const){
        c.listView=view;f.componentRef.injector.get(ChangeDetectorRef).detectChanges();
        expect(f.nativeElement.querySelector('.operational-type-pill')?.textContent).toContain(c.operationalTypeLabel(type));
      }
    }
  });
  it('muestra las cuatro funciones en alta y edición; Caja apagada explica y bloquea sus opciones', async () => {
    const f=await montar(),c=f.componentInstance;
    const api=TestBed.inject(SecurityApiService) as unknown as {memberOperationalProfile:jasmine.Spy};
    api.memberOperationalProfile=jasmine.createSpy().and.returnValue(of({operationalType:'GENERAL',cashierAssignments:[],officerAssignments:[]}));
    c.openForm();f.changeDetectorRef.markForCheck();f.detectChanges();
    const created=[...f.nativeElement.querySelectorAll('select[name=createOperationalType] option')] as HTMLOptionElement[];
    expect(created.map(o=>o.value)).toEqual(['GENERAL','CASHIER','CASH_OFFICER','BUSINESS_OFFICER']);
    expect(created.find(o=>o.value==='CASHIER')?.disabled).toBeTrue();
    c.showForm=false;c.openOperational(EQUIPO[0]);f.changeDetectorRef.markForCheck();f.detectChanges();
    const options=[...f.nativeElement.querySelectorAll('select[name=operationalType] option')] as HTMLOptionElement[];
    expect(options.map(o=>o.value)).toEqual(['GENERAL','CASHIER','CASH_OFFICER','BUSINESS_OFFICER']);
    expect(options.find(o=>o.value==='CASH_OFFICER')?.disabled).toBeTrue();
    expect(f.nativeElement.textContent).toContain('Empresa y políticas');
  });

  it('Caja habilitada no permite nombramientos sin autorización ni envía el cambio', async () => {
    const f=await montar(),c=f.componentInstance;
    const session=TestBed.inject(SessionService) as unknown as {cashModuleEnabled:()=>boolean;hasPermission:(key:string)=>boolean};
    session.cashModuleEnabled=()=>true;session.hasPermission=key=>['team.manage','team.view','portfolio.officers.manage'].includes(key);
    const api=TestBed.inject(SecurityApiService) as unknown as {memberOperationalProfile:jasmine.Spy;changeOperationalFunction:jasmine.Spy};
    api.memberOperationalProfile=jasmine.createSpy().and.returnValue(of({operationalType:'GENERAL',cashierAssignments:[],officerAssignments:[]}));
    api.changeOperationalFunction=jasmine.createSpy();c.openOperational({...EQUIPO[0],primaryBranchId:'branch-1',branches:[{branchId:'branch-1',branchName:'Sucursal principal',isPrimary:true}]});
    c.operationalTypeDraft='CASHIER';c.cashierAssignmentDraft.effectiveFrom='2026-11-09';c.branchAssignmentReason='Cambio de prueba autorizado solo para cartera.';
    expect(c.operationalFunctionUnavailable('CASHIER')).toContain('autorización');
    expect(c.operationalFunctionUnavailable('CASH_OFFICER')).toContain('autorización');
    await c.updateMember({invalid:false,control:{markAllAsTouched:()=>{}}} as unknown as NgForm);
    expect(api.changeOperationalFunction).not.toHaveBeenCalled();expect(c.editError).toContain('autorización');expect(c.editingMember).not.toBeNull();
  });
  it('un perfil que no pudo verificarse bloquea guardado y conserva el formulario', async () => {
    const f=await montar(),c=f.componentInstance;
    const api=TestBed.inject(SecurityApiService) as unknown as {memberOperationalProfile:jasmine.Spy;changeOperationalFunction:jasmine.Spy};
    api.memberOperationalProfile=jasmine.createSpy().and.returnValue(throwError(()=>({status:503})));api.changeOperationalFunction=jasmine.createSpy();
    c.openOperational(EQUIPO[0]);c.operationalTypeDraft='BUSINESS_OFFICER';c.cashierAssignmentDraft.effectiveFrom='2026-11-09';c.branchAssignmentReason='Nombramiento pendiente de verificar perfil.';
    await c.updateMember({invalid:false,control:{markAllAsTouched:()=>{}}} as unknown as NgForm);
    expect(api.changeOperationalFunction).not.toHaveBeenCalled();expect(c.editError).toContain('verificar');expect(c.editingMember?.id).toBe(EQUIPO[0].id);
  });

});
