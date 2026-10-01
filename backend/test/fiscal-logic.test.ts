import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FISCAL_DOCUMENT_TYPES, FiscalRuleError, buildFiscalReport, computeIr2, derivedAdjustments, expectedItbis,
  fiscalReportOf, fiscalYearRange, isValidNcf, paymentDocumentLines, paymentFiscalParts, periodRange, toDopMinor,
  type ChargeRuleSnapshot, type FiscalReportDocument, type TaxCodeSnapshot
} from '../src/modules/fiscal/fiscal.logic.js';

const codes: TaxCodeSnapshot[] = [
  { id: 'c-int', code: 'FINANCIAL_INTEREST_EXEMPT_ITBIS', taxKind: 'ITBIS', treatment: 'EXEMPT', rate: '0.0000', appliesTo: 'SALE' },
  { id: 'c-18', code: 'ITBIS_18', taxKind: 'ITBIS', treatment: 'TAXABLE', rate: '18.0000', appliesTo: 'BOTH' },
  { id: 'c-ns', code: 'ITBIS_NOT_SUBJECT', taxKind: 'ITBIS', treatment: 'NOT_SUBJECT', rate: '0.0000', appliesTo: 'BOTH' },
  { id: 'c-ret', code: 'ITBIS_WITHHOLDING_30', taxKind: 'ITBIS', treatment: 'WITHHOLDING', rate: '30.0000', appliesTo: 'PURCHASE' }
];
const interestRule: ChargeRuleSnapshot = { chargeCategory: 'INTEREST', taxCode: 'FINANCIAL_INTEREST_EXEMPT_ITBIS', itemKind: 'SERVICES', incomeType: '02' };

test('catálogo e-CF: E31 a E47 preparados con su equivalente NCF', () => {
  for (const code of ['E31', 'E32', 'E33', 'E34', 'E41', 'E43', 'E44', 'E45', 'E46', 'E47']) {
    const type = FISCAL_DOCUMENT_TYPES[code]!;
    assert.equal(type.series, 'E');
    assert.equal(FISCAL_DOCUMENT_TYPES[type.equivalent]!.equivalent, code);
  }
  assert.equal(fiscalReportOf('ISSUED', 'E32'), '607');
  assert.equal(fiscalReportOf('RECEIVED', 'B01'), '606');
  assert.equal(fiscalReportOf('ISSUED', 'B11'), '606', 'Compras a informales: 606.');
  assert.equal(fiscalReportOf('ISSUED', 'E43'), '606', 'Gastos menores: 606.');
  assert.equal(fiscalReportOf('ISSUED', 'E47'), '609', 'Pagos al exterior: 609.');
  assert.ok(isValidNcf('B0100000001', 'B01'));
  assert.ok(isValidNcf('E310000000001', 'E31'));
  assert.ok(!isValidNcf('B010000001'), 'NCF de 11 caracteres');
  assert.ok(!isValidNcf('E3100000001'), 'e-NCF de 13 caracteres');
  assert.ok(!isValidNcf('B0100000001', 'B02'));
  assert.ok(!isValidNcf('B9900000001'), 'tipo inexistente');
});

test('reparto de un cobro: cargos por peso de cada cargo; el ITBIS del préstamo aparte', () => {
  const parts = paymentFiscalParts({
    interest: 20000n, lateFee: 500n, charges: 2950n, other: 0n,
    loanCharges: [{ category: 'SERVICE_FEE', amountMinor: 10000n }, { category: 'TAX', amountMinor: 1800n }]
  });
  assert.equal(parts.categories.get('INTEREST'), 20000n);
  assert.equal(parts.categories.get('LATE_FEE'), 500n);
  assert.equal(parts.categories.get('SERVICE_FEE'), 2500n);
  assert.equal(parts.itbis, 450n);
  const unknown = paymentFiscalParts({ interest: 0n, lateFee: 0n, charges: 100n, other: 0n, loanCharges: [] });
  assert.equal(unknown.categories.get('OTHER'), 100n, 'Cargo sin detalle: OTHER, nunca interés.');
});

test('líneas del comprobante: solo el interés trae tratamiento; mora y cargos no se asumen', () => {
  const parts = paymentFiscalParts({ interest: 20000n, lateFee: 500n, charges: 0n, other: 0n, loanCharges: [] });
  assert.throws(() => paymentDocumentLines(parts, [interestRule], codes),
    (error: unknown) => error instanceof FiscalRuleError && error.code === 'FISCAL_CHARGE_UNCLASSIFIED'
      && (error.details['categories'] as string[]).join() === 'LATE_FEE');
  const lateFeeRule: ChargeRuleSnapshot = { chargeCategory: 'LATE_FEE', taxCode: 'ITBIS_NOT_SUBJECT', itemKind: 'SERVICES', incomeType: '06' };
  const built = paymentDocumentLines(parts, [interestRule, lateFeeRule], codes);
  assert.deepEqual(built.lines.map((line) => [line.chargeCategory, line.treatment, line.baseMinor, line.itbisMinor]),
    [['INTEREST', 'EXEMPT', 20000n, 0n], ['LATE_FEE', 'NOT_SUBJECT', 500n, 0n]]);
  assert.equal(built.incomeType, '02', 'El concepto de mayor importe define el tipo de ingreso.');
  // Una regla que apunta a una retención no clasifica una venta.
  assert.throws(() => paymentDocumentLines(parts, [interestRule, { ...lateFeeRule, taxCode: 'ITBIS_WITHHOLDING_30' }], codes),
    (error: unknown) => (error as FiscalRuleError).code === 'FISCAL_CHARGE_UNCLASSIFIED');
});

test('ITBIS: repartido entre líneas gravadas; sin base o sin ITBIS cobrado se rechaza', () => {
  const feeRule: ChargeRuleSnapshot = { chargeCategory: 'SERVICE_FEE', taxCode: 'ITBIS_18', itemKind: 'SERVICES', incomeType: '01' };
  const legalRule: ChargeRuleSnapshot = { chargeCategory: 'LEGAL_FEE', taxCode: 'ITBIS_18', itemKind: 'SERVICES', incomeType: '01' };
  const parts = { categories: new Map([['SERVICE_FEE', 10000n], ['LEGAL_FEE', 5000n]] as const), itbis: 2700n };
  const built = paymentDocumentLines(parts as never, [feeRule, legalRule], codes);
  assert.deepEqual(built.lines.map((line) => line.itbisMinor), [1800n, 900n]);
  assert.throws(() => paymentDocumentLines({ categories: new Map([['INTEREST', 100n]]), itbis: 18n } as never, [interestRule], codes),
    (error: unknown) => (error as FiscalRuleError).code === 'FISCAL_ITBIS_WITHOUT_TAXABLE_BASE');
  assert.throws(() => paymentDocumentLines({ categories: new Map([['SERVICE_FEE', 100n]]), itbis: 0n } as never, [feeRule], codes),
    (error: unknown) => (error as FiscalRuleError).code === 'FISCAL_ITBIS_MISSING');
  assert.throws(() => paymentDocumentLines({ categories: new Map(), itbis: 0n } as never, [interestRule], codes),
    (error: unknown) => (error as FiscalRuleError).code === 'FISCAL_NOTHING_TO_DOCUMENT');
  assert.equal(expectedItbis(2500n, '18.0000'), 450n);
  assert.equal(expectedItbis(333n, '18.0000'), 60n);
});

test('períodos y moneda', () => {
  assert.deepEqual(periodRange('202602'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(periodRange('202412'), { from: '2024-12-01', to: '2024-12-31' });
  assert.throws(() => periodRange('202613'));
  assert.deepEqual(fiscalYearRange(2026, 12), { from: '2026-01-01', to: '2026-12-31' });
  assert.deepEqual(fiscalYearRange(2026, 6), { from: '2025-07-01', to: '2026-06-30' });
  assert.deepEqual(fiscalYearRange(2026, 3), { from: '2025-04-01', to: '2026-03-31' });
  assert.equal(toDopMinor('100.00', '58.500000'), 585000n);
  assert.equal(toDopMinor('0.01', '58.555000'), 59n);
});

function document(overrides: Partial<FiscalReportDocument>): FiscalReportDocument {
  return {
    id: 'd1', direction: 'ISSUED', documentType: 'B02', documentKind: 'CONSUMER', ncf: 'B0200000001', modifiedNcf: null,
    issueDate: '2026-09-15', paymentDate: '2026-09-15', withholdingDate: null, currency: 'DOP', exchangeRate: '1.000000',
    counterpartyIdType: 'NONE', counterpartyTaxId: null, counterpartyName: 'Cliente', counterpartyCountry: null,
    incomeType: '02', expenseType: null, paymentMethod: 'CASH', goodsAmount: '0.00', servicesAmount: '1025.00',
    taxableAmount: '25.00', exemptAmount: '1000.00', itbisAmount: '4.50', itbisWithheld: '0.00', itbisToCost: '0.00',
    isrWithheld: '0.00', isrWithholdingType: null, selectiveTax: '0.00', otherTaxes: '0.00', legalTip: '0.00',
    status: 'VALID', voidReasonCode: null, voidDate: null, ecfStatus: 'NOT_APPLICABLE', sourceType: 'payment',
    sourceStatus: 'CONFIRMED',
    lines: [{ treatment: 'EXEMPT', rate: '0.0000', baseAmount: '1000.00', itbisAmount: '0.00' },
      { treatment: 'TAXABLE', rate: '18.0000', baseAmount: '25.00', itbisAmount: '4.50' }],
    ...overrides
  };
}
const RNC = '131246796';

test('607: cabecera, columnas, forma de pago y validaciones', () => {
  const result = buildFiscalReport({ report: '607', period: '202609', taxpayerId: RNC, consumerIdThreshold: '250000.00',
    documents: [document({}), document({ id: 'x', issueDate: '2026-08-31', ncf: 'B0200000009' }),
      document({ id: 'r', direction: 'RECEIVED', documentType: 'B01', ncf: 'B0100000044' })] });
  assert.equal(result.rows.length, 1, 'Solo comprobantes emitidos de venta del período.');
  assert.equal(result.content.split('\r\n')[0], `607|${RNC}|202609|1`);
  const row = result.rows[0]!;
  assert.equal(row.length, 23);
  assert.deepEqual([row[2], row[4], row[5], row[7], row[8], row[16], row[17]],
    ['B0200000001', '02', '20260915', '1025.00', '4.50', '1029.50', '0.00']);
  assert.equal(result.validation.errorCount, 0);
  assert.equal(result.totals['invoiced'], '1025.00');

  const invalid = buildFiscalReport({ report: '607', period: '202609', taxpayerId: RNC, consumerIdThreshold: '1000.00',
    documents: [document({ sourceStatus: 'VOIDED' }), document({ id: 'e', ncf: 'E320000000001', documentType: 'E32', ecfStatus: 'NOT_SENT' }),
      document({ id: 'b', ncf: 'B0100000001', documentType: 'B01', documentKind: 'INVOICE' }),
      document({ id: 'n', ncf: 'B0400000001', documentType: 'B04', documentKind: 'CREDIT_NOTE' }),
      document({ id: 'i', ncf: 'B0200000002', lines: [{ treatment: 'TAXABLE', rate: '18.0000', baseAmount: '25.00', itbisAmount: '9.00' }] }),
      document({ id: 'u', ncf: 'B0200000003', currency: 'USD' })] });
  const codesFound = invalid.validation.issues.map((issue) => issue.code);
  for (const code of ['SOURCE_VOIDED', 'ECF_NOT_TRANSMITTED', 'COUNTERPARTY_REQUIRED', 'CONSUMER_ID_REQUIRED',
    'MODIFIED_NCF_REQUIRED', 'ITBIS_RATE_MISMATCH', 'EXCHANGE_RATE_REQUIRED']) {
    assert.ok(codesFound.includes(code), `falta ${code}`);
  }
  assert.equal(invalid.validation.issues.find((issue) => issue.code === 'ECF_NOT_TRANSMITTED')!.severity, 'WARNING');
});

test('606: proveedor, retenciones, ITBIS por adelantar y fecha de pago', () => {
  const received = document({ direction: 'RECEIVED', documentType: 'B01', documentKind: 'INVOICE', ncf: 'B0100004567',
    counterpartyIdType: 'RNC', counterpartyTaxId: RNC, expenseType: '02', incomeType: null, paymentMethod: 'BANK',
    taxableAmount: '1000.00', exemptAmount: '0.00', servicesAmount: '1000.00', itbisAmount: '180.00',
    itbisWithheld: '54.00', itbisToCost: '30.00', isrWithheld: '100.00', isrWithholdingType: '02',
    lines: [{ treatment: 'TAXABLE', rate: '18.0000', baseAmount: '1000.00', itbisAmount: '180.00' }] });
  const minor = document({ id: 'm', documentType: 'B13', documentKind: 'MINOR_EXPENSE', ncf: 'B1300000001',
    expenseType: '09', incomeType: null, taxableAmount: '0.00', exemptAmount: '200.00', servicesAmount: '200.00',
    itbisAmount: '0.00', lines: [{ treatment: 'EXEMPT', rate: '0.0000', baseAmount: '200.00', itbisAmount: '0.00' }] });
  const result = buildFiscalReport({ report: '606', period: '202609', taxpayerId: RNC, consumerIdThreshold: '250000.00',
    documents: [received, minor] });
  assert.equal(result.validation.errorCount, 0, JSON.stringify(result.validation));
  const row = result.rows.find((item) => item[3] === 'B0100004567')!;
  assert.equal(row.length, 23);
  assert.deepEqual([row[0], row[1], row[2], row[6], row[9], row[10], row[11], row[13], row[14], row[16], row[17], row[22]],
    [RNC, '1', '02', '20260915', '1000.00', '180.00', '54.00', '30.00', '150.00', '02', '100.00', '02']);
  const missing = buildFiscalReport({ report: '606', period: '202609', taxpayerId: RNC, consumerIdThreshold: '0',
    documents: [{ ...received, expenseType: null, paymentDate: null }] });
  assert.deepEqual(missing.validation.issues.map((issue) => issue.code).sort(), ['EXPENSE_TYPE_REQUIRED', 'PAYMENT_DATE_REQUIRED']);
});

test('608 y 609', () => {
  const voided = buildFiscalReport({ report: '608', period: '202609', taxpayerId: RNC, consumerIdThreshold: '0',
    documents: [document({ status: 'VOIDED', voidReasonCode: '05', voidDate: '2026-09-20' }),
      document({ id: 'v2', ncf: 'B0200000002', status: 'VOIDED', voidReasonCode: '04', voidDate: '2026-10-01' })],
    voidedNumbers: [{ ncf: 'B0200000007', voidDate: '2026-09-02', voidReasonCode: '03' }] });
  assert.deepEqual(voided.rows, [['B0200000001', '20260915', '05'], ['B0200000007', '20260902', '03']]);
  assert.equal(voided.content.split('\r\n')[0], `608|${RNC}|202609|2`);
  const foreign = document({ documentType: 'B17', documentKind: 'FOREIGN_PAYMENT', ncf: 'B1700000001',
    counterpartyIdType: 'FOREIGN', counterpartyTaxId: 'US-123', counterpartyCountry: 'US', counterpartyName: 'Cloud Inc',
    expenseType: '03', incomeType: null, taxableAmount: '0.00', exemptAmount: '500.00', servicesAmount: '500.00',
    itbisAmount: '0.00', isrWithheld: '135.00', isrWithholdingType: '07', withholdingDate: '2026-09-15',
    lines: [{ treatment: 'NOT_SUBJECT', rate: '0.0000', baseAmount: '500.00', itbisAmount: '0.00' }] });
  const report609 = buildFiscalReport({ report: '609', period: '202609', taxpayerId: RNC, consumerIdThreshold: '0', documents: [foreign] });
  assert.equal(report609.validation.errorCount, 0);
  assert.deepEqual(report609.rows[0], ['Cloud Inc', 'US', 'US-123', '03', 'B1700000001', '20260915', '20260915', '500.00', '135.00']);
  const bad = buildFiscalReport({ report: '609', period: '202609', taxpayerId: '123', consumerIdThreshold: '0',
    documents: [{ ...foreign, withholdingDate: null }] });
  assert.deepEqual(bad.validation.issues.map((issue) => issue.code).sort(), ['TAXPAYER_ID_INVALID', 'WITHHOLDING_DATE_REQUIRED']);
});

test('IR-2: libros, ajuste fiscal y monto fiscal por línea; cuentas sin mapear son error', () => {
  const lines = [
    { id: 'a', annex: 'A1', lineCode: 'A-1', description: 'Activos', section: 'ASSET' as const, sortOrder: 1 },
    { id: 'p', annex: 'A1', lineCode: 'A-2', description: 'Pasivos', section: 'LIABILITY' as const, sortOrder: 2 },
    { id: 'i', annex: 'B1', lineCode: 'B-1', description: 'Ingresos', section: 'INCOME' as const, sortOrder: 1 },
    { id: 'g', annex: 'B1', lineCode: 'B-2', description: 'Gastos', section: 'EXPENSE' as const, sortOrder: 2 }
  ];
  const accounts = [
    { accountId: 'cash', accountCode: '1100', accountName: 'Caja', accountType: 'ASSET', balanceMinor: 150000n },
    { accountId: 'loan', accountCode: '2100', accountName: 'Préstamo recibido', accountType: 'LIABILITY', balanceMinor: -100000n },
    { accountId: 'inc', accountCode: '4100', accountName: 'Intereses', accountType: 'INCOME', balanceMinor: -80000n },
    { accountId: 'exp', accountCode: '5300', accountName: 'Gastos', accountType: 'EXPENSE', balanceMinor: 30000n }
  ];
  const mappings = [{ accountId: 'cash', ir2LineId: 'a' }, { accountId: 'loan', ir2LineId: 'p' },
    { accountId: 'inc', ir2LineId: 'i' }, { accountId: 'exp', ir2LineId: 'g' }];
  const adjustments = [
    ...derivedAdjustments({
      depreciation: [{ id: 'd', assetReference: 'V1', accountId: 'exp', bookMinor: 20000n, fiscalMinor: 15000n }],
      nondeductible: [{ id: 'n', accountId: 'exp', percent: '10', reason: 'Parcial', expenseMinor: 30000n }]
    }),
    { id: 'm', kind: 'EXEMPT_INCOME', direction: 'NEGATIVE' as const, amountMinor: 1000n, ir2LineId: 'i', accountId: null,
      description: 'Exento', origin: 'MANUAL' }
  ];
  const result = computeIr2({ lines, mappings, accounts, adjustments });
  assert.equal(result.bookResult, '500.00');
  assert.equal(result.positiveAdjustments, '80.00', 'depreciación 50 + no deducible 30');
  assert.equal(result.negativeAdjustments, '10.00');
  assert.equal(result.taxableIncome, '570.00');
  assert.equal(result.balanceCheck, '0.00');
  const expense = result.rows.find((row) => row.ir2LineId === 'g')!;
  assert.deepEqual([expense.bookAmount, expense.fiscalAdjustment, expense.fiscalAmount], ['300.00', '-80.00', '220.00']);
  const income = result.rows.find((row) => row.ir2LineId === 'i')!;
  assert.deepEqual([income.bookAmount, income.fiscalAmount], ['800.00', '790.00']);
  const partial = computeIr2({ lines, mappings: mappings.slice(0, 3), accounts, adjustments: [] });
  assert.deepEqual(partial.unmapped.map((row) => row.accountCode), ['5300']);
  assert.notEqual(partial.balanceCheck, '0.00');
});
