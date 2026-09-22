import type { CashDifference, CashFundDelivery, CashSessionDetail } from '../models/cash.models';
import type { CashDeclarationLineForm } from './cash-page.types';
import { denominationLinesTotal } from './cash-page.types';

/**
 * La jornada del cajero en cuatro momentos —abrir, operar, cerrar, cerrado—
 * contada con lo que ya calculó el servidor.
 *
 * Nada de lo que hay aquí decide una regla: el esperado lo fija
 * `sessionSummary`, las diferencias las abre el cierre, y quién aprueba lo
 * dice la política (maker-checker). Aquí solo se ordena para leerlo de un
 * vistazo y se dice qué falta antes de cerrar.
 */

/** Saldo inicial + entradas − salidas = esperado, en efectivo. */
export interface CashierCashSummary {
  currency: string;
  opening: number;
  entries: number;
  outflows: number;
  expected: number;
}

export function cashierCashSummary(detail: Pick<CashSessionDetail, 'session' | 'summary' | 'movements'> | null): CashierCashSummary | null {
  if (!detail) return null;
  const cash = detail.summary.find((line) => line.code === 'CASH');
  if (!cash) return null;
  const inflows = detail.movements
    .filter((movement) => movement.status === 'POSTED' && movement.direction === 'INFLOW')
    .reduce((total, movement) => total + movement.amount, 0);
  const outflowMovements = detail.movements
    .filter((movement) => movement.status === 'POSTED' && movement.direction === 'OUTFLOW')
    .reduce((total, movement) => total + movement.amount, 0);
  // La custodia llega neta: lo recibido del oficial suma, lo devuelto resta.
  const custodyIn = Math.max(cash.custodyAmount, 0);
  const custodyOut = Math.max(-cash.custodyAmount, 0);
  return {
    currency: detail.session.currency,
    opening: cash.openingAmount,
    entries: round(cash.paymentAmount + inflows + custodyIn),
    outflows: round(outflowMovements + custodyOut),
    expected: cash.expectedAmount
  };
}

/** Un ítem de la lista previa al cierre. */
export interface ClosureChecklistItem {
  code: 'DELIVERIES' | 'RETURNS' | 'DIFFERENCES';
  ok: boolean;
  label: string;
  /** Solo cuando no está en orden: por qué y qué abrir. */
  detail?: string;
  blocking: boolean;
  action?: { label: string; deliveryId?: string; differenceId?: string };
}

export interface ClosureChecklist {
  items: ClosureChecklistItem[];
  /** Lo que impide cerrar, en palabras. Vacío si se puede. */
  blockers: string[];
}

/**
 * Lo que hay que mirar antes de declarar el cierre.
 *
 * Entregas y devoluciones sin confirmar bloquean de verdad: el cierre
 * definitivo las rechaza (`CASH_SESSION_DELIVERY_PENDING`). Una diferencia
 * propia sin explicar no impide declarar, pero sí se enseña: el oficial la
 * va a ver junto al cierre.
 */
export function closureChecklist(input: {
  sessionId: string;
  userId: string;
  deliveries: readonly CashFundDelivery[];
  differences: readonly CashDifference[];
  money: (amount: number, currency: string) => string;
}): ClosureChecklist {
  const pendingForSession = input.deliveries.filter((delivery) =>
    delivery.cashSessionId === input.sessionId && delivery.status === 'PENDING_CONFIRMATION');
  const toReceive = pendingForSession.filter((delivery) => delivery.direction === 'OFFICER_TO_CASHIER');
  const returns = pendingForSession.filter((delivery) => delivery.direction === 'CASHIER_TO_OFFICER');
  const mine = input.differences.filter((difference) =>
    difference.responsibleUserId === input.userId
    && ['PENDING_EXPLANATION', 'PENDING'].includes(difference.status));

  const items: ClosureChecklistItem[] = [];
  if (toReceive.length) {
    const first = toReceive[0];
    items.push({
      code: 'DELIVERIES', ok: false, blocking: true,
      label: toReceive.length === 1 ? 'Hay una entrega de efectivo sin confirmar' : `Hay ${toReceive.length} entregas de efectivo sin confirmar`,
      detail: `${first.deliveryCode} · ${input.money(first.amount, first.currency)} de ${first.officerName}`,
      action: { label: 'Confirmar entrega', deliveryId: first.id }
    });
  } else {
    items.push({ code: 'DELIVERIES', ok: true, blocking: false, label: 'No hay entregas pendientes' });
  }
  if (returns.length) {
    const first = returns[0];
    items.push({
      code: 'RETURNS', ok: false, blocking: true,
      label: returns.length === 1 ? 'Una devolución espera la confirmación del oficial' : `${returns.length} devoluciones esperan la confirmación del oficial`,
      detail: `${first.deliveryCode} · ${input.money(first.amount, first.currency)}`
    });
  } else {
    items.push({ code: 'RETURNS', ok: true, blocking: false, label: 'No hay devoluciones sin confirmar' });
  }
  if (mine.length) {
    const first = mine[0];
    items.push({
      code: 'DIFFERENCES', ok: false, blocking: false,
      label: mine.length === 1
        ? `Existe una diferencia de ${input.money(Number(first.amount), first.currency)} por explicar`
        : `Existen ${mine.length} diferencias por explicar`,
      detail: 'El oficial la verá junto a este cierre.',
      action: { label: 'Revisar diferencia', differenceId: first.id }
    });
  } else {
    items.push({ code: 'DIFFERENCES', ok: true, blocking: false, label: 'No hay diferencias por explicar' });
  }
  return {
    items,
    blockers: items.filter((item) => item.blocking).map((item) => item.label)
  };
}

/** Contado, esperado y diferencia en vivo mientras se teclean los billetes. */
export interface CountSummary {
  counted: number;
  expected: number;
  difference: number;
  kind: 'BALANCED' | 'SHORTAGE' | 'OVERAGE';
}

export function countSummary(line: Pick<CashDeclarationLineForm, 'declaredAmount' | 'denominationLines'>, expected: number): CountSummary {
  const counted = line.denominationLines.length
    ? denominationLinesTotal(line.denominationLines)
    : Number(line.declaredAmount) || 0;
  const difference = round(counted - expected);
  return {
    counted: round(counted),
    expected: round(expected),
    difference,
    kind: difference === 0 ? 'BALANCED' : difference < 0 ? 'SHORTAGE' : 'OVERAGE'
  };
}

/** Diferencia total de la declaración completa (todos los métodos). */
export function declarationDifference(
  lines: readonly Pick<CashDeclarationLineForm, 'method' | 'declaredAmount' | 'denominationLines'>[],
  summary: readonly { code: string; expectedAmount: number }[]
): number {
  return round(lines.reduce((total, line) => {
    const expected = summary.find((item) => item.code === line.method)?.expectedAmount ?? 0;
    return total + countSummary(line, expected).difference;
  }, 0));
}

/** Lo que se lee al terminar: cuándo, cuánto, qué diferencia y con qué referencia. */
export interface ClosureOutcome {
  closedDirectly: boolean;
  at: string;
  declaredTotal: number;
  differenceTotal: number;
  reference: string;
  currency: string;
}

export function closureOutcome(input: {
  result: { closedDirectly?: boolean; declaredTotal?: number | string; differenceTotal?: number | string; closedAt?: string | null; submittedAt?: string | null; revision?: number };
  sessionCode: string;
  currency: string;
  now: string;
}): ClosureOutcome {
  return {
    closedDirectly: Boolean(input.result.closedDirectly),
    at: input.result.closedAt ?? input.result.submittedAt ?? input.now,
    declaredTotal: Number(input.result.declaredTotal ?? 0),
    differenceTotal: Number(input.result.differenceTotal ?? 0),
    reference: input.result.revision ? `${input.sessionCode} · declaración ${input.result.revision}` : input.sessionCode,
    currency: input.currency
  };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
