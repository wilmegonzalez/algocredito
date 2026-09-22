/**
 * Un documento, venga de donde venga.
 *
 * El backend agrega siete orígenes distintos —contratos, recibos, garantías,
 * expedientes de cliente, de préstamo, de empleado y volantes de pago— y los
 * devuelve con esta misma forma. La pantalla no sabe de qué tabla salió cada
 * fila y no debe saberlo: por eso todos los campos existen siempre, aunque
 * valgan null para los orígenes que no los usan.
 */
export type DocumentKind =
  | 'CLIENT_DOCUMENT'
  | 'LOAN_CONTRACT'
  | 'LOAN_DOCUMENT'
  | 'GUARANTEE_DOCUMENT'
  | 'PAYMENT_RECEIPT'
  | 'EMPLOYEE_DOCUMENT'
  | 'PAYSLIP';

/**
 * Estado de firma.
 *
 * `EXPIRED` no está guardado en ninguna tabla: el backend lo deriva del plazo
 * de firma contra la fecha operativa de la empresa. `NOT_APPLICABLE` es el de
 * casi todo: un recibo de pago no se firma.
 */
export type DocumentSignatureStatus =
  | 'PENDING_SIGNATURE'
  | 'SIGNED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'NOT_APPLICABLE';

export interface DocumentCenterItem {
  id: string;
  kind: DocumentKind;
  title: string;
  documentType: string;
  status: DocumentSignatureStatus;
  version: number;
  createdAt: string;
  clientId: string | null;
  clientName: string | null;
  loanId: string | null;
  loanNumber: string | null;
  employeeId: string | null;
  employeeName: string | null;
  originalName: string;
  mimeType: string;
  byteSize: number | null;
  /** SHA-256 del contenido. Es lo que permite probar que no fue alterado. */
  integritySha256: string | null;
  createdByName: string | null;
  contentUrl: string;
  canSign: boolean;
  signatureDueOn: string | null;
  rejectedReason: string | null;
  rejectedAt: string | null;
  rejectedByName: string | null;
}

export interface DocumentCenterResponse {
  items: DocumentCenterItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  availableKinds: DocumentKind[];
}

export interface DocumentCenterFilters {
  q: string;
  kind: DocumentKind | '';
  status: DocumentSignatureStatus | '';
  page: number;
  limit: number;
}
