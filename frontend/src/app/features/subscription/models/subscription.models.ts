import type { EffectiveEntitlements } from '../../../shared/models/entitlements.contract';
export type SubscriptionStatus =
  | 'TRIALING' | 'ACTIVE' | 'GRACE_PERIOD' | 'PAST_DUE' | 'SUSPENDED'
  | 'CANCELED' | 'CANCELLED' | 'EXPIRED';

export type AlgoBackProvisioningStatus =
  | 'PENDING' | 'WAITING_FISCAL_ID' | 'TENANT_CREATING' | 'TENANT_CREATED'
  | 'SUBSCRIPTION_CREATING' | 'PAYMENT_SETUP_PENDING' | 'READY'
  | 'FAILED_RETRYABLE' | 'FAILED_TERMINAL' | 'RECONCILIATION_REQUIRED'
  | 'LINKED' | 'IN_PROGRESS';

export type AlgoBackSubscriptionState =
  | 'activa' | 'suspendida' | 'cancelada' | 'cancelada_pendiente'
  | 'expirada' | 'vencida'|'pendiente_pago';

/** UX combines #13 verification and the backend's fresh #21 chargeability check. */
export type PaymentMethodAvailability =
  | 'RESTRICTED' | 'UNKNOWN' | 'NONE' | 'AVAILABLE' | 'ERROR' | 'INELIGIBLE' | 'UNVERIFIED' | 'UNCONFIRMED';

export interface PaymentMethodCheck {
  /** null means the authoritative check failed or was not available. */
  chargeable: boolean | null;
  methodId: number | null;
}

export type SubscriptionReadOnlyReason =
  | 'TRIAL_EXPIRED'
  | 'PERIOD_EXPIRED'
  | 'SUBSCRIPTION_INACTIVE'
  | 'ENTITLEMENT_UNAVAILABLE'
  | null;

export interface TrialLoanUsage {
  used: number;
  limit: number;
  remaining: number;
}

export interface MinimumPaidPlan {
  code: string;
  name: string;
  priceMonthly: number;
}

/** Cómo se factura un plan. El precio anual se paga por adelantado. */
export type BillingCycle = 'MONTHLY' | 'YEARLY';

/** Cupos de un plan. `null` es sin límite. */
export interface PlanQuotas {
  maxUsers: number | null;
  maxActiveLoans: number | null;
  maxClients: number | null;
  maxLoanProducts: number | null;
  maxBranches: number | null;
}

export interface SubscriptionDetails {
  entitlements?: EffectiveEntitlements;
  status: SubscriptionStatus;
  /**
   * Confirmación con AlgoBack. `PENDING`: prueba del registro sin nada
   * contratado todavía; rigen los cupos de la prueba. Ausente con facturación local.
   */
  billingConfirmation?: 'CONFIRMED' | 'PENDING';
  trialStartsAt: string;
  trialEndsAt: string | null;
  currentPeriodEndsAt: string | null;
  planCode: string;
  planName: string;
  priceMonthly: number;
  priceYearly: number | null;
  currency: string;
  canWrite: boolean;
  readOnlyReason: SubscriptionReadOnlyReason;
  daysRemaining: number;
  trialLoanUsage: TrialLoanUsage;
  minimumPaidPlan: MinimumPaidPlan | null;
  maxUsers: number | null;
  maxActiveLoans: number | null;
  maxClients: number | null;
  maxLoanProducts: number | null;
  maxBranches: number | null;
  includedModules: readonly string[];
  features: string[];
  userCount: number;
  activeLoanCount: number;
  clientCount: number;
  branchCount: number;
  loanProductCount: number;
  /** El plan más barato que activa cada módulo bloqueado, por clave. */
  moduleUpgrades?: Readonly<Record<string, { code: string; name: string }>>;
  /**
   * Lo que el plan contratado no incluye y hasta dónde llega, decidido por el
   * backend. En `limits`, `null` es sin límite.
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

export interface SubscriptionPlan extends PlanQuotas {
  id: string;
  code: string;
  name: string;
  currency: string;
  priceMonthly: number;
  /** Total de un año por adelantado, o `null` si el plan no lo ofrece. */
  priceYearly: number | null;
  includedModules: readonly string[];
  features: string[];
}

export interface AlgoBackBillingOverview {
  authority: 'ALGOBACK';
  updatedContractEnabled?:boolean;
  canContract?:boolean;
  contractBlockedReason?:'CARD_MANAGEMENT_IN_PROGRESS'|'RECONCILIATION_REQUIRED'|'EXISTING_SUBSCRIPTION'|null;
  provisioningStatus: AlgoBackProvisioningStatus;
  /** Latest still-valid deletion capability observed by the server. */
  cardDeletionWindowExpiresAt?: string | null;
  /** Tenant may be linked while a trial still has no remote subscription. */
  subscriptionLinked: boolean;
  state?: AlgoBackSubscriptionState | null;
  plan?: 'esencial' | 'profesional' | 'avanzado' | 'empresarial' | 'internal_full' | null;
  /** Commercial presentation policy resolved by the backend; never authorizes features. */
  billingMode?: 'COMMERCIAL' | 'INTERNAL';
  cycle?: 'mensual' | 'anual' | null;
  amount?: number | null;
  cycleAmount?:number|null;
  currency?: string | null;
  nextBillingOn?: string | null;
  billingDateStatus?: 'UNKNOWN' | 'OVERDUE' | 'DUE' | 'UPCOMING';
  selectionPreview?: PlanSelectionPreview;
  stateConfirmationPending?: boolean;
  reconciliation?: {status:'COMPLETED'|'PENDING'|'BLOCKED';recoveryRequired?:boolean;reason:'EVIDENCE_REQUIRED'|'PAYMENT_CONFIRMATION_PENDING'|'REQUEST_CONFIRMATION_PENDING'|null;missingEvidence?:'REQUEST_INTENT'|'FINAL_CANCELLATION_CONFIRMATION'|'STATE_CONFIRMATION'|'EXTERNAL_SUBSCRIPTION_ID'};
  pendingOperation?: {type:'STATE_CHANGE'|'PLAN_CHANGE'|'SIGNUP'|'PAYMENT';status:string}|null;
  paymentMethodActions?: {canList:boolean;canAdd:boolean;canDelete:boolean;canMakeDefault:boolean;canReplaceLinked?:boolean};
  selectedPaymentMethod?: {brand:string;last4:string;expiresOn:string|null;chargeable:boolean};
  initialPayment?: 'APPROVED' | 'DECLINED' | 'PENDING';
  cancellationPending?: boolean;
  initialChargeOperationId?: string;
  recurringCard?: string | null;
  /** Read-only #21 projection; never proves verification or subscription binding. */
  paymentMethodCheck?: PaymentMethodCheck;
  chargeStatus?: {
    failedAttempts: number | null;
    lastError: string | null;
    lastPaymentStatus: 'completado' | 'anulado' | 'fallido' | 'pendiente' | null;
  } | null;
  canChargeNow?: boolean;
  pendingChange?: {
    plan: string;
    cycle: string | null;
    apply: string | null;
  } | null;
  freshness: 'ABSENT' | 'FRESH' | 'STALE' | 'EXPIRED';
  lastConfirmedAt?: string | null;
}

export interface PlanSelectionPreview {
  mode:'CREATE'|'CHANGE';apply?:'inmediato'|'proximo_ciclo';currentPlan?:string|null;currentCycle?:string|null; planId:string; planName:string; cycle:BillingCycle;
  baseAmount:number; currency:'USD'; taxAmount:null; totalAmount:null;
  firstChargeOn:string|null; renewalOn:string|null; methodId:number|null;
  paymentMethod:string|null; canSubmit:boolean; blockedReason:string|null;
}
export interface PlanSelectionExpectation {
  baseAmount:number; firstChargeOn:string|null; methodId:number;
}

export type BillingUiState = 'AVAILABLE' | 'LOCAL_DISABLED' | 'LOCAL_DEV_SIMULATION' | 'ON_PREMISES_DISABLED' | 'CONFIGURATION_ERROR' | 'REMOTE_ERROR' | 'LOADING';
export interface DevSimulationInput {
  plan: 'ESSENTIAL' | 'PROFESSIONAL' | 'ADVANCED' | 'ENTERPRISE';
  cycle: 'MONTHLY' | 'YEARLY';
  status: 'ACTIVE' | 'SUSPENDED' | 'CANCELLED' | 'PAST_DUE';
  usage: { users: number; clients: number; loans: number; branches: number; loanProducts: number };
}
export interface LocalBillingOverview {
  authority: 'LOCAL';
  state: 'LOCAL_DISABLED' | 'LOCAL_DEV_SIMULATION' | 'ON_PREMISES_DISABLED';
  simulation: DevSimulationInput | null;
}
export type BillingOverview = AlgoBackBillingOverview | LocalBillingOverview;

export type PaymentSessionPurpose = 'agregar_tarjeta' | 'elegir_tarjeta' | 'eliminar_tarjeta';

export interface AlgoBackPaymentSession {
  token: string;
  expiresAt: string;
  modalBaseUrl: string;
}

export interface AlgoBackPaymentMethod {
  id: number;
  brand: string;
  last4: string;
  isDefault: boolean;
  /** Present on the methods-list response; this does not alter eligibility rules. */
  isActive?: boolean;
  /** Informational verification state returned by AlgoBack. */
  isVerified?: boolean;
}

export interface AlgoBackPaymentMirror {
  paymentId: number;
  date: string;
  amount: number;
  currency: string;
  sourceAmount: number | null;
  sourceCurrency: string | null;
  exchangeRate: number | null;
  method: string | null;
  status: string;
  encf: string | null;
}

export interface AlgoBackPaymentHistory {
  scope?: 'CONFIRMED_MIRROR' | 'REMOTE_PAGE';
  remoteTotal?: number;
  items: AlgoBackPaymentMirror[];
  page: number;
  limit: number;
  total: number;
  stale: boolean;
}
