import type {FinancialOperatorView} from '../../../shared/models/financial-operator.models';
import type { BranchSummary } from '../../../shared/models/branch-context.models';
import type { OrganizationPolicies } from '../../../shared/models/organization-policy.models';

export type {
  BranchContextResponse,
  BranchSummary
} from '../../../shared/models/branch-context.models';
export type { OrganizationPolicies } from '../../../shared/models/organization-policy.models';

export interface Branch extends BranchSummary {
  description?: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  province?: string | null;
  municipality?: string | null;
  sector?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /** La sucursal opera en una sola moneda; sus cajas y bóveda la heredan. */
  currency: string;
  timezone: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string | null;
}

export interface BranchesResponse {
  items: Branch[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface BranchMetric {
  id: string;
  code: string;
  name: string;
  isMain: boolean;
  clientCount: number;
  loanCount: number;
  activeLoanCount: number;
  collectionsByCurrency: Array<{
    currency: string;
    amount: string;
  }>;
}

export interface CompanySettings extends OrganizationPolicies {
  financialOperator?:FinancialOperatorView;
  id: string;
  name: string;
  legalName?: string;
  /** RNC para persona jurídica, cédula para persona física. */
  /**
   * Naturaleza del titular de la suscripción: PERSON (prestamista particular) o COMPANY
   * (empresa u organización). Decide cómo se nombra la identificación fiscal;
   * nunca la vuelve obligatoria.
   */
  entityType?: 'PERSON' | 'COMPANY' | null;
  taxIdType?: 'RNC' | 'CEDULA' | null;
  taxId?: string;
  /** Cuándo el titular declaró su identidad legal; null en tenants anteriores. */
  identityDeclaredAt?: string | null;
  /** Ya vinculada a la facturación: no se edita desde el perfil. */
  identityLocked?: boolean;
  contactEmail?: string;
  contactPhone?: string;
  address?: string;
  province?: string | null;
  municipality?: string | null;
  sector?: string | null;
  logoUrl?: string | null;
  receiptFooter?: string | null;
  /**
   * Papel del recibo. Lo usan por igual la impresión y el PDF, que salen de
   * la misma definición del documento.
   */
  receiptPaperSize?: 'A4' | 'LETTER' | null;
  contractFooter?: string | null;
  /** Modalidad operativa: con Caja o solo con Pagos manuales. */
  cashModuleEnabled?: boolean;
  /** SMTP opcional; apagado, el sistema nunca intenta enviar correo. */
  emailEnabled?: boolean;
  setupCompletedAt?: string | null;
  currency: string;
  timezone: string;
  policyVersion?: number;
  passwordMinimumLength: number;
  passwordRequireLowercase: boolean;
  passwordRequireUppercase: boolean;
  passwordRequireNumber: boolean;
  passwordRequireSpecial: boolean;
  rejectedClientRetentionDays: number;
  updatedAt: string;
}

/**
 * Configuración del servidor de correo saliente.
 *
 * La contraseña nunca viaja al frontend: `hasPassword` indica si hay una
 * guardada, y el formulario solo la envía cuando el usuario la cambia.
 */
export interface EmailSettings {
  host: string;
  port: number;
  /** true = TLS implícito (465); false = STARTTLS obligatorio (587). */
  secure: boolean;
  username: string | null;
  fromName: string;
  fromEmail: string;
  hasPassword: boolean;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
  updatedAt: string;
}

export interface EmailSettingsResponse {
  enabled: boolean;
  settings: EmailSettings | null;
}
