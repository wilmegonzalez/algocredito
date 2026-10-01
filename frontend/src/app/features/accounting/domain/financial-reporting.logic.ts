import type { FinancialStatementCode, FinancialValidation } from '../models/financial-reporting.models';

/** Presentación de los estados financieros: el frontend no calcula importes. */

export const FINANCIAL_STATEMENTS: Array<{ code: FinancialStatementCode; label: string; kind: 'POINT' | 'RANGE' }> = [
  { code: 'BALANCE_SHEET', label: 'Estado de situación financiera', kind: 'POINT' },
  { code: 'INCOME_STATEMENT', label: 'Estado de resultados', kind: 'RANGE' },
  { code: 'EQUITY_CHANGES', label: 'Cambios en el patrimonio', kind: 'RANGE' },
  { code: 'CASH_FLOW', label: 'Flujo de efectivo', kind: 'RANGE' },
  { code: 'TRIAL_BALANCE', label: 'Balance de comprobación', kind: 'RANGE' },
  { code: 'JOURNAL', label: 'Libro diario', kind: 'RANGE' },
  { code: 'GENERAL_LEDGER', label: 'Libro mayor', kind: 'RANGE' },
  { code: 'PORTFOLIO_SUBLEDGER', label: 'Auxiliar de cartera', kind: 'POINT' }
];

export const DRILLABLE: ReadonlySet<FinancialStatementCode> = new Set(['BALANCE_SHEET', 'INCOME_STATEMENT', 'CASH_FLOW']);

/** Identificador de línea para el drill-down: la línea mapeada o el grupo sin mapear de su sección. */
export function drillLineId(row: { kind: string; lineId: string | null; section: string }): string | null {
  if (row.lineId) return row.lineId;
  if (row.kind === 'UNMAPPED') return `UNMAPPED-${row.section}`;
  return null;
}

export function validationTone(validations: readonly FinancialValidation[]): 'success' | 'warning' | 'danger' {
  if (validations.some((item) => item.severity === 'ERROR')) return 'danger';
  return validations.length ? 'warning' : 'success';
}

/** Ruta de la operación original de una línea de diario, si la pantalla existe. */
export function sourceRoute(source: { kind: string; loanId?: string } | null | undefined): string[] | null {
  if (source?.loanId) return ['/loans', source.loanId];
  return null;
}

export function isNegative(amount: string | null | undefined): boolean {
  return typeof amount === 'string' && amount.startsWith('-');
}
