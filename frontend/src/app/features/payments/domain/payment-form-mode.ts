import type { PaymentForm } from './payments-page.types';

/**
 * Dos formas de cobrar, no una sustituyendo a la otra.
 *
 * `FULL` es el formulario de siempre, con todos sus campos. Sigue siendo el
 * único válido cuando hay separación de funciones: alguien cobra en la
 * calle y otra persona registra, hay que elegir jornada de caja, o el
 * método de pago exige referencia.
 *
 * `QUICK` es para quien atiende solo —el caso de una empresa de una o dos
 * personas—, donde preguntar quién cobró no tiene sentido porque siempre es
 * la misma persona. Pide lo mínimo: préstamo y monto. El resto toma valores
 * por defecto que el modo completo pediría explícitamente.
 *
 * **Ninguno de los dos cambia las reglas financieras.** Cambian qué se
 * pregunta, no cómo se aplica el dinero: los dos mandan el mismo cuerpo al
 * mismo endpoint y los dos muestran el mismo resumen del backend.
 */
export type PaymentFormMode = 'QUICK' | 'FULL';

export const PAYMENT_FORM_MODE_STORAGE_KEY = 'algocredito.payment-form-mode';

/** Campos que el modo rápido resuelve solo en vez de preguntar. */
export type QuickModeDefaults = {
  method: PaymentForm['method'];
  collectorIsRecorder: boolean;
};

export const QUICK_MODE_DEFAULTS: QuickModeDefaults = {
  // Efectivo es, con diferencia, lo que cobra quien atiende en persona.
  method: 'CASH',
  // Trabajando solo, quien registra es quien cobró.
  collectorIsRecorder: true
};

/**
 * Si el modo rápido puede usarse en esta situación.
 *
 * No se ofrece cuando la empresa exige decisiones que el modo rápido daría
 * por supuestas: elegir jornada de caja entre varias, o atribuir el cobro a
 * otra persona. En esos casos preguntar no es burocracia, es la separación
 * de funciones.
 */
export function quickModeAvailable(input: {
  eligibleCashSessionCount: number;
  collectorCount: number;
}): boolean {
  return input.eligibleCashSessionCount <= 1 && input.collectorCount <= 1;
}

/**
 * Motivo por el que el modo rápido no está disponible, para explicarlo en
 * vez de esconder el botón sin más.
 */
export function quickModeUnavailableReason(input: {
  eligibleCashSessionCount: number;
  collectorCount: number;
}): string {
  if (input.eligibleCashSessionCount > 1) {
    return 'Hay más de una jornada de caja abierta: elige a cuál entra el cobro.';
  }
  if (input.collectorCount > 1) {
    return 'Hay más de una persona que puede cobrar: indica quién recibió el dinero.';
  }
  return '';
}

export function resolveInitialMode(
  stored: string | null,
  available: boolean
): PaymentFormMode {
  if (!available) return 'FULL';
  return stored === 'QUICK' ? 'QUICK' : 'FULL';
}

/**
 * Aplica los valores por defecto del modo rápido sobre el formulario.
 *
 * Solo toca los campos que el modo rápido deja de preguntar; lo que la
 * persona ya escribió (préstamo, monto) se conserva.
 */
export function applyQuickModeDefaults(model: PaymentForm): PaymentForm {
  return {
    ...model,
    method: QUICK_MODE_DEFAULTS.method,
    collectorIsRecorder: QUICK_MODE_DEFAULTS.collectorIsRecorder,
    collectedByUserId: ''
  };
}

/** Si el formulario está listo para pedir el resumen al backend. */
export function canPreview(model: Pick<PaymentForm, 'loanId' | 'amount'>): boolean {
  return Boolean(model.loanId) && Number(model.amount) > 0;
}
