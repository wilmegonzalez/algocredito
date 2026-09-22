import type { LateFeeInstallment, LateFeeLoan } from '../models/collections.models';

/*
 * Decisiones de la pantalla de condonación de mora, fuera del componente.
 *
 * Son dos asuntos distintos en una misma pantalla: lo que se puede perdonar y
 * lo que ya se perdonó. El primero es una decisión de hoy; el segundo, un
 * registro que no se puede deshacer. Mezclados en un solo desplazamiento, el
 * historial quedaba al final y no se miraba, y la lista de pendientes no
 * cabía entera. Se separan en secciones.
 */

/** Las dos mitades de la pantalla. */
export type WaiverTab = 'PENDING' | 'GRANTED';

export const WAIVER_TABS: readonly { value: WaiverTab; label: string }[] = [
  { value: 'PENDING', label: 'Mora pendiente' },
  { value: 'GRANTED', label: 'Condonaciones concedidas' }
];

export const WAIVER_TAB_STORAGE_KEY = 'algocredito.waivers.tab';

export function readWaiverTab(raw: string | null | undefined): WaiverTab {
  return WAIVER_TABS.some((tab) => tab.value === raw) ? raw as WaiverTab : 'PENDING';
}

/**
 * Cómo se enseña la mora pendiente.
 *
 * Por préstamo es la forma de decidir —se condona mirando a un cliente—, y
 * todas las cuotas juntas es la de comparar cuál corre más rápido. No son
 * tres vistas como en los otros listados porque aquí no hay tres cosas que
 * mirar: hay un préstamo con sus cuotas, o las cuotas de todos.
 */
export type WaiverView = 'BY_LOAN' | 'ALL';

export const WAIVER_VIEWS: readonly {
  value: WaiverView; label: string; hint: string;
}[] = [
  { value: 'BY_LOAN', label: 'Por préstamo', hint: 'Agrupar las cuotas por préstamo' },
  { value: 'ALL', label: 'Todas las cuotas', hint: 'Ver todas las cuotas en una tabla' }
];

export const WAIVER_VIEW_STORAGE_KEY = 'algocredito.waivers.view';

export function readWaiverView(raw: string | null | undefined): WaiverView {
  return WAIVER_VIEWS.some((view) => view.value === raw)
    ? raw as WaiverView
    : 'BY_LOAN';
}

/** El texto por el que se puede encontrar un préstamo con mora. */
export function waiverSearchHaystack(loan: LateFeeLoan): string {
  return [loan.clientName, loan.loanNumber, loan.clientDocument ?? '']
    .join(' ').toLowerCase();
}

/**
 * Los préstamos que se ven.
 *
 * Aquí sí se filtra en el navegador, y es correcto: el banco de trabajo llega
 * entero en una sola respuesta, sin paginar. No hay nada detrás que esconder.
 */
export function visibleWaiverLoans(
  loans: readonly LateFeeLoan[], search: string
): LateFeeLoan[] {
  const busqueda = search.trim().toLowerCase();
  if (!busqueda) return [...loans];
  return loans.filter((loan) => waiverSearchHaystack(loan).includes(busqueda));
}

export interface WaiverRow {
  loan: LateFeeLoan;
  installment: LateFeeInstallment;
}

/**
 * Todas las cuotas de todos los préstamos, en una sola lista.
 *
 * Ordenadas por mora pendiente de mayor a menor: la pregunta de esta vista es
 * «dónde está el dinero», y responderla en orden de número de préstamo
 * obligaba a recorrerla entera.
 */
export function waiverRows(loans: readonly LateFeeLoan[]): WaiverRow[] {
  return loans
    .flatMap((loan) => loan.installments.map((installment) => ({ loan, installment })))
    .sort((a, b) => b.installment.lateFeeOutstanding - a.installment.lateFeeOutstanding);
}

/** Cuántas cuotas hay a la vista, para decirlo sin contar a mano. */
export function waiverInstallmentCount(loans: readonly LateFeeLoan[]): number {
  return loans.reduce((total, loan) => total + loan.installments.length, 0);
}

/**
 * La mora pendiente de lo que se está viendo.
 *
 * Con una búsqueda puesta, el total de la cabecera es el de la cartera
 * entera; este es el del subconjunto. Decir el primero junto a tres filas
 * filtradas hace que los números no cuadren a la vista.
 */
export function visibleLateFeeTotal(loans: readonly LateFeeLoan[]): number {
  return loans.reduce((total, loan) => total + loan.lateFeeTotal, 0);
}
