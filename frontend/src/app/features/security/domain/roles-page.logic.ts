import type { PermissionGroup, RoleDefinition } from '../models/security.models';

/*
 * Decisiones de la pantalla de roles, fuera del componente.
 *
 * Aquí vive lo que se puede comprobar sin navegador: cómo se filtra la lista,
 * cómo se recuerda la vista y —lo que más cuesta si se rompe— cómo se busca
 * entre ciento cuarenta y seis permisos.
 */

/** Formas de ver los roles. Las mismas tres que la cartera de préstamos. */
export type RoleListView = 'CARDS' | 'TABLE' | 'COMPACT';

export const ROLE_LIST_VIEWS: readonly {
  value: RoleListView; label: string; hint: string;
}[] = [
  { value: 'CARDS', label: 'Fichas', hint: 'Ver los roles en fichas con sus permisos' },
  { value: 'TABLE', label: 'Tabla', hint: 'Ver los roles en tabla comparable' },
  { value: 'COMPACT', label: 'Lista', hint: 'Ver los roles en lista compacta' }
];

export const ROLE_LIST_VIEW_STORAGE_KEY = 'algocredito.roles.view';

/**
 * Interpreta la vista guardada.
 *
 * Lo que hay en el navegador lo puede editar cualquiera: un valor que no sea
 * de la lista vuelve a fichas en vez de dejar la pantalla sin dibujar nada.
 */
export function readRoleListView(raw: string | null | undefined): RoleListView {
  return ROLE_LIST_VIEWS.some((view) => view.value === raw)
    ? raw as RoleListView
    : 'CARDS';
}

/** Familias de rol por las que se filtra. */
export type RoleFilter = '' | 'SYSTEM' | 'CUSTOM' | 'ASSIGNED' | 'UNASSIGNED';

export const ROLE_FILTERS: readonly { label: string; value: RoleFilter }[] = [
  { label: 'Todos', value: '' },
  { label: 'Roles base', value: 'SYSTEM' },
  { label: 'Personalizados', value: 'CUSTOM' },
  { label: 'Con usuarios', value: 'ASSIGNED' },
  { label: 'Sin usuarios', value: 'UNASSIGNED' }
];

export function matchesRoleFilter(
  role: RoleDefinition, filter: RoleFilter
): boolean {
  if (filter === 'SYSTEM') return role.isSystem;
  if (filter === 'CUSTOM') return !role.isSystem;
  if (filter === 'ASSIGNED') return role.userCount > 0;
  if (filter === 'UNASSIGNED') return role.userCount === 0;
  return true;
}

/** El texto por el que se puede encontrar un rol. */
export function roleSearchHaystack(
  role: RoleDefinition, permissionLabel: (key: string) => string
): string {
  return [
    role.name,
    role.description ?? '',
    ...role.permissions.flatMap((permission) => [permission, permissionLabel(permission)])
  ].join(' ').toLowerCase();
}

/**
 * Los roles que se ven, ya filtrados y buscados.
 *
 * La búsqueda entra también en los permisos: «quién puede anular pagos» es una
 * pregunta que se le hace a esta pantalla, y responderla obligaba a abrir los
 * siete roles uno por uno.
 */
export function visibleRoles(input: {
  roles: readonly RoleDefinition[];
  filter: RoleFilter;
  search: string;
  permissionLabel: (key: string) => string;
}): RoleDefinition[] {
  const busqueda = input.search.trim().toLowerCase();
  return input.roles.filter((role) => {
    if (!matchesRoleFilter(role, input.filter)) return false;
    if (!busqueda) return true;
    return roleSearchHaystack(role, input.permissionLabel).includes(busqueda);
  });
}

// ---------------------------------------------------------------------------
// El buscador de permisos
// ---------------------------------------------------------------------------

/** Qué permisos enseña el formulario. */
export type PermissionScope = 'ALL' | 'SELECTED' | 'UNSELECTED';

export const PERMISSION_SCOPES: readonly {
  label: string; value: PermissionScope;
}[] = [
  { label: 'Todos', value: 'ALL' },
  { label: 'Seleccionados', value: 'SELECTED' },
  { label: 'Sin seleccionar', value: 'UNSELECTED' }
];

export interface PermissionGroupView {
  group: string;
  /** Permisos que pasan el filtro. Puede estar vacío. */
  permissions: PermissionGroup['permissions'];
  /** Cuántos de ese grupo están marcados, sobre el total del grupo. */
  selected: number;
  total: number;
}

/**
 * El catálogo, filtrado por texto y por estado de selección.
 *
 * Con ciento cuarenta y seis permisos repartidos en diecisiete grupos, la
 * única forma de encontrar uno era bajar leyendo. Se busca por el nombre y
 * también por la clave —`payments.void`— porque quien administra roles suele
 * saber la clave antes que el nombre.
 *
 * Los grupos vacíos se conservan con `permissions: []` para poder decir
 * «ninguno aquí» en vez de hacer desaparecer la sección: un grupo que
 * desaparece parece que ya no existe.
 */
export function filterPermissionCatalog(input: {
  catalog: readonly PermissionGroup[];
  search: string;
  scope: PermissionScope;
  isSelected: (key: string) => boolean;
}): PermissionGroupView[] {
  const busqueda = input.search.trim().toLowerCase();
  return input.catalog.map((group) => {
    const total = group.permissions.length;
    const selected = group.permissions.filter(
      (permission) => input.isSelected(permission.key)
    ).length;
    const permissions = group.permissions.filter((permission) => {
      if (input.scope === 'SELECTED' && !input.isSelected(permission.key)) return false;
      if (input.scope === 'UNSELECTED' && input.isSelected(permission.key)) return false;
      if (!busqueda) return true;
      return permission.label.toLowerCase().includes(busqueda)
        || permission.key.toLowerCase().includes(busqueda)
        || group.group.toLowerCase().includes(busqueda);
    });
    return { group: group.group, permissions, selected, total };
  });
}

/** Cuántos permisos quedan a la vista, para decirlo sin contar a mano. */
export function visiblePermissionCount(
  groups: readonly PermissionGroupView[]
): number {
  return groups.reduce((total, group) => total + group.permissions.length, 0);
}

/**
 * Estado de la casilla de un grupo.
 *
 * `MIXED` existe porque marcar «todo el grupo» cuando hay tres de doce
 * seleccionados y verla igual que cuando no hay ninguno hace perder la cuenta.
 */
export function groupSelectionState(
  group: PermissionGroupView
): 'NONE' | 'MIXED' | 'ALL' {
  if (group.selected === 0) return 'NONE';
  return group.selected === group.total ? 'ALL' : 'MIXED';
}
