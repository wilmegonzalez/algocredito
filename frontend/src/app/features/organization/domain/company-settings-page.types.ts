import type { CompanySettings } from '../models/organization.models';

export type CompanySettingsForm = Omit<
  CompanySettings,
  'id' | 'updatedAt'
>;

export type CompanySettingsUpdatePayload = Omit<
  CompanySettingsForm,
  'requireMfaForAllUsers'
>;

export type CompanySettingsConfirmation = {
  title: string;
  message: string;
  detail: string;
  confirmLabel: string;
};

export type CompanyMfaPolicyRequest = {
  requireMfaForAllUsers: boolean;
  currentPassword: string;
  code?: string;
};

export type CompanySettingsSection =
  | 'company'
  | 'customers'
  | 'credit'
  | 'security'
  | 'communications';

export type CompanySettingsNavigationItem = {
  id: CompanySettingsSection;
  label: string;
  description: string;
};
