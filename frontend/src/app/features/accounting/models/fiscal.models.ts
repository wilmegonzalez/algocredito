/** Capa fiscal dominicana (142): tipos del contrato HTTP. */

export type FiscalIssuerMode = 'NONE' | 'NCF' | 'ECF' | 'MIXED';
export type Ir2StatementProfile = 'A1_B1' | 'A2_B2';
export type FiscalReportCode = '606' | '607' | '608' | '609';
export type FiscalChargeCategory =
  | 'INTEREST' | 'LATE_FEE' | 'ORIGINATION_FEE' | 'SERVICE_FEE' | 'LEGAL_FEE' | 'INSURANCE' | 'OTHER';

export interface FiscalTaxProfile {
  id: string;
  version: number;
  status: 'ACTIVE' | 'SUPERSEDED';
  effectiveFrom: string;
  taxpayerKind: 'PERSON' | 'COMPANY';
  taxpayerIdType: 'RNC' | 'CEDULA';
  taxpayerId: string;
  legalName: string;
  economicActivityCode: string | null;
  economicActivity: string;
  sector: string;
  taxRegime: 'ORDINARY' | 'RST' | 'SPECIAL';
  incomeTaxForm: 'IR1' | 'IR2';
  ir2StatementProfile: Ir2StatementProfile | null;
  fiscalIssuerMode: FiscalIssuerMode;
  itbisRegistered: boolean;
  consumerIdThreshold: string;
  fiscalYearEndMonth: number;
  changeReason: string;
  createdAt: string;
}

export interface FiscalTaxCode {
  id: string;
  code: string;
  version: number;
  status: 'ACTIVE' | 'SUPERSEDED';
  effectiveFrom: string;
  taxKind: 'ITBIS' | 'ISR' | 'ISC' | 'OTHER';
  treatment: 'TAXABLE' | 'EXEMPT' | 'NOT_SUBJECT' | 'WITHHOLDING';
  rate: string;
  appliesTo: 'SALE' | 'PURCHASE' | 'BOTH';
  description: string;
  legalBasis: string | null;
  isDefault: boolean;
}

export interface FiscalChargeRule {
  id: string;
  chargeCategory: FiscalChargeCategory;
  version: number;
  status: 'ACTIVE' | 'SUPERSEDED';
  taxCode: string;
  itemKind: 'GOODS' | 'SERVICES';
  incomeType: string;
}

export interface FiscalSequence {
  id: string;
  documentType: string;
  rangeFrom: string;
  rangeTo: string;
  nextNumber: string;
  validUntil: string | null;
  authorizationReference: string;
  status: 'ACTIVE' | 'CLOSED';
  remaining: string;
}

export interface FiscalDocumentTypeInfo {
  code: string;
  series: 'B' | 'E';
  name: string;
  issuer: 'SELLER' | 'BUYER';
  kind: string;
  requiresCounterpartyId: boolean;
  equivalent: string;
}

export interface FiscalOverview {
  organization: { entityType: string; taxIdType: string | null; taxId: string | null; legalName: string | null; identityDeclared: boolean };
  profile: FiscalTaxProfile | null;
  profileHistory: FiscalTaxProfile[];
  taxCodes: FiscalTaxCode[];
  chargeRules: FiscalChargeRule[];
  unclassifiedCategories: FiscalChargeCategory[];
  taxAccounts: Array<{ id: string; purpose: string; accountId: string; accountCode: string; accountName: string; status: string }>;
  sequences: FiscalSequence[];
  documentTypes: FiscalDocumentTypeInfo[];
}

export interface FiscalDocumentLine {
  lineNumber: number;
  description: string;
  itemKind: 'GOODS' | 'SERVICES';
  chargeCategory: FiscalChargeCategory | null;
  taxCode: string;
  treatment: string;
  rate: string;
  baseAmount: string;
  itbisAmount: string;
}

export interface FiscalDocument {
  id: string;
  branchId: string;
  direction: 'ISSUED' | 'RECEIVED';
  documentType: string;
  documentKind: string;
  ncf: string;
  issueDate: string;
  currency: string;
  counterpartyIdType: string;
  counterpartyTaxId: string | null;
  counterpartyName: string | null;
  subtotal: string;
  itbisAmount: string;
  itbisWithheld: string;
  isrWithheld: string;
  totalAmount: string;
  status: 'VALID' | 'VOIDED';
  voidReasonCode: string | null;
  voidDate: string | null;
  modifiedNcf: string | null;
  ecfStatus: string;
  sourceType: 'payment' | 'operational_expense' | 'manual';
  sourceId: string | null;
  journalEntryId: string | null;
  journalEntryNumber: string | null;
  lines?: FiscalDocumentLine[];
}

export interface FiscalValidationIssue {
  severity: 'ERROR' | 'WARNING';
  code: string;
  message: string;
  documentId?: string;
  ncf?: string;
}

export interface FiscalValidation {
  errorCount: number;
  warningCount: number;
  issues: FiscalValidationIssue[];
}

export interface FiscalExport {
  id: string;
  report: FiscalReportCode | 'IR2';
  period: string;
  version: number;
  status: 'GENERATED' | 'FILED' | 'SUPERSEDED';
  contentSha256: string;
  generatedAt: string;
  filedAt: string | null;
  filingReference: string | null;
}

export interface FiscalReportPreview {
  report: FiscalReportCode;
  period: string;
  rows: string[][];
  totals: Record<string, string | number>;
  validation: FiscalValidation;
  exports: FiscalExport[];
}

export interface Ir2Line {
  id: string;
  fiscalYear: number;
  statementProfile: Ir2StatementProfile;
  annex: string;
  lineCode: string;
  description: string;
  section: string;
  sortOrder: number;
}

export interface Ir2Configuration {
  lines: Ir2Line[];
  mappings: Array<{ id: string; statementProfile: string; accountId: string; accountCode: string; accountName: string; ir2LineId: string }>;
  adjustments: Array<{ id: string; kind: string; direction: 'POSITIVE' | 'NEGATIVE'; amount: string; description: string; status: string }>;
  depreciation: Array<{ id: string; assetReference: string; assetDescription: string; dgiiCategory: number;
    bookDepreciation: string; fiscalDepreciation: string; difference: string; status: string }>;
  nondeductible: Array<{ id: string; accountCode: string; version: number; status: string; percent: string; reason: string }>;
}

export interface Ir2Report {
  year: number;
  statementProfile: Ir2StatementProfile;
  from: string;
  to: string;
  rows: Array<{ ir2LineId: string; annex: string; lineCode: string; description: string; section: string;
    bookAmount: string; fiscalAdjustment: string; fiscalAmount: string }>;
  unmapped: Array<{ accountId: string; accountCode: string; accountName: string; balance: string }>;
  bookResult: string;
  positiveAdjustments: string;
  negativeAdjustments: string;
  taxableIncome: string;
  balanceCheck: string;
  validation: FiscalValidation;
}

export interface SalesReconciliation {
  period: string;
  paymentsWithoutDocument: Array<{ paymentId: string; receiptNumber: string; date: string; nonPrincipal: string }>;
  documentsWithVoidedSource: Array<{ documentId: string; ncf: string; paymentId: string; receiptNumber: string }>;
  documents: Array<{ documentId: string; ncf: string; documentAmount: string; ledgerAmount: string; difference: string;
    explanation: string | null; journalEntryId: string }>;
  categories: Array<{ category: string; treatment: string; base: string; itbis: string }>;
  ledgerIncome: Array<{ role: string; ledgerIncome: string }>;
  summary: { paymentsWithoutDocument: number; documentsWithVoidedSource: number; unexplainedDifferences: number; reconciled: boolean };
}

export interface PurchasesReconciliation {
  period: string;
  expensesWithoutDocument: Array<{ expenseId: string; date: string; description: string; baseAmount: string; taxAmount: string }>;
  documentsWithoutExpense: Array<{ documentId: string; ncf: string; counterpartyTaxId: string | null; subtotal: string; itbisAmount: string }>;
  fiscal: { invoiced: string; itbis: string; withheld: string; linkedInvoiced: string };
  ledger: { expense: string; tax: string };
  expenseDifference: string;
  summary: { expensesWithoutDocument: number; documentsWithoutExpense: number; reconciled: boolean };
}

export interface ItbisReconciliation {
  period: string;
  rows: Array<{ purpose: string; accounts: string[]; mapped: boolean; fiscalAmount: string; ledgerAmount: string; difference: string }>;
  summary: { unmapped: number; differences: number; reconciled: boolean };
}

export interface Ir2Reconciliation {
  year: number;
  sections: Array<{ section: string; ledgerAmount: string; ir2BookAmount: string; difference: string }>;
  unmapped: Array<{ accountCode: string; accountName: string; balance: string }>;
  ledgerResult: string;
  bookResult: string;
  taxableIncome: string;
  summary: { reconciled: boolean };
}
