import type { Client } from '../models/customers.models';
import type {
  GeolocationRecord,
  GeolocationType
} from '../../geolocation/models/geolocation.models';

const LOAN_STATUS_LABELS: Readonly<Record<string, string>> = {
  DRAFT: 'BORRADOR',
  PENDING_APPROVAL: 'PENDIENTE',
  APPROVED_PENDING_DOCUMENTS: 'FALTAN DOCUMENTOS',
  READY_FOR_DISBURSEMENT: 'LISTO PARA DESEMBOLSO',
  DISBURSED: 'DESEMBOLSADO',
  ACTIVE: 'DESEMBOLSADO',
  PAID: 'PAGADO',
  DEFAULTED: 'EN MORA',
  REJECTED: 'RECHAZADO',
  CANCELED: 'CANCELADO'
};

const APPROVAL_ACTION_LABELS: Readonly<Record<string, string>> = {
  CREATED: 'Cliente creado',
  AUTO_APPROVED: 'Aprobación automática del propietario',
  SUBMITTED: 'Enviado a aprobación',
  APPROVED: 'Cliente aprobado',
  REJECTED: 'Cliente rechazado',
  RETURNED: 'Devuelto para corrección',
  RESUBMITTED: 'Corregido y enviado nuevamente',
  REOPENED: 'Solicitud reabierta'
};

const APPROVAL_STATUS_LABELS: Readonly<
  Record<Client['approvalStatus'], string>
> = {
  PENDING_APPROVAL: 'Pendiente',
  APPROVED: 'Aprobado',
  REJECTED: 'Rechazado',
  RETURNED_FOR_CORRECTION: 'Devuelto'
};

const LOCATION_TYPE_LABELS: Readonly<Record<string, string>> = {
  PRIMARY_ADDRESS: 'Dirección principal',
  WORK_ADDRESS: 'Dirección laboral',
  DOCUMENT_DELIVERY: 'Entrega de documentos',
  IN_PERSON_VERIFICATION: 'Verificación presencial'
};

const LOCATION_STATUS_LABELS: Readonly<Record<string, string>> = {
  RECORDED_BY_USER: 'Registrada por usuario',
  CAPTURED_DURING_VISIT: 'Capturada durante visita',
  PENDING_VERIFICATION: 'Pendiente de verificación',
  VERIFIED_IN_PERSON: 'Verificada presencialmente',
  INCONSISTENT: 'Inconsistente',
  REQUIRES_REVIEW: 'Requiere revisión'
};

const DEFAULT_LOCATION_NAMES: Partial<Record<GeolocationType, string>> = {
  PRIMARY_ADDRESS: 'Casa',
  WORK_ADDRESS: 'Trabajo',
  DOCUMENT_DELIVERY: 'Entrega de documentos',
  IN_PERSON_VERIFICATION: 'Verificación presencial'
};

export function clientDocumentLabel(
  client: Pick<Client, 'documentType' | 'documentNumber'> | null
): string {
  if (!client?.documentNumber) return 'Sin documento';
  const kind = client.documentType === 'RNC' ? 'RNC' : client.documentType === 'PASSPORT' ? 'Pasaporte' : 'Cédula';
  return `${kind} ${client.documentNumber}`;
}

export function clientLoanStatusLabel(status: string): string {
  return LOAN_STATUS_LABELS[status] ?? status;
}

export function clientDetailDate(value?: string | null): string {
  if (!value) return '—';
  const date = value.length >= 10 && !value.includes('T')
    ? new Date(`${value.slice(0, 10)}T12:00:00`)
    : new Date(value);
  return new Intl.DateTimeFormat('es-DO', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  }).format(date);
}

export function clientDocumentFileSize(bytes: number): string {
  return bytes < 1_048_576
    ? `${Math.ceil(bytes / 1024)} KB`
    : `${(bytes / 1_048_576).toFixed(1)} MB`;
}

export function clientDetailDateTime(value: string): string {
  return new Intl.DateTimeFormat('es-DO', {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(new Date(value));
}

export function clientApprovalActionLabel(action: string): string {
  return APPROVAL_ACTION_LABELS[action] ?? action;
}

export function clientApprovalStatusLabel(
  status: Client['approvalStatus']
): string {
  return APPROVAL_STATUS_LABELS[status];
}

export function clientLocationTypeLabel(value: string): string {
  return LOCATION_TYPE_LABELS[value] ?? value;
}

export function clientLocationStatusLabel(value: string): string {
  return LOCATION_STATUS_LABELS[value] ?? value;
}

export function clientDefaultLocationName(type: GeolocationType): string {
  return DEFAULT_LOCATION_NAMES[type] ?? 'Ubicación';
}

export function clientLocationAddress(
  location: Pick<
    GeolocationRecord,
    'writtenAddress' | 'sector' | 'municipality' | 'province'
  >
): string {
  return location.writtenAddress
    || [location.sector, location.municipality, location.province]
      .filter((value): value is string => Boolean(value))
      .join(', ')
    || 'Sin dirección escrita';
}
