/**
 * Qué se puede hacer con una nómina según su estado.
 *
 * La máquina vive aparte y como función pura porque es la regla que más
 * importa del módulo y la que más fácil se rompe al añadir una ruta nueva.
 * Escrita aquí, cada transición se puede comprobar sin base de datos.
 *
 *   DRAFT ──calcular──► CALCULATED ──revisar──► IN_REVIEW
 *                            │                      │
 *                            └──────aprobar─────────┴──► APPROVED ──cerrar──► CLOSED
 *
 * Desde cualquier estado vivo se puede anular. Desde `CLOSED`, no: una nómina
 * cerrada tiene sus cifras fijas y declaradas. Se corrige con una nómina
 * nueva.
 *
 * CLOSED no significa PAGADA (124, M4). El módulo no registra el pago de la
 * nómina —ni el medio ni la cuenta desde la que salió—, así que no existe
 * ningún hecho de negocio ni contable de pago: el único hecho contable es el
 * devengo al aprobar (`PAYROLL_ACCRUAL`), y la obligación (neto por pagar)
 * sigue viva en el mayor después de cerrar. Cerrar = cerrada para edición.
 * El pago de nómina es un bloqueo de negocio documentado en
 * `ACCOUNTING_EVENT_COVERAGE.md`.
 */

export type PayrollStatus =
  | 'DRAFT' | 'CALCULATED' | 'IN_REVIEW' | 'APPROVED' | 'CLOSED' | 'CANCELED';

export type PayrollAction =
  | 'CALCULATE' | 'REVIEW' | 'APPROVE' | 'CLOSE' | 'CANCEL' | 'EDIT';

const ALLOWED: Record<PayrollAction, PayrollStatus[]> = {
  // Recalcular en revisión es legítimo: es lo que se hace al corregir algo.
  CALCULATE: ['DRAFT', 'CALCULATED', 'IN_REVIEW'],
  REVIEW: ['CALCULATED'],
  // Se puede aprobar directo desde calculada: en una empresa de tres
  // personas, exigir un paso de revisión formal sería teatro.
  APPROVE: ['CALCULATED', 'IN_REVIEW'],
  CLOSE: ['APPROVED'],
  CANCEL: ['DRAFT', 'CALCULATED', 'IN_REVIEW', 'APPROVED'],
  EDIT: ['DRAFT', 'CALCULATED', 'IN_REVIEW']
};

const REASONS: Record<PayrollAction, string> = {
  CALCULATE: 'Solo se calcula una nómina que no esté aprobada ni cerrada.',
  REVIEW: 'Solo se envía a revisión una nómina ya calculada.',
  APPROVE: 'Solo se aprueba una nómina calculada o en revisión.',
  CLOSE: 'Solo se cierra una nómina aprobada.',
  CANCEL: 'Una nómina cerrada no se anula: corrígela con una nómina nueva.',
  EDIT: 'Una nómina aprobada o cerrada no se edita.'
};

export function canTransition(
  status: PayrollStatus,
  action: PayrollAction
): boolean {
  return ALLOWED[action].includes(status);
}

/** El motivo, para responder algo mejor que «no se puede». */
export function transitionRefusal(
  status: PayrollStatus,
  action: PayrollAction
): string | null {
  if (canTransition(status, action)) return null;
  if (status === 'CANCELED') return 'Esta nómina está anulada.';
  if (status === 'CLOSED' && action !== 'CANCEL') {
    return 'Esta nómina está cerrada y no admite cambios.';
  }
  return REASONS[action];
}

/** El estado al que lleva la acción. */
export function nextStatus(action: PayrollAction): PayrollStatus | null {
  const map: Partial<Record<PayrollAction, PayrollStatus>> = {
    CALCULATE: 'CALCULATED',
    REVIEW: 'IN_REVIEW',
    APPROVE: 'APPROVED',
    CLOSE: 'CLOSED',
    CANCEL: 'CANCELED'
  };
  return map[action] ?? null;
}

/**
 * Qué puede hacerse ahora mismo con esta nómina.
 *
 * Lo decide el servidor y viaja en la respuesta. Si la pantalla dedujera el
 * estado por su cuenta, dos versiones del cliente podrían discrepar del
 * backend y ofrecerían botones que la API rechaza con un error feo —o peor,
 * esconderían una acción legítima—.
 *
 * El permiso se comprueba aparte, en la ruta: esto responde «¿el estado lo
 * permite?», no «¿esta persona puede?».
 */
export function allowedActions(status: PayrollStatus): {
  calculate: boolean;
  review: boolean;
  approve: boolean;
  close: boolean;
  cancel: boolean;
  edit: boolean;
} {
  return {
    calculate: canTransition(status, 'CALCULATE'),
    review: canTransition(status, 'REVIEW'),
    approve: canTransition(status, 'APPROVE'),
    close: canTransition(status, 'CLOSE'),
    cancel: canTransition(status, 'CANCEL'),
    edit: canTransition(status, 'EDIT')
  };
}
