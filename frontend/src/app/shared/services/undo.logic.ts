/**
 * Deshacer seguro.
 *
 * «Deshacer» aquí **no** es una reversión mágica ni una escritura aplazada.
 * La operación se ejecuta de inmediato contra el servidor, y deshacer envía
 * una segunda operación, opuesta y también real, por el mismo camino: con
 * sus permisos, sus validaciones y su registro de auditoría. Quedan dos
 * asientos en el historial, que es exactamente lo que debe quedar.
 *
 * Por eso hay una lista cerrada. Un pago, un desembolso, un ajuste de saldo
 * o cualquier transacción no se deshacen desde un aviso pasajero: tienen su
 * reversión formal, con motivo y autorización. Añadir uno de esos a esta
 * lista sería convertir un botón efímero en un instrumento contable, y el
 * caso de prueba que lo impide está escrito a propósito.
 */

/** Operaciones administrativas y no financieras que admiten deshacer. */
export const UNDOABLE_OPERATIONS = [
  'CLIENT_ARCHIVED',
  'CLIENT_RESTORED',
  'CLIENT_STATUS_CHANGED',
  'NOTIFICATION_READ',
  'FAVORITE_TOGGLED'
] as const;

export type UndoableOperation = (typeof UNDOABLE_OPERATIONS)[number];

/**
 * Operaciones que nunca deben ofrecer deshacer.
 *
 * Están enumeradas, y no solamente ausentes, para que la prueba pueda
 * afirmar algo concreto sobre ellas en lugar de confiar en un descuido.
 */
export const NEVER_UNDOABLE_OPERATIONS = [
  'PAYMENT_REGISTERED',
  'PAYMENT_VOIDED',
  'DISBURSEMENT_CONFIRMED',
  'CASH_MOVEMENT_REGISTERED',
  'CASH_SESSION_CLOSED',
  'BALANCE_ADJUSTED',
  'RECEIPT_ISSUED',
  'LOAN_APPROVED'
] as const;

export type NeverUndoableOperation =
  (typeof NEVER_UNDOABLE_OPERATIONS)[number];

/** Segundos que el aviso permanece en pantalla ofreciendo deshacer. */
export const UNDO_WINDOW_SECONDS = 8;

export function isUndoable(operation: string): boolean {
  return (UNDOABLE_OPERATIONS as readonly string[]).includes(operation);
}

/**
 * Texto del aviso.
 *
 * Se dice en pasado y sin ambigüedad —«Cliente archivado»— porque ya está
 * hecho. Un texto en futuro haría creer que aún se puede evitar, y no es
 * así: deshacer envía otra operación.
 */
export function undoNotice(input: {
  operation: UndoableOperation;
  subject: string;
}): string {
  switch (input.operation) {
    case 'CLIENT_ARCHIVED':
      return `${input.subject} pasó al archivo.`;
    case 'CLIENT_RESTORED':
      return `${input.subject} volvió al directorio.`;
    case 'CLIENT_STATUS_CHANGED':
      return `Cambió el estado de ${input.subject}.`;
    case 'NOTIFICATION_READ':
      return 'Notificación marcada como leída.';
    case 'FAVORITE_TOGGLED':
      return `Cambiaron tus favoritos: ${input.subject}.`;
  }
}
