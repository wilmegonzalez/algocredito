/**
 * Comunicaciones por correo a clientes y socios: qué existe y qué contiene.
 *
 * Solo operaciones que el sistema realmente registra. Cada evento sale de la
 * auditoría que la operación escribe en su propia transacción, así que un correo
 * nunca existe sin su operación confirmada. Los textos son los predeterminados;
 * cada institución puede cambiarlos dentro de las variables permitidas.
 */
export type CommunicationEventCode =
  | 'PAYMENT_RECEIPT' | 'PAYMENT_VOIDED' | 'AUTODEBIT_SUCCESS' | 'AUTODEBIT_FAILED'
  | 'ACCOUNT_DEPOSIT' | 'ACCOUNT_WITHDRAWAL' | 'ACCOUNT_TRANSFER' | 'ACCOUNT_ACTIVATED'
  | 'INSTALLMENT_REMINDER';

export type TemplateVariable =
  | 'clientName' | 'institutionName' | 'amount' | 'date' | 'reference'
  | 'loanNumber' | 'accountNumber' | 'dueDate' | 'balanceAfter';

export const TEMPLATE_VARIABLE_LABELS: Readonly<Record<TemplateVariable, string>> = {
  clientName: 'Nombre del cliente',
  institutionName: 'Nombre de la institución',
  amount: 'Importe con su moneda',
  date: 'Fecha de la operación',
  reference: 'Número de comprobante',
  loanNumber: 'Número de préstamo',
  accountNumber: 'Cuenta (solo últimos dígitos)',
  dueDate: 'Fecha de vencimiento',
  balanceAfter: 'Saldo después del pago'
};

export interface CommunicationEventDefinition {
  code: CommunicationEventCode;
  group: 'LOANS' | 'SAVINGS' | 'REMINDERS';
  label: string;
  description: string;
  variables: readonly TemplateVariable[];
  defaultSubject: string;
  defaultBody: string;
  /** Lleva el recibo en PDF. */
  attachesReceipt?: boolean;
  /** Sale activo: solo avisa de un comprobante ya enviado, no genera correos por sí mismo. */
  defaultEnabled?: boolean;
  /** Se configura con días de anticipación. */
  supportsReminderDays?: boolean;
}

const CLOSING = '\n\nSi no reconoces esta operación, comunícate con nosotros.';
const LOAN_VARS: readonly TemplateVariable[] = ['clientName', 'institutionName', 'amount', 'date', 'reference', 'loanNumber', 'balanceAfter'];
const ACCOUNT_VARS: readonly TemplateVariable[] = ['clientName', 'institutionName', 'amount', 'date', 'reference', 'accountNumber'];

export const COMMUNICATION_EVENTS: readonly CommunicationEventDefinition[] = [
  {
    code: 'PAYMENT_RECEIPT', group: 'LOANS', label: 'Pago de cuota o abono a capital',
    description: 'Comprobante con el recibo en PDF al confirmarse el pago.',
    variables: LOAN_VARS, attachesReceipt: true,
    defaultSubject: '{{institutionName}}: comprobante de pago {{reference}}',
    defaultBody: 'Hola {{clientName}}:\n\nRecibimos tu pago de {{amount}} del {{date}}, aplicado al préstamo {{loanNumber}}.\nSaldo después del pago: {{balanceAfter}}.\n\nAdjuntamos tu comprobante {{reference}}.' + CLOSING
  },
  {
    code: 'PAYMENT_VOIDED', group: 'LOANS', label: 'Pago anulado',
    description: 'Avisa que un comprobante ya enviado perdió validez. Sin comprobante enviado no sale.',
    variables: ['clientName', 'institutionName', 'amount', 'date', 'reference', 'loanNumber'], defaultEnabled: true,
    defaultSubject: '{{institutionName}}: pago anulado {{reference}}',
    defaultBody: 'Hola {{clientName}}:\n\nEl pago de {{amount}} del {{date}} (comprobante {{reference}}, préstamo {{loanNumber}}) fue anulado.\n\nEl comprobante que te enviamos ya no es válido. Si tienes dudas, comunícate con nosotros.'
  },
  {
    code: 'AUTODEBIT_SUCCESS', group: 'LOANS', label: 'Débito automático realizado',
    description: 'Comprobante con el recibo en PDF de la cuota cobrada desde su cuenta.',
    variables: LOAN_VARS, attachesReceipt: true,
    defaultSubject: '{{institutionName}}: débito automático {{reference}}',
    defaultBody: 'Hola {{clientName}}:\n\nDebitamos {{amount}} de tu cuenta el {{date}} para pagar tu cuota del préstamo {{loanNumber}}.\nSaldo después del pago: {{balanceAfter}}.\n\nAdjuntamos tu comprobante {{reference}}.' + CLOSING
  },
  {
    code: 'AUTODEBIT_FAILED', group: 'LOANS', label: 'Débito automático no realizado',
    description: 'Solo cuando se agotan los intentos; no por cada reintento.',
    variables: ['clientName', 'institutionName', 'loanNumber', 'accountNumber', 'dueDate'],
    defaultSubject: '{{institutionName}}: no pudimos debitar tu cuota',
    defaultBody: 'Hola {{clientName}}:\n\nNo pudimos debitar de tu cuenta {{accountNumber}} la cuota del préstamo {{loanNumber}} que vence el {{dueDate}}.\n\nPuedes pagarla por otro medio o comunicarte con nosotros.'
  },
  {
    code: 'ACCOUNT_DEPOSIT', group: 'SAVINGS', label: 'Depósito',
    description: 'Confirma el depósito en efectivo en su cuenta.',
    variables: ACCOUNT_VARS,
    defaultSubject: '{{institutionName}}: depósito recibido {{reference}}',
    defaultBody: 'Hola {{clientName}}:\n\nRegistramos un depósito de {{amount}} el {{date}} en tu cuenta {{accountNumber}}.\nComprobante: {{reference}}.' + CLOSING
  },
  {
    code: 'ACCOUNT_WITHDRAWAL', group: 'SAVINGS', label: 'Retiro',
    description: 'Confirma el retiro entregado de su cuenta.',
    variables: ACCOUNT_VARS,
    defaultSubject: '{{institutionName}}: retiro realizado {{reference}}',
    defaultBody: 'Hola {{clientName}}:\n\nRegistramos un retiro de {{amount}} el {{date}} de tu cuenta {{accountNumber}}.\nComprobante: {{reference}}.' + CLOSING
  },
  {
    code: 'ACCOUNT_TRANSFER', group: 'SAVINGS', label: 'Transferencia',
    description: 'Avisa a quien envía y a quien recibe; una sola vez si son la misma persona.',
    variables: ACCOUNT_VARS,
    defaultSubject: '{{institutionName}}: transferencia {{reference}}',
    defaultBody: 'Hola {{clientName}}:\n\nRegistramos una transferencia de {{amount}} el {{date}} que afecta a tu cuenta {{accountNumber}}.\nComprobante: {{reference}}.' + CLOSING
  },
  {
    code: 'ACCOUNT_ACTIVATED', group: 'SAVINGS', label: 'Cuenta activada',
    description: 'Avisa cuando se aprueba y activa la cuenta.',
    variables: ['clientName', 'institutionName', 'accountNumber', 'date'],
    defaultSubject: '{{institutionName}}: tu cuenta está activa',
    defaultBody: 'Hola {{clientName}}:\n\nTu cuenta {{accountNumber}} quedó activa el {{date}}.' + CLOSING
  },
  {
    code: 'INSTALLMENT_REMINDER', group: 'REMINDERS', label: 'Recordatorio de vencimiento',
    description: 'Recuerda la cuota pendiente antes de que venza.',
    variables: ['clientName', 'institutionName', 'amount', 'loanNumber', 'dueDate'], supportsReminderDays: true,
    defaultSubject: '{{institutionName}}: tu cuota vence el {{dueDate}}',
    defaultBody: 'Hola {{clientName}}:\n\nTe recordamos que tu cuota de {{amount}} del préstamo {{loanNumber}} vence el {{dueDate}}.\n\nSi ya pagaste, ignora este mensaje.'
  }
];

export const DEFAULT_REMINDER_DAYS = 3;

export function communicationEvent(code: string): CommunicationEventDefinition | undefined {
  return COMMUNICATION_EVENTS.find((event) => event.code === code);
}

/** Acciones de auditoría de las que nace cada evento. */
export const EVENT_AUDIT_ACTIONS: Readonly<Partial<Record<CommunicationEventCode, readonly string[]>>> = {
  PAYMENT_RECEIPT: ['PAYMENT_RECEIVED', 'PRINCIPAL_PREPAYMENT'],
  PAYMENT_VOIDED: ['PAYMENT_VOIDED'],
  AUTODEBIT_SUCCESS: ['ACCOUNT_AUTODEBIT_EXECUTED'],
  AUTODEBIT_FAILED: ['ACCOUNT_AUTODEBIT_ATTEMPT_FAILED'],
  // 189: también el depósito por transferencia o cheque, al acreditarse (nunca al registrarse).
  ACCOUNT_DEPOSIT: ['ACCOUNT_DEPOSIT_RECORDED', 'ACCOUNT_BANK_DEPOSIT_CREDITED'],
  ACCOUNT_WITHDRAWAL: ['ACCOUNT_WITHDRAWAL_EXECUTED'],
  ACCOUNT_TRANSFER: ['ACCOUNT_TRANSFER_EXECUTED', 'ACCOUNT_TRANSFER_RECEIVED'],
  ACCOUNT_ACTIVATED: ['ACCOUNT_OPENING_APPROVED']
};
