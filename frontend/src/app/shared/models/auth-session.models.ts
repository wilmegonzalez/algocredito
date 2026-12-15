import type { EffectiveEntitlements } from './entitlements.contract';
import type { OrganizationPolicies } from './organization-policy.models';

export interface Session {
  authentication?: { method: 'LEGACY' | 'PASSWORD' | 'PASSWORD_TOTP' | 'PASSWORD_RECOVERY_CODE' | 'PASSKEY';
    phishingResistant: boolean; strongAuthenticatedAt: string | null; strongAuthMethod: 'PASSWORD_TOTP' | 'PASSKEY' | null };
  accessToken: string;
  accessTokenExpiresAt: string;
  dpopNonce: string;
  user: { id: string; name: string; username: string; email: string };
  organization: {
    id: string;
    name: string;
    slug: string;
    currency: string;
    timezone?: string;
    /** Capacidad efectiva: false oculta y bloquea todo espacio de Caja. */
    cashModuleEnabled?: boolean;
    policies: OrganizationPolicies;
  };
  membershipId: string;
  role: 'OWNER' | 'ADMIN' | 'COLLECTOR' | 'VIEWER' | 'CUSTOM';
  roleId: string;
  roleCode: string;
  roleIds?: string[];
  isTenantOwner?: boolean;
  assignedPortfolioScope?: boolean;
  roleName: string;
  permissions: string[];
  authVersion: number;
  requiresPasswordChange: boolean;
  currentSessionId: string;
  sessionDurationMinutes: number;
  sessionExpiresAt: string;
  subscription?: SubscriptionAccess;
  deployment: DeploymentCapabilities;
}

export interface DeploymentCapabilities {
  /*
   * El nombre de la aplicación llega del servidor porque este cliente es
   * estático: se compila una vez y no lee variables de entorno. Es opcional
   * para que una respuesta de un backend anterior siga siendo válida; quien lo
   * lea cae al valor por defecto de `BrandService`.
   */
  appName?: string;
  deploymentMode: 'CLOUD' | 'ON_PREMISES';
  tenancyMode: 'MULTI_TENANT' | 'SINGLE_TENANT';
  publicRegistrationEnabled: boolean;
  organizationSelectionEnabled: boolean;
  subscriptionsEnabled: boolean;
  initialSetupRequired?: boolean;
  passwordRecoveryEnabled?: boolean;
}

export interface AuthSession {
  id: string;
  issuedAt: string;
  expiresAt: string;
  lastSeenAt: string;
  ipAddress?: string;
  lastIpAddress?: string;
  userAgent?: string;
  deviceName?: string;
  keyBound?: boolean;
  status?: 'ACTIVE' | 'REVOKED' | 'EXPIRED';
  isCurrent: boolean;
}

export interface SubscriptionAccess {
  entitlements?: EffectiveEntitlements;
  status: 'TRIALING' | 'ACTIVE' | 'GRACE_PERIOD' | 'PAST_DUE'
    | 'SUSPENDED' | 'CANCELED' | 'CANCELLED' | 'EXPIRED';
  trialStartsAt: string;
  trialEndsAt: string | null;
  currentPeriodEndsAt: string | null;
  planCode: string;
  planName: string;
  priceMonthly: number;
  /** Total de un año pagado por adelantado, o `null` si el plan no lo ofrece. */
  priceYearly?: number | null;
  /** Moneda del precio del plan (ISO 4217). */
  currency?: string;
  canWrite: boolean;
  readOnlyReason: 'TRIAL_EXPIRED' | 'PERIOD_EXPIRED' | 'SUBSCRIPTION_INACTIVE'
    | 'ENTITLEMENT_UNAVAILABLE' | null;
  daysRemaining: number;
  trialLoanUsage: { used: number; limit: number; remaining: number };
  minimumPaidPlan?: { code: string; name: string; priceMonthly: number } | null;
  /**
   * El plan más barato que activa cada módulo bloqueado, por clave de módulo.
   *
   * Lo decide el backend porque el catálogo vive en la base de datos: cambiar
   * qué incluye un plan no debería obligar a desplegar el frontend para que el
   * mensaje deje de nombrar un plan equivocado.
   */
  moduleUpgrades?: Readonly<Record<string, { code: string; name: string }>>;
  /**
   * Confirmación con AlgoBack. `PENDING`: la empresa está en la prueba del
   * registro sin nada contratado todavía; rigen los cupos de la prueba.
   * Ausente cuando la facturación es local.
   */
  billingConfirmation?: 'CONFIRMED' | 'PENDING';
  /**
   * Lo que el plan contratado no incluye, tal como lo decide el backend.
   *
   * La pantalla no deduce nada del estado: si `blockedModules` trae
   * `accounting`, Contabilidad se muestra con candado y en modo consulta.
   * El servidor deja leer y rechaza con 402 cualquier escritura.
   *
   * En `limits`, `null` es sin límite. Antes fuera de la prueba llegaba cero y
   * la pantalla no podía distinguir «no cabe ninguno» de «sin tope».
   */
  planRestrictions?: {
    active: boolean;
    blockedModules: readonly string[];
    scope?: 'TRIAL' | 'PLAN';
    limits: {
      loans: number | null;
      clients: number | null;
      branches: number | null;
      users: number | null;
      loanProducts?: number | null;
    };
    usage?: {
      loans: number; clients: number; branches: number;
      users: number; loanProducts: number;
    };
  };
}

export interface MfaChallenge {
  requiresMfa: true;
  requiresMfaEnrollment: boolean;
  preAuthToken: string;
  expiresAt: string;
  organization: { id: string; name: string };
}

export interface MfaEnrollmentView {
  manualKey: string;
  qrCodeDataUrl: string;
  issuer?: string;
  account?: string;
}

export interface MfaStatus {
  enabled: boolean;
  enrollmentPending: boolean;
  enabledAt?: string;
  lastUsedAt?: string;
  requiredByOrganization: boolean;
  remainingRecoveryCodes: number;
}

export interface OrganizationOption {
  id: string;
  membershipId: string;
  name: string;
  slug: string;
  currency: string;
  role: Session['role'];
}

export interface OrganizationSelection {
  requiresOrganizationSelection: true;
  selectionToken: string;
  user: Session['user'];
  organizations: OrganizationOption[];
}

/**
 * Registro guardado sin sesión abierta. La cuenta existe: no es un error, y
 * la pantalla lleva al inicio de sesión con el usuario ya escrito.
 */
export interface RegistrationCompleted {
  registered: true;
  code: 'REGISTRATION_COMPLETED_SIGN_IN_REQUIRED';
  message: string;
  username: string;
}

export type AuthResponse = Session | OrganizationSelection | MfaChallenge | RegistrationCompleted;
