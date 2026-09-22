import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import { UsersPage } from './users.page';
import { SecurityApiService } from '../data-access/security-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { TEAM_LIST_VIEW_STORAGE_KEY } from '../domain/users-page.list';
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

async function montar(): Promise<ComponentFixture<UsersPage>> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [UsersPage],
    providers: [
      {
        provide: SecurityApiService,
        useValue: {
          users: () => of(EQUIPO),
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
        useValue: { snapshot: { queryParamMap: convertToParamMap({}) } }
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
      { provide: ToastService, useValue: { success: () => {}, error: () => {} } }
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

describe('usuarios', () => {
  beforeEach(() => localStorage.removeItem(TEAM_LIST_VIEW_STORAGE_KEY));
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
    expect(texto(fixture)).toContain('No hay personas con estos filtros');

    pulsar(fixture, '.empty-state button', 'Limpiar filtros');
    expect((fixture.nativeElement as HTMLElement)
      .querySelectorAll('.data-table tbody tr').length).toBe(3);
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
});
