import type { FiscalChargeCategory, FiscalValidation } from '../models/fiscal.models';

/**
 * Capa fiscal (142), presentación. El frontend no decide tratamiento, montos
 * ni formatos: solo nombra lo que el backend calculó.
 */

export const FISCAL_CHARGE_CATEGORY_LABELS: Record<FiscalChargeCategory, string> = {
  INTEREST: 'Intereses', LATE_FEE: 'Mora', ORIGINATION_FEE: 'Comisión de originación', SERVICE_FEE: 'Comisión por servicio',
  LEGAL_FEE: 'Gastos legales', INSURANCE: 'Seguro', OTHER: 'Otros cargos'
};
export const FISCAL_CHARGE_CATEGORIES = Object.keys(FISCAL_CHARGE_CATEGORY_LABELS) as FiscalChargeCategory[];

export const TAX_TREATMENT_LABELS: Record<string, string> = {
  TAXABLE: 'Gravado', EXEMPT: 'Exento', NOT_SUBJECT: 'No sujeto', WITHHOLDING: 'Retención'
};

/** Códigos técnicos tributarios: conservar como valores de API, mostrar nombres. */
export const TAX_CODE_LABELS: Record<string, string> = {
  FINANCIAL_INTEREST_EXEMPT_ITBIS: 'Intereses financieros exentos de ITBIS',
  ISR_WITHHOLDING_10: 'Retención de ISR del 10 %',
  ISR_WITHHOLDING_27: 'Retención de ISR del 27 %',
  ITBIS_16: 'ITBIS gravado al 16 %', ITBIS_18: 'ITBIS gravado al 18 %',
  ITBIS_EXEMPT: 'ITBIS exento', ITBIS_NOT_SUBJECT: 'Operación no sujeta a ITBIS',
  ITBIS_WITHHOLDING_30: 'Retención del 30 % del ITBIS',
  ITBIS_WITHHOLDING_100: 'Retención del 100 % del ITBIS'
};

export const TAX_APPLIES_TO_LABELS: Record<string, string> = {
  SALE: 'Ventas', PURCHASE: 'Compras', BOTH: 'Ventas y compras'
};

export const FISCAL_STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Vigente', INACTIVE: 'Inactivo', SUPERSEDED: 'Reemplazado', EXHAUSTED: 'Agotado', EXPIRED: 'Vencido',
  GENERATED: 'Generado', FILED: 'Presentado',
  VALID: 'Válido', VOIDED: 'Anulado', OPEN: 'Abierto', CLOSED: 'Cerrado',
  PENDING: 'Pendiente', RECONCILED: 'Conciliado', PARTIAL: 'Parcial',
  NOT_SENT: 'Sin transmitir', NOT_APPLICABLE: 'No aplica',
  ASSET: 'Activo', LIABILITY: 'Pasivo', EQUITY: 'Patrimonio', INCOME: 'Ingreso',
  COST: 'Costo', EXPENSE: 'Gasto', RNC: 'RNC', CEDULA: 'Cédula',
  IR1: 'Formulario IR-1', IR2: 'Formulario IR-2',
  payment: 'Cobro', operational_expense: 'Gasto operativo', manual: 'Registro manual'
};

export const FISCAL_DOCUMENT_TYPE_LABELS: Record<string, string> = {
  B01: 'Factura de crédito fiscal', B02: 'Factura de consumo', B03: 'Nota de débito',
  B04: 'Nota de crédito', B14: 'Comprobante de regímenes especiales',
  B15: 'Comprobante gubernamental', E31: 'e-CF de crédito fiscal',
  E32: 'e-CF de consumo', E33: 'e-CF nota de débito', E34: 'e-CF nota de crédito',
  E44: 'e-CF de regímenes especiales', E45: 'e-CF gubernamental'
};

export function fiscalValueLabel(value: string | null | undefined): string {
  if (!value) return '—';
  return FISCAL_STATUS_LABELS[value] ?? value.replaceAll('_', ' ').toLocaleLowerCase('es-DO')
    .replace(/^\p{L}/u, (letter) => letter.toLocaleUpperCase('es-DO'));
}

export function taxCodeLabel(code: string | null | undefined): string {
  if (!code) return '—';
  return TAX_CODE_LABELS[code] ?? fiscalValueLabel(code);
}

export function legalBasisLabel(value: string | null | undefined): string {
  if (!value) return '—';
  return value.replace(/\bart\./gi, 'artículo').replace(/\barts\./gi, 'artículos');
}

export const ISSUER_MODE_LABELS: Record<string, string> = {
  NONE: 'No emite comprobantes', NCF: 'NCF (serie B)', ECF: 'e-CF (serie E)', MIXED: 'NCF y e-CF (transición)'
};

export const IR2_PROFILE_LABELS: Record<string, string> = {
  A1_B1: 'Anexos A1/B1 (general)', A2_B2: 'Anexos A2/B2 (entidades financieras)'
};

/** Tipos de ingreso del 607. */
export const INCOME_TYPES: Array<[string, string]> = [
  ['01', 'Ingresos por operaciones (no financieros)'], ['02', 'Ingresos financieros'],
  ['03', 'Ingresos extraordinarios'], ['04', 'Ingresos por arrendamientos'],
  ['05', 'Ingresos por venta de activo depreciable'], ['06', 'Otros ingresos']
];
export const INCOME_TYPE_LABELS = Object.fromEntries(INCOME_TYPES) as Record<string, string>;

/** Tipos de bienes y servicios comprados del 606. */
export const EXPENSE_TYPES: Array<[string, string]> = [
  ['01', 'Gastos de personal'], ['02', 'Gastos por trabajos, suministros y servicios'], ['03', 'Arrendamientos'],
  ['04', 'Gastos de activos fijos'], ['05', 'Gastos de representación'], ['06', 'Otras deducciones admitidas'],
  ['07', 'Gastos financieros'], ['08', 'Gastos extraordinarios'], ['09', 'Compras y gastos del costo de venta'],
  ['10', 'Adquisiciones de activos'], ['11', 'Gastos de seguros']
];

/** Tipos de anulación del 608. */
export const VOID_REASONS: Array<[string, string]> = [
  ['01', 'Deterioro de factura preimpresa'], ['02', 'Errores de impresión (factura preimpresa)'],
  ['03', 'Impresión defectuosa'], ['04', 'Corrección de la información'], ['05', 'Cambio de productos'],
  ['06', 'Devolución de productos'], ['07', 'Omisión de productos'], ['08', 'Errores en secuencia de NCF'],
  ['09', 'Por cese de operaciones'], ['10', 'Pérdida o hurto de talonarios']
];

export const TAX_ACCOUNT_PURPOSE_LABELS: Record<string, string> = {
  ITBIS_OUTPUT: 'ITBIS facturado (por pagar)', ITBIS_INPUT: 'ITBIS en compras (adelantado)',
  ITBIS_WITHHELD_BY_US: 'ITBIS retenido a proveedores', ISR_WITHHELD_BY_US: 'ISR retenido a proveedores',
  ITBIS_WITHHELD_BY_THIRD: 'ITBIS que nos retuvieron', ISR_WITHHELD_BY_THIRD: 'ISR que nos retuvieron'
};

export const FISCAL_REPORT_LABELS: Record<string, string> = {
  '606': '606 · Compras de bienes y servicios', '607': '607 · Ventas de bienes y servicios',
  '608': '608 · Comprobantes anulados', '609': '609 · Pagos al exterior', IR2: 'IR-2 · Declaración jurada anual'
};

/** Período DGII (AAAAMM) de una fecha AAAA-MM-DD. */
export function fiscalPeriodOf(date: string): string {
  return /^\d{4}-\d{2}/.test(date) ? date.slice(0, 4) + date.slice(5, 7) : '';
}

/** Primer y último día de un período AAAAMM. */
export function fiscalPeriodRange(period: string): { from: string; to: string } | null {
  if (!/^\d{4}(0[1-9]|1[0-2])$/.test(period)) return null;
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(4));
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prefix = `${period.slice(0, 4)}-${period.slice(4)}`;
  return { from: `${prefix}-01`, to: `${prefix}-${String(last).padStart(2, '0')}` };
}

/** Resumen de una validación: bloquea si hay errores. */
export function validationSummary(validation: FiscalValidation | null | undefined): { tone: 'success' | 'warning' | 'danger'; text: string } {
  if (!validation) return { tone: 'warning', text: 'Sin validar' };
  if (validation.errorCount) {
    return { tone: 'danger', text: `${validation.errorCount} error(es): corrígelos antes de exportar` };
  }
  if (validation.warningCount) return { tone: 'warning', text: `Sin errores · ${validation.warningCount} advertencia(s)` };
  return { tone: 'success', text: 'Sin errores ni advertencias' };
}

export function ecfStatusLabel(status: string): string {
  return status === 'NOT_SENT' ? 'e-CF sin transmitir' : status === 'NOT_APPLICABLE' ? '—' : status;
}
