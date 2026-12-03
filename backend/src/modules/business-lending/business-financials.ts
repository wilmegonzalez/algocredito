import type { BusinessLendingPolicy } from '../compliance/business-lending-policy.js';
import { z } from 'zod';

/**
 * K4-A · análisis financiero de una empresa. Indicadores con aritmética exacta en centavos (BigInt) y
 * cocientes redondeados una sola vez al presentarlos (cuatro decimales, mitad hacia arriba).
 * No hay umbrales del sistema: la comparación con mínimos o máximos solo ocurre si la política
 * institucional aprobada los define.
 */
const money = z.string().trim().regex(/^-?\d{1,15}(\.\d{1,2})?$/, 'Importe con hasta dos decimales.');
const nonNegative = money.refine((v) => !v.startsWith('-'), 'El importe no puede ser negativo.');
const isoDate = z.iso.date();
const uuid = z.string().uuid();

export const periodSchema = z.object({
  label: z.string().trim().min(1).max(80),
  endDate: isoDate,
  months: z.number().int().min(1).max(12),
  audited: z.boolean(),
  documentId: uuid.nullable().optional().transform((v) => v ?? null),
  revenue: nonNegative,
  costOfSales: nonNegative,
  operatingExpenses: nonNegative,
  depreciation: nonNegative,
  interestExpense: nonNegative,
  taxes: nonNegative,
  currentAssets: nonNegative,
  currentLiabilities: nonNegative,
  totalAssets: nonNegative,
  totalLiabilities: nonNegative,
  equity: money
}).strict();

export const cashFlowSchema = z.object({
  label: z.string().trim().min(1).max(80),
  endDate: isoDate,
  months: z.number().int().min(1).max(12),
  kind: z.enum(['HISTORICAL', 'PROJECTED']),
  operating: money,
  investing: money,
  financing: money
}).strict();

export const debtSchema = z.object({
  creditor: z.string().trim().min(2).max(160),
  balance: nonNegative,
  monthlyPayment: nonNegative,
  maturityDate: isoDate.nullable().optional().transform((v) => v ?? null)
}).strict();

export const proposalSchema = z.object({
  amount: nonNegative.refine((v) => cents(v) > 0n, 'Indica el monto.'),
  termMonths: z.number().int().min(1).max(600),
  // Lo estima quien prepara el análisis (por ejemplo, con el simulador); no lo inventa el sistema.
  estimatedMonthlyPayment: nonNegative
}).strict();

export const analysisInputSchema = z.object({
  expectedVersion: z.number().int().min(0),
  idempotencyKey: uuid,
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  periods: z.array(periodSchema).min(1).max(10),
  cashFlows: z.array(cashFlowSchema).max(10).default([]),
  debts: z.array(debtSchema).max(50).default([]),
  proposal: proposalSchema.nullable().optional().transform((v) => v ?? null),
  documentIds: z.array(uuid).max(20).default([]),
  reason: z.string().trim().min(3).max(2000)
}).strict().superRefine((data, ctx) => {
  const labels = new Set<string>();
  data.periods.forEach((p, i) => {
    if (labels.has(p.endDate)) ctx.addIssue({ code: 'custom', path: ['periods', i, 'endDate'], message: 'Dos períodos con la misma fecha de corte.' });
    labels.add(p.endDate);
  });
});
export type AnalysisInput = z.infer<typeof analysisInputSchema>;
export type Period = z.infer<typeof periodSchema>;

export function cents(value: string): bigint {
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const result = BigInt(whole!) * 100n + BigInt((fraction + '00').slice(0, 2));
  return negative ? -result : result;
}
export function money2(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}
/** num/den con cuatro decimales, mitad hacia arriba; null si el denominador es cero o negativo. */
export function ratio(num: bigint, den: bigint): string | null {
  if (den <= 0n) return null;
  const scaled = num * 20000n / den;
  const rounded = scaled >= 0n ? (scaled + 1n) / 2n : (scaled - 1n) / 2n;
  const negative = rounded < 0n;
  const abs = negative ? -rounded : rounded;
  return `${negative ? '-' : ''}${abs / 10000n}.${String(abs % 10000n).padStart(4, '0')}`;
}
const annualize = (value: bigint, months: number) => value * 12n / BigInt(months);

export function periodIndicators(p: Period) {
  const revenue = cents(p.revenue);
  const grossProfit = revenue - cents(p.costOfSales);
  const operatingIncome = grossProfit - cents(p.operatingExpenses);
  const ebitda = operatingIncome + cents(p.depreciation);
  const netIncome = operatingIncome - cents(p.interestExpense) - cents(p.taxes);
  return {
    endDate: p.endDate, months: p.months, audited: p.audited,
    grossProfit: money2(grossProfit), operatingIncome: money2(operatingIncome), ebitda: money2(ebitda),
    netIncome: money2(netIncome), annualizedEbitda: money2(annualize(ebitda, p.months)),
    grossMargin: ratio(grossProfit, revenue), operatingMargin: ratio(operatingIncome, revenue), netMargin: ratio(netIncome, revenue),
    currentRatio: ratio(cents(p.currentAssets), cents(p.currentLiabilities)),
    debtToEquity: ratio(cents(p.totalLiabilities), cents(p.equity)),
    liabilitiesToAssets: ratio(cents(p.totalLiabilities), cents(p.totalAssets))
  };
}

/** Indicadores del análisis. El período más reciente es el de referencia para la cobertura. */
export function computeIndicators(input: Pick<AnalysisInput, 'periods' | 'cashFlows' | 'debts' | 'proposal'>) {
  const periods = [...input.periods].sort((a, b) => a.endDate.localeCompare(b.endDate));
  const latest = periods.at(-1)!;
  const latestEbitda = annualize(cents(latest.revenue) - cents(latest.costOfSales) - cents(latest.operatingExpenses)
    + cents(latest.depreciation), latest.months);
  const existingService = input.debts.reduce((sum, d) => sum + cents(d.monthlyPayment), 0n) * 12n;
  const proposalService = input.proposal ? cents(input.proposal.estimatedMonthlyPayment) * 12n : 0n;
  const totalDebt = input.debts.reduce((sum, d) => sum + cents(d.balance), 0n);
  const historical = [...input.cashFlows].filter((c) => c.kind === 'HISTORICAL').sort((a, b) => a.endDate.localeCompare(b.endDate)).at(-1);
  const operatingCash = historical ? annualize(cents(historical.operating), historical.months) : null;
  return {
    methodology: 'business-financials-v1',
    referencePeriod: latest.endDate,
    periods: periods.map(periodIndicators),
    existingDebt: money2(totalDebt),
    annualDebtService: money2(existingService),
    annualDebtServiceWithProposal: money2(existingService + proposalService),
    dscr: ratio(latestEbitda, existingService),
    dscrWithProposal: input.proposal ? ratio(latestEbitda, existingService + proposalService) : null,
    operatingCashFlowCoverage: operatingCash === null ? null
      : ratio(operatingCash, existingService + proposalService),
    debtToAnnualEbitda: ratio(totalDebt + (input.proposal ? cents(input.proposal.amount) : 0n), latestEbitda)
  };
}
export type Indicators = ReturnType<typeof computeIndicators>;

/** Compara con la política solo lo que ella define; sin valor definido no hay juicio. */
export function compareWithPolicy(indicators: Indicators, policy: BusinessLendingPolicy | null) {
  const latest = indicators.periods.at(-1)!;
  const cmp = (value: string | null, limit: string | null, kind: 'MIN' | 'MAX') => {
    if (!policy || limit === null) return 'NOT_DEFINED' as const;
    if (value === null) return 'NOT_COMPUTABLE' as const;
    const v = Number(value), l = Number(limit);
    return (kind === 'MIN' ? v >= l : v <= l) ? 'MEETS' as const : 'DOES_NOT_MEET' as const;
  };
  const dscr = indicators.dscrWithProposal ?? indicators.dscr;
  return {
    dscr: cmp(dscr, policy?.indicators.minimumDscr ?? null, 'MIN'),
    debtToEquity: cmp(latest.debtToEquity, policy?.indicators.maximumDebtToEquity ?? null, 'MAX'),
    currentRatio: cmp(latest.currentRatio, policy?.indicators.minimumCurrentRatio ?? null, 'MIN')
  };
}
