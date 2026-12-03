import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  BusinessLendingReadiness, FinancialAnalysesView, FinancialAnalysisInput, PowerLimitInput, PowerLimitsView
} from '../models/business-lending.models';

/** K4-A: fundamentos del financiamiento empresarial. Ningún método crea préstamos ni mueve dinero. */
@Injectable({ providedIn: 'root' })
export class BusinessLendingApiService extends ApiClient {
  readiness(clientId: string, query: { productId?: string; amount?: string; currency?: string; termMonths?: number }) {
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '' && value !== null) params[key] = String(value);
    return this.http.get<BusinessLendingReadiness>(`${this.base}/clients/${clientId}/business-lending/readiness`, { params });
  }
  analyses(clientId: string) { return this.http.get<FinancialAnalysesView>(`${this.base}/clients/${clientId}/business-financials`); }
  prepareAnalysis(clientId: string, body: FinancialAnalysisInput) {
    return this.http.post<{ id: string; version: number; replayed: boolean }>(`${this.base}/clients/${clientId}/business-financials`, body);
  }
  powerLimits(clientId: string) { return this.http.get<PowerLimitsView>(`${this.base}/clients/${clientId}/representation-limits`); }
  preparePowerLimit(clientId: string, powerId: string, body: PowerLimitInput) {
    return this.http.post<{ id: string }>(`${this.base}/clients/${clientId}/representation-powers/${powerId}/limits`, body);
  }
  reviewPowerLimit(clientId: string, limitId: string, action: 'APPROVE' | 'REJECT', notes: string | null) {
    return this.http.post(`${this.base}/clients/${clientId}/representation-limits/${limitId}/review`, { action, notes });
  }
  revokePowerLimit(clientId: string, limitId: string, reason: string) {
    return this.http.post(`${this.base}/clients/${clientId}/representation-limits/${limitId}/revoke`, { reason });
  }
}
