export interface DelinquencyItem {
  id: string;
  loanNumber: string;
  clientId: string;
  clientName: string;
  phone: string;
  currency: string;
  operationalDate: string;
  nextDueDate?: string;
  daysOverdue: number;
  principalOverdue: number;
  interestOverdue: number;
  contractualChargesOverdue: number;
  overdueAmount: number;
  upcomingAmount: number;
  lateFeeAmount: number;
  fixedPenaltyAmount: number;
  lateCharges: number;
  riskLevel: 'CURRENT' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
}

export interface CollectionHistory {
  actions: Array<{
    id: string;
    actionType: string;
    outcome: string;
    notes?: string;
    operationalDate: string;
    occurredAt: string;
    nextFollowUpDate?: string;
    recordedBy: string;
  }>;
  promises: Array<{
    id: string;
    promisedAmount: number;
    promisedDate: string;
    status: string;
    notes?: string;
    recordedBy: string;
    createdAt: string;
  }>;
  agreements: Array<{
    id: string;
    terms: Record<string, unknown>;
    status: string;
    signedDocumentId?: string;
    recordedBy: string;
    createdAt: string;
  }>;
}

/** Una cuota con mora todavía por condonar. */
export interface LateFeeInstallment {
  id: string;
  installmentNumber: number;
  dueDate: string;
  outstandingAmount: number;
  lateFeeOutstanding: number;
  daysOverdue: number;
  /** Lo que sumará la mora mañana si la cuota sigue vencida. */
  lateFeeDaily: number;
}

export interface LateFeeLoan {
  loanId: string;
  loanNumber: string;
  currency: string;
  clientId: string;
  clientName: string;
  clientDocument: string | null;
  lateFeeTotal: number;
  lateFeeDailyTotal: number;
  installments: LateFeeInstallment[];
}

export interface LateFeeWorkbench {
  operationalDate: string;
  totalLateFee: number;
  /** Lo que sumará toda la cartera mañana si nadie paga. */
  totalDailyAccrual: number;
  items: LateFeeLoan[];
}

/**
 * Una condonación ya concedida.
 *
 * `accruedAtWaiver` es la mora que había en el momento de perdonarla. Sin ese
 * dato no se puede saber si fue total o parcial: la mora sigue corriendo
 * mientras la cuota siga vencida.
 */
export interface LateFeeWaiver {
  id: string;
  amount: number;
  accruedAtWaiver: number;
  reason: string;
  operationalDate: string;
  waivedAt: string;
  waivedBy: string | null;
  loanId: string;
  loanNumber: string;
  currency: string;
  installmentNumber: number | null;
  dueDate: string | null;
  clientName: string;
}

/** Existing /collections/daily contract: counts have different explicitly labelled units. */
export interface DailyCollectionSummary {
  operationalDate: string;
  dueToday: number;
  clientsInArrears: number;
  promises: number;
  collected: number;
  pending: number;
  amounts: Array<{currency:string;expected:number;collected:number}>;
}
