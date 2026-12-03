import type { StatusTone } from '../../../shared/ui/status-badge.component';
import type {
  BeneficialOwnerMethod, CompanyRelationshipType, PowerEffect, RepresentationAct, StructureIssue, StructurePartyKind
} from '../models/customers.models';

/** K2 — textos de la estructura societaria. Los códigos no se muestran al usuario. */
export const RELATIONSHIP_TYPE_LABELS: Record<CompanyRelationshipType, string> = {
  SHAREHOLDER: 'Accionista',
  PARTNER: 'Socio',
  LEGAL_REPRESENTATIVE: 'Representante legal',
  ATTORNEY_IN_FACT: 'Apoderado',
  DIRECTOR: 'Directivo',
  SENIOR_MANAGER: 'Alta gerencia',
  CONTROLLER_OTHER_MEANS: 'Control por otros medios'
};

export const RELATIONSHIP_TYPE_HINTS: Record<CompanyRelationshipType, string> = {
  SHAREHOLDER: 'Titular de acciones, con su porcentaje.',
  PARTNER: 'Titular de cuotas sociales, con su porcentaje.',
  LEGAL_REPRESENTATIVE: 'Persona natural que representa a la empresa por estatutos o nombramiento.',
  ATTORNEY_IN_FACT: 'Persona natural con un poder otorgado por la empresa.',
  DIRECTOR: 'Miembro del consejo o junta directiva.',
  SENIOR_MANAGER: 'Cargo gerencial; el rango 1 es el de mayor nivel.',
  CONTROLLER_OTHER_MEANS: 'Persona natural que controla la empresa sin tener la participación (pactos, veto, influencia).'
};

export const OWNERSHIP_TYPES: CompanyRelationshipType[] = ['SHAREHOLDER', 'PARTNER'];

export const PARTY_KIND_LABELS: Record<StructurePartyKind, string> = {
  PERSON_CLIENT: 'Cliente persona',
  RELATED_PERSON: 'Persona relacionada',
  RELATED_ENTITY: 'Entidad relacionada',
  COMPANY_CLIENT: 'Cliente empresa'
};

export const ACT_LABELS: Record<RepresentationAct, string> = {
  LOAN_REQUEST: 'Solicitar préstamos',
  CONTRACT_SIGN: 'Firmar contratos',
  ACCOUNT_OPEN: 'Abrir cuentas',
  ACCOUNT_WITHDRAW: 'Retirar fondos',
  ACCOUNT_TRANSFER: 'Transferir fondos',
  AUTODEBIT_AUTHORIZE: 'Autorizar débitos automáticos',
  GUARANTEE_GRANT: 'Otorgar garantías',
  ACCOUNT_CLOSE: 'Cerrar cuentas y recibir la devolución de fondos'
};

export const POWER_EFFECT_LABELS: Record<PowerEffect, { text: string; tone: StatusTone }> = {
  EFFECTIVE: { text: 'Vigente', tone: 'POSITIVE' },
  PENDING_REVIEW: { text: 'Pendiente de revisión', tone: 'INFO' },
  NOT_YET_VALID: { text: 'Aún no rige', tone: 'WARNING' },
  EXPIRED: { text: 'Vencido', tone: 'NEGATIVE' },
  RELATIONSHIP_ENDED: { text: 'Sin relación vigente', tone: 'NEGATIVE' },
  REVOKED: { text: 'Revocado', tone: 'NEUTRAL' },
  REJECTED: { text: 'Rechazado', tone: 'NEUTRAL' }
};

export const METHOD_LABELS: Record<BeneficialOwnerMethod, string> = {
  OWNERSHIP: 'Por participación igual o superior al 20 %',
  CONTROL: 'Por control efectivo por otros medios',
  SENIOR_MANAGEMENT: 'Por el cargo gerencial de mayor rango',
  UNDETERMINED: 'Sin determinar'
};

export const ISSUE_LABELS: Record<StructureIssue['code'], string> = {
  CYCLE: 'Ciclo en la propiedad',
  INCOMPLETE_CHAIN: 'Cadena incompleta',
  OVER_100: 'Participaciones por encima del 100 %',
  PARTIAL_DECLARATION: 'Participaciones incompletas',
  MANAGEMENT_RANK_MISSING: 'Falta el rango gerencial',
  NO_BENEFICIAL_OWNER: 'Sin beneficiario identificado',
  DEPTH_LIMIT: 'Cadena demasiado larga',
  UNIDENTIFIED_SHARE: 'Participación sin identificar que podría alcanzar el 20 %',
  NO_SHARE_CAPITAL: 'Declarada sin capital por acciones o cuotas'
};

export const DETERMINATION_STATUS_LABELS = {
  PENDING_REVIEW: 'Pendiente de revisión',
  APPROVED: 'Aprobada',
  REJECTED: 'Rechazada',
  SUPERSEDED: 'Sustituida'
} as const;
