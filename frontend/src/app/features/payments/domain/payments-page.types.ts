export type PaymentFormType = 'INSTALLMENT' | 'PRINCIPAL';

export type PrincipalPaymentStrategy = 'REDUCE_TERM' | 'REDUCE_PAYMENT';

export interface PaymentCollectorOption {
  id: string;
  name: string;
  roleName: string;
  roleCode: string;
}

export interface PaymentForm {
  loanId: string;
  collectionActionId?: string;
  amount: number | null;
  method: string;
  cashSessionId: string;
  paymentType: PaymentFormType;
  principalStrategy: PrincipalPaymentStrategy | null;
  reference: string;
  notes: string;
  collectedByUserId: string;
  collectorIsRecorder: boolean;
  idempotencyKey: string;
  deviceId: string;
  latitude: number | null;
  longitude: number | null;
  evidenceUrls: string[];
  evidenceIds: string[];
  receivedDenominationLines?: Array<{ denominationId: string; quantity: number }>;
  changeDenominationLines?: Array<{ denominationId: string; quantity: number }>;
}

export interface EmptyPaymentFormSeed {
  idempotencyKey: string;
  deviceId: string;
}

/*
 * La fecha y hora del cobro no van en el envío: las pone el servidor.
 *
 * Una fecha escrita por quien registra no prueba cuándo se recibió el dinero,
 * y de ella cuelgan el recibo, la conciliación y la auditoría. El backend la
 * ignora aunque llegue; aquí directamente no se manda.
 */
export type PaymentCreatePayload = Omit<
  PaymentForm,
  'cashSessionId' | 'collectedByUserId'
> & {
  cashSessionId: string | null;
  collectedByUserId: string | null;
  /** Cierre 2H: huella de la previsualización confirmada. */
  expectedIntent?: string;
};

export interface PaymentRequirements {
  cashSessionRequired: boolean;
  evidenceRequired: boolean;
  principalBlockMessage: string;
}
