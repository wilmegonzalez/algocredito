/**
 * Los estados en los que un préstamo sigue vivo.
 *
 * «Vivo» significa que el dinero está fuera y la deuda se puede reclamar:
 * desembolsado, activo o en mora. Un préstamo pagado, rechazado, anulado o
 * sustituido por una reestructuración no admite gestión de cobro.
 *
 * **Debe coincidir con `LIVE_LOAN_STATUSES` del backend**, que es quien
 * decide de verdad. Aquí sirve para no ofrecer acciones que el servidor va a
 * rechazar; si las dos listas se separan, la pantalla enseña un botón de
 * cobrar sobre un préstamo que ya no admite cobro.
 */
export const LIVE_LOAN_STATUSES: readonly string[] = [
  'DISBURSED',
  'ACTIVE',
  'DEFAULTED'
];

/** Si el préstamo admite cobro y gestión. */
export function isLiveLoanStatus(status: string | null | undefined): boolean {
  return LIVE_LOAN_STATUSES.includes(status ?? '');
}

/**
 * Préstamos cuyo dinero llegó a salir alguna vez, pagados incluidos.
 *
 * Es el universo de la tasa ponderada de cartera: un préstamo pagado formó
 * cartera mientras existió y cuenta en el histórico.
 */
export const DISBURSED_LOAN_STATUSES: readonly string[] = [
  ...LIVE_LOAN_STATUSES,
  'PAID'
];
