import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { z } from 'zod';
import { config } from '../../core/config/environment.js';
import type { SessionUser } from '../../shared/types.js';
import { dateText, uuid } from '../../shared/http/request-helpers.js';

export const maxCaptureLength = 25000;
const currencyCode = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);
const note = (max: number) => z.string().trim().max(max).refine(value => !value.includes('\0'));
const validDate = dateText.refine(value => {
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
});

export const creditAssessmentInput = z.object({
  profileIncomeRef: z.object({ clientId: uuid, version: z.number().int().positive().max(2147483647).nullable() }).strict().optional(),
  expectedVersion: z.number().int().min(0).max(2147483646),
  idempotencyKey: uuid,
  reason: note(1000).refine(value => value.length >= 3, 'Indica el motivo de la evaluación.'),
  entries: z.array(z.object({
    kind: z.enum(['income', 'expenses', 'obligations']),
    currency: currencyCode,
    amount: z.number().min(0).max(1_000_000_000_000)
      .refine(value => Math.round(value * 100) / 100 === value).nullable()
  }).strict()).max(24),
  reviewDate: validDate.nullable(),
  sources: note(500),
  observations: note(1000),
  scenarios: z.array(z.union([
    z.object({ capture: z.string().max(maxCaptureLength).regex(/^[\w-]+\.[\w-]+$/) }).strict(),
    z.object({ previousIndex: z.number().int().min(0).max(2) }).strict()
  ])).max(3),
  selectedScenario: z.number().int().min(0).nullable(),
  documentIds: z.array(uuid).max(20)
}).strict().refine(input => input.selectedScenario === null || input.selectedScenario < input.scenarios.length,
  { path: ['selectedScenario'], message: 'Selecciona un escenario guardado.' });
export type CreditAssessmentInput = z.infer<typeof creditAssessmentInput>;

interface CanonicalSimulation {
  product: { id: string; name: string; annualInterestRate: number; minimumInterestRate: number | null;
    maximumInterestRate: number | null; calculationMethod: string; version: number };
  policyVersionId: string;
  policyHash: string;
  annualInterestRate: number;
  interestRateSource: string;
  principal: number;
  installmentCount: number;
  frequency: string;
  currency: string;
  operationalDate: string;
  firstPaymentDate: string;
  summary: { firstInstallment: number; regularInstallment: number; totalInterest: number; totalCharges: number; totalPayable: number };
  charges: Array<{ description: string; amount: number; category: string }>;
  schedule: Array<{ dueDate: string; totalAmount: number }>;
}

export type CreditScenario = Omit<CanonicalSimulation, 'schedule'> & {
  capturedAt: string;
  dueAmounts: Array<[date: string, amount: number]>;
};
type Actor = Pick<SessionUser, 'tenantId' | 'userId'>;
const sign = (body: string, secret: string) =>
  createHmac('sha256', secret).update('loan-credit-assessment:scenario:1:' + body).digest();
export const fingerprint = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function captureCreditScenario(result: CanonicalSimulation, actor: Actor): string {
  const { schedule, ...preview } = result;
  const snapshot: CreditScenario = { ...preview, capturedAt: new Date().toISOString(),
    dueAmounts: schedule.map(item => [item.dueDate, item.totalAmount]) };
  const body = deflateRawSync(JSON.stringify({ tenant: actor.tenantId, author: actor.userId, snapshot }))
    .toString('base64url');
  return body + '.' + sign(body, config.JWT_SECRET).toString('base64url');
}

export function verifiedCreditScenario(token: string, actor: Actor): CreditScenario {
  const [body = '', signature = ''] = token.split('.');
  const supplied = Buffer.from(signature, 'base64url');
  const matches = (secret: string) => timingSafeEqual(supplied, sign(body, secret));
  if (supplied.length === 32 && (matches(config.JWT_SECRET) ||
      (config.JWT_SECRET_PREVIOUS && matches(config.JWT_SECRET_PREVIOUS)))) {
    const { tenant, author, snapshot } = JSON.parse(inflateRawSync(Buffer.from(body, 'base64url'), { maxOutputLength: 96 * 1024 }).toString()) as
      { tenant: string; author: string; snapshot: CreditScenario };
    if (tenant === actor.tenantId && author === actor.userId) return snapshot;
  }
  throw { status: 400, code: 'CREDIT_SCENARIO_INVALID', message: 'Vuelve a simular este escenario con tu sesión antes de guardarlo.' };
}

export interface EvaluatedLoanTerms {
  termsRevision: number;
  productId: string | null;
  currency: string;
  principal: number;
  annualInterestRate: number;
  installmentCount: number;
  frequency: string;
  firstPaymentDate: string | null;
}

export function buildCreditIndicators(
  input: CreditAssessmentInput,
  selected: CreditScenario | undefined,
  terms: EvaluatedLoanTerms,
  recordedDate: string
) {
  const cent = (amount: number) => Math.round(amount * 100);
  const budgets = [...new Set(input.entries.map(entry => entry.currency))].map(currency => {
    const subtotal = (kind: CreditAssessmentInput['entries'][number]['kind']) => {
      const parts = input.entries.filter(entry => entry.currency === currency && entry.kind === kind);
      return parts.length && parts.every(part => part.amount !== null)
        ? parts.reduce((sum, part) => sum + cent(part.amount!), 0) : null;
    };
    const income = subtotal('income'), expenses = subtotal('expenses'), obligations = subtotal('obligations');
    const asAmount = (amount: number | null) => amount === null ? null : amount / 100;
    return { currency, income: asAmount(income), expenses: asAmount(expenses), obligations: asAmount(obligations),
      available: income === null || expenses === null || obligations === null ? null : (income - expenses - obligations) / 100 };
  });
  const incomplete = !input.sources || !input.reviewDate || !budgets.length || budgets.some(item => item.available === null);
  const budget = budgets.find(item => item.currency === selected?.currency);
  const months = new Map<string, number>();
  for (const [date, amount] of selected?.dueAmounts ?? []) {
    const month = date.slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + cent(amount));
  }
  const peak = [...months].reduce<{ month: string; cents: number } | null>((largest, [month, cents]) =>
    !largest || largest.cents < cents ? { month, cents } : largest, null);
  const matchesLoan = !!selected && selected.firstPaymentDate === terms.firstPaymentDate
    && selected.currency === terms.currency && selected.product.id === terms.productId
    && selected.principal === terms.principal && selected.annualInterestRate === terms.annualInterestRate
    && selected.installmentCount === terms.installmentCount && selected.frequency === terms.frequency;
  const comparable = !incomplete && !!selected && input.reviewDate === selected.operationalDate
    && !!budget && budget.available !== null && !!peak;
  const comparison = comparable && budget && peak ? {
    currency: budget.currency, month: peak.month, dueAmount: peak.cents / 100,
    remaining: (cent(budget.available!) - peak.cents) / 100,
    proposedRatio: budget.income! > 0 ? peak.cents / cent(budget.income!) * 100 : null,
    combinedRatio: budget.income! > 0 ? (cent(budget.obligations!) + peak.cents) / cent(budget.income!) * 100 : null
  } : null;
  return { formulaVersion: 1, recordedDate, budgets, comparison, matchesLoan,
    status: incomplete ? 'INCOMPLETE' : !selected ? 'NO_SCENARIO'
      : !comparison ? 'NOT_COMPARABLE'
      : !matchesLoan || input.reviewDate !== recordedDate ? 'REFERENCE_ONLY' : 'COMPARABLE_AT_RECORDING' };
}
