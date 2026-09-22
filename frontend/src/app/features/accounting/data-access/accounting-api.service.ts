import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  AccountingAccount,
  AccountingAccountRoleMapping,
  AccountingCashReconciliation,
  AccountingLoanReconciliation,
  AccountingPeriodPreflight,
  AccountingPeriodTransition,
  AccountingTrialBalance,
  AccountingEntry,
  AccountingEntryDetail,
  AccountingExportBatch,
  AccountingMapping,
  AccountingPeriod,
  AccountingReconciliation,
  AccountingReport,
  AccountingUnaccountedOperation,
  AccountingUnmappedOperation
} from '../models/accounting.models';

@Injectable({ providedIn: 'root' })
export class AccountingApiService extends ApiClient {
  accounts() {
    return this.http.get<AccountingAccount[]>(`${this.base}/accounting/accounts`);
  }

  createAccount(body: Record<string, unknown>) {
    return this.http.post<AccountingAccount>(`${this.base}/accounting/accounts`, body);
  }

  updateAccount(accountId: string, body: Record<string, unknown>) {
    return this.http.patch<AccountingAccount>(
      `${this.base}/accounting/accounts/${accountId}`, body
    );
  }

  periods() {
    return this.http.get<AccountingPeriod[]>(`${this.base}/accounting/periods`);
  }

  closePeriod(periodId: string, reason: string) {
    return this.http.post<AccountingPeriod>(
      `${this.base}/accounting/periods/${periodId}/close`, { reason }
    );
  }

  reopenPeriod(periodId: string, reason: string) {
    return this.http.post<AccountingPeriod>(
      `${this.base}/accounting/periods/${periodId}/reopen`, { reason }
    );
  }

  periodPreflight(periodId: string) {
    return this.http.get<AccountingPeriodPreflight>(`${this.base}/accounting/periods/${periodId}/preflight`);
  }

  periodTransitions(periodId: string) {
    return this.http.get<AccountingPeriodTransition[]>(`${this.base}/accounting/periods/${periodId}/transitions`);
  }

  loanReconciliation() {
    return this.http.get<AccountingLoanReconciliation>(`${this.base}/accounting/reports/loans-reconciliation`);
  }

  cashReconciliation() {
    return this.http.get<AccountingCashReconciliation>(`${this.base}/accounting/reports/cash-reconciliation`);
  }

  trialBalance(params: { from: string; to: string; branchId?: string; currency?: string }) {
    return this.http.get<AccountingTrialBalance>(`${this.base}/accounting/reports/trial-balance`, {
      params: this.optionalParams(params as Record<string, string>)
    });
  }

  mappings() {
    return this.http.get<AccountingMapping[]>(`${this.base}/accounting/mappings`);
  }

  accountRoles() {
    return this.http.get<AccountingAccountRoleMapping[]>(`${this.base}/accounting/account-roles`);
  }

  saveAccountRole(body: Record<string, unknown>) {
    return this.http.put<AccountingAccountRoleMapping>(`${this.base}/accounting/account-roles`, body);
  }

  saveMapping(body: Record<string, unknown>) {
    return this.http.put<AccountingMapping>(`${this.base}/accounting/mappings`, body);
  }

  entries(filters: Record<string, string | null | undefined> = {}) {
    return this.http.get<AccountingEntry[]>(`${this.base}/accounting/entries`, {
      params: this.optionalParams(filters)
    });
  }

  entry(entryId: string) {
    return this.http.get<AccountingEntryDetail>(`${this.base}/accounting/entries/${entryId}`);
  }

  unmapped(filters: Record<string, string | null | undefined> = {}) {
    return this.http.get<AccountingUnmappedOperation[]>(`${this.base}/accounting/unmapped`, {
      params: this.optionalParams(filters)
    });
  }

  resolveUnmapped(unmappedId: string) {
    return this.http.post<AccountingUnmappedOperation>(
      `${this.base}/accounting/unmapped/${unmappedId}/resolve`, {}
    );
  }

  unaccounted(from: string, to: string) {
    return this.http.get<AccountingUnaccountedOperation[]>(
      `${this.base}/accounting/reports/unaccounted`,
      { params: this.optionalParams({ from, to }) }
    );
  }

  reconciliation(branchId: string, currency: string) {
    return this.http.get<AccountingReconciliation>(
      `${this.base}/accounting/reports/reconciliation`,
      { params: this.optionalParams({ branchId, currency }) }
    );
  }

  report(params: {
    branchId?: string;
    from: string;
    to: string;
    groupBy: 'BRANCH' | 'OPERATION_TYPE' | 'CURRENCY';
  }) {
    return this.http.get<AccountingReport>(`${this.base}/accounting/entries/report`, {
      params: this.optionalParams(params as Record<string, string>)
    });
  }

  exports() {
    return this.http.get<AccountingExportBatch[]>(`${this.base}/accounting/exports`);
  }

  createExport(body: Record<string, unknown>) {
    return this.http.post<AccountingExportBatch>(`${this.base}/accounting/exports`, body);
  }

  downloadExport(batchId: string) {
    return this.http.get(
      `${this.base}/accounting/exports/${batchId}/download`,
      { responseType: 'blob' }
    );
  }
}
