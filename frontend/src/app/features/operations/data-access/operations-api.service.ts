import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  JobPage,
  OperationalAlert,
  OperationalDay,
  OperationalClosingRound,
  PendingWork,
  WorkInbox,
  ReconciliationPage,
  TaskFilter,
  TasksSummary,
  UnifiedTasks,
  DuplicatePaymentPage,
  ReconciliationFindingDetail
} from '../models/operations.models';

@Injectable({ providedIn: 'root' })
export class OperationsApiService {
  private readonly http = inject(HttpClient);
  private readonly base = '/api';

  pendingWork() {
    return this.http.get<PendingWork>(`${this.base}/operations/pending-work`);
  }

  /**
   * «Mis tareas»: los expedientes concretos. `mine` acota a la cartera
   * propia; el resto del alcance lo decide el backend por permiso y
   * sucursal.
   */
  workInbox(options: { mine: boolean; branchId?: string } = { mine: false }) {
    const params = new URLSearchParams({ mine: String(options.mine) });
    if (options.branchId) params.set('branchId', options.branchId);
    return this.http.get<WorkInbox>(
      `${this.base}/operations/work-inbox?${params.toString()}`
    );
  }

  /** Centro único de tareas: cartera, aprobaciones, Caja y agenda en una lista. */
  tasks(options: { filter?: TaskFilter; mine?: boolean; branchId?: string } = {}) {
    const params = new URLSearchParams({
      filter: options.filter ?? 'ALL',
      mine: String(options.mine ?? false)
    });
    if (options.branchId) params.set('branchId', options.branchId);
    return this.http.get<UnifiedTasks>(`${this.base}/operations/tasks?${params.toString()}`);
  }

  /** Contador global: solo lo que pide acción. */
  tasksSummary() {
    return this.http.get<TasksSummary>(`${this.base}/operations/tasks/summary`);
  }

  /** Completa una tarea de agenda por su flujo canónico. */
  completeAgendaTask(taskId: string) {
    return this.http.post<unknown>(`${this.base}/operations/agenda/tasks/${taskId}/complete`, {});
  }

  findings(params: Record<string, string>) {
    return this.http.get<ReconciliationPage>(
      `${this.base}/reconciliation/findings`, { params }
    );
  }

  runDetection() {
    return this.http.post<{ detected: number; created: number }>(
      `${this.base}/reconciliation/detect`, {}
    );
  }

  finding(findingId: string) {
    return this.http.get<ReconciliationFindingDetail>(
      `${this.base}/reconciliation/findings/${findingId}`
    );
  }

  /** Nota de investigación: no cambia el estado ni los importes. */
  addFindingNote(findingId: string, body: { notes: string; expectedStatus?: string }) {
    return this.http.post<{ id: string; reviewStatus: string }>(
      `${this.base}/reconciliation/findings/${findingId}/notes`, body
    );
  }

  duplicatePayments(params: Record<string, string>) {
    return this.http.get<DuplicatePaymentPage>(
      `${this.base}/reconciliation/duplicate-payments`, { params }
    );
  }

  reviewFinding(findingId: string, body: {
    reviewStatus: string;
    notes: string;
    resolutionReference?: string;
    expectedStatus?: string;
  }) {
    return this.http.post(
      `${this.base}/reconciliation/findings/${findingId}/review`, body
    );
  }

  operationalDay(operationalDate?: string) {
    return this.http.get<OperationalDay>(`${this.base}/operational-day`, {
      params: operationalDate ? { operationalDate } : {}
    });
  }

  closingRounds(operationalDate: string, beforeRound?: number) {
    return this.http.get<OperationalClosingRound[]>(`${this.base}/operational-day/history`, {
      params: { rounds: 'true', operationalDate, limit: '30',
        ...(beforeRound === undefined ? {} : { beforeRound: String(beforeRound) }) }
    });
  }

  closeDay(body: {
    operationalDate: string;
    notes?: string;
    acknowledgePending: boolean;
  }) {
    return this.http.post(`${this.base}/operational-day/close`, body);
  }

  reopenDay(body: { operationalDate: string; reason: string }) {
    return this.http.post(`${this.base}/operational-day/reopen`, body);
  }

  jobs(params: Record<string, string> = {}) {
    return this.http.get<JobPage>(`${this.base}/operations/jobs`, { params });
  }

  alerts(params: Record<string, string> = {}) {
    return this.http.get<OperationalAlert[]>(
      `${this.base}/operations/alerts`, { params }
    );
  }

  decideAlert(alertId: string, resolve: boolean) {
    return this.http.post(
      `${this.base}/operations/alerts/${alertId}/decision`, { resolve }
    );
  }
}
