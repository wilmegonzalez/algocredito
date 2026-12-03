import type { RiskEvidence, RiskEvidenceKind, RiskOption, RiskOptionType } from '../models/report-risk.models';
import { Injectable } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { retry, throwError, timer } from 'rxjs';
import { ApiClient } from '../../../core/http/api-client';
import type {
  CollectionMethodology,
  CollectionRevision,
  DetailedReport,
  DetailedReportFilters,
  DetailedReportFormat,
  OperationalReport,
  ProfitabilityMethodology,
  ReportExportJob,
  ReportCatalog
} from '../models/reports.models';

import type {
  ReportSchedule, ScheduleBatchInput, ScheduleInput, SchedulePage, ScheduledFile, ScheduleStatus
} from '../models/report-schedules.models';

@Injectable({ providedIn: 'root' })
export class ReportsApiService extends ApiClient {
  riskEvidence(kind: RiskEvidenceKind, offset: number) {
    return this.http.get<{ available: boolean; items: RiskEvidence[]; hasMore: boolean }>(
      `${this.base}/reports/risk-evidence/records/${kind}`, { params: this.optionalParams({ offset }) });
  }

  riskOptions(type: RiskOptionType, search: string, receipt?: string) {
    return this.http.get<RiskOption[]>(`${this.base}/reports/risk-evidence/options/${type}`,
      { params: this.optionalParams({ search, receipt }) });
  }

  riskUpload(kind: RiskEvidenceKind, file: File) {
    return this.http.post<{ id: string }>(`${this.base}/reports/risk-evidence/${kind}/upload`,file,
      { headers: { 'Content-Type': file.type, 'X-File-Name': file.type === 'image/jpeg' ? 'evidencia.jpg' : file.type === 'image/png' ? 'evidencia.png' : 'evidencia.pdf' } });
  }

  riskPropose(payload: Record<string, unknown>) {
    return this.http.post<RiskEvidence>(`${this.base}/reports/risk-evidence/records`,payload);
  }

  riskDecision(item: RiskEvidence, status: 'APPROVED'|'REJECTED', reason: string) {
    return this.http.post<RiskEvidence>(`${this.base}/reports/risk-evidence/${item.kind}/${item.id}/decision`,{ status,reason });
  }

  riskFile(item: RiskEvidence) {
    return this.http.get(`${this.base}/reports/risk-evidence/${item.kind}/${item.id}/file`,{ responseType:'blob' });
  }

  reports(filters: {
      from?: string;
      to?: string;
      productId?: string;
      status?: string;
      userId?: string;
      clientId?: string;
    }) {
      return this.http.get<OperationalReport>(`${this.base}/reports`, {
        params: this.optionalParams(filters)
      });
    }

  exportReports(
      format: 'pdf' | 'csv',
      filters: {
        from?: string;
        to?: string;
        productId?: string;
        status?: string;
        userId?: string;
        clientId?: string;
      }
    ) {
      return this.http.get(`${this.base}/reports/export`, {
        params: this.optionalParams({ ...filters, format }),
        responseType: 'blob'
      });
    }

  /**
   * Metadatos de todos los reportes, sin ejecutar ninguno.
   *
   * El servidor ya filtra por permiso y por si el módulo de Caja está
   * activo, así que lo que llega es exactamente lo que esta persona puede
   * abrir. La pantalla no vuelve a decidirlo: si lo decidiera por su cuenta,
   * acabaría enseñando tarjetas que al pulsarlas responden 404.
   */
  catalog() {
      return this.http.get<ReportCatalog>(`${this.base}/reports/catalog`);
    }

  collectionRevisions(offset = 0) {
    return this.http.get<{ available: boolean; items: CollectionRevision[]; nextOffset: number | null }>(
      `${this.base}/reports/collection-revisions`, { params: { offset } });
  }

  proposeCollectionRevision(proposal: Pick<CollectionRevision,'opensOn'|'closesOn'|'reason'>) {
    return this.http.post<CollectionRevision>(`${this.base}/reports/collection-revisions`,proposal);
  }

  decideCollectionRevision(id: string, status: 'APPROVED' | 'REJECTED', reason: string) {
    return this.http.post<CollectionRevision>(`${this.base}/reports/collection-revisions/${id}/decision`, { status,reason });
  }

  collectionMethodologies(before?: number) {
    return this.http.get<{ available: boolean; items: CollectionMethodology[]; nextBefore: number | null }>(
      `${this.base}/reports/methodologies/collections`, { params: before ? { before } : {} });
  }

  proposeCollectionMethodology(proposal: Pick<CollectionMethodology, 'effectiveOn' | 'basis'>) {
    return this.http.post<CollectionMethodology>(`${this.base}/reports/methodologies/collections`, proposal);
  }

  decideCollectionMethodology(version: number, status: 'APPROVED' | 'REJECTED', reason: string) {
    return this.http.post<CollectionMethodology>(`${this.base}/reports/methodologies/collections/${version}/decision`, { status, reason });
  }

  profitabilityMethodologies(before?: number) {
    return this.http.get<{ available: boolean; items: ProfitabilityMethodology[]; nextBefore?: number | null }>(
      `${this.base}/reports/methodologies/profitability`, { params: this.optionalParams({ before }) });
  }

  proposeProfitabilityMethodology(proposal: Pick<ProfitabilityMethodology, 'effectiveOn' | 'basis' | 'classifications'>) {
    return this.http.post<ProfitabilityMethodology>(`${this.base}/reports/methodologies/profitability`, proposal);
  }

  decideProfitabilityMethodology(id: string, decision: { status: 'APPROVED' | 'REJECTED'; reason: string }) {
    return this.http.post<ProfitabilityMethodology>(`${this.base}/reports/methodologies/profitability/${id}/decision`, decision);
  }

  /** Datos de un reporte concreto: resumen, filas y su página. */
  detailedReport(code: string, filters: Partial<DetailedReportFilters>) {
      return this.http.get<DetailedReport>(
        `${this.base}/reports/${code}`,
        { params: this.optionalParams({ ...filters, clientOptions: 'selected' }) }
      );
    }

  clientOptions(search: string, page: number) {
    return this.http.get<{ items: { id: string; name: string }[]; page: number; hasMore: boolean }>(
      `${this.base}/reports/client-options`, { params: { search, page } }
    );
  }

  /**
   * Exportación del reporte, resuelta en el servidor.
   *
   * `xlsx` es una hoja de cálculo de verdad, no un CSV renombrado, y `pdf`
   * usa la misma composición que el resto de los documentos del sistema.
   * Exporta el reporte **entero**, no la página que se está viendo.
   */
  exportDetailedReport(
      code: string,
      format: DetailedReportFormat,
      filters: Partial<DetailedReportFilters>,
      columns?: string
    ) {
      const { page, pageSize, ...rest } = filters;
      return this.http.get(`${this.base}/reports/${code}/export`, {
        params: this.optionalParams({ ...rest, format, columns }),
        responseType: 'blob'
      });
    }

  queueDetailedReport(code: string, format: DetailedReportFormat, filters: Partial<DetailedReportFilters>, columns?: string) {
    const { page, pageSize, ...rest } = filters;
    return this.http.post<ReportExportJob>(
      `${this.base}/reports/${code}/export-jobs`, { ...rest, format, columns },
      { headers: { 'Idempotency-Key': crypto.randomUUID() } }
    ).pipe(retry({ count: 1, delay: (error: unknown) =>
      error instanceof HttpErrorResponse && error.status === 0 ? timer(350) : throwError(() => error) }));
  }

  schedules(offset = 0) {
    return this.http.get<SchedulePage<ReportSchedule>>(`${this.base}/reports/schedules`, { params: { offset } });
  }

  scheduleOptions(branchIds?: readonly string[], report?: string, search?: string) {
    return this.http.get<{ reports: string[]; recipients: { id: string; name: string }[] }>(
      `${this.base}/reports/schedules/options`, { params: this.optionalParams({ branchIds: branchIds?.join(','), report, search }) });
  }

  createSchedule(input: ScheduleInput, key: string) {
    return this.http.post<ReportSchedule>(`${this.base}/reports/schedules`, input, { headers: { 'Idempotency-Key': key } });
  }

  createScheduleBatch(input: ScheduleBatchInput, key: string) {
    return this.http.post<{ items: ReportSchedule[] }>(`${this.base}/reports/schedules/batch`, input, { headers: { 'Idempotency-Key': key } });
  }

  changeSchedule(id: string, status: ScheduleStatus) {
    return this.http.patch<ReportSchedule>(`${this.base}/reports/schedules/${id}`, { status });
  }

  runSchedule(id: string, key: string) {
    return this.http.post<{ runKey: string }>(`${this.base}/reports/schedules/${id}/run`, {},
      { headers: { 'Idempotency-Key': key } });
  }

  scheduledFiles(id: string | null, offset = 0) {
    const path = id ? `${id}/history` : 'inbox';
    return this.http.get<SchedulePage<ScheduledFile>>(`${this.base}/reports/schedules/${path}`, { params: { offset } });
  }

  reportJob(id: string) {
    return this.http.get<ReportExportJob>(`${this.base}/reports/export-jobs/${id}`);
  }

  cancelReportJob(id: string) {
    return this.http.delete<ReportExportJob>(`${this.base}/reports/export-jobs/${id}`);
  }

  downloadReportJob(id: string) {
    return this.http.get(`${this.base}/reports/export-jobs/${id}/file`, { responseType: 'blob' });
  }
}
