import type { TeamMember, TeamMemberBranch } from '../models/security.models';

/**
 * Funciones operativas del usuario, calculadas en un solo sitio.
 *
 * El backend garantiza una única función efectiva. `General` significa
 * ausencia de una función especializada.
 *
 * Nada de esto sale de los roles. Los roles dicen qué puede hacer; la
 * función operativa dice de qué es responsable.
 */

export type TeamOperationalFunction =
  | 'GENERAL'
  | 'CASHIER'
  | 'CASH_OFFICER'
  | 'BUSINESS_OFFICER';

export const OPERATIONAL_FUNCTION_LABELS:
  Readonly<Record<TeamOperationalFunction, string>> = {
    GENERAL: 'General',
    CASHIER: 'Cajero',
    CASH_OFFICER: 'Oficial de caja',
    BUSINESS_OFFICER: 'Oficial de negocios'
  };

export function operationalFunctionLabel(
  value: TeamOperationalFunction
): string {
  return OPERATIONAL_FUNCTION_LABELS[value] ?? 'General';
}

export function memberOperationalFunctions(
  member: Pick<TeamMember, 'operationalType'>
): TeamOperationalFunction[] {
  return [member.operationalType as TeamOperationalFunction];
}

/** Sucursales autorizadas distintas de la principal. */
export function secondaryBranches(
  member: Pick<TeamMember, 'branches' | 'primaryBranchId'>
): TeamMemberBranch[] {
  return (member.branches ?? []).filter(
    (branch) => branch.branchId !== member.primaryBranchId
  );
}

/**
 * Estado de cartera para el listado.
 *
 * Devuelve `null` cuando el usuario no es Oficial de negocios: no tiene
 * cartera porque no puede tenerla, y eso no es lo mismo que tenerla vacía.
 */
export function memberPortfolioStatus(
  member: Pick<TeamMember, 'operationalType' | 'assignedClients' | 'assignedActiveLoans'>
): { clients: number; activeLoans: number; empty: boolean } | null {
  if (member.operationalType !== 'BUSINESS_OFFICER') return null;
  const clients = member.assignedClients ?? 0;
  const activeLoans = member.assignedActiveLoans ?? 0;
  return { clients, activeLoans, empty: clients === 0 && activeLoans === 0 };
}

export type TeamAssignmentPresentation = {
  kind: 'NOT_APPLICABLE' | 'UNASSIGNED' | 'ACTIVE' | 'INACTIVE';
  label: string;
  tone: 'POSITIVE' | 'NEUTRAL' | 'WARNING';
};

/** Estado de Caja sin confundir "puede, pero falta" con "no aplica". */
export function memberCashPresentation(member: Pick<
  TeamMember, 'operationalType' | 'cashierStatus' | 'officerStatus'
>): TeamAssignmentPresentation {
  if (member.operationalType === 'GENERAL' || member.operationalType === 'BUSINESS_OFFICER') {
    return { kind: 'NOT_APPLICABLE', label: 'No aplica', tone: 'NEUTRAL' };
  }
  const status = member.operationalType === 'CASHIER'
    ? member.cashierStatus
    : member.officerStatus;
  if (!status) {
    return { kind: 'UNASSIGNED', label: 'Sin asignación', tone: 'NEUTRAL' };
  }
  const subject = member.operationalType === 'CASHIER' ? 'Cajero' : 'Oficial';
  return status === 'ACTIVE'
    ? { kind: 'ACTIVE', label: `${subject} activo`, tone: 'POSITIVE' }
    : { kind: 'INACTIVE', label: `${subject} inactivo`, tone: 'WARNING' };
}

/** Resumen visual de cartera; la autorización sigue en backend. */
export function memberPortfolioPresentation(member: Pick<
  TeamMember, 'operationalType' | 'assignedClients' | 'assignedActiveLoans'
>): TeamAssignmentPresentation {
  const portfolio = memberPortfolioStatus(member);
  if (!portfolio) {
    return { kind: 'NOT_APPLICABLE', label: 'No aplica', tone: 'NEUTRAL' };
  }
  if (portfolio.empty) {
    return { kind: 'UNASSIGNED', label: 'Sin cartera', tone: 'NEUTRAL' };
  }
  return {
    kind: 'ACTIVE',
    label: `${portfolio.clients} cliente${portfolio.clients === 1 ? '' : 's'}`,
    tone: 'POSITIVE'
  };
}

/**
 * Qué impide retirar la función de Oficial de negocios.
 *
 * El backend es la autoridad y devuelve las cifras exactas; esto solo
 * anticipa el aviso con lo que la pantalla ya sabe, para no obligar a
 * intentar y fallar.
 */
export function businessOfficerWithdrawalBlockers(workload: {
  clients: number;
  activeLoans: number;
  openPromises: number;
  pendingFollowUps: number;
}): string[] {
  const blockers: string[] = [];
  if (workload.clients > 0) {
    blockers.push(workload.clients === 1
      ? '1 cliente asignado'
      : `${workload.clients} clientes asignados`);
  }
  if (workload.activeLoans > 0) {
    blockers.push(workload.activeLoans === 1
      ? '1 préstamo activo asignado'
      : `${workload.activeLoans} préstamos activos asignados`);
  }
  if (workload.openPromises > 0) {
    blockers.push(workload.openPromises === 1
      ? '1 promesa de pago pendiente'
      : `${workload.openPromises} promesas de pago pendientes`);
  }
  if (workload.pendingFollowUps > 0) {
    blockers.push(workload.pendingFollowUps === 1
      ? '1 gestión de cobranza con seguimiento pendiente'
      : `${workload.pendingFollowUps} gestiones con seguimiento pendiente`);
  }
  return blockers;
}

/**
 * Fusiona la fila del listado con la que devuelve el guardado.
 *
 * El backend devuelve la fila canónica completa, así que basta sustituirla.
 * La fusión existe para el caso en el que una respuesta llegue sin un campo
 * opcional: se conserva el valor anterior en vez de vaciar la pantalla.
 */
export function mergeTeamMember(
  previous: TeamMember,
  incoming: TeamMember
): TeamMember {
  const merged = { ...previous } as Record<string, unknown>;
  for (const [key, value] of Object.entries(incoming)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged as unknown as TeamMember;
}
