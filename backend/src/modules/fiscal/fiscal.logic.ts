import { splitByWeights, mulDivRound } from '../accounting/loan-accounting.logic.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';

/**
 * Capa fiscal dominicana (142), parte pura: catálogos, reparto de un cobro en
 * líneas fiscales, formatos 606/607/608/609 y cálculo del IR-2.
 *
 * Nada aquí mira el saldo de una cuenta para inferir un formato: los formatos
 * salen de documentos fiscales, y el IR-2 del mayor más ajustes que viven fuera
 * de él. Los importes van en centavos (bigint).
 */

export type FiscalDirection = 'ISSUED' | 'RECEIVED';
export type FiscalIssuer = 'SELLER' | 'BUYER';
export type FiscalDocumentKind =
  | 'INVOICE' | 'CONSUMER' | 'DEBIT_NOTE' | 'CREDIT_NOTE' | 'PURCHASE'
  | 'MINOR_EXPENSE' | 'SPECIAL' | 'GOVERNMENT' | 'EXPORT' | 'FOREIGN_PAYMENT';
export type FiscalReportCode = '606' | '607' | '608' | '609';
export type TaxTreatment = 'TAXABLE' | 'EXEMPT' | 'NOT_SUBJECT' | 'WITHHOLDING';
export type FiscalChargeCategory =
  | 'INTEREST' | 'LATE_FEE' | 'ORIGINATION_FEE' | 'SERVICE_FEE' | 'LEGAL_FEE' | 'INSURANCE' | 'OTHER';
export type FiscalPaymentMethod = 'CASH' | 'BANK' | 'CARD' | 'CREDIT' | 'GIFT_CERTIFICATE' | 'SWAP' | 'OTHER';
export type CounterpartyIdType = 'RNC' | 'CEDULA' | 'FOREIGN' | 'NONE';

export interface FiscalDocumentType {
  series: 'B' | 'E';
  name: string;
  issuer: FiscalIssuer;
  kind: FiscalDocumentKind;
  requiresCounterpartyId: boolean;
  equivalent: string;
}

/** Espejo del catálogo `fiscal_document_types`; un test exige que coincidan. */
export const FISCAL_DOCUMENT_TYPES: Record<string, FiscalDocumentType> = {
  B01: { series: 'B', name: 'Factura de Crédito Fiscal', issuer: 'SELLER', kind: 'INVOICE', requiresCounterpartyId: true, equivalent: 'E31' },
  B02: { series: 'B', name: 'Factura de Consumo', issuer: 'SELLER', kind: 'CONSUMER', requiresCounterpartyId: false, equivalent: 'E32' },
  B03: { series: 'B', name: 'Nota de Débito', issuer: 'SELLER', kind: 'DEBIT_NOTE', requiresCounterpartyId: false, equivalent: 'E33' },
  B04: { series: 'B', name: 'Nota de Crédito', issuer: 'SELLER', kind: 'CREDIT_NOTE', requiresCounterpartyId: false, equivalent: 'E34' },
  B11: { series: 'B', name: 'Comprobante de Compras', issuer: 'BUYER', kind: 'PURCHASE', requiresCounterpartyId: true, equivalent: 'E41' },
  B13: { series: 'B', name: 'Comprobante para Gastos Menores', issuer: 'BUYER', kind: 'MINOR_EXPENSE', requiresCounterpartyId: false, equivalent: 'E43' },
  B14: { series: 'B', name: 'Comprobante para Regímenes Especiales', issuer: 'SELLER', kind: 'SPECIAL', requiresCounterpartyId: true, equivalent: 'E44' },
  B15: { series: 'B', name: 'Comprobante Gubernamental', issuer: 'SELLER', kind: 'GOVERNMENT', requiresCounterpartyId: true, equivalent: 'E45' },
  B16: { series: 'B', name: 'Comprobante para Exportaciones', issuer: 'SELLER', kind: 'EXPORT', requiresCounterpartyId: false, equivalent: 'E46' },
  B17: { series: 'B', name: 'Comprobante para Pagos al Exterior', issuer: 'BUYER', kind: 'FOREIGN_PAYMENT', requiresCounterpartyId: false, equivalent: 'E47' },
  E31: { series: 'E', name: 'Factura de Crédito Fiscal Electrónica', issuer: 'SELLER', kind: 'INVOICE', requiresCounterpartyId: true, equivalent: 'B01' },
  E32: { series: 'E', name: 'Factura de Consumo Electrónica', issuer: 'SELLER', kind: 'CONSUMER', requiresCounterpartyId: false, equivalent: 'B02' },
  E33: { series: 'E', name: 'Nota de Débito Electrónica', issuer: 'SELLER', kind: 'DEBIT_NOTE', requiresCounterpartyId: false, equivalent: 'B03' },
  E34: { series: 'E', name: 'Nota de Crédito Electrónica', issuer: 'SELLER', kind: 'CREDIT_NOTE', requiresCounterpartyId: false, equivalent: 'B04' },
  E41: { series: 'E', name: 'Comprobante Electrónico de Compras', issuer: 'BUYER', kind: 'PURCHASE', requiresCounterpartyId: true, equivalent: 'B11' },
  E43: { series: 'E', name: 'Comprobante Electrónico para Gastos Menores', issuer: 'BUYER', kind: 'MINOR_EXPENSE', requiresCounterpartyId: false, equivalent: 'B13' },
  E44: { series: 'E', name: 'Comprobante Electrónico para Regímenes Especiales', issuer: 'SELLER', kind: 'SPECIAL', requiresCounterpartyId: true, equivalent: 'B14' },
  E45: { series: 'E', name: 'Comprobante Electrónico Gubernamental', issuer: 'SELLER', kind: 'GOVERNMENT', requiresCounterpartyId: true, equivalent: 'B15' },
  E46: { series: 'E', name: 'Comprobante Electrónico para Exportaciones', issuer: 'SELLER', kind: 'EXPORT', requiresCounterpartyId: false, equivalent: 'B16' },
  E47: { series: 'E', name: 'Comprobante Electrónico para Pagos al Exterior', issuer: 'BUYER', kind: 'FOREIGN_PAYMENT', requiresCounterpartyId: false, equivalent: 'B17' }
};

export const FISCAL_DOCUMENT_TYPE_CODES = Object.keys(FISCAL_DOCUMENT_TYPES);
export const ECF_TYPE_CODES = FISCAL_DOCUMENT_TYPE_CODES.filter((code) => code.startsWith('E'));
export const FISCAL_CHARGE_CATEGORIES: FiscalChargeCategory[] = [
  'INTEREST', 'LATE_FEE', 'ORIGINATION_FEE', 'SERVICE_FEE', 'LEGAL_FEE', 'INSURANCE', 'OTHER'
];

/** Formato al que va un comprobante válido (igual que `fiscal_document_report_142`). */
export function fiscalReportOf(direction: FiscalDirection, documentType: string): FiscalReportCode {
  const type = FISCAL_DOCUMENT_TYPES[documentType];
  if (!type) throw new RangeError(`Tipo de comprobante desconocido: ${documentType}`);
  if (direction === 'RECEIVED') return '606';
  if (type.issuer === 'SELLER') return '607';
  return type.kind === 'FOREIGN_PAYMENT' ? '609' : '606';
}

export function isNoteKind(kind: FiscalDocumentKind): boolean {
  return kind === 'DEBIT_NOTE' || kind === 'CREDIT_NOTE';
}

/** Un NCF tiene 11 caracteres (B + tipo + 8) y un e-NCF 13 (E + tipo + 10). */
export function isValidNcf(ncf: string, documentType?: string): boolean {
  if (!/^(B[0-9]{10}|E[0-9]{12})$/.test(ncf)) return false;
  if (!FISCAL_DOCUMENT_TYPES[ncf.slice(0, 3)]) return false;
  return documentType === undefined || ncf.slice(0, 3) === documentType;
}

// ---------------------------------------------------------------------------
// Reparto de un cobro en líneas fiscales.
// ---------------------------------------------------------------------------

export interface TaxCodeSnapshot {
  id: string;
  code: string;
  taxKind: 'ITBIS' | 'ISR' | 'ISC' | 'OTHER';
  treatment: TaxTreatment;
  rate: string;
  appliesTo: 'SALE' | 'PURCHASE' | 'BOTH';
}

export interface ChargeRuleSnapshot {
  chargeCategory: FiscalChargeCategory;
  taxCode: string;
  itemKind: 'GOODS' | 'SERVICES';
  incomeType: string;
}

export interface PaymentFiscalParts {
  /** Importe por concepto, sin capital. */
  categories: Map<FiscalChargeCategory, bigint>;
  /** ITBIS cobrado como cargo del préstamo (categoría TAX). */
  itbis: bigint;
}

/**
 * Qué cobró un pago fuera del capital, por concepto. Los cargos de la cuota no
 * vienen por categoría en el reparto del cobro: se distribuyen según el peso
 * de cada cargo del préstamo, igual que hace el motor contable.
 */
export function paymentFiscalParts(input: {
  interest: bigint; lateFee: bigint; charges: bigint; other: bigint;
  loanCharges: ReadonlyArray<{ category: string; amountMinor: bigint }>;
}): PaymentFiscalParts {
  const categories = new Map<FiscalChargeCategory, bigint>();
  const add = (category: FiscalChargeCategory, amount: bigint) => {
    if (amount > 0n) categories.set(category, (categories.get(category) ?? 0n) + amount);
  };
  add('INTEREST', input.interest);
  add('LATE_FEE', input.lateFee);
  add('OTHER', input.other);
  let itbis = 0n;
  if (input.charges > 0n) {
    const weights = new Map<string, bigint>();
    for (const charge of input.loanCharges) {
      if (charge.amountMinor > 0n) weights.set(charge.category, (weights.get(charge.category) ?? 0n) + charge.amountMinor);
    }
    const split = weights.size
      ? splitByWeights(input.charges, [...weights.entries()].map(([key, weight]) => ({ key, weight })))
      : new Map([['OTHER', input.charges]]);
    for (const [category, amount] of split) {
      if (category === 'TAX') itbis += amount;
      else add((FISCAL_CHARGE_CATEGORIES as string[]).includes(category) ? category as FiscalChargeCategory : 'OTHER', amount);
    }
  }
  return { categories, itbis };
}

export interface FiscalLineDraft {
  description: string;
  itemKind: 'GOODS' | 'SERVICES';
  chargeCategory: FiscalChargeCategory | null;
  taxCodeId: string;
  taxCode: string;
  treatment: TaxTreatment;
  rate: string;
  baseMinor: bigint;
  itbisMinor: bigint;
}

export const CHARGE_CATEGORY_LABELS: Record<FiscalChargeCategory, string> = {
  INTEREST: 'Intereses del préstamo',
  LATE_FEE: 'Mora',
  ORIGINATION_FEE: 'Comisión de originación',
  SERVICE_FEE: 'Comisión por servicio',
  LEGAL_FEE: 'Gastos legales',
  INSURANCE: 'Seguro',
  OTHER: 'Otros cargos'
};

export class FiscalRuleError extends Error {
  constructor(readonly code: string, message: string, readonly details: Record<string, unknown> = {}) {
    super(message);
  }
}

/**
 * Líneas del comprobante de un cobro. Cada concepto necesita su regla: sin
 * ella no se emite (el interés trae la suya por defecto; mora y cargos no se
 * asumen). El ITBIS cobrado se reparte entre las líneas gravadas en proporción
 * a base × tasa; ITBIS sin base gravada, o base gravada sin ITBIS cobrado, no
 * se inventa: se rechaza.
 */
export function paymentDocumentLines(
  parts: PaymentFiscalParts,
  rules: ReadonlyArray<ChargeRuleSnapshot>,
  taxCodes: ReadonlyArray<TaxCodeSnapshot>
): { lines: FiscalLineDraft[]; incomeType: string } {
  const unclassified: FiscalChargeCategory[] = [];
  const lines: FiscalLineDraft[] = [];
  let incomeType: string | null = null;
  let largest = -1n;
  for (const category of FISCAL_CHARGE_CATEGORIES) {
    const amount = parts.categories.get(category) ?? 0n;
    if (amount <= 0n) continue;
    const rule = rules.find((item) => item.chargeCategory === category);
    const code = rule && taxCodes.find((item) => item.code === rule.taxCode);
    if (!rule || !code || code.taxKind !== 'ITBIS' || code.treatment === 'WITHHOLDING' || code.appliesTo === 'PURCHASE') {
      unclassified.push(category);
      continue;
    }
    if (amount > largest) { largest = amount; incomeType = rule.incomeType; }
    lines.push({
      description: CHARGE_CATEGORY_LABELS[category], itemKind: rule.itemKind, chargeCategory: category,
      taxCodeId: code.id, taxCode: code.code, treatment: code.treatment, rate: code.rate,
      baseMinor: amount, itbisMinor: 0n
    });
  }
  if (unclassified.length) {
    throw new FiscalRuleError('FISCAL_CHARGE_UNCLASSIFIED',
      `Sin tratamiento fiscal configurado para: ${unclassified.map((item) => CHARGE_CATEGORY_LABELS[item]).join(', ')}.`,
      { categories: unclassified });
  }
  const taxable = lines.filter((line) => line.treatment === 'TAXABLE');
  if (parts.itbis > 0n) {
    if (!taxable.length) {
      throw new FiscalRuleError('FISCAL_ITBIS_WITHOUT_TAXABLE_BASE',
        'El cobro incluye ITBIS pero ningún concepto está gravado.');
    }
    const split = splitByWeights(parts.itbis, taxable.map((line, index) => ({
      key: String(index), weight: line.baseMinor * moneyToMinor(line.rate)
    })));
    taxable.forEach((line, index) => { line.itbisMinor = split.get(String(index)) ?? 0n; });
  } else if (taxable.length) {
    throw new FiscalRuleError('FISCAL_ITBIS_MISSING',
      'Hay conceptos gravados sin ITBIS cobrado: configura el ITBIS como cargo TAX del producto.');
  }
  if (!lines.length) {
    throw new FiscalRuleError('FISCAL_NOTHING_TO_DOCUMENT', 'El cobro solo aplicó capital: no hay ingreso que documentar.');
  }
  return { lines, incomeType: incomeType ?? '02' };
}

/** ITBIS esperado de una línea gravada: base × tasa, al centavo. */
export function expectedItbis(baseMinor: bigint, rate: string): bigint {
  return mulDivRound(baseMinor, moneyToMinor(rate), 10000n);
}

export function documentTotals(lines: ReadonlyArray<{ treatment: TaxTreatment; itemKind: string; baseMinor: bigint; itbisMinor: bigint }>) {
  let taxable = 0n; let exempt = 0n; let goods = 0n; let itbis = 0n;
  for (const line of lines) {
    if (line.treatment === 'TAXABLE') taxable += line.baseMinor; else exempt += line.baseMinor;
    if (line.itemKind === 'GOODS') goods += line.baseMinor;
    itbis += line.itbisMinor;
  }
  return { taxable, exempt, goods, services: taxable + exempt - goods, itbis };
}

// ---------------------------------------------------------------------------
// Formatos de envío de datos (606, 607, 608, 609).
// ---------------------------------------------------------------------------

export interface FiscalReportDocument {
  id: string;
  direction: FiscalDirection;
  documentType: string;
  documentKind: FiscalDocumentKind;
  ncf: string;
  modifiedNcf: string | null;
  issueDate: string;
  paymentDate: string | null;
  withholdingDate: string | null;
  currency: string;
  exchangeRate: string;
  counterpartyIdType: CounterpartyIdType;
  counterpartyTaxId: string | null;
  counterpartyName: string | null;
  counterpartyCountry: string | null;
  incomeType: string | null;
  expenseType: string | null;
  paymentMethod: FiscalPaymentMethod;
  goodsAmount: string;
  servicesAmount: string;
  taxableAmount: string;
  exemptAmount: string;
  itbisAmount: string;
  itbisWithheld: string;
  itbisToCost: string;
  isrWithheld: string;
  isrWithholdingType: string | null;
  selectiveTax: string;
  otherTaxes: string;
  legalTip: string;
  status: 'VALID' | 'VOIDED';
  voidReasonCode: string | null;
  voidDate: string | null;
  ecfStatus: string;
  sourceType: string;
  sourceStatus: string | null;
  lines?: ReadonlyArray<{ treatment: TaxTreatment; rate: string; baseAmount: string; itbisAmount: string }>;
}

export interface FiscalValidationIssue {
  severity: 'ERROR' | 'WARNING';
  code: string;
  message: string;
  documentId?: string;
  ncf?: string;
}

export interface FiscalReportResult {
  report: FiscalReportCode;
  period: string;
  rows: string[][];
  content: string;
  totals: Record<string, string | number>;
  validation: { errorCount: number; warningCount: number; issues: FiscalValidationIssue[] };
}

const PAYMENT_METHOD_606: Record<FiscalPaymentMethod, string> = {
  CASH: '01', BANK: '02', CARD: '03', CREDIT: '04', SWAP: '05', GIFT_CERTIFICATE: '07', OTHER: '07'
};
const ID_TYPE_CODE: Record<CounterpartyIdType, string> = { RNC: '1', CEDULA: '2', FOREIGN: '', NONE: '' };

/** Importe en pesos: la DGII recibe los formatos en moneda nacional. */
export function toDopMinor(amount: string, exchangeRate: string): bigint {
  const minor = moneyToMinor(amount);
  const [whole = '0', fraction = ''] = exchangeRate.split('.');
  const scaled = BigInt(whole + (fraction + '000000').slice(0, 6));
  return mulDivRound(minor, scaled, 1000000n);
}

function dgiiDate(value: string | null): string {
  return value ? value.replaceAll('-', '') : '';
}

function amount(minor: bigint): string {
  return minorToMoneyText(minor);
}

function periodOf(date: string): string {
  return date.slice(0, 4) + date.slice(5, 7);
}

/** YYYYMM → [primer día, último día]. */
export function periodRange(period: string): { from: string; to: string } {
  if (!/^[0-9]{4}(0[1-9]|1[0-2])$/.test(period)) throw new RangeError(`Período inválido: ${period}`);
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(4));
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${period.slice(0, 4)}-${period.slice(4)}-01`, to: `${period.slice(0, 4)}-${period.slice(4)}-${String(last).padStart(2, '0')}` };
}

function issue(issues: FiscalValidationIssue[], severity: 'ERROR' | 'WARNING', code: string, message: string,
  document?: { id: string; ncf: string }) {
  issues.push({ severity, code, message, ...(document ? { documentId: document.id, ncf: document.ncf } : {}) });
}

function validateCommon(document: FiscalReportDocument, issues: FiscalValidationIssue[], consumerThreshold: bigint) {
  const type = FISCAL_DOCUMENT_TYPES[document.documentType];
  if (!type || !isValidNcf(document.ncf, document.documentType)) {
    issue(issues, 'ERROR', 'NCF_INVALID', `NCF ${document.ncf} no corresponde a su tipo.`, document);
    return;
  }
  if (type.requiresCounterpartyId && !['RNC', 'CEDULA'].includes(document.counterpartyIdType)) {
    issue(issues, 'ERROR', 'COUNTERPARTY_REQUIRED', `${document.ncf}: el tipo ${document.documentType} exige RNC o cédula.`, document);
  }
  if (type.kind === 'CONSUMER' && document.counterpartyIdType === 'NONE'
      && toDopMinor(totalOf(document), document.exchangeRate) >= consumerThreshold) {
    issue(issues, 'ERROR', 'CONSUMER_ID_REQUIRED',
      `${document.ncf}: factura de consumo desde ${amount(consumerThreshold)} exige identificar al cliente.`, document);
  }
  if (isNoteKind(type.kind) && !document.modifiedNcf) {
    issue(issues, 'ERROR', 'MODIFIED_NCF_REQUIRED', `${document.ncf}: una nota exige el NCF que modifica.`, document);
  }
  for (const line of document.lines ?? []) {
    if (line.treatment !== 'TAXABLE') continue;
    const expected = expectedItbis(moneyToMinor(line.baseAmount), line.rate);
    const actual = moneyToMinor(line.itbisAmount);
    if (actual - expected > 1n || expected - actual > 1n) {
      issue(issues, 'WARNING', 'ITBIS_RATE_MISMATCH',
        `${document.ncf}: ITBIS ${line.itbisAmount} no es ${line.rate} % de ${line.baseAmount} (esperado ${amount(expected)}).`, document);
    }
  }
}

function totalOf(document: FiscalReportDocument): string {
  return amount(moneyToMinor(document.taxableAmount) + moneyToMinor(document.exemptAmount)
    + moneyToMinor(document.itbisAmount) + moneyToMinor(document.selectiveTax)
    + moneyToMinor(document.otherTaxes) + moneyToMinor(document.legalTip));
}

/**
 * Genera y valida un formato. Las columnas siguen el orden de los formatos de
 * envío de datos de la DGII; la empresa debe pasar el archivo por la
 * herramienta de pre-validación vigente antes de presentarlo. La primera
 * línea es la cabecera: formato|RNC|período|cantidad.
 */
export function buildFiscalReport(input: {
  report: FiscalReportCode;
  period: string;
  taxpayerId: string;
  consumerIdThreshold: string;
  documents: ReadonlyArray<FiscalReportDocument>;
  voidedNumbers?: ReadonlyArray<{ ncf: string; voidDate: string; voidReasonCode: string }>;
}): FiscalReportResult {
  const { from, to } = periodRange(input.period);
  const issues: FiscalValidationIssue[] = [];
  const rows: string[][] = [];
  const threshold = moneyToMinor(input.consumerIdThreshold);
  const sum: Record<string, bigint> = {};
  const add = (key: string, value: bigint) => { sum[key] = (sum[key] ?? 0n) + value; };
  const dop = (document: FiscalReportDocument, value: string) => toDopMinor(value, document.exchangeRate);
  const inPeriod = (date: string | null) => !!date && date >= from && date <= to;

  if (input.report === '608') {
    for (const document of input.documents) {
      if (document.direction !== 'ISSUED' || document.status !== 'VOIDED' || !inPeriod(document.voidDate)) continue;
      rows.push([document.ncf, dgiiDate(document.issueDate), document.voidReasonCode ?? '']);
    }
    for (const voided of input.voidedNumbers ?? []) {
      if (!inPeriod(voided.voidDate)) continue;
      rows.push([voided.ncf, dgiiDate(voided.voidDate), voided.voidReasonCode]);
    }
    rows.sort((left, right) => left[0]!.localeCompare(right[0]!));
    for (const row of rows) {
      if (!/^(0[1-9]|10)$/.test(row[2]!)) issue(issues, 'ERROR', 'VOID_REASON_INVALID', `${row[0]}: tipo de anulación inválido.`);
    }
    return finish(input, rows, { documents: rows.length }, issues);
  }

  for (const document of input.documents) {
    if (document.status !== 'VALID' || !inPeriod(document.issueDate)) continue;
    if (fiscalReportOf(document.direction, document.documentType) !== input.report) continue;
    validateCommon(document, issues, threshold);
    if (document.currency !== 'DOP' && document.exchangeRate === '1.000000') {
      issue(issues, 'ERROR', 'EXCHANGE_RATE_REQUIRED', `${document.ncf}: moneda ${document.currency} sin tasa de cambio.`, document);
    }
    const taxable = dop(document, document.taxableAmount);
    const exempt = dop(document, document.exemptAmount);
    const goods = dop(document, document.goodsAmount);
    const services = taxable + exempt - goods;
    const itbis = dop(document, document.itbisAmount);
    const itbisWithheld = dop(document, document.itbisWithheld);
    const itbisToCost = dop(document, document.itbisToCost);
    const isr = dop(document, document.isrWithheld);
    const selective = dop(document, document.selectiveTax);
    const other = dop(document, document.otherTaxes);
    const tip = dop(document, document.legalTip);
    const invoiced = taxable + exempt;
    add('invoiced', invoiced); add('taxable', taxable); add('exempt', exempt); add('itbis', itbis);
    add('itbisWithheld', itbisWithheld); add('isrWithheld', isr);

    if (input.report === '606') {
      if (!document.expenseType) {
        issue(issues, 'ERROR', 'EXPENSE_TYPE_REQUIRED', `${document.ncf}: falta el tipo de bienes y servicios.`, document);
      }
      if ((itbisWithheld > 0n || isr > 0n) && !document.paymentDate) {
        issue(issues, 'ERROR', 'PAYMENT_DATE_REQUIRED', `${document.ncf}: una retención exige la fecha de pago.`, document);
      }
      if (document.counterpartyIdType === 'FOREIGN') {
        issue(issues, 'ERROR', 'FOREIGN_BELONGS_TO_609', `${document.ncf}: un proveedor del exterior va al 609.`, document);
      }
      rows.push([
        document.counterpartyTaxId ?? '', ID_TYPE_CODE[document.counterpartyIdType], document.expenseType ?? '',
        document.ncf, document.modifiedNcf ?? '', dgiiDate(document.issueDate), dgiiDate(document.paymentDate),
        amount(services), amount(goods), amount(invoiced), amount(itbis), amount(itbisWithheld),
        amount(0n), amount(itbisToCost), amount(itbis - itbisToCost), amount(0n),
        document.isrWithholdingType ?? '', amount(isr), amount(0n), amount(selective), amount(other), amount(tip),
        PAYMENT_METHOD_606[document.paymentMethod]
      ]);
    } else if (input.report === '607') {
      if (!document.incomeType) {
        issue(issues, 'ERROR', 'INCOME_TYPE_REQUIRED', `${document.ncf}: falta el tipo de ingreso.`, document);
      }
      if (document.sourceType === 'payment' && document.sourceStatus && document.sourceStatus !== 'CONFIRMED'
          && !isNoteKind(document.documentKind)) {
        issue(issues, 'ERROR', 'SOURCE_VOIDED',
          `${document.ncf}: el cobro que documenta fue anulado; anula el comprobante o emite su nota de crédito.`, document);
      }
      if (document.ecfStatus === 'NOT_SENT') {
        issue(issues, 'WARNING', 'ECF_NOT_TRANSMITTED',
          `${document.ncf}: e-CF sin transmitir a la DGII desde AlgoCrédito; confirma su estado antes de presentar.`, document);
      }
      const total = invoiced + itbis + selective + other + tip;
      const byMethod = (method: FiscalPaymentMethod[]) => method.includes(document.paymentMethod) ? total : 0n;
      rows.push([
        document.counterpartyTaxId ?? '', ID_TYPE_CODE[document.counterpartyIdType], document.ncf,
        document.modifiedNcf ?? '', document.incomeType ?? '', dgiiDate(document.issueDate),
        dgiiDate(document.withholdingDate), amount(invoiced), amount(itbis), amount(itbisWithheld), amount(0n),
        amount(isr), amount(0n), amount(selective), amount(other), amount(tip),
        amount(byMethod(['CASH'])), amount(byMethod(['BANK'])), amount(byMethod(['CARD'])),
        amount(byMethod(['CREDIT'])), amount(byMethod(['GIFT_CERTIFICATE'])), amount(byMethod(['SWAP'])),
        amount(byMethod(['OTHER']))
      ]);
    } else {
      if (document.counterpartyIdType !== 'FOREIGN') {
        issue(issues, 'ERROR', 'FOREIGN_COUNTERPARTY_REQUIRED', `${document.ncf}: el 609 es para proveedores del exterior.`, document);
      }
      if (isr > 0n && !document.withholdingDate) {
        issue(issues, 'ERROR', 'WITHHOLDING_DATE_REQUIRED', `${document.ncf}: la retención de ISR exige su fecha.`, document);
      }
      rows.push([
        document.counterpartyName ?? '', document.counterpartyCountry ?? '', document.counterpartyTaxId ?? '',
        document.expenseType ?? '', document.ncf, dgiiDate(document.issueDate), dgiiDate(document.withholdingDate),
        amount(invoiced), amount(isr)
      ]);
    }
  }
  rows.sort((left, right) => (left.join('|')).localeCompare(right.join('|')));
  const totals: Record<string, string | number> = { documents: rows.length };
  for (const [key, value] of Object.entries(sum)) totals[key] = amount(value);
  return finish(input, rows, totals, issues);
}

function finish(
  input: { report: FiscalReportCode; period: string; taxpayerId: string },
  rows: string[][], totals: Record<string, string | number>, issues: FiscalValidationIssue[]
): FiscalReportResult {
  if (!/^[0-9]{9}$|^[0-9]{11}$/.test(input.taxpayerId)) {
    issue(issues, 'ERROR', 'TAXPAYER_ID_INVALID', 'La empresa no tiene RNC o cédula válidos.');
  }
  const header = [input.report, input.taxpayerId, input.period, String(rows.length)];
  const content = [header, ...rows].map((row) => row.join('|')).join('\r\n') + '\r\n';
  const errorCount = issues.filter((item) => item.severity === 'ERROR').length;
  return {
    report: input.report, period: input.period, rows, content, totals,
    validation: { errorCount, warningCount: issues.length - errorCount, issues }
  };
}

// ---------------------------------------------------------------------------
// IR-2: monto en libros, ajuste fiscal y monto fiscal.
// ---------------------------------------------------------------------------

export type Ir2Section = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'COST' | 'EXPENSE';

/** Último día del ejercicio fiscal `year` y su primer día. */
export function fiscalYearRange(year: number, endMonth: number): { from: string; to: string } {
  const endDay = new Date(Date.UTC(year, endMonth, 0)).getUTCDate();
  const to = `${year}-${String(endMonth).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`;
  const startMonth = endMonth === 12 ? 1 : endMonth + 1;
  const startYear = endMonth === 12 ? year : year - 1;
  return { from: `${startYear}-${String(startMonth).padStart(2, '0')}-01`, to };
}

/** Saldo con el signo natural de la sección: activo/gasto deudor, el resto acreedor. */
export function sectionAmount(section: Ir2Section | string, debitMinusCredit: bigint): bigint {
  return section === 'ASSET' || section === 'COST' || section === 'EXPENSE' ? debitMinusCredit : -debitMinusCredit;
}

export interface Ir2Input {
  lines: ReadonlyArray<{ id: string; annex: string; lineCode: string; description: string; section: Ir2Section; sortOrder: number }>;
  mappings: ReadonlyArray<{ accountId: string; ir2LineId: string }>;
  /** Por cuenta: tipo, saldo final (activo, pasivo, patrimonio) o movimiento del ejercicio (resultados). */
  accounts: ReadonlyArray<{ accountId: string; accountCode: string; accountName: string; accountType: string; balanceMinor: bigint }>;
  adjustments: ReadonlyArray<{ id: string; kind: string; direction: 'POSITIVE' | 'NEGATIVE'; amountMinor: bigint; ir2LineId: string | null; accountId: string | null; description: string; origin: string }>;
}

export function computeIr2(input: Ir2Input) {
  const lineOfAccount = new Map(input.mappings.map((mapping) => [mapping.accountId, mapping.ir2LineId]));
  const lineById = new Map(input.lines.map((line) => [line.id, line]));
  const book = new Map<string, bigint>();
  const unmapped: Array<{ accountId: string; accountCode: string; accountName: string; balance: string }> = [];
  const totalsBySection: Record<string, bigint> = {};
  const ledgerBySection: Record<string, bigint> = {};
  for (const account of input.accounts) {
    const section = account.accountType === 'EXPENSE' ? 'EXPENSE' : account.accountType;
    ledgerBySection[section] = (ledgerBySection[section] ?? 0n) + sectionAmount(section, account.balanceMinor);
    if (account.balanceMinor === 0n) continue;
    const lineId = lineOfAccount.get(account.accountId);
    const line = lineId ? lineById.get(lineId) : undefined;
    if (!line) {
      unmapped.push({ accountId: account.accountId, accountCode: account.accountCode, accountName: account.accountName,
        balance: minorToMoneyText(account.balanceMinor) });
      continue;
    }
    book.set(line.id, (book.get(line.id) ?? 0n) + sectionAmount(line.section, account.balanceMinor));
  }
  const adjustmentByLine = new Map<string, bigint>();
  let positive = 0n; let negative = 0n;
  for (const adjustment of input.adjustments) {
    const signed = adjustment.direction === 'POSITIVE' ? adjustment.amountMinor : -adjustment.amountMinor;
    if (adjustment.direction === 'POSITIVE') positive += adjustment.amountMinor; else negative += adjustment.amountMinor;
    const lineId = adjustment.ir2LineId ?? (adjustment.accountId ? lineOfAccount.get(adjustment.accountId) ?? null : null);
    if (!lineId) continue;
    const line = lineById.get(lineId);
    if (!line) continue;
    // Un ajuste positivo aumenta la renta: reduce un gasto o aumenta un ingreso.
    const effect = line.section === 'INCOME' ? signed : line.section === 'COST' || line.section === 'EXPENSE' ? -signed : 0n;
    adjustmentByLine.set(lineId, (adjustmentByLine.get(lineId) ?? 0n) + effect);
  }
  const rows = [...input.lines]
    .sort((left, right) => left.annex.localeCompare(right.annex) || left.sortOrder - right.sortOrder || left.lineCode.localeCompare(right.lineCode))
    .map((line) => {
      const bookAmount = book.get(line.id) ?? 0n;
      const adjustment = adjustmentByLine.get(line.id) ?? 0n;
      totalsBySection[line.section] = (totalsBySection[line.section] ?? 0n) + bookAmount;
      return {
        ir2LineId: line.id, annex: line.annex, lineCode: line.lineCode, description: line.description, section: line.section,
        bookAmount: minorToMoneyText(bookAmount), fiscalAdjustment: minorToMoneyText(adjustment),
        fiscalAmount: minorToMoneyText(bookAmount + adjustment)
      };
    });
  const get = (record: Record<string, bigint>, key: string) => record[key] ?? 0n;
  const bookResult = get(totalsBySection, 'INCOME') - get(totalsBySection, 'COST') - get(totalsBySection, 'EXPENSE');
  const taxableIncome = bookResult + positive - negative;
  const sections = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'COST', 'EXPENSE'];
  const ledgerResult = get(ledgerBySection, 'INCOME') - get(ledgerBySection, 'EXPENSE');
  return {
    rows,
    unmapped,
    totals: Object.fromEntries(sections.map((section) => [section, minorToMoneyText(get(totalsBySection, section))])),
    ledgerTotals: Object.fromEntries(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']
      .map((section) => [section, minorToMoneyText(get(ledgerBySection, section))])),
    bookResult: minorToMoneyText(bookResult),
    ledgerResult: minorToMoneyText(ledgerResult),
    positiveAdjustments: minorToMoneyText(positive),
    negativeAdjustments: minorToMoneyText(negative),
    taxableIncome: minorToMoneyText(taxableIncome),
    // El balance cuadra antes del cierre: activo = pasivo + patrimonio + resultado.
    balanceCheck: minorToMoneyText(get(totalsBySection, 'ASSET') - get(totalsBySection, 'LIABILITY')
      - get(totalsBySection, 'EQUITY') - bookResult)
  };
}

/** Ajustes derivados: diferencia de depreciación y porción no deducible de un gasto. */
export function derivedAdjustments(input: {
  depreciation: ReadonlyArray<{ id: string; assetReference: string; accountId: string | null; bookMinor: bigint; fiscalMinor: bigint }>;
  nondeductible: ReadonlyArray<{ id: string; accountId: string; percent: string; reason: string; expenseMinor: bigint }>;
}) {
  const result: Ir2Input['adjustments'][number][] = [];
  for (const entry of input.depreciation) {
    const difference = entry.bookMinor - entry.fiscalMinor;
    if (difference === 0n) continue;
    result.push({
      id: entry.id, kind: 'DEPRECIATION_DIFFERENCE', direction: difference > 0n ? 'POSITIVE' : 'NEGATIVE',
      amountMinor: difference > 0n ? difference : -difference, ir2LineId: null, accountId: entry.accountId,
      description: `Depreciación ${entry.assetReference}: libros menos fiscal.`, origin: 'DEPRECIATION'
    });
  }
  for (const rule of input.nondeductible) {
    if (rule.expenseMinor <= 0n) continue;
    const portion = mulDivRound(rule.expenseMinor, moneyToMinor(rule.percent), 10000n);
    if (portion <= 0n) continue;
    result.push({
      id: rule.id, kind: 'NON_DEDUCTIBLE_EXPENSE', direction: 'POSITIVE', amountMinor: portion,
      ir2LineId: null, accountId: rule.accountId, description: rule.reason, origin: 'NONDEDUCTIBLE_RULE'
    });
  }
  return result;
}

export { periodOf };
