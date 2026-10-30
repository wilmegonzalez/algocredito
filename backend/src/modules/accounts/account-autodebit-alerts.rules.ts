import { z } from 'zod';
import type { AttemptOutcome } from './account-autodebit.rules.js';

/**
 * Alertas operativas de débitos automáticos (cierre 2H-03, schema 172).
 *
 * Una alerta avisa de una ejecución que necesita a una persona; nunca cobra,
 * reintenta ni confirma nada. Los resultados esperados (cobro, nada que cobrar,
 * mandato revocado o vencido, préstamo cerrado, un reintento pendiente por
 * fondos) no son incidentes. La base decide si una alerta es legítima, su
 * categoría y su prioridad (`customer_account_autodebit_alert_guard_172`); estas
 * listas son su espejo para el barrido y la pantalla.
 */
export const ALERT_KINDS = ['FAILED_DEFINITIVE', 'RETRIES_EXHAUSTED', 'TECHNICAL_REPEATED', 'OVERDUE_UNPROCESSED'] as const;
export type AlertKind = typeof ALERT_KINDS[number];
export const ALERT_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'] as const;
export const ALERT_PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM'] as const;
export type AlertCategory = 'BUSINESS' | 'CONFIGURATION' | 'TECHNICAL' | 'PROCESSING';

/** Condiciones que no se reintentan: la ejecución falla de una vez. */
export const DEFINITIVE_OUTCOMES: readonly AttemptOutcome[] = ['LIMIT_EXCEEDED', 'ARREARS_EXCLUDED', 'PRODUCT_DISABLED'];
/** Condiciones que se reintentan hasta el máximo configurado. */
export const RETRYABLE_OUTCOMES: readonly AttemptOutcome[] = ['INSUFFICIENT_FUNDS', 'ACCOUNT_RESTRICTED', 'LICENSE_UNAVAILABLE',
  'AUTHORIZATION_REQUIRED', 'ACCOUNTING_ERROR', 'TECHNICAL_ERROR'];
/** Fallos que no dependen del titular ni se corrigen solos: piden intervención antes de agotar los intentos. */
export const TECHNICAL_OUTCOMES: readonly AttemptOutcome[] = ['ACCOUNTING_ERROR', 'TECHNICAL_ERROR'];

/** Intentos técnicos seguidos que levantan el aviso temprano. */
export const TECHNICAL_ALERT_THRESHOLD = 2;
/** El barrido de fallos definitivos mira solo lo reciente: la historia anterior no inunda la bandeja. */
export const FAILED_ALERT_LOOKBACK_DAYS = 7;

/** Espejo de `customer_account_autodebit_alert_category_172`. */
export function alertCategory(kind: AlertKind, outcome: string | null): AlertCategory {
  if (kind === 'OVERDUE_UNPROCESSED') return 'PROCESSING';
  if (outcome === 'TECHNICAL_ERROR') return 'TECHNICAL';
  if (['ACCOUNTING_ERROR', 'LICENSE_UNAVAILABLE', 'AUTHORIZATION_REQUIRED', 'PRODUCT_DISABLED'].includes(outcome ?? '')) {
    return 'CONFIGURATION';
  }
  return 'BUSINESS';
}

/** Espejo de `customer_account_autodebit_alert_priority_172`. */
export function alertPriority(kind: AlertKind, outcome: string | null): typeof ALERT_PRIORITIES[number] {
  const category = alertCategory(kind, outcome);
  return category === 'PROCESSING' || category === 'TECHNICAL' ? 'CRITICAL' : category === 'CONFIGURATION' ? 'HIGH' : 'MEDIUM';
}

/**
 * Qué alerta corresponde a una ejecución, o null si su estado es un resultado
 * esperado. No cubre el aviso de procesamiento, que depende del reloj y la ventana.
 */
export function alertKindFor(execution: { status: string; lastOutcome: string | null; attempts: number; maxAttempts: number;
  recentOutcomes?: readonly string[] }): AlertKind | null {
  const outcome = execution.lastOutcome as AttemptOutcome | null;
  if (execution.status === 'FAILED' && outcome) {
    if (DEFINITIVE_OUTCOMES.includes(outcome)) return 'FAILED_DEFINITIVE';
    if (execution.attempts >= execution.maxAttempts && RETRYABLE_OUTCOMES.includes(outcome)) return 'RETRIES_EXHAUSTED';
    return null;
  }
  if (execution.status === 'RETRY_PENDING' && outcome && TECHNICAL_OUTCOMES.includes(outcome)) {
    const recent = (execution.recentOutcomes ?? []).slice(-TECHNICAL_ALERT_THRESHOLD);
    if (recent.length >= TECHNICAL_ALERT_THRESHOLD && recent.every(item => TECHNICAL_OUTCOMES.includes(item as AttemptOutcome))) {
      return 'TECHNICAL_REPEATED';
    }
  }
  return null;
}

/**
 * Margen de procesamiento: dentro de la ventana local, una ejecución abierta cuya
 * hora de intento (o el inicio de la ventana de hoy, si es posterior) quedó atrás
 * más que el margen no se está procesando. Fuera de la ventana nada está atrasado:
 * el cobro está en pausa por diseño.
 */
export function isOverdue(input: { now: Date; nextAttemptAt: Date; windowStartToday: Date; windowEndToday: Date; marginMinutes: number }) {
  if (input.now < input.windowStartToday || input.now >= input.windowEndToday) return false;
  const effective = Math.max(input.nextAttemptAt.getTime(), input.windowStartToday.getTime());
  return input.now.getTime() - effective > input.marginMinutes * 60_000;
}

const ACTION_BY_OUTCOME: Readonly<Record<string, string>> = {
  INSUFFICIENT_FUNDS: 'Contactar al titular: la cuenta no tuvo fondos para la cuota. La cuota sigue pendiente; se cobra por los medios habituales.',
  ACCOUNT_RESTRICTED: 'Revisar el estado o la restricción de la cuenta. La cuota sigue pendiente de cobro por los medios habituales.',
  LIMIT_EXCEEDED: 'La cuota supera el límite autorizado por el titular: acordar con él un mandato nuevo o cobrar por otra vía.',
  ARREARS_EXCLUDED: 'Hay atrasos fuera de lo autorizado: regularizarlos por los medios habituales de cobro.',
  PRODUCT_DISABLED: 'El producto de la cuenta ya no admite débitos automáticos: revisar la versión del producto o el mandato.',
  LICENSE_UNAVAILABLE: 'Revisar la licencia comercial del módulo de Cuentas; sin ella no se cobra automáticamente.',
  AUTHORIZATION_REQUIRED: 'Revisar la autorización regulatoria vigente de la clase de cuenta.',
  ACCOUNTING_ERROR: 'Revisar la configuración contable de la sucursal (pasivo de depósitos, período abierto).',
  TECHNICAL_ERROR: 'Revisar el registro técnico del servicio: el cobro no se aplicó y no hubo movimiento de dinero.'
};
const OVERDUE_ACTION = 'El débito no se procesó a tiempo: comprobar que el servicio de débitos automáticos esté en ejecución.';

export function recommendedAction(kind: AlertKind, outcome: string | null) {
  if (kind === 'OVERDUE_UNPROCESSED') return OVERDUE_ACTION;
  return ACTION_BY_OUTCOME[outcome ?? ''] ?? 'Revisar la ejecución y su historial de intentos.';
}

export const ALERT_TITLES: Readonly<Record<AlertKind, string>> = {
  FAILED_DEFINITIVE: 'Débito automático fallido',
  RETRIES_EXHAUSTED: 'Reintentos de débito automático agotados',
  TECHNICAL_REPEATED: 'Fallo técnico repetido en un débito automático',
  OVERDUE_UNPROCESSED: 'Débito automático sin procesar'
};

export const alertListSchema = z.object({
  view: z.enum(['PENDING', 'FAILED', 'EXHAUSTED', 'TECHNICAL', 'OVERDUE', 'ATTENDED', 'ALL']).default('PENDING'),
  priority: z.enum(ALERT_PRIORITIES).optional(),
  loanId: z.string().guid('Invalid uuid').optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20)
}).strict();

export const alertAcknowledgeSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  note: z.string().trim().max(1000).nullable().default(null).transform(value => value ? value : null)
}).strict();
export const alertResolveSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  note: z.string().trim().min(3, 'Indica qué se hizo, con al menos 3 caracteres.').max(1000)
}).strict();

/** Schema que crea las alertas. Antes de confirmarlo no se escribe ninguna. */
export const AUTODEBIT_ALERTS_REQUIRED_SCHEMA_VERSION = 172;
