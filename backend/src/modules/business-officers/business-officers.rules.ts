/**
 * Reglas puras de la función operativa "Oficial de negocios".
 *
 * Aquí no hay base de datos ni HTTP: solo las decisiones que se pueden
 * comprobar sin montar nada. La separación importa porque estas son
 * exactamente las reglas que el sistema tenía mal, y una regla que se prueba
 * sin infraestructura no puede discrepar en silencio de lo que se aplica.
 */

export type OfficerWorkloadSummary = {
  clients: number;
  activeLoans: number;
  openPromises: number;
  pendingFollowUps: number;
};

/**
 * Funciones operativas del usuario.
 *
 * `GENERAL` significa **ausencia** de función especializada, no una función
 * más. Por eso nunca convive con las otras: mostrar "General" junto a
 * "Cajero" diría que el usuario no tiene función especializada y a la vez
 * que la tiene.
 */
export type OperationalFunction =
  | 'GENERAL'
  | 'CASHIER'
  | 'CASH_OFFICER'
  | 'BUSINESS_OFFICER';

export const OPERATIONAL_FUNCTION_LABELS: Record<OperationalFunction, string> = {
  GENERAL: 'General',
  CASHIER: 'Cajero',
  CASH_OFFICER: 'Oficial de caja',
  BUSINESS_OFFICER: 'Oficial de negocios'
};

export function operationalFunctions(input: {
  operationalType: OperationalFunction | null | undefined;
  isBusinessOfficer: boolean;
}): OperationalFunction[] {
  // El estado canónico ya es una sola función. La bandera histórica solo se
  // consulta para leer filas antiguas que aún no tengan proyección 132.
  if (input.operationalType) return [input.operationalType];
  return input.isBusinessOfficer ? ['BUSINESS_OFFICER'] : ['GENERAL'];
}

/**
 * Qué impide retirar el perfil.
 *
 * Devuelve la lista de motivos concretos, no un "no se puede". Quien
 * administra necesita saber cuántos expedientes mover y de qué tipo.
 */
export function withdrawalBlockers(
  workload: OfficerWorkloadSummary
): { field: keyof OfficerWorkloadSummary; count: number; label: string }[] {
  const blockers: {
    field: keyof OfficerWorkloadSummary;
    count: number;
    label: string;
  }[] = [];
  if (workload.clients > 0) {
    blockers.push({
      field: 'clients',
      count: workload.clients,
      label: workload.clients === 1 ? '1 cliente asignado' : `${workload.clients} clientes asignados`
    });
  }
  if (workload.activeLoans > 0) {
    blockers.push({
      field: 'activeLoans',
      count: workload.activeLoans,
      label: workload.activeLoans === 1
        ? '1 préstamo activo asignado'
        : `${workload.activeLoans} préstamos activos asignados`
    });
  }
  if (workload.openPromises > 0) {
    blockers.push({
      field: 'openPromises',
      count: workload.openPromises,
      label: workload.openPromises === 1
        ? '1 promesa de pago pendiente'
        : `${workload.openPromises} promesas de pago pendientes`
    });
  }
  if (workload.pendingFollowUps > 0) {
    blockers.push({
      field: 'pendingFollowUps',
      count: workload.pendingFollowUps,
      label: workload.pendingFollowUps === 1
        ? '1 gestión de cobranza con seguimiento pendiente'
        : `${workload.pendingFollowUps} gestiones de cobranza con seguimiento pendiente`
    });
  }
  return blockers;
}

export function withdrawalMessage(
  officerName: string,
  blockers: { label: string }[]
): string {
  return `${officerName} todavía tiene ${blockers.map((item) => item.label).join(', ')}. `
    + 'Transfiere su cartera a otro Oficial de negocios antes de retirarlo.';
}

/** Sucursales de la cartera para las que el destino no está autorizado. */
export function unauthorizedBranches(
  portfolioBranchIds: readonly string[],
  authorizedBranchIds: readonly string[]
): string[] {
  const authorized = new Set(authorizedBranchIds);
  return [...new Set(portfolioBranchIds)].filter((id) => !authorized.has(id));
}
