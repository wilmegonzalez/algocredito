import { roundMoney } from '../../../shared/format/number-format';
import type { Installment, LoanDetail } from '../models/loans.models';

/**
 * Resumen 360° del préstamo, a partir de lo que la ficha ya cargó.
 *
 * No hay consulta nueva: las cuotas, el capital pendiente y la fecha
 * operativa ya vienen en el detalle. Lo que faltaba no era información,
 * era reunirla donde se mira.
 *
 * Funciones puras y sin dependencias. **No calculan dinero nuevo**: suman
 * lo que el backend ya determinó por cuota. La distribución de un pago, los
 * intereses y la mora los decide el backend; aquí solo se agrupa para
 * mostrar.
 */

export interface LoanOverview {
  /** Saldo total pendiente, incluidos intereses y cargos. */
  outstanding: number;
  /** Capital que falta por amortizar. */
  principalRemaining: number;
  /** Cuotas vencidas y su importe: es la señal de alarma. */
  overdueCount: number;
  /** Saldo de las cuotas vencidas. NO es la mora. */
  overdueAmount: number;
  /** Mora devengada y no cobrada. Penalidad, no parte de la cuota. */
  lateFeeOutstanding: number;
  /** Lo que hay que recibir para poner al día lo vencido: saldo + mora. */
  overdueSettlement: number;
  /** Días de atraso de la cuota más antigua sin pagar. */
  worstDaysOverdue: number;
  /** Próxima cuota que toca, ya vencida o no. */
  nextInstallment: Installment | null;
  nextAmount: number;
  nextDueDate: string | null;
  /** Cuotas pagadas sobre el total, para ver el avance de un vistazo. */
  paidInstallments: number;
  totalInstallments: number;
  progressPercent: number;
  currency: string;
  /** true cuando hay algo vencido: la ficha lo destaca. */
  atRisk: boolean;
}

function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  const end = Date.parse(`${to.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.round((end - start) / 86_400_000);
}

/** Lo que la cuota debe, tal como lo calculó el servidor. No se reconstruye. */
function remainingOf(installment: Installment): number {
  const remaining = Number(installment.remainingAmount);
  return Number.isFinite(remaining) ? remaining : 0;
}

/** Una cuota está vencida si su fecha pasó y todavía debe algo. */
export function isOverdue(
  installment: Installment,
  operationalDate: string
): boolean {
  if (installment.status === 'PAID') return false;
  if (remainingOf(installment) <= 0) return false;
  return daysBetween(String(installment.dueDate), operationalDate) > 0;
}

export function loanOverview(loan: LoanDetail): LoanOverview {
  const installments = loan.installments ?? [];
  const operationalDate = loan.operationalDate;
  const pending = installments.filter((item) => item.status !== 'PAID');
  const overdue = pending.filter((item) => isOverdue(item, operationalDate));

  // Sumas de presentación sobre cifras que ya vienen cerradas del servidor;
  // se redondean a céntimos para que la cola binaria de sumar decimales no
  // asome en pantalla.
  const overdueAmount = roundMoney(overdue.reduce(
    (sum, item) => sum + remainingOf(item), 0
  ));
  const outstanding = roundMoney(pending.reduce(
    (sum, item) => sum + remainingOf(item), 0
  ));
  // La mora la calcula el backend por cuota; aquí solo se suma.
  const lateFeeOutstanding = roundMoney(installments.reduce(
    (sum, item) => sum + Number(item.lateFeeOutstanding ?? 0), 0
  ));
  const worstDaysOverdue = overdue.reduce((worst, item) => {
    const days = daysBetween(String(item.dueDate), operationalDate);
    return days > worst ? days : worst;
  }, 0);

  // La próxima es la primera pendiente por número de cuota, esté vencida o
  // no: es la que toca cobrar.
  const nextInstallment = pending[0] ?? null;
  const paidInstallments = installments.length - pending.length;

  return {
    outstanding,
    principalRemaining: Number(loan.principalRemaining ?? 0),
    overdueCount: overdue.length,
    overdueAmount,
    lateFeeOutstanding,
    overdueSettlement: roundMoney(overdueAmount + lateFeeOutstanding),
    worstDaysOverdue,
    nextInstallment,
    nextAmount: nextInstallment ? remainingOf(nextInstallment) : 0,
    nextDueDate: nextInstallment ? String(nextInstallment.dueDate) : null,
    paidInstallments,
    totalInstallments: installments.length,
    progressPercent: installments.length
      ? Math.round((paidInstallments / installments.length) * 100)
      : 0,
    currency: loan.currency,
    atRisk: overdue.length > 0
  };
}

/**
 * Cómo se dice el atraso.
 *
 * «Al día» y «3 cuotas vencidas» son dos mensajes distintos y la ficha debe
 * distinguirlos sin que nadie tenga que contar filas.
 */
export function riskLabel(overview: LoanOverview): string {
  if (!overview.atRisk) return 'Al día';
  const cuotas = overview.overdueCount === 1
    ? '1 cuota vencida'
    : `${overview.overdueCount} cuotas vencidas`;
  return overview.worstDaysOverdue > 0
    ? `${cuotas} · ${overview.worstDaysOverdue} días de atraso`
    : cuotas;
}
