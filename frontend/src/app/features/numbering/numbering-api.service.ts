import { Injectable } from '@angular/core';
import { ApiClient } from '../../core/http/api-client';
export interface NumberingFormat {
  module: 'MEMBERS' | 'LOANS' | 'CONTRACTS' | 'RECEIPTS' | 'EMPLOYEES' | 'PAYROLL' | 'CASH_INCOME' | 'CASH_EGRESS'
    | 'ACCOUNT_SAVINGS' | 'ACCOUNT_BALANCE' | 'ACCOUNT_CURRENT' | 'ACCOUNT_TERM' | 'ACCOUNT_INTERNAL' | 'ACCOUNT_VOUCHER' | 'ACCOUNT_STMT'; label: string;
  template: string; reset: 'NONE' | 'YEARLY' | 'MONTHLY'; revision: number;
  maxLength: number; nextNumber: string; nextSequence?: string; nextPeriod?: string; warning?: string;
}
export type NumberingCommand = Pick<NumberingFormat, 'module' | 'template' | 'reset' | 'revision'> & {nextSequence?: string; sequenceDate?: string};
export interface NumberingCatalog { items: NumberingFormat[]; excluded: { label: string; reason: string }[]; date: string }
@Injectable({ providedIn: 'root' })
export class NumberingApi extends ApiClient {
  list() { return this.http.get<NumberingCatalog>(`${this.base}/numbering`); }
  preview(value: NumberingCommand) {
    return this.http.post<{ nextNumber: string; date: string }>(`${this.base}/numbering/preview`, value);
  }
  save(value: NumberingCommand) {
    return this.http.put<{ revision: number }>(`${this.base}/numbering`, value);
  }
}
