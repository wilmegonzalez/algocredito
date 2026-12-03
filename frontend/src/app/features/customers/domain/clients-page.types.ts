import type { OrganizationPolicies } from '../../../shared/models/organization-policy.models';
import type { Client, ClientPartyType } from '../models/customers.models';

export type ClientReviewAction = 'REJECT' | 'RETURN' | 'REOPEN';

export type ClientReviewDecision = 'APPROVE' | 'REJECT' | 'RETURN';

export type ClientDestructiveAction = 'ANONYMIZE' | 'PURGE';

export interface ClientForm {
  /** K1: persona o empresa; se elige al crear y no cambia después. */
  partyType: ClientPartyType;
  legalName: string;
  tradeName: string;
  firstName: string;
  lastName: string;
  documentType: Client['documentType'];
  documentNumber: string;
  issuingCountry: string;
  phone: string;
  email: string;
  occupation: string;
  address: string;
  province: string;
  municipality: string;
  sector: string;
  notes: string;
  status: Client['status'];
}

/** Persona: el mismo cuerpo de siempre. Empresa: RNC, razón social y contacto. */
export type ClientCreatePayload = Record<string, unknown>;

export type ClientUpdatePayload = Record<string, unknown>;

export type ClientLoanPolicies = Pick<
  OrganizationPolicies,
  | 'requireClientDocument'
  | 'requireClientEmail'
  | 'requireClientAddress'
>;

export interface ClientDestructiveInput {
  reason: string;
  currentPassword: string;
  confirmation: string;
}

export interface ClientDestructivePayload {
  reason: string;
  currentPassword: string;
  confirmation: string;
}
