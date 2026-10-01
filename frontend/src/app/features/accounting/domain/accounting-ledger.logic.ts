import type {
  AccountingTrialBalanceNode,
  FeeTreatment,
  ProductChargeCategory
} from '../models/accounting.models';

/*
 * Diario general (139) y cartera devengada (140): etiquetas y cálculo de
 * presentación. Ninguna cifra contable se decide aquí: los totales de un
 * borrador solo ayudan a quien lo prepara a verlo cuadrar antes de enviarlo,
 * y la base vuelve a comprobarlo al asentar.
 */

const JOURNAL_ENTRY_TYPE_LABELS: Readonly<Record<string, string>> = {
  OPERATIONAL: 'Operativo', MANUAL: 'Manual', OPENING_BALANCE: 'Apertura', REVERSAL: 'Reverso', CHECKPOINT: 'Constancia', CLOSING: 'Cierre'
};
export const journalEntryTypeLabel = (type: string) => JOURNAL_ENTRY_TYPE_LABELS[type] ?? type;

const SOURCE_MODULE_LABELS: Readonly<Record<string, string>> = {
  PAYMENTS: 'Cobros', LOANS: 'Préstamos', CASH: 'Caja', PAYROLL: 'Nómina', ACCOUNTING: 'Contabilidad', OTHER: 'Otro'
};
export const sourceModuleLabel = (module: string) => SOURCE_MODULE_LABELS[module] ?? module;

const MANUAL_STATUS_LABELS: Readonly<Record<string, string>> = {
  DRAFT: 'Borrador', POSTED: 'Asentado', CANCELED: 'Anulado'
};
export const manualEntryStatusLabel = (status: string) => MANUAL_STATUS_LABELS[status] ?? status;

const PERIOD_STATUS_LABELS: Readonly<Record<string, string>> = {
  OPEN: 'Abierto', SOFT_CLOSED: 'Cierre blando', CLOSING: 'En cierre', CLOSED: 'Cerrado', REOPENED: 'Reabierto'
};
export const accountingPeriodStatusLabel = (status: string) => PERIOD_STATUS_LABELS[status] ?? status;

const FEE_TREATMENT_LABELS: Readonly<Record<FeeTreatment, string>> = {
  IMMEDIATE_INCOME: 'Ingreso al reconocerse',
  EFFECTIVE_INTEREST: 'Diferida por interés efectivo',
  RECEIVABLE: 'Reembolso de gasto (sin ingreso)',
  PASS_THROUGH: 'Por cuenta de terceros',
  TAX: 'Impuesto por pagar'
};
export const feeTreatmentLabel = (treatment: string) => FEE_TREATMENT_LABELS[treatment as FeeTreatment] ?? treatment;

const CHARGE_CATEGORY_LABELS: Readonly<Record<ProductChargeCategory | 'INTEREST' | 'LATE_FEE', string>> = {
  INTEREST: 'Interés', LATE_FEE: 'Mora', ORIGINATION_FEE: 'Comisión de originación', SERVICE_FEE: 'Comisión de servicio',
  LEGAL_FEE: 'Gastos legales', INSURANCE: 'Seguro', TAX: 'Impuesto', OTHER: 'Otro cargo'
};
export const chargeCategoryLabel = (category: string) =>
  CHARGE_CATEGORY_LABELS[category as ProductChargeCategory] ?? category;

const PORTFOLIO_COMPONENT_LABELS: Readonly<Record<string, string>> = {
  PRINCIPAL: 'Capital', INTEREST: 'Intereses por cobrar', LATE_FEE: 'Mora por cobrar', FEES: 'Otros cargos por cobrar'
};
export const portfolioComponentLabel = (component: string) => PORTFOLIO_COMPONENT_LABELS[component] ?? component;

const ADJUSTMENT_KIND_LABELS: Readonly<Record<string, string>> = {
  INTEREST_ACCRUAL: 'Devengo de interés', LATE_FEE_ACCRUAL: 'Devengo de mora', FEE_RECOGNITION: 'Reconocimiento de cargos',
  FEE_AMORTIZATION: 'Amortización de comisiones', CAPITALIZATION_REALIZATION: 'Realización de lo capitalizado',
  CREDIT_LOSS_PROVISION: 'Provisión'
};
export const adjustmentKindLabel = (kind: string) => ADJUSTMENT_KIND_LABELS[kind] ?? kind;

export const recognitionBasisLabel = (basis: string) =>
  basis === 'CASH' ? 'Base de efectivo: al cobrarse' : 'Base devengada: al devengarse';
export const accrualMethodLabel = (method: string) =>
  method === 'DUE_DATE' ? 'Al vencer cada cuota' : 'Diario, dentro del período de cada cuota';

/** Centavos exactos de un texto decimal; vacío o inválido cuenta como cero. */
export function toCents(value: string | number | null | undefined): number {
  const text = String(value ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d{0,2})?$/.test(text)) return 0;
  const [whole, decimals = ''] = text.split('.');
  return Number(whole) * 100 + Number(decimals.padEnd(2, '0'));
}

export const centsText = (cents: number) =>
  `${cents < 0 ? '-' : ''}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;

export interface ManualLineDraft {
  accountId: string;
  debit: string;
  credit: string;
  description: string;
}

export const newManualLine = (): ManualLineDraft => ({ accountId: '', debit: '', credit: '', description: '' });

/** Totales del borrador en pantalla: débitos, créditos y si cuadra. */
export function manualLinesTotals(lines: readonly ManualLineDraft[]) {
  const debit = lines.reduce((total, line) => total + toCents(line.debit), 0);
  const credit = lines.reduce((total, line) => total + toCents(line.credit), 0);
  return { debit: centsText(debit), credit: centsText(credit), difference: centsText(debit - credit), balanced: debit === credit && debit > 0 };
}

/**
 * Lo que impide enviar el borrador tal como está. Cuadrar no se exige para
 * guardarlo (un borrador puede quedar a medias); sí para asentarlo.
 */
export function manualLinesProblem(lines: readonly ManualLineDraft[]): string | null {
  if (lines.length < 2) return 'Un asiento necesita al menos dos líneas.';
  for (const [index, line] of lines.entries()) {
    if (!line.accountId) return `La línea ${index + 1} no tiene cuenta.`;
    const debit = toCents(line.debit);
    const credit = toCents(line.credit);
    if ((debit > 0) === (credit > 0)) return `La línea ${index + 1} lleva un débito o un crédito, no ambos ni ninguno.`;
  }
  return null;
}

export interface TrialBalanceTreeRow {
  node: AccountingTrialBalanceNode;
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
}

/**
 * El balance de comprobación como árbol visible: cada grupo con sus
 * subcuentas debajo, plegables. Las cifras las trae el backend acumuladas.
 */
export function trialBalanceTree(
  nodes: readonly AccountingTrialBalanceNode[],
  collapsed: ReadonlySet<string>,
  currency: string | null
): TrialBalanceTreeRow[] {
  const visible = nodes.filter((node) => !currency || node.currency === currency);
  const byParent = new Map<string | null, AccountingTrialBalanceNode[]>();
  const ids = new Set(visible.map((node) => node.accountId));
  for (const node of visible) {
    const parent = node.parentId && ids.has(node.parentId) ? node.parentId : null;
    const list = byParent.get(parent) ?? [];
    list.push(node);
    byParent.set(parent, list);
  }
  const rows: TrialBalanceTreeRow[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const node of (byParent.get(parent) ?? []).sort((a, b) => a.accountCode.localeCompare(b.accountCode))) {
      const hasChildren = (byParent.get(node.accountId) ?? []).length > 0;
      const isCollapsed = collapsed.has(node.accountId);
      rows.push({ node, depth, hasChildren, collapsed: isCollapsed });
      if (hasChildren && !isCollapsed) walk(node.accountId, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}
