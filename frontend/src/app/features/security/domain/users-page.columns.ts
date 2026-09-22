import type { TeamMember } from '../models/security.models';

/**
 * Qué columnas merece la pena enseñar en la tabla de Usuarios.
 *
 * Las dimensiones principales se conservan siempre: una persona que acaba de
 * ser creada debe poder ver su sucursal, perfil, estado de caja y cartera
 * aunque todavía no tenga una asignación. Ocultarlas hacía que el mismo
 * módulo cambiara de estructura según los datos del tenant.
 *
 * Todo se deduce del propio listado, sin consultar nada más: los datos ya
 * están en pantalla y una petición extra solo añadiría una espera y un estado
 * que mantener sincronizado.
 *
 * Nada se esconde por permisos aquí. Esto decide qué es aplicable, no qué
 * está autorizado: eso ya lo resuelve el backend antes de mandar los datos.
 */

export interface TeamColumns {
  /** Sucursal principal. */
  primaryBranch: boolean;
  /** Sucursales adicionales: solo si alguien tiene más de una. */
  otherBranches: boolean;
  /** Funciones operativas. */
  operationalFunctions: boolean;
  /** Estado en Caja. */
  cashStatus: boolean;
  /** Cartera. */
  portfolioStatus: boolean;
}

type RosterMember = Pick<
  TeamMember,
  'operationalType'
  | 'businessOfficerStatus'
  | 'primaryBranchName'
  | 'cashierStatus'
  | 'officerStatus'
> & {
  branches?: readonly { isPrimary: boolean }[] | null;
};

function hasSecondaryBranches(members: readonly RosterMember[]): boolean {
  return members.some(
    (member) => (member.branches ?? []).some((branch) => !branch.isPrimary)
  );
}

export function visibleTeamColumns(
  members: readonly RosterMember[]
): TeamColumns {
  /*
   * Sucursal, función, Caja y cartera son dimensiones de usuarios, no ruido
   * opcional. Ocultarlas según los usuarios actuales hacía que una empresa nueva
   * pareciera no tener soporte de sucursales o perfiles, y el cambio de
   * sucursal quedaba invisible hasta que existiera otra distinta. Se muestran
   * siempre; los valores vacíos se expresan por fila de forma explícita.
   *
   * Las sucursales adicionales sí siguen siendo condicionales: no existe una
   * segunda asignación que explicar hasta que alguien realmente la tenga.
   */
  return {
    primaryBranch: true,
    otherBranches: hasSecondaryBranches(members),
    operationalFunctions: true,
    cashStatus: true,
    portfolioStatus: true
  };
}

/** Cuántas columnas quedan, para el `colspan` de las filas vacías. */
export function visibleTeamColumnCount(columns: TeamColumns): number {
  // Fijas: usuario (con su correo dentro), roles, estado y acciones.
  const fixed = 4;
  return fixed + Object.values(columns).filter(Boolean).length;
}
