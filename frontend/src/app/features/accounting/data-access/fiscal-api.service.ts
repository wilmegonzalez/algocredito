import { HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  FiscalDocument, FiscalExport, FiscalOverview, FiscalReportCode, FiscalReportPreview, FiscalTaxProfile,
  Ir2Configuration, Ir2Reconciliation, Ir2Report, ItbisReconciliation, PurchasesReconciliation, SalesReconciliation
} from '../models/fiscal.models';

/** Capa fiscal (142). Nunca escribe en el mayor ni transmite a la DGII. */
@Injectable({ providedIn: 'root' })
export class FiscalApiService extends ApiClient {
  private readonly root = () => `${this.base}/accounting/fiscal`;

  overview() {
    return this.http.get<FiscalOverview>(`${this.root()}/overview`);
  }
  publishProfile(body: Record<string, unknown>) {
    return this.http.put<FiscalTaxProfile>(`${this.root()}/profile`, body);
  }
  publishTaxCode(body: Record<string, unknown>) {
    return this.http.post<{ id: string; version: number }>(`${this.root()}/tax-codes`, body);
  }
  publishChargeRule(body: Record<string, unknown>) {
    return this.http.post<{ id: string; version: number }>(`${this.root()}/charge-rules`, body);
  }
  mapTaxAccount(body: { purpose: string; accountId: string }) {
    return this.http.post(`${this.root()}/tax-accounts`, body);
  }
  createSequence(body: Record<string, unknown>) {
    return this.http.post(`${this.root()}/sequences`, body);
  }
  closeSequence(id: string) {
    return this.http.post(`${this.root()}/sequences/${id}/close`, {});
  }
  documents(filters: { from?: string; to?: string; direction?: string; status?: string }) {
    let params = new HttpParams();
    for (const [key, value] of Object.entries(filters)) if (value) params = params.set(key, value);
    return this.http.get<FiscalDocument[]>(`${this.root()}/documents`, { params });
  }
  document(id: string) {
    return this.http.get<FiscalDocument>(`${this.root()}/documents/${id}`);
  }
  issuePending(body: { from: string; to: string; documentType: string }) {
    return this.http.post<{ candidates: number; issued: unknown[]; failures: Array<{ paymentId: string; code: string; message: string }> }>(
      `${this.root()}/documents/from-payments`, body);
  }
  recordReceived(body: Record<string, unknown>) {
    return this.http.post<FiscalDocument>(`${this.root()}/documents/received`, body);
  }
  voidDocument(id: string, body: { voidDate: string; voidReasonCode: string; reason: string }) {
    return this.http.post<FiscalDocument>(`${this.root()}/documents/${id}/void`, body);
  }
  report(report: FiscalReportCode, period: string) {
    return this.http.get<FiscalReportPreview>(`${this.root()}/reports/${report}`, { params: new HttpParams().set('period', period) });
  }
  internalSummary(report: FiscalReportCode, period: string, format: 'pdf' | 'xlsx' | 'csv') {
    return this.http.get(`${this.root()}/reports/${report}/internal-summary`, {
      params: { period, format }, responseType: 'blob'
    });
  }
  createExport(report: FiscalReportCode | 'IR2', period: string) {
    return this.http.post<FiscalExport>(`${this.root()}/reports/${report}/exports`, { period });
  }
  exportContent(id: string) {
    return this.http.get(`${this.root()}/exports/${id}/content`, { responseType: 'blob' });
  }
  fileExport(id: string, filingReference: string) {
    return this.http.post<FiscalExport>(`${this.root()}/exports/${id}/file`, { filingReference });
  }
  ir2Configuration(year: number) {
    return this.http.get<Ir2Configuration>(`${this.root()}/ir2`, { params: new HttpParams().set('year', year) });
  }
  ir2Report(year: number) {
    return this.http.get<Ir2Report>(`${this.root()}/ir2/report`, { params: new HttpParams().set('year', year) });
  }
  createIr2Line(body: Record<string, unknown>) {
    return this.http.post(`${this.root()}/ir2/lines`, body);
  }
  mapIr2Account(body: { fiscalYear: number; statementProfile: string; accountId: string; ir2LineId: string }) {
    return this.http.post(`${this.root()}/ir2/mappings`, body);
  }
  createAdjustment(body: Record<string, unknown>) {
    return this.http.post(`${this.root()}/adjustments`, body);
  }
  salesReconciliation(period: string) {
    return this.http.get<SalesReconciliation>(`${this.root()}/reconciliations/sales`, { params: new HttpParams().set('period', period) });
  }
  purchasesReconciliation(period: string) {
    return this.http.get<PurchasesReconciliation>(`${this.root()}/reconciliations/purchases`, { params: new HttpParams().set('period', period) });
  }
  itbisReconciliation(period: string) {
    return this.http.get<ItbisReconciliation>(`${this.root()}/reconciliations/itbis`, { params: new HttpParams().set('period', period) });
  }
  ir2Reconciliation(year: number) {
    return this.http.get<Ir2Reconciliation>(`${this.root()}/reconciliations/ir2`, { params: new HttpParams().set('year', year) });
  }
}
