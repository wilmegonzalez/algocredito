import type { TeamMember } from '../models/security.models';

/*
 * Cómo se listan los usuarios: vistas, filtros y búsqueda.
 *
 * Vive fuera del componente porque es lo que se puede comprobar sin
 * navegador, y porque el componente de Usuarios ya es el más largo de la
 * aplicación: meterle aquí otra decisión lo haría ilegible.
 *
 * Es la misma mecánica de la cartera de préstamos y de Roles y permisos. Tres
 * pantallas que listan cosas deben moverse igual: quien aprendió a buscar en
 * una no tiene por qué volver a aprenderlo en la siguiente.
 */

/** Formas de ver los usuarios. Las mismas tres del resto de listados. */
export type TeamListView = 'CARDS' | 'TABLE' | 'COMPACT';

export const TEAM_LIST_VIEWS: readonly {
  value: TeamListView; label: string; hint: string;
}[] = [
  { value: 'CARDS', label: 'Fichas', hint: 'Ver los usuarios en fichas' },
  { value: 'TABLE', label: 'Tabla', hint: 'Ver los usuarios en tabla comparable' },
  { value: 'COMPACT', label: 'Lista', hint: 'Ver los usuarios en lista compacta' }
];

export const TEAM_LIST_VIEW_STORAGE_KEY = 'algocredito.users.view';

/**
 * Interpreta la vista guardada.
 *
 * Lo que hay en el navegador lo puede editar cualquiera: un valor que no sea
 * de la lista vuelve a la tabla en vez de dejar la pantalla sin dibujar nada.
 *
 * La tabla es la de partida aquí, no las fichas: Usuarios se mira para comparar
 * sucursal, función y estado entre personas, y eso se compara en columnas.
 */
export function readTeamListView(raw: string | null | undefined): TeamListView {
  return TEAM_LIST_VIEWS.some((view) => view.value === raw)
    ? raw as TeamListView
    : 'TABLE';
}

/** Por qué se filtran los usuarios. */
export type TeamFilter = '' | 'ACTIVE' | 'INACTIVE' | 'PENDING_PASSWORD';

export const TEAM_FILTERS: readonly { label: string; value: TeamFilter }[] = [
  { label: 'Todos', value: '' },
  { label: 'Activos', value: 'ACTIVE' },
  { label: 'Inactivos', value: 'INACTIVE' },
  { label: 'Clave pendiente', value: 'PENDING_PASSWORD' }
];

/**
 * Lo mínimo que necesita saberse de una persona para listarla.
 *
 * Se pide por estructura y no `TeamMember` entero para que este archivo no
 * dependa de los treinta campos que arrastra el perfil operativo.
 */
export type RosterMember = Pick<
  TeamMember,
  'name' | 'email' | 'username' | 'roleName' | 'isActive' | 'mustChangePassword'
> & {
  primaryBranchName?: string | null;
  roles?: readonly { roleName: string }[] | null;
};

export function matchesTeamFilter(
  member: RosterMember, filter: TeamFilter
): boolean {
  if (filter === 'ACTIVE') return member.isActive;
  if (filter === 'INACTIVE') return !member.isActive;
  if (filter === 'PENDING_PASSWORD') return member.mustChangePassword;
  return true;
}

/**
 * El texto por el que se puede encontrar a una persona.
 *
 * Entra también el rol y la sucursal: «quién hay en Sucursal Norte» y «quiénes
 * son cajeros» son preguntas que se le hacen a esta pantalla, y responderlas
 * obligaba a leer la tabla entera de arriba abajo.
 */
export function teamSearchHaystack(member: RosterMember): string {
  return [
    member.name,
    member.email,
    member.username,
    member.roleName,
    member.primaryBranchName ?? '',
    ...(member.roles ?? []).map((role) => role.roleName)
  ].join(' ').toLowerCase();
}

/** Las personas que se ven, ya filtradas y buscadas. */
export function visibleTeamMembers<T extends RosterMember>(input: {
  members: readonly T[];
  filter: TeamFilter;
  search: string;
}): T[] {
  const busqueda = input.search.trim().toLowerCase();
  return input.members.filter((member) => {
    if (!matchesTeamFilter(member, input.filter)) return false;
    if (!busqueda) return true;
    return teamSearchHaystack(member).includes(busqueda);
  });
}

/**
 * Cuántas personas se están viendo, dicho en castellano.
 *
 * Con un filtro puesto, «1 persona en esta empresa» era falso: hay más, solo
 * que no se están enseñando. La frase tiene que distinguir las dos cosas.
 */
export function teamCountLabel(visible: number, total: number): string {
  const personas = (cantidad: number) =>
    `${cantidad} ${cantidad === 1 ? 'persona' : 'personas'}`;
  return visible === total
    ? `${personas(total)} en esta empresa`
    : `${personas(visible)} de ${total} en esta empresa`;
}
