import type { OrganizationPolicies } from '../../../shared/models/organization-policy.models';
import type { Client } from '../models/customers.models';

export type ClientReviewAction = 'REJECT' | 'RETURN' | 'REOPEN';

export type ClientReviewDecision = 'APPROVE' | 'REJECT' | 'RETURN';

export type ClientDestructiveAction = 'ANONYMIZE' | 'PURGE';

export interface ClientForm {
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

export type ClientCreatePayload = Omit<ClientForm, 'status'>;

export type ClientUpdatePayload = {
  [Key in keyof ClientForm]: ClientForm[Key];
};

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
