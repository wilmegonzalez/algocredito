import { HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  AccountingHealth, Adoption, AdoptionsOverview, EntryAudit, EntrySupport, FiscalYearClose, IntegrityReport,
  ReconciliationDashboard, ReconciliationRun, RetentionOverview, YearClosePreview, YearEndOverview, YearEndSettings
} from '../models/accounting-close.models';

/** Cierre anual, adopción, conciliación, salud, soportes y retención (144). */
@Injectable({ providedIn: 'root' })
export class AccountingCloseApiService extends ApiClient {
  yearEnd() {
    return this.http.get<YearEndOverview>(`${this.base}/accounting/year-end`);
  }
  saveYearEndSettings(body: YearEndSettings) {
    return this.http.put<YearEndSettings>(`${this.base}/accounting/year-end/settings`, body);
  }
  previewYearClose(fiscalYear: number) {
    return this.http.get<YearClosePreview>(`${this.base}/accounting/year-end/preview`,
      { params: new HttpParams().set('fiscalYear', String(fiscalYear)) });
  }
  closeYear(fiscalYear: number, reason: string) {
    return this.http.post<{ id: string }>(`${this.base}/accounting/year-end/closes`, { fiscalYear, reason });
  }
  reverseYearClose(id: string, reason: string) {
    return this.http.post<FiscalYearClose>(`${this.base}/accounting/year-end/closes/${id}/reverse`, { reason });
  }
  adoptions() {
    return this.http.get<AdoptionsOverview>(`${this.base}/accounting/adoptions`);
  }
  integrity(body: { strategy: string; cutoverDate: string }) {
    return this.http.post<IntegrityReport>(`${this.base}/accounting/adoptions/integrity`, body);
  }
  prepareAdoption(body: Record<string, unknown>) {
    return this.http.post<Adoption>(`${this.base}/accounting/adoptions`, body);
  }
  approveAdoption(id: string) {
    return this.http.post<Adoption>(`${this.base}/accounting/adoptions/${id}/approve`, {});
  }
  replayAdoption(id: string) {
    return this.http.post<Adoption>(`${this.base}/accounting/adoptions/${id}/replay`, {});
  }
  cancelAdoption(id: string, reason: string) {
    return this.http.post<Adoption>(`${this.base}/accounting/adoptions/${id}/cancel`, { reason });
  }
  runReconciliation() {
    return this.http.post<ReconciliationDashboard>(`${this.base}/accounting/reconciliation-dashboard/runs`, {});
  }
  latestReconciliation() {
    return this.http.get<ReconciliationRun | null>(`${this.base}/accounting/reconciliation-dashboard/latest`);
  }
  health() {
    return this.http.get<AccountingHealth>(`${this.base}/accounting/health`);
  }
  entryAudit(entryId: string) {
    return this.http.get<EntryAudit>(`${this.base}/accounting/entries/${entryId}/audit`);
  }
  addSupport(entryId: string, body: EntrySupport) {
    return this.http.post<EntrySupport[]>(`${this.base}/accounting/entries/${entryId}/supports`, body);
  }
  retention() {
    return this.http.get<RetentionOverview>(`${this.base}/accounting/retention`);
  }
  saveRetention(body: { retentionYears: number; legalBasis: string }) {
    return this.http.put(`${this.base}/accounting/retention`, body);
  }
}
