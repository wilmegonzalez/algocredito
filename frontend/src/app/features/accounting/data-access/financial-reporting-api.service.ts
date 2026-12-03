import { HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  FinancialAccountLines, FinancialLineAccounts, FinancialReportingConfiguration, FinancialStatement, FinancialStatementCode
} from '../models/financial-reporting.models';

export type FinancialFilters = Record<string, string | number | boolean | null | undefined>;

/** Estados financieros (143): solo lectura del diario asentado y mapeos de presentación. */
@Injectable({ providedIn: 'root' })
export class FinancialReportingApiService extends ApiClient {
  private params(filters: FinancialFilters): HttpParams {
    let params = new HttpParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value !== null && value !== undefined && value !== '') params = params.set(key, String(value));
    }
    return params;
  }

  statement(statement: FinancialStatementCode, filters: FinancialFilters) {
    return this.http.get<FinancialStatement>(`${this.base}/accounting/financial-statements/${statement}`, { params: this.params(filters) });
  }
  lineAccounts(statement: FinancialStatementCode, lineId: string, filters: FinancialFilters) {
    return this.http.get<FinancialLineAccounts>(
      `${this.base}/accounting/financial-statements/${statement}/lines/${lineId}/accounts`, { params: this.params(filters) });
  }
  accountLines(accountId: string, filters: FinancialFilters) {
    return this.http.get<FinancialAccountLines>(
      `${this.base}/accounting/financial-statements/accounts/${accountId}/lines`, { params: this.params(filters) });
  }
  export(statement: FinancialStatementCode, filters: FinancialFilters, format: 'pdf' | 'xlsx' | 'csv') {
    return this.http.get(`${this.base}/accounting/financial-statements/${statement}/export`,
      { params: this.params({ ...filters, format }), responseType: 'blob' });
  }
  configuration() {
    return this.http.get<FinancialReportingConfiguration>(`${this.base}/accounting/financial-reporting/configuration`);
  }
  createLine(body: Record<string, unknown>) {
    return this.http.post(`${this.base}/accounting/financial-reporting/lines`, body);
  }
  mapAccount(body: { statement: string; accountId: string; reportLineId: string }) {
    return this.http.post(`${this.base}/accounting/financial-reporting/mappings`, body);
  }
  createCashFlowRule(body: Record<string, unknown>) {
    return this.http.post(`${this.base}/accounting/financial-reporting/cash-flow-rules`, body);
  }
  deleteCashFlowRule(id: string) {
    return this.http.delete(`${this.base}/accounting/financial-reporting/cash-flow-rules/${id}`);
  }
}
