export type CommunicationStatus = 'PENDING' | 'PROCESSING' | 'RETRYING' | 'ACCEPTED' | 'FAILED' | 'NO_RECIPIENT' | 'OPTED_OUT' | 'NOT_CONFIGURED' | 'SKIPPED';

export interface CommunicationEvent {
  code: string;
  group: 'LOANS' | 'SAVINGS' | 'REMINDERS';
  label: string;
  description: string;
  variables: string[];
  attachesReceipt: boolean;
  supportsReminderDays: boolean;
  defaultSubject: string;
  defaultBody: string;
  enabled: boolean;
  reminderDays: number | null;
  subjectTemplate: string | null;
  bodyTemplate: string | null;
  version: number;
  updatedAt: string | null;
}

export interface CommunicationSettings {
  outbound: { enabled: boolean; configured: boolean; lastTestOk: boolean | null; ready: boolean };
  variables: Record<string, string>;
  events: CommunicationEvent[];
}

export interface CommunicationHistoryItem {
  id: string;
  eventCode: string;
  label: string;
  status: CommunicationStatus;
  attempts: number;
  reason: string | null;
  recipient: string | null;
  trigger: 'AUTOMATIC' | 'MANUAL';
  clientId: string | null;
  clientName: string | null;
  createdAt: string;
  acceptedAt: string | null;
  canResend: boolean;
}

export interface CommunicationHistory {
  items: CommunicationHistoryItem[];
  summary: Partial<Record<CommunicationStatus, number>>;
  pagination: { page: number; limit: number; total: number };
}

export interface ClientCommunicationPreference {
  hasEmail: boolean;
  hasInvalidEmail: boolean;
  emailOptOut: boolean;
  updatedAt: string | null;
}

export const COMMUNICATION_STATUS_LABELS: Readonly<Record<CommunicationStatus, string>> = {
  PENDING: 'En cola',
  PROCESSING: 'Enviando',
  RETRYING: 'Reintentando',
  ACCEPTED: 'Aceptado por el servidor',
  FAILED: 'Fallido',
  NO_RECIPIENT: 'Sin destinatario',
  OPTED_OUT: 'Cliente no desea correos',
  NOT_CONFIGURED: 'Correo apagado',
  SKIPPED: 'No corresponde'
};

export const COMMUNICATION_GROUP_LABELS: Readonly<Record<CommunicationEvent['group'], string>> = {
  LOANS: 'Préstamos',
  SAVINGS: 'Cuentas de ahorro',
  REMINDERS: 'Recordatorios'
};

export const NO_EMAIL_NOTICE = 'El cliente no tiene correo registrado; no se enviará notificación.';

/** Servidores habituales, para no tener que conocer puertos ni cifrado. */
export const SMTP_PRESETS: ReadonlyArray<{ id: string; label: string; host: string; port: number; secure: boolean }> = [
  { id: 'google', label: 'Gmail o Google Workspace', host: 'smtp.gmail.com', port: 587, secure: false },
  { id: 'microsoft', label: 'Microsoft 365 u Outlook', host: 'smtp.office365.com', port: 587, secure: false },
  { id: 'other', label: 'Otro proveedor', host: '', port: 587, secure: false }
];
