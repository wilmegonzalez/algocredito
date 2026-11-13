import { z } from 'zod';
import { EXECUTION_STATUSES } from './account-autodebit.rules.js';

/**
 * Gestión de excepciones de débitos automáticos: reglas puras de presentación.
 *
 * Solo explican lo que ya registraron el worker (171) y el barrido de alertas
 * (172): ninguna de estas funciones cambia una ejecución, cobra ni reintenta.
 * Los errores SQL del intento técnico (55P03, 40P01) llegan al registro como la
 * SQLSTATE desde191 (o primera palabra en registros anteriores); aquí se traducen a un lenguaje de
 * operación, sin mostrar códigos ni trazas.
 */

export type FailureClass = 'TECHNICAL' | 'OPERATIONAL' | 'BUSINESS';
export interface FailureExplanation {
  failureClass: FailureClass;
  /** Título breve para la bandeja. */
  title: string;
  /** Qué pasó, en lenguaje de operación. */
  explanation: string;
  /** Un nuevo intento automático puede resolverlo sin intervención. */
  transient: boolean;
}

const BUSINESS: Readonly<Record<string, Omit<FailureExplanation, 'failureClass'>>> = {
  INSUFFICIENT_FUNDS: { title: 'Fondos insuficientes', explanation: 'La cuenta no tenía saldo disponible para la cuota.', transient: true },
  LIMIT_EXCEEDED: { title: 'Supera el límite autorizado', explanation: 'La cuota es mayor que el límite que autorizó el titular en el mandato.', transient: false },
  ARREARS_EXCLUDED: { title: 'Atrasos fuera del mandato', explanation: 'El préstamo tiene atrasos que el mandato no autoriza cobrar.', transient: false }
};
const OPERATIONAL: Readonly<Record<string, Omit<FailureExplanation, 'failureClass'>>> = {
  MANDATE_INACTIVE: { title: 'Mandato inactivo', explanation: 'El mandato no está activo o ya no corresponde al titular.', transient: false },
  MANDATE_EXPIRED: { title: 'Mandato fuera de vigencia', explanation: 'La fecha de cobro está fuera de la vigencia del mandato.', transient: false },
  ACCOUNT_RESTRICTED: { title: 'Cuenta restringida', explanation: 'La cuenta no admite débitos por su estado o una restricción.', transient: false },
  LOAN_NOT_PAYABLE: { title: 'Préstamo no cobrable', explanation: 'El préstamo ya no admite cobros (cerrado, cancelado o sin desembolsar).', transient: false },
  LICENSE_UNAVAILABLE: { title: 'Módulo no disponible', explanation: 'El módulo de Cuentas no estaba disponible comercialmente.', transient: false },
  AUTHORIZATION_REQUIRED: { title: 'Autorización no vigente', explanation: 'La institución no tenía vigente la autorización para este tipo de cuenta.', transient: false },
  PRODUCT_DISABLED: { title: 'Producto sin débitos', explanation: 'El producto de la cuenta ya no admite débitos automáticos.', transient: false },
  ACCOUNTING_ERROR: { title: 'Configuración contable', explanation: 'Falta configuración contable (pasivo de depósitos o período abierto) para registrar el cobro.', transient: false }
};

/** Clasifica el último resultado de un intento. `null` cuando no hubo fallo. */
export function explainFailure(outcome: string | null | undefined, detail: string | null | undefined): FailureExplanation | null {
  if (!outcome || outcome === 'SUCCEEDED' || outcome === 'NOTHING_DUE') return null;
  if (BUSINESS[outcome]) return { failureClass: 'BUSINESS', ...BUSINESS[outcome]! };
  if (OPERATIONAL[outcome]) return { failureClass: 'OPERATIONAL', ...OPERATIONAL[outcome]! };
  const word = String(detail ?? '').trim().split(/\s/)[0]?.toLowerCase() ?? '';
  if (word === 'deadlock' || word === '40p01') {
    return { failureClass: 'TECHNICAL', title: 'Conflicto entre procesos simultáneos', transient: true,
      explanation: 'Dos procesos intentaron usar el mismo préstamo o cuenta a la vez. No se movió dinero.' };
  }
  if (word === '55p03' || word === 'canceling' || word === 'could' || word === 'lock') {
    return { failureClass: 'TECHNICAL', title: 'Préstamo o cuenta ocupados', transient: true,
      explanation: 'Otra operación estaba usando el préstamo o la cuenta y el cobro no pudo esperar más. No se movió dinero.' };
  }
  return { failureClass: 'TECHNICAL', title: 'Falla técnica del servicio', transient: true,
    explanation: 'El servicio de débitos no pudo completar el cobro. No se movió dinero.' };
}

export type ExecutionSituation = 'PENDING' | 'RESCHEDULED' | 'FAILED' | 'COMPLETED' | 'CLOSED';
export function situationOf(status: string): ExecutionSituation {
  switch (status) {
    case 'SCHEDULED': return 'PENDING';
    case 'RETRY_PENDING': return 'RESCHEDULED';
    case 'FAILED': return 'FAILED';
    case 'SUCCEEDED': case 'NOTHING_DUE': return 'COMPLETED';
    default: return 'CLOSED';
  }
}

export type ObligationState = 'PAID' | 'PENDING' | 'UNKNOWN';
export type NextStepKind = 'NONE' | 'WAIT' | 'COLLECT_MANUALLY' | 'CONFIRM_RESULT' | 'REVIEW';
export interface NextStep { kind: NextStepKind; message: string }

/**
 * Acción permitida según el estado real. Nunca propone cobrar desde la bandeja:
 * la recuperación es el cobro canónico (Pagos), que vuelve a validar mandato,
 * fondos, préstamo, intención e idempotencia.
 */
export function nextStepOf(input: { status: string; obligation: ObligationState; failure: FailureExplanation | null;
  nextAttemptAt: string | null; hasOpenAlert: boolean }): NextStep {
  const situation = situationOf(input.status);
  if (situation === 'PENDING') return { kind: 'WAIT', message: 'El cobro está programado; el servicio lo intentará en su ventana.' };
  if (situation === 'RESCHEDULED') {
    return { kind: 'WAIT', message: input.failure && !input.failure.transient
      ? 'Se reintentará automáticamente, pero la causa requiere revisión: el reintento no la corrige por sí solo.'
      : 'Se reintentará automáticamente. No se requiere ninguna acción por ahora.' };
  }
  if (situation === 'FAILED') {
    if (input.obligation === 'PAID') {
      return { kind: 'CONFIRM_RESULT', message: 'La cuota ya fue cobrada por otro medio. Confirma el resultado y cierra el seguimiento.' };
    }
    return { kind: 'COLLECT_MANUALLY', message: 'No habrá más intentos automáticos. Cobra la cuota desde Pagos, desde la cuenta del titular o en caja: el cobro vuelve a validar mandato, fondos y préstamo.' };
  }
  if (situation === 'COMPLETED') {
    return input.hasOpenAlert
      ? { kind: 'CONFIRM_RESULT', message: 'El débito terminó. Confirma el resultado y cierra la alerta.' }
      : { kind: 'NONE', message: 'El débito terminó; no requiere acción.' };
  }
  return { kind: 'REVIEW', message: 'El débito fue cancelado o revertido. Revisa su historial antes de cualquier acción.' };
}

/** Requiere a una persona: falló sin más intentos con la cuota pendiente, o tiene una alerta abierta. */
export function requiresAttention(input: { status: string; obligation: ObligationState; hasOpenAlert: boolean }) {
  return input.hasOpenAlert || (input.status === 'FAILED' && input.obligation !== 'PAID');
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (AAAA-MM-DD).');
const uuidField = z.string().guid('Invalid uuid');
export const exceptionListSchema = z.object({
  view: z.enum(['ATTENTION', 'FAILED', 'RESCHEDULED', 'PENDING', 'COMPLETED', 'ALL']).default('ATTENTION'),
  status: z.enum(EXECUTION_STATUSES).optional(),
  branchId: uuidField.optional(),
  loanId: uuidField.optional(),
  clientId: uuidField.optional(),
  search: z.string().trim().max(80).optional().transform(value => value || undefined),
  from: isoDate.optional(),
  to: isoDate.optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20)
}).strict().refine(value => !value.from || !value.to || value.from <= value.to, { message: 'El período es inválido: la fecha inicial es posterior a la final.', path: ['from'] });

export const exceptionNoteSchema = z.object({
  note: z.string().trim().min(3, 'Escribe la observación, con al menos 3 caracteres.').max(1000),
  idempotencyKey: uuidField
}).strict();
