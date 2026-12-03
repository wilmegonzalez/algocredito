import type { QuickAction } from '../ui/quick-actions.component';
import { isLiveLoanStatus } from './loan-status';

/**
 * Acciones rápidas de las fichas de cliente y préstamo.
 *
 * Funciones puras: deciden **qué se ofrece** según el estado y los permisos,
 * pero ninguna calcula dinero ni cambia nada. Cada acción lleva a la pantalla
 * autoritativa, que es la que ejecuta contra el backend.
 */

export type ClientActionState = {
  clientId: string;
  status: string;
  approvalStatus: string;
  /** K1: persona o empresa; sin el campo, persona. */
  partyType?: string;
};

export type LoanActionState = {
  loanId: string;
  clientId: string;
  status: string;
};

/**
 * Filtra por permiso. Una acción sin permiso desaparece; una que el usuario
 * podría hacer pero el estado no permite se queda visible con su motivo.
 */
export function allowedActions(
  actions: QuickAction[],
  hasPermission: (permission: string) => boolean
): QuickAction[] {
  return actions.filter((action) => hasPermission(action.permission));
}

export function clientQuickActions(state: ClientActionState): QuickAction[] {
  // K1: una empresa aún no opera préstamos, cobros ni promesas; se explica en vez de ocultarlo.
  const company = state.partyType === 'COMPANY';
  const operable = !company && state.status === 'ACTIVE'
    && state.approvalStatus === 'APPROVED';
  const blocked = company
    ? 'Las operaciones financieras para empresas todavía no están disponibles.'
    : state.approvalStatus !== 'APPROVED'
      ? 'El cliente todavía no está aprobado.'
      : 'El cliente no está activo.';
  const returnTo = `/clientes/${state.clientId}`;

  return [
    {
      label: 'Crear préstamo',
      route: '/prestamos',
      queryParams: { clientId: state.clientId, returnTo },
      permission: 'loans.create',
      primary: true,
      disabledReason: operable ? undefined : blocked
    },
    {
      label: 'Registrar pago',
      route: '/pagos',
      queryParams: { clientId: state.clientId, returnTo },
      permission: 'payments.create',
      disabledReason: operable ? undefined : blocked
    },
    {
      label: 'Ver préstamos',
      route: '/prestamos',
      queryParams: { clientId: state.clientId },
      permission: 'loans.view'
    },
    {
      label: 'Registrar promesa',
      route: '/cobranza',
      queryParams: { clientId: state.clientId, returnTo },
      permission: 'collections.create',
      disabledReason: operable ? undefined : blocked
    },
    {
      label: 'Ver garantías',
      route: '/prestamos',
      queryParams: { clientId: state.clientId, vista: 'garantias' },
      permission: 'guarantees.view'
    },
    {
      label: 'Ver auditoría',
      route: '/auditoria',
      queryParams: { search: state.clientId },
      permission: 'audit.view'
    }
  ];
}

export function loanQuickActions(state: LoanActionState): QuickAction[] {
  const collectable = isLiveLoanStatus(state.status);
  const settled = ['PAID', 'CANCELED', 'REJECTED'].includes(state.status);
  const notYetDisbursed = 'El préstamo todavía no se ha desembolsado.';
  const alreadySettled = 'El préstamo ya está liquidado.';
  const blocked = settled ? alreadySettled : notYetDisbursed;
  const returnTo = `/prestamos/${state.loanId}`;

  return [
    {
      label: 'Registrar pago',
      route: '/pagos',
      queryParams: { loanId: state.loanId, returnTo },
      permission: 'payments.create',
      primary: true,
      disabledReason: collectable ? undefined : blocked
    },
    {
      label: 'Abono a capital',
      route: '/pagos',
      queryParams: { loanId: state.loanId, tipo: 'PRINCIPAL', returnTo },
      permission: 'payments.create',
      disabledReason: collectable ? undefined : blocked
    },
    {
      label: 'Liquidar préstamo',
      route: '/pagos',
      queryParams: { loanId: state.loanId, tipo: 'PAYOFF', returnTo },
      permission: 'payments.create',
      disabledReason: collectable ? undefined : blocked
    },
    {
      label: 'Ver amortización',
      route: `/prestamos/${state.loanId}`,
      queryParams: { vista: 'amortizacion' },
      permission: 'loans.view'
    },
    {
      label: 'Contrato',
      route: `/prestamos/${state.loanId}`,
      queryParams: { vista: 'contrato' },
      permission: 'loans.contracts.view'
    },
    {
      label: 'Reestructurar',
      route: '/prestamos',
      queryParams: { loanId: state.loanId, accion: 'reestructurar', returnTo },
      permission: 'workouts.create',
      disabledReason: collectable ? undefined : blocked
    },
    {
      label: 'Refinanciar',
      route: '/prestamos',
      queryParams: { loanId: state.loanId, accion: 'refinanciar', returnTo },
      permission: 'workouts.create',
      disabledReason: collectable ? undefined : blocked
    },
    {
      label: 'Ver auditoría',
      route: '/auditoria',
      queryParams: { search: state.loanId },
      permission: 'loans.audit.view'
    }
  ];
}
