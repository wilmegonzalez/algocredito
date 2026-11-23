export type WorkItemSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

export interface WorkItem {
  code: string;
  count: number;
  severity: WorkItemSeverity;
  route: string;
  label: string;
}

export interface PendingWork {
  operationalDate: string;
  items: WorkItem[];
  total: number;
  critical: number;
}

export interface ReconciliationFinding {
  id: string;
  findingType: string;
  severity: WorkItemSeverity;
  clientName: string | null;
  loanNumber: string | null;
  loanId?: string | null;
  paymentId?: string | null;
  currency?: string | null;
  expectedAmount: string | null;
  foundAmount: string | null;
  differenceAmount: string | null;
  detectedAt: string;
  operationalDate: string;
  reviewStatus: string;
  reviewedByName: string | null;
  reviewNotes: string | null;
}

export interface FindingHistoryEntry {
  id: string;
  action: 'RECONCILIATION_FINDING_REVIEWED' | 'RECONCILIATION_FINDING_NOTED' | string;
  createdAt: string;
  actorName: string | null;
  from: string | null;
  to: string | null;
  notes: string | null;
  resolutionReference: string | null;
}

export interface FindingResolutionReference {
  id: string;
  kind: 'REVERSAL' | 'JOURNAL_ENTRY';
  label: string;
  at: string;
}

export interface FindingPayment {
  id: string;
  receiptNumber: string | null;
  amount: string;
  currency: string;
  method: string;
  status: string;
  paymentDate: string;
  operationalDate: string;
  reference: string | null;
  recordedBy: string;
  voidedAt: string | null;
}

export interface ReconciliationFindingDetail extends ReconciliationFinding {
  payment: FindingPayment | null;
  history: FindingHistoryEntry[];
  resolutionCandidates: FindingResolutionReference[];
  resolution: FindingResolutionReference | null;
}

export interface DuplicatePaymentCandidate {
  firstId: string;
  secondId: string;
  loanId: string;
  loanNumber: string;
  clientName: string | null;
  amount: string;
  currency: string;
  method: string;
  firstReceipt: string | null;
  secondReceipt: string | null;
  firstAt: string;
  secondAt: string;
  operationalDate: string;
  firstRecordedBy: string;
  secondRecordedBy: string;
  sameReference: boolean;
}

export interface DuplicatePaymentPage {
  items: DuplicatePaymentCandidate[];
  windowMinutes: number;
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface ReconciliationPage {
  items: ReconciliationFinding[];
  summary: {
    total: number;
    critical: number;
    warning: number;
    pending: number;
    lastDetectionAt: string | null;
  };
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface DayBlocker {
  code: string;
  message: string;
  count: number;
}

export interface OperationalDay {
  operationalDate: string;
  capabilities: { canClose: boolean; canReopen: boolean };
  activity: {
    confirmedPayments: number;
    collectedAmount: string | null;
    collectedCurrency: string | null;
    collectedAmounts: Array<{ currency: string; amount: string; payments: number }>;
    voidedPayments: number;
    confirmedDisbursements: number;
    cashSessions: number;
    openCashSessions: number;
    pendingReviewSessions: number;
    unresolvedDifferences: number;
    criticalFindings: number;
  };
  closure: {
    status: string;
    closedAt: string;
    closingNotes: string | null;
    reopenReason: string | null;
  } | null;
  blockers: DayBlocker[];
}

/** Confirmed snapshot content; later reopening metadata does not replace it. */
export interface OperationalClosingRound {
  roundId: string;
  closureId: string;
  roundNumber: number;
  provenance: 'LEGACY' | 'CONFIRMED';
  operationalDate: string;
  closedAt: string;
  closedByName: string | null;
  closingNotes: string | null;
  // Older snapshots retain their original shape; missing fields are not zero.
  summary: Partial<OperationalDay['activity']> & { blockers?: DayBlocker[] };
  status: 'CLOSED' | 'REOPENED';
  operationalStatus: 'CLOSED' | 'REOPENED';
  isCurrent: boolean;
  reopenedAt: string | null;
  reopenedByName: string | null;
  reopenReason: string | null;
}

export interface BackgroundJob {
  id: string;
  jobType: string;
  status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED';
  progress: number;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  finishedAt: string | null;
  requestedByName: string | null;
}

export interface JobPage {
  items: BackgroundJob[];
  summary: {
    pending: number;
    running: number;
    failed: number;
    succeededLast24Hours: number;
  };
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface OperationalAlert {
  id: string;
  alertCode: string;
  severity: WorkItemSeverity;
  title: string;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

/**
 * Un expediente concreto que espera trabajo.
 *
 * A diferencia de `PendingWork`, que dice cuántos hay, esto dice cuáles y
 * trae lo necesario para actuar sin abrir otra pantalla: cliente, préstamo,
 * importe, cuánto lleva esperando y a dónde ir.
 */
export interface WorkInboxItem {
  code: string;
  entityKind: 'CLIENT' | 'LOAN' | 'INSTALLMENT' | 'PROMISE';
  entityId: string;
  clientId: string | null;
  clientName: string;
  loanId: string | null;
  loanNumber: string | null;
  branchId: string;
  branchName: string;
  amount: number | null;
  currency: string | null;
  referenceDate: string | null;
  /** Días de atraso. Negativo significa que todavía no vence. */
  daysOverdue: number | null;
  assignedToUserId: string | null;
  route: string;
}

export interface WorkInboxGroup {
  code: string;
  title: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  items: WorkInboxItem[];
}

export interface WorkInbox {
  operationalDate: string;
  /** true = solo la cartera del propio usuario. */
  mine: boolean;
  branchId: string | null;
  /**
   * Trabajo en todo el alcance del usuario, aunque no sea de su cartera.
   * Permite explicar por qué «Mi cartera» está vacía sin afirmar que no
   * hay nada que hacer.
   */
  scopeTotal: number;
  groups: WorkInboxGroup[];
  total: number;
  critical: number;
  /** Grupos que traen solo los primeros elementos: hay más. */
  truncatedGroups: string[];
}

// ---------------------------------------------------------------------------
// Centro único «Mis tareas» (`GET /operations/tasks`)
// ---------------------------------------------------------------------------

export type TaskStatus = 'PENDING' | 'URGENT' | 'OVERDUE' | 'COMPLETED';
export type TaskPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';
export type TaskFilter = 'ALL' | 'PENDING' | 'URGENT' | 'OVERDUE' | 'COMPLETED';

export interface UnifiedTask {
  id: string;
  code: string;
  kindLabel: string;
  title: string;
  subtitle: string | null;
  entityKind: string;
  entityId: string;
  clientName: string | null;
  loanNumber: string | null;
  branchName: string | null;
  priority: TaskPriority;
  dueDate: string | null;
  daysOverdue: number | null;
  status: TaskStatus;
  amount: number | null;
  currency: string | null;
  action: { label: string; route: string; query?: Record<string, string> };
  completable?: boolean;
  completedAt?: string | null;
  requiresAction: boolean;
}

export interface UnifiedTasks {
  operationalDate: string;
  filter: TaskFilter;
  mine: boolean;
  items: UnifiedTask[];
  counts: { all: number; pending: number; urgent: number; overdue: number; completed: number };
  actionable: number;
  urgent: number;
}

export interface TasksSummary {
  actionable: number;
  urgent: number;
  operationalDate: string;
}
