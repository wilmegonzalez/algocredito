import { Injectable } from '@angular/core';
import { ApiClient } from './api-client';

export type IncomeFrequency = 'MONTHLY' | 'SEMIMONTHLY' | 'BIWEEKLY';
export const incomeFrequencies: Record<IncomeFrequency, string> = {
  MONTHLY: 'Mensual', SEMIMONTHLY: 'Dos veces al mes', BIWEEKLY: 'Cada 14 días'
};

export interface ClientIncome {
  version: number;
  effectiveOn: string;
  amount: string | null;
  currency: string | null;
  frequency: IncomeFrequency | null;
  monthlyAmount: string | null;
  recordedAt: string;
}

interface ClientIncomeView {
  available: boolean;
  canRead: boolean;
  today: string | null;
  current: ClientIncome | null;
  items: ClientIncome[];
}

interface ClientIncomeInput {
  expectedVersion: number;
  effectiveOn: string;
  reason: string;
  salary: { amount: string; currency: string; frequency: IncomeFrequency } | null;
}

@Injectable({ providedIn: 'root' })
export class ClientIncomeApi extends ApiClient {
  income(clientId: string, mode: 'profile' | 'assessment') {
    return this.http.get<ClientIncomeView>(`${this.base}/clients/${clientId}/income`, { params: mode === 'profile' ? { history: true } : { assessment: true } });
  }

  save(clientId: string, data: ClientIncomeInput) {
    return this.http.post<ClientIncome>(`${this.base}/clients/${clientId}/income`, data);
  }
}
