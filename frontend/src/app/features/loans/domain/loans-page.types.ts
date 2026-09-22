import type { OrganizationPolicies } from '../../../shared/models/organization-policy.models';
import type {
  LoanClientOption,
  LoanFrequency
} from '../models/loans.models';

export type LoanForm = {
  productId: string;
  clientId: string;
  principal: number;
  annualInterestRate: number;
  /** Solo se envía cuando la tasa se sale de lo que admite el producto. */
  interestRateReason: string;
  installmentCount: number;
  frequency: LoanFrequency;
  firstPaymentDate: string;
  purpose: string;
};

export type LoanCreatePayload = {
  [Key in keyof LoanForm]: LoanForm[Key];
};

export type LoanFormPolicies = Pick<
  OrganizationPolicies,
  | 'minimumLoanAmount'
  | 'maximumLoanAmount'
  | 'defaultInterestRate'
  | 'defaultPaymentFrequency'
>;

export type LoanFormSeed = {
  minimumAmount: number;
  maximumAmount: number;
  defaultInterestRate?: number;
  defaultFrequency?: LoanFrequency;
};

export type LoanClientOptionsProjection = {
  clientOptions: LoanClientOption[];
  page: number;
  hasMore: boolean;
  operationalDate: string;
  firstPaymentDate: string;
};

export type LoanStatusFilter = Readonly<{
  label: string;
  value: string;
}>;
