import {
  PERMISSION_SCOPES,
  ROLE_FILTERS,
  ROLE_LIST_VIEWS,
  filterPermissionCatalog,
  groupSelectionState,
  matchesRoleFilter,
  readRoleListView,
  visiblePermissionCount,
  visibleRoles
} from './roles-page.logic';
import type { PermissionGroup, RoleDefinition } from '../models/security.models';

function rol(patch: Partial<RoleDefinition> = {}): RoleDefinition {
  return {
    id: 'rol-1',
    code: 'ADMIN',
    name: 'Administrador',
    description: 'Administra clientes, préstamos, cobros y usuarios.',
    permissions: ['clients.view', 'payments.void'],
    isSystem: true,
    isOwner: false,
    userCount: 0,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...patch
  } as RoleDefinition;
}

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

const etiqueta = (key: string) => CATALOGO
  .flatMap((grupo) => grupo.permissions)
  .find((permiso) => permiso.key === key)?.label ?? key;

describe('roles page domain', () => {
  it('la vista guardada solo se acepta si existe', () => {
    for (const vista of ROLE_LIST_VIEWS) {
      expect(readRoleListView(vista.value)).toBe(vista.value);
    }
    expect(readRoleListView('TARJETAS')).toBe('CARDS');
    expect(readRoleListView(null)).toBe('CARDS');
  });

  it('los filtros separan roles base, personalizados y con usuarios', () => {
    expect(ROLE_FILTERS.map((item) => item.value))
      .toEqual(['', 'SYSTEM', 'CUSTOM', 'ASSIGNED', 'UNASSIGNED']);
    expect(matchesRoleFilter(rol({ isSystem: true }), 'SYSTEM')).toBeTrue();
    expect(matchesRoleFilter(rol({ isSystem: true }), 'CUSTOM')).toBeFalse();
    expect(matchesRoleFilter(rol({ userCount: 0 }), 'ASSIGNED')).toBeFalse();
    expect(matchesRoleFilter(rol({ userCount: 2 }), 'ASSIGNED')).toBeTrue();
    expect(matchesRoleFilter(rol({ userCount: 0 }), 'UNASSIGNED')).toBeTrue();
    expect(matchesRoleFilter(rol({ userCount: 2 }), 'UNASSIGNED')).toBeFalse();
  });

  /*
   * «Quién puede anular pagos» es la pregunta que se le hace a esta pantalla,
   * y respondería obligaba a abrir los roles uno por uno.
   */
  it('la búsqueda entra en los permisos, no solo en el nombre', () => {
    const roles = [
      rol({ id: 'a', name: 'Administrador', permissions: ['payments.void'] }),
      rol({ id: 'b', name: 'Consulta', permissions: ['clients.view'] })
    ];
    const encontrados = visibleRoles({
      roles, filter: '', search: 'anular pagos', permissionLabel: etiqueta
    });
    expect(encontrados.map((item) => item.id)).toEqual(['a']);
  });

  it('buscar y filtrar se combinan', () => {
    const roles = [
      rol({ id: 'a', isSystem: true, name: 'Administrador' }),
      rol({ id: 'b', isSystem: false, name: 'Administrador de sucursal' })
    ];
    const encontrados = visibleRoles({
      roles, filter: 'CUSTOM', search: 'administrador', permissionLabel: etiqueta
    });
    expect(encontrados.map((item) => item.id)).toEqual(['b']);
  });

  // -------------------------------------------------------------------------

  it('el permiso se busca por su nombre y también por su clave', () => {
    const porNombre = filterPermissionCatalog({
      catalog: CATALOGO, search: 'anonimizar', scope: 'ALL',
      isSelected: () => false
    });
    expect(visiblePermissionCount(porNombre)).toBe(1);

    // Quien administra roles suele saber la clave antes que el nombre.
    const porClave = filterPermissionCatalog({
      catalog: CATALOGO, search: 'payments.void', scope: 'ALL',
      isSelected: () => false
    });
    expect(visiblePermissionCount(porClave)).toBe(1);
    expect(porClave[1].permissions[0].key).toBe('payments.void');
  });

  it('se puede acotar a lo puesto o a lo que falta', () => {
    expect(PERMISSION_SCOPES.map((item) => item.value))
      .toEqual(['ALL', 'SELECTED', 'UNSELECTED']);
    const puestos = new Set(['clients.view']);
    const seleccionados = filterPermissionCatalog({
      catalog: CATALOGO, search: '', scope: 'SELECTED',
      isSelected: (key) => puestos.has(key)
    });
    expect(visiblePermissionCount(seleccionados)).toBe(1);
    const faltantes = filterPermissionCatalog({
      catalog: CATALOGO, search: '', scope: 'UNSELECTED',
      isSelected: (key) => puestos.has(key)
    });
    expect(visiblePermissionCount(faltantes)).toBe(4);
  });

  /*
   * Un grupo que desaparece parece que ya no existe: se conserva vacío para
   * poder seguir contando cuántos tiene en total.
   */
  it('un grupo sin coincidencias se conserva con su cuenta', () => {
    const grupos = filterPermissionCatalog({
      catalog: CATALOGO, search: 'anonimizar', scope: 'ALL',
      isSelected: () => false
    });
    expect(grupos.length).toBe(2);
    expect(grupos[1].permissions).toEqual([]);
    expect(grupos[1].total).toBe(2);
  });

  it('la casilla del grupo distingue ninguno, algunos y todos', () => {
    const conNinguno = filterPermissionCatalog({
      catalog: CATALOGO, search: '', scope: 'ALL', isSelected: () => false
    });
    expect(groupSelectionState(conNinguno[1])).toBe('NONE');

    const conAlguno = filterPermissionCatalog({
      catalog: CATALOGO, search: '', scope: 'ALL',
      isSelected: (key) => key === 'payments.void'
    });
    expect(groupSelectionState(conAlguno[1])).toBe('MIXED');

    const conTodos = filterPermissionCatalog({
      catalog: CATALOGO, search: '', scope: 'ALL',
      isSelected: (key) => key.startsWith('payments.')
    });
    expect(groupSelectionState(conTodos[1])).toBe('ALL');
  });
});
