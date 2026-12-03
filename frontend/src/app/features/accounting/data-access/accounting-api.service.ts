import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  AccountingAccount,
  AccountingBankAccount,
  AccountingBankReconciliation,
  AccountingOperationalExpense,
  AccountingPayrollPayable,
  AccountingSettings,
  AccountingSettingsView,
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
  AccountingUnmappedOperation,
  GeneralLedger,
  JournalBook,
  LoanAccountingRun,
  LoanChargeOff,
  LoanPolicyView,
  ManualEntry,
  ManualReversalRequest,
  PortfolioLoanDetail,
  PortfolioReconciliation,
  PortfolioReconciliationLoanRow
} from '../models/accounting.models';

export interface BankStatementSummary {
  id: string;
  from: string;
  to: string;
  opening: string;
  closing: string;
  count: number;
  currency: string;
  importedAt: string;
}

export interface BankMatchEvent {
  id: string;
  proposalId: string | null;
  action: 'MANUAL' | 'AUTO' | 'APPROVE' | 'REJECT' | 'REVERSE';
  actor: string;
  bankIds: string[];
  ledgerIds: string[];
  reason: string;
  createdAt: string;
}

export interface BankMatchWorkspace {
  userId: string;
  currency: string;
  movements: { transactionId: string; date: string; reference: string; debit: string; credit: string }[];
  ledger: { id: string; date: string; reference: string; amount: string; source: string; legacyMatched: boolean }[];
  ledgerTruncated: boolean;
  history: BankMatchEvent[];
  suggestions: { transactionId: string; ledgerId: string }[];
}

@Injectable({ providedIn: 'root' })
export class AccountingApiService extends ApiClient {
  bankAccounts() {
    return this.http.get<AccountingBankAccount[]>(`${this.base}/accounting/bank-accounts`);
  }

  createBankAccount(body: {branchId:string;name:string;currency:string;glAccountId:string}) {
    return this.http.post<AccountingBankAccount>(`${this.base}/accounting/bank-accounts`,body);
  }

  operationalExpenses() {
    return this.http.get<AccountingOperationalExpense[]>(`${this.base}/accounting/operational-expenses`);
  }

  createOperationalExpense(body: Record<string,unknown>) {
    return this.http.post<AccountingOperationalExpense>(`${this.base}/accounting/operational-expenses`,body);
  }

  payOperationalExpenseFromBank(expenseId:string,body:{bankAccountId:string;businessDate:string;idempotencyKey:string}) {
    return this.http.post<unknown>(`${this.base}/accounting/operational-expenses/${expenseId}/bank-payment`,body);
  }

  payrollPayables() {
    return this.http.get<AccountingPayrollPayable[]>(`${this.base}/accounting/payroll-payables`);
  }

  payPayrollFromBank(periodId:string,body:{bankAccountId:string;businessDate:string;idempotencyKey:string}) {
    return this.http.post<unknown>(`${this.base}/accounting/payroll-periods/${periodId}/bank-payment`,body);
  }

  bankStatementMatches(statementId: string) {
    return this.http.get<BankMatchWorkspace>(`${this.base}/accounting/bank-statements/${statementId}/matches`);
  }

  bankStatementMatchCommand(statementId: string, endpoint: 'matches' | 'decisions', command: Record<string, unknown>) {
    return this.http.post<{ id: string; replayed: boolean }>(
      `${this.base}/accounting/bank-statements/${statementId}/${endpoint}`, command);
  }

  integralBankStatements(bankAccountId: string) {
    return this.http.get<{available: boolean; statements: BankStatementSummary[]}>(`${this.base}/accounting/bank-statements`,
      { params: { bankAccountId } });
  }

  importIntegralBankStatement(body: {
    bankAccountId: string; csv: string; from: string; to: string;
    opening: string; closing: string; delimiter: string; columns: Record<string, string>;
  }) {
    return this.http.post<{id: string; replayed: boolean}>(`${this.base}/accounting/bank-statements`, body);
  }

  bankReconciliations(bankAccountId:string) {
    return this.http.get<AccountingBankReconciliation[]>(`${this.base}/accounting/bank-reconciliations`,
      {params:{bankAccountId}});
  }

  createBankReconciliation(body:{bankAccountId:string;statementDate:string;statementBalance:string}) {
    return this.http.post<AccountingBankReconciliation>(`${this.base}/accounting/bank-reconciliations`,body);
  }

  matchBankMovement(id:string,body:{journalLineId:string;bankDate:string;bankReference:string}) {
    return this.http.post<AccountingBankReconciliation>(`${this.base}/accounting/bank-reconciliations/${id}/matches`,body);
  }

  unmatchBankMovement(id:string,journalLineId:string) {
    return this.http.delete<AccountingBankReconciliation>(
      `${this.base}/accounting/bank-reconciliations/${id}/matches/${journalLineId}`);
  }

  closeBankReconciliation(id:string) {
    return this.http.post<AccountingBankReconciliation>(`${this.base}/accounting/bank-reconciliations/${id}/close`,{});
  }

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

  deleteAccount(accountId: string) {
    return this.http.delete<{ deleted: boolean; id: string }>(
      `${this.base}/accounting/accounts/${accountId}`
    );
  }

  settings() {
    return this.http.get<AccountingSettingsView>(`${this.base}/accounting/settings`);
  }

  initializeSettings(body: Record<string, unknown>) {
    return this.http.post<AccountingSettings>(`${this.base}/accounting/settings/initialize`, body);
  }

  updateSettings(body: Record<string, unknown>) {
    return this.http.put<AccountingSettings>(`${this.base}/accounting/settings`, body);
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

  // --- Diario general (139) -------------------------------------------------

  softClosePeriod(periodId: string, reason: string) {
    return this.http.post<{ id: string; status: string }>(`${this.base}/accounting/periods/${periodId}/soft-close`, { reason });
  }

  softReopenPeriod(periodId: string, reason: string) {
    return this.http.post<{ id: string; status: string }>(`${this.base}/accounting/periods/${periodId}/soft-reopen`, { reason });
  }

  journalBook(params: { from: string; to: string; currency?: string; entryType?: string; sourceModule?: string; page?: number; limit?: number }) {
    return this.http.get<JournalBook>(`${this.base}/accounting/journal`, {
      params: this.optionalParams(Object.fromEntries(Object.entries(params).map(([key, value]) => [key, value === undefined ? undefined : String(value)])))
    });
  }

  generalLedger(params: { accountId: string; from: string; to: string; currency?: string }) {
    return this.http.get<GeneralLedger>(`${this.base}/accounting/ledger`, { params: this.optionalParams(params) });
  }

  manualEntries(filters: Record<string, string | null | undefined> = {}) {
    return this.http.get<ManualEntry[]>(`${this.base}/accounting/journal-entries`, { params: this.optionalParams(filters) });
  }

  manualEntry(manualEntryId: string) {
    return this.http.get<ManualEntry>(`${this.base}/accounting/journal-entries/${manualEntryId}`);
  }

  createManualEntry(body: Record<string, unknown>, idempotencyKey: string) {
    return this.http.post<ManualEntry>(`${this.base}/accounting/journal-entries`, body, {
      headers: { 'Idempotency-Key': idempotencyKey }
    });
  }

  updateManualEntry(manualEntryId: string, body: Record<string, unknown>) {
    return this.http.put<ManualEntry>(`${this.base}/accounting/journal-entries/${manualEntryId}`, body);
  }

  postManualEntry(manualEntryId: string) {
    return this.http.post<ManualEntry>(`${this.base}/accounting/journal-entries/${manualEntryId}/post`, {});
  }

  cancelManualEntry(manualEntryId: string, reason: string) {
    return this.http.post<ManualEntry>(`${this.base}/accounting/journal-entries/${manualEntryId}/cancel`, { reason });
  }

  /** Pide el reverso: queda pendiente hasta que otra persona lo decida. */
  requestManualReversal(manualEntryId: string, reason: string, accountingDate?: string) {
    return this.http.post<ManualReversalRequest>(
      `${this.base}/accounting/journal-entries/${manualEntryId}/reverse`,
      accountingDate ? { reason, accountingDate } : { reason }
    );
  }

  manualReversalRequests(status?: ManualReversalRequest['status']) {
    const params = status ? `?status=${status}` : '';
    return this.http.get<ManualReversalRequest[]>(`${this.base}/accounting/manual-reversal-requests${params}`);
  }

  approveManualReversal(requestId: string) {
    return this.http.post<ManualReversalRequest>(
      `${this.base}/accounting/manual-reversal-requests/${requestId}/approve`, {});
  }

  rejectManualReversal(requestId: string, reason: string) {
    return this.http.post<ManualReversalRequest>(
      `${this.base}/accounting/manual-reversal-requests/${requestId}/reject`, { reason });
  }

  // --- Cartera devengada (140) ------------------------------------------------

  loanPolicy() {
    return this.http.get<LoanPolicyView>(`${this.base}/accounting/loan-policy`);
  }

  saveLoanPolicy(body: Record<string, unknown>) {
    return this.http.put<unknown>(`${this.base}/accounting/loan-policy`, body);
  }

  saveCreditLossPolicy(body: Record<string, unknown>) {
    return this.http.put<unknown>(`${this.base}/accounting/credit-loss-policy`, body);
  }

  loanAccountingRuns() {
    return this.http.get<LoanAccountingRun[]>(`${this.base}/accounting/loan-accounting/runs`);
  }

  startAccrualRun() {
    return this.http.post<LoanAccountingRun>(`${this.base}/accounting/loan-accounting/accrual-runs`, {});
  }

  startProvisionRun() {
    return this.http.post<LoanAccountingRun>(`${this.base}/accounting/loan-accounting/provision-runs`, {});
  }

  syncLoan(loanId: string) {
    return this.http.post<unknown>(`${this.base}/accounting/loans/${loanId}/accounting-sync`, {});
  }

  chargeOffs(filters: Record<string, string | null | undefined> = {}) {
    return this.http.get<LoanChargeOff[]>(`${this.base}/accounting/charge-offs`, { params: this.optionalParams(filters) });
  }

  requestChargeOff(loanId: string, reason: string) {
    return this.http.post<LoanChargeOff>(`${this.base}/accounting/charge-offs`, { loanId, reason });
  }

  approveChargeOff(chargeOffId: string, reason: string) {
    return this.http.post<LoanChargeOff>(`${this.base}/accounting/charge-offs/${chargeOffId}/approve`, { reason });
  }

  rejectChargeOff(chargeOffId: string, reason: string) {
    return this.http.post<LoanChargeOff>(`${this.base}/accounting/charge-offs/${chargeOffId}/reject`, { reason });
  }

  portfolioReconciliation() {
    return this.http.get<PortfolioReconciliation>(`${this.base}/accounting/reports/portfolio-reconciliation`);
  }

  portfolioReconciliationLoans(component?: string) {
    return this.http.get<{ currency: string; asOf: string; rows: PortfolioReconciliationLoanRow[] }>(
      `${this.base}/accounting/reports/portfolio-reconciliation/loans`,
      { params: this.optionalParams({ component }) }
    );
  }

  portfolioReconciliationLoan(loanId: string) {
    return this.http.get<PortfolioLoanDetail>(`${this.base}/accounting/reports/portfolio-reconciliation/loans/${loanId}`);
  }
}
