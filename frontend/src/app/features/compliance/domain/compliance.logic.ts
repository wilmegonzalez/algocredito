import { auditActionLabel } from '../../../shared/utils/ui-language';
import type { StatusTone } from '../../../shared/ui/status-badge.component';
import type { ComplianceObligation, ObligatedStatus } from './compliance.models';

export const COMPLIANCE_SECTIONS = [
  { id: 'resumen', label: 'Resumen', description: 'Estado del programa' },
  { id: 'perfil', label: 'Perfil regulatorio', description: 'Condición y supervisor' },
  { id: 'gobierno', label: 'Oficial de cumplimiento', description: 'Designación y suplencia' },
  { id: 'politicas', label: 'Políticas', description: 'Versiones aprobadas' },
  { id: 'conservacion', label: 'Conservación', description: 'Bitácora de 10 años' },
  { id: 'confidencial', label: 'Área confidencial', description: 'Solo el oficial designado' }
] as const;
export type ComplianceSection = (typeof COMPLIANCE_SECTIONS)[number]['id'];

export function sectionFrom(value: unknown): ComplianceSection {
  return COMPLIANCE_SECTIONS.find((section) => section.id === value)?.id ?? 'resumen';
}

/** Estados de los registros de cumplimiento con etiqueta y tono propios. */
const RECORD_STATES: Record<string, { label: string; tone: StatusTone }> = {
  PROPOSED: { label: 'Pendiente de decisión', tone: 'WARNING' },
  DRAFT: { label: 'Borrador', tone: 'WARNING' },
  APPROVED: { label: 'Aprobado', tone: 'POSITIVE' },
  ACTIVE: { label: 'Vigente', tone: 'POSITIVE' },
  REJECTED: { label: 'Rechazado', tone: 'NEGATIVE' },
  WITHDRAWN: { label: 'Retirado', tone: 'NEUTRAL' },
  SUPERSEDED: { label: 'Sustituido', tone: 'NEUTRAL' },
  REPLACED: { label: 'Sustituida', tone: 'NEUTRAL' },
  REVOKED: { label: 'Revocado', tone: 'NEGATIVE' }
};
export function recordState(status: string): { label: string; tone: StatusTone } {
  return RECORD_STATES[status] ?? { label: status, tone: 'NEUTRAL' };
}

export const OBLIGATED_LABELS: Record<ObligatedStatus, string> = {
  OBLIGATED: 'Sujeto obligado',
  NOT_OBLIGATED: 'No es sujeto obligado',
  UNDETERMINED: 'Por determinar'
};

export const DESIGNATION_ROLE_LABELS: Record<string, string> = { PRINCIPAL: 'Oficial titular', ALTERNATE: 'Oficial suplente' };

export const POLICY_CATEGORY_LABELS: Record<string, string> = {
  PROGRAM: 'Programa de cumplimiento', DUE_DILIGENCE: 'Debida diligencia', RISK: 'Riesgo', SANCTIONS: 'Listas y sanciones',
  REPORTING: 'Reportes', TRAINING: 'Capacitación', RETENTION: 'Conservación', GOVERNANCE: 'Gobierno', OTHER: 'Otra'
};

const APPLICABILITY: Record<ComplianceObligation['applicability'], { label: string; tone: StatusTone }> = {
  APPLICABLE: { label: 'Aplica', tone: 'POSITIVE' },
  PENDING_CONFIRMATION: { label: 'Pendiente de confirmar la norma', tone: 'WARNING' },
  PENDING_DETERMINATION: { label: 'Condición por determinar', tone: 'WARNING' },
  PROFILE_PENDING: { label: 'Falta aprobar el perfil', tone: 'NEUTRAL' },
  NOT_APPLICABLE: { label: 'No aplica a este tipo', tone: 'NEUTRAL' },
  NOT_APPLICABLE_DECLARED: { label: 'Declarada no obligada', tone: 'NEUTRAL' }
};
export function applicability(obligation: ComplianceObligation) {
  return APPLICABILITY[obligation.applicability];
}
export function availabilityLabel(obligation: ComplianceObligation): string {
  return obligation.availability === 'AVAILABLE' ? 'Disponible' : `Prevista en la fase ${obligation.plannedPhase}`;
}

export const KIND_LABELS: Record<string, string> = { LEGAL: 'Ley o reglamento', SECTORIAL: 'Norma sectorial', PRACTICE: 'Buena práctica' };

const EVENT_LABELS: Record<string, string> = {
  PROFILE_PROPOSED: 'Perfil regulatorio propuesto', PROFILE_APPROVED: 'Perfil regulatorio aprobado',
  PROFILE_REJECTED: 'Perfil regulatorio rechazado', PROFILE_WITHDRAWN: 'Propuesta de perfil retirada',
  OFFICER_PROPOSED: 'Designación de oficial propuesta', OFFICER_CONFIRMED: 'Designación de oficial confirmada',
  OFFICER_REJECTED: 'Designación de oficial rechazada', OFFICER_WITHDRAWN: 'Designación de oficial retirada',
  OFFICER_REVOKED: 'Designación de oficial revocada', OFFICER_REPLACED: 'Designación de oficial sustituida',
  RISK_ASSESSMENT_PREPARED: 'Evaluación de riesgos preparada', RISK_ASSESSMENT_REVIEWED: 'Evaluación de riesgos revisada',
  POLICY_DRAFTED: 'Borrador de política', POLICY_APPROVED: 'Política aprobada', POLICY_REJECTED: 'Política rechazada',
  POLICY_WITHDRAWN: 'Borrador de política retirado', POLICY_REVOKED: 'Política revocada',
  EVIDENCE_ATTACHED: 'Evidencia adjunta', EVIDENCE_VIEWED: 'Evidencia consultada', EVIDENCE_DOWNLOADED: 'Evidencia descargada',
  CONFIDENTIAL_ACCESS_DENIED: 'Intento de acceso al área confidencial'
};
export function eventLabel(action: string): string {
  return EVENT_LABELS[action] ?? ((action.startsWith('AML_') || action.startsWith('PROGRAM_')) ? auditActionLabel(action) : 'Evento de cumplimiento');
}

/** Hoy en la zona del navegador, para precargar fechas de vigencia. */
export function todayIso(now = new Date()): string {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

export function datesValid(from: string, until: string | null | undefined): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(from) && (!until || (/^\d{4}-\d{2}-\d{2}$/.test(until) && until >= from));
}
