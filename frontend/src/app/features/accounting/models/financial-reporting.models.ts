/** Estados financieros (143): contrato HTTP. Los importes llegan como texto decimal exacto. */

export type FinancialStatementCode =
  | 'BALANCE_SHEET' | 'INCOME_STATEMENT' | 'EQUITY_CHANGES' | 'CASH_FLOW'
  | 'TRIAL_BALANCE' | 'JOURNAL' | 'GENERAL_LEDGER' | 'PORTFOLIO_SUBLEDGER';

export interface FinancialValidation {
  code: string;
  severity: 'ERROR' | 'WARNING';
  message: string;
  column?: string;
}

export interface FinancialColumn {
  key: string;
  label: string;
}

export interface FinancialRow {
  kind: 'LINE' | 'UNMAPPED' | 'SYNTHETIC' | 'SECTION_TOTAL' | 'TOTAL';
  section: string;
  lineId: string | null;
  lineKey: string | null;
  label: string;
  amounts: Record<string, string>;
}

export interface FinancialStatement {
  statement: FinancialStatementCode;
  from: string;
  to: string;
  comparative: { from: string; to: string } | null;
  currency: string;
  source: string;
  columns?: FinancialColumn[];
  rows: Array<Record<string, any>>;
  totals?: Record<string, any>;
  validations: FinancialValidation[];
  accounts?: Array<Record<string, any>>;
  total?: number;
  openingBalance?: string;
}

export interface FinancialLineAccounts {
  line: { id: string; label: string };
  columns?: FinancialColumn[];
  accounts: Array<{ accountId: string; accountCode: string; accountName: string; amounts: Record<string, string> }>;
}

export interface FinancialAccountLine {
  lineId: string;
  entryId: string;
  entryNumber: string;
  date: string;
  description: string;
  operationType: string;
  entryStatus: string;
  reversalOfEntryId: string | null;
  branchName: string | null;
  debit: string;
  credit: string;
  source: { kind: string; label: string; loanId?: string; manualEntryId?: string } | null;
}

export interface FinancialAccountLines {
  account: { id: string; code: string; name: string; accountType: string };
  rows: FinancialAccountLine[];
  total: number;
}

export interface FinancialReportingConfiguration {
  lines: Array<{ id: string; statement: string; lineKey: string; label: string; section: string; sortOrder: number }>;
  mappings: Array<{ id: string; statement: string; accountId: string; accountCode: string; accountName: string; reportLineId: string }>;
  cashFlowRules: Array<{ id: string; reportLineId: string; accountCode: string | null; roleCode: string | null;
    operationType: string | null; accountType: string | null }>;
  cashEquivalents: Array<{ id: string; accountCode: string | null; roleCode: string | null }>;
  unmapped: Record<string, Array<{ accountId: string; code: string; name: string; accountType: string }>>;
}
