import type { HomeFunctionCode, OperationalContext } from '../../../shared/models/operational-context.models';

import type { CurrencyAmount } from '../../../shared/models/common.models';

export interface DashboardMetrics {
  activeLoans: number;
  activeClients: number;
  portfolioBalance: number;
  overdueAmount: number;
  collectedThisMonth: number;
  portfolioByCurrency: CurrencyAmount[];
  overdueByCurrency: CurrencyAmount[];
  collectedThisMonthByCurrency: CurrencyAmount[];
}

export interface DashboardMonthlyCollection {
  label: string;
  amount: number;
}

export interface DashboardDueInstallment {
  id: string;
  dueDate: string;
  amount: number;
  clientName: string;
  phone: string;
  loanNumber: string;
  currency: string;
}

export interface DashboardRecentLoan {
  id: string;
  loanNumber: string;
  principal: number;
  totalPayable: number;
  status: string;
  createdAt: string;
  currency: string;
  clientName: string;
  amountPaid: number;
  /** Additive Dashboard contract; amounts are canonical decimal strings. */
  capitalRepayment: {
    originalPrincipal: string | null;
    amortizedPrincipal: string | null;
    percentage: number | null;
    state: 'AVAILABLE' | 'UNDISBURSED' | 'INVALID_BASE' | 'INCONSISTENT';
  };
}

export interface DashboardData {
  operationalDate: string;
  metrics: DashboardMetrics;
  dueToday: DashboardDueInstallment[];
  recentLoans: DashboardRecentLoan[];
  monthlyCollections: DashboardMonthlyCollection[];
  monthlyCollectionsCurrency: string;
}

// ---------------------------------------------------------------------------
// Inicio por función operativa (`GET /dashboard/home`)
// ---------------------------------------------------------------------------

export type { HomeFunctionCode, OperationalContext };

export interface HomeAction {
  code: string;
  label: string;
  route: string;
  query?: Record<string, string>;
  enabled: boolean;
  /** Por qué no procede ahora. Solo cuando `enabled` es false. */
  reason?: string;
  tone?: 'primary' | 'secondary' | 'danger';
}

export interface HomePending {
  code: string;
  label: string;
  count: number;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  route: string;
  query?: Record<string, string>;
  /** Verbo del botón cuando el pendiente es un hecho concreto: Recibir, Explicar, Cerrar. */
  actionLabel?: string;
  /** Código humano del hecho (entrega, jornada), nunca un UUID. */
  reference?: string;
  amount?: string | null;
  currency?: string | null;
}

export interface HomeCashierCashFlows {
  opening: string;
  cashPayments: string;
  cashPaymentCount: number;
  otherPayments: string;
  otherPaymentCount: number;
  /** Fondos adicionales, traslados recibidos y otros ingresos a la gaveta. */
  inflows: string;
  /** Devoluciones al oficial, traslados enviados, retiros y gastos. */
  outflows: string;
  /** Apertura + cobros en efectivo + entradas − salidas. */
  expected: string;
}

export interface HomeCashierSession {
  id: string;
  sessionCode: string;
  status: string;
  operationalDate: string;
  openedAt: string | null;
  openingAmount: string;
  currency: string;
  registerName: string;
  branchName: string;
  /** Efectivo esperado según lo registrado; `null` hasta que la jornada abre. */
  expectedCash: string | null;
  cashFlows: HomeCashierCashFlows | null;
}

/** Punto en que está la jornada, derivado del estado real; no se guarda. */
export type HomeCashierState =
  | 'NO_ASSIGNMENT'
  | 'NO_SESSION'
  | 'PENDING_FUNDING'
  | 'OPEN'
  | 'CLOSURE_OVERDUE'
  | 'IN_REVIEW'
  | 'APPROVED'
  | 'REJECTED';

export type HomeCashierActivityKind = 'PAYMENT' | 'PAYMENT_VOID' | 'DELIVERY' | 'RETURN' | 'TRANSFER' | 'MOVEMENT';

export interface HomeCashierActivity {
  id: string;
  kind: HomeCashierActivityKind;
  at: string;
  reference: string;
  /** Cliente del cobro, oficial de la entrega o motivo del movimiento. */
  subject: string | null;
  detail: string | null;
  amount: string;
  currency: string;
  direction: 'IN' | 'OUT';
  status: string;
}

export interface HomeCashier {
  assignment: {
    registerId: string; registerCode: string; registerName: string;
    branchId: string; branchName: string; currency: string;
  } | null;
  session: HomeCashierSession | null;
  state: HomeCashierState;
  /** Fondo inicial que espera el recuento del cajero, si lo hay. */
  openingDelivery: { id: string; reference: string; amount: string; currency: string; officerName: string | null } | null;
  recentActivity: HomeCashierActivity[];
  closurePending: boolean;
  differences: number;
  differencesInReview: number;
}

export type HomeRegisterState =
  | 'NOT_OPENED' | 'PENDING_FUNDING' | 'OPEN' | 'CLOSURE_PENDING' | 'APPROVED' | 'REJECTED' | 'CLOSED';

export interface HomeRegister {
  registerId: string;
  registerCode: string;
  registerName: string;
  branchName: string;
  currency: string;
  cashierName: string | null;
  sessionId: string | null;
  sessionStatus: string | null;
  sessionDate: string | null;
  state: HomeRegisterState;
}

export interface HomeCashOfficer {
  branchName: string | null;
  custody: {
    id: string; custodyCode: string; status: string; operationalDate: string;
    allocatedAmount: string; currency: string;
  } | null;
  registers: HomeRegister[];
  counts: {
    sessionsToReview: number; sessionsToClose: number; differencesToDecide: number;
    transfersToApprove: number; transfersToDispatch: number; transfersToReceive: number;
    limitExceptionsPending: number; auditsOpen: number;
    deliveriesAwaitingCashier: number; returnsToConfirm: number;
  };
}

export interface HomeBusinessOfficer {
  portfolio: {
    clients: number; activeLoans: number;
    balanceByCurrency: { currency: string; amount: string }[];
    overdueByCurrency: { currency: string; amount: string }[];
    overdueLoans: number; dueToday: number;
    pendingApproval: number; pendingDocuments: number; readyForDisbursement: number;
    promisesToday: number; brokenPromises: number;
  };
  tasks: {
    items: {
      id: string; title: string; taskType: string; priority: string; scheduledFor: string;
      clientName: string | null; loanNumber: string | null; overdue: boolean;
    }[];
    overdueCount: number;
    todayCount: number;
  };
  promises: {
    id: string; clientName: string; loanNumber: string; loanId: string;
    promisedAmount: string; promisedDate: string; currency: string;
  }[];
}

export interface HomeData {
  operationalDate: string;
  functionCode: HomeFunctionCode;
  identity: { cashierCode: string | null; branchName: string | null };
  pending: HomePending[];
  actions: HomeAction[];
  cashier?: HomeCashier;
  cashOfficer?: HomeCashOfficer;
  businessOfficer?: HomeBusinessOfficer;
}

