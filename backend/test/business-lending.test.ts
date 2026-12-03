import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisInputSchema, cents, compareWithPolicy, computeIndicators, ratio } from '../src/modules/business-lending/business-financials.js';
import { signatureRequirement, type SignaturePower } from '../src/modules/business-lending/signature-requirements.js';
import { businessLendingPolicySchema } from '../src/modules/compliance/business-lending-policy.js';

const period = (extra: Record<string, unknown> = {}) => ({
  label: 'Ejercicio 2025', endDate: '2025-12-31', months: 12, audited: true,
  revenue: '1200000.00', costOfSales: '700000.00', operatingExpenses: '200000.00', depreciation: '50000.00',
  interestExpense: '30000.00', taxes: '20000.00', currentAssets: '400000.00', currentLiabilities: '250000.00',
  totalAssets: '1500000.00', totalLiabilities: '900000.00', equity: '600000.00', ...extra
});
const input = (extra: Record<string, unknown> = {}) => analysisInputSchema.parse({
  expectedVersion: 0, idempotencyKey: '11111111-1111-4111-8111-111111111111', currency: 'dop', periods: [period()],
  debts: [{ creditor: 'Banco Sintético', balance: '500000.00', monthlyPayment: '15000.00' }], reason: 'Estados sintéticos', ...extra
});

test('aritmética exacta en centavos y un solo redondeo de presentación', () => {
  assert.equal(cents('1234.5'), 123450n);
  assert.equal(cents('-0.01'), -1n);
  assert.equal(ratio(1n, 3n), '0.3333');
  assert.equal(ratio(2n, 3n), '0.6667');
  assert.equal(ratio(5n, 0n), null, 'sin denominador no hay cociente');
  assert.equal(ratio(5n, -2n), null, 'patrimonio negativo: no se informa un cociente engañoso');
});

test('indicadores del período y cobertura del servicio de la deuda', () => {
  const r = computeIndicators(input());
  const p = r.periods[0]!;
  assert.equal(p.grossProfit, '500000.00');
  assert.equal(p.operatingIncome, '300000.00');
  assert.equal(p.ebitda, '350000.00');
  assert.equal(p.netIncome, '250000.00');
  assert.equal(p.currentRatio, '1.6000');
  assert.equal(p.debtToEquity, '1.5000');
  assert.equal(r.annualDebtService, '180000.00');
  assert.equal(r.dscr, '1.9444', '350000 / 180000');
  assert.equal(r.dscrWithProposal, null);
});

test('período parcial se anualiza; propuesta suma su servicio; el más reciente es la referencia', () => {
  const r = computeIndicators(input({
    periods: [period(), period({ label: 'Semestre 2026', endDate: '2026-06-30', months: 6, revenue: '600000.00', costOfSales: '350000.00',
      operatingExpenses: '100000.00', depreciation: '25000.00' })],
    proposal: { amount: '300000.00', termMonths: 24, estimatedMonthlyPayment: '15000.00' }
  }));
  assert.equal(r.referencePeriod, '2026-06-30');
  assert.equal(r.periods.at(-1)!.annualizedEbitda, '350000.00');
  assert.equal(r.annualDebtServiceWithProposal, '360000.00');
  assert.equal(r.dscrWithProposal, '0.9722');
  assert.equal(r.debtToAnnualEbitda, '2.2857', '(500000 + 300000) / 350000');
});

test('validación: importes con dos decimales, sin negativos donde no caben y fechas únicas', () => {
  assert.throws(() => input({ periods: [period({ revenue: '1.005' })] }));
  assert.throws(() => input({ periods: [period({ revenue: '-1' })] }));
  assert.doesNotThrow(() => input({ periods: [period({ equity: '-100000.00' })] }), 'el patrimonio puede ser negativo');
  assert.throws(() => input({ periods: [period(), period()] }), 'dos períodos con la misma fecha');
});

test('sin política no hay juicio; con política se compara solo lo que define', () => {
  const indicators = computeIndicators(input());
  assert.deepEqual(compareWithPolicy(indicators, null), { dscr: 'NOT_DEFINED', debtToEquity: 'NOT_DEFINED', currentRatio: 'NOT_DEFINED' });
  const policy = businessLendingPolicySchema.parse({ schema: 'business-lending-v1', requiredActs: ['LOAN_REQUEST', 'CONTRACT_SIGN'],
    requiredDocumentCategories: ['COMMERCIAL_REGISTRY'], requireStructuredLimits: false, allowPartialScreeningCoverage: false,
    financialStatements: { minimumPeriods: 1, maximumAgeMonths: 18, auditedRequired: false },
    indicators: { minimumDscr: '2.0', maximumDebtToEquity: null, minimumCurrentRatio: '1.5' } });
  assert.deepEqual(compareWithPolicy(indicators, policy), { dscr: 'DOES_NOT_MEET', debtToEquity: 'NOT_DEFINED', currentRatio: 'MEETS' });
  assert.throws(() => businessLendingPolicySchema.parse({ ...policy, requiredActs: [] }), 'la institución elige al menos un acto');
});

const power = (id: string, mode: 'INDIVIDUAL' | 'JOINT', required = 1, extra: Partial<SignaturePower> = {}): SignaturePower => ({
  powerId: `p-${id}`, relationshipId: `r-${id}`, effective: true, acts: ['CONTRACT_SIGN'], signatureMode: mode, requiredSignatures: required, ...extra
});
const sign = (id: string, version = 2) => ({ powerId: `p-${id}`, relationshipId: `r-${id}`, contractVersion: version });

test('firma individual: una firma válida basta', () => {
  const r = signatureRequirement('CONTRACT_SIGN', 2, [power('a', 'INDIVIDUAL')], [sign('a')]);
  assert.equal(r.satisfied, true);
  assert.equal(r.mode, 'INDIVIDUAL');
});

test('firma mancomunada: representantes distintos, misma versión y poder vigente para el acto', () => {
  const powers = [power('a', 'JOINT', 2), power('b', 'JOINT', 2), power('c', 'JOINT', 2, { effective: false }),
    power('d', 'JOINT', 2, { acts: ['LOAN_REQUEST'] })];
  assert.equal(signatureRequirement('CONTRACT_SIGN', 2, powers, [sign('a')]).satisfied, false);
  assert.ok(signatureRequirement('CONTRACT_SIGN', 2, powers, [sign('a')]).reasons.includes('SIGNATURE_JOINT_INCOMPLETE'));
  assert.equal(signatureRequirement('CONTRACT_SIGN', 2, powers, [sign('a'), sign('a')]).satisfied, false, 'la misma persona no cuenta dos veces');
  assert.equal(signatureRequirement('CONTRACT_SIGN', 2, powers, [sign('a'), sign('b', 1)]).satisfied, false, 'otra versión del contrato');
  assert.equal(signatureRequirement('CONTRACT_SIGN', 2, powers, [sign('a'), sign('c')]).satisfied, false, 'poder no vigente');
  assert.equal(signatureRequirement('CONTRACT_SIGN', 2, powers, [sign('a'), sign('d')]).satisfied, false, 'poder sin el acto');
  assert.equal(signatureRequirement('CONTRACT_SIGN', 2, powers, [sign('a'), sign('b')]).satisfied, true);
  assert.equal(signatureRequirement('CONTRACT_SIGN', 2, [power('a', 'JOINT', 3), power('b', 'JOINT', 2)], [sign('a'), sign('b')]).satisfied,
    false, 'se exige el mayor número de firmas de los poderes que firman');
  assert.ok(signatureRequirement('CONTRACT_SIGN', 2, powers, [{ powerId: 'p-a', relationshipId: 'r-b', contractVersion: 2 }])
    .reasons.includes('SIGNATURE_POWER_MISMATCH'));
});
