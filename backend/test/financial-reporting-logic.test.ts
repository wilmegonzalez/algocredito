import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  allocate, buildBalanceSheet, buildCashFlow, buildIncomeStatement, classifyCounterpart, compareCashFlowRows, comparativeRange,
  fiscalYearStart, minusYears, natural, resolveAccountLines, roundToScale, subtree,
  type AccountNode, type CashFlowRule, type ReportLine, type StatementColumn, type StatementRow
} from '../src/modules/financial-reporting/financial-reporting.logic.js';

const account = (id: string, parentId: string | null, accountType: AccountNode['accountType'], normalBalance: 'DEBIT' | 'CREDIT' = 'DEBIT'): AccountNode =>
  ({ id, parentId, code: id, name: id, accountType, normalBalance });

const tree: AccountNode[] = [
  account('1', null, 'ASSET'), account('11', '1', 'ASSET'), account('1101', '11', 'ASSET'),
  account('15', '1', 'ASSET'), account('1500', '15', 'ASSET'), account('1590', '15', 'ASSET', 'CREDIT'),
  account('2', null, 'LIABILITY', 'CREDIT'), account('2400', '2', 'LIABILITY', 'CREDIT'),
  account('3', null, 'EQUITY', 'CREDIT'), account('3100', '3', 'EQUITY', 'CREDIT'),
  account('4', null, 'INCOME', 'CREDIT'), account('4100', '4', 'INCOME', 'CREDIT'),
  account('5', null, 'EXPENSE'), account('5300', '5', 'EXPENSE'), account('5500', '5', 'EXPENSE')
];
const line = (id: string, statement: ReportLine['statement'], section: string, sortOrder = 0): ReportLine =>
  ({ id, statement, lineKey: id.toUpperCase(), label: id, section, sortOrder });

test('fechas: comparativos, años bisiestos y ejercicio', () => {
  assert.deepEqual(comparativeRange('2026-04-01', '2026-04-30', 'PREVIOUS_PERIOD'), { from: '2026-03-01', to: '2026-03-31' });
  assert.deepEqual(comparativeRange('2026-03-01', '2026-03-31', 'PREVIOUS_PERIOD'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(comparativeRange('2026-01-01', '2026-03-31', 'PREVIOUS_PERIOD'), { from: '2025-10-01', to: '2025-12-31' });
  assert.deepEqual(comparativeRange('2026-04-10', '2026-04-19', 'PREVIOUS_PERIOD'), { from: '2026-03-31', to: '2026-04-09' });
  assert.deepEqual(comparativeRange('2024-02-01', '2024-02-29', 'PREVIOUS_YEAR'), { from: '2023-02-01', to: '2023-02-28' });
  assert.equal(comparativeRange('2026-04-01', '2026-04-30', 'NONE'), null);
  assert.equal(minusYears('2024-02-29', 1), '2023-02-28');
  assert.equal(fiscalYearStart('2026-05-10', 1), '2026-01-01');
  assert.equal(fiscalYearStart('2026-05-10', 7), '2025-07-01');
  assert.equal(fiscalYearStart('2026-07-01', 7), '2026-07-01');
});

test('redondeo: mitad alejándose de cero, en centavos exactos', () => {
  assert.equal(roundToScale(12345n, 'UNITS'), 12300n);
  assert.equal(roundToScale(12350n, 'UNITS'), 12400n);
  assert.equal(roundToScale(-12350n, 'UNITS'), -12400n);
  assert.equal(roundToScale(4999999n, 'THOUSANDS'), 5000000n);
  assert.equal(roundToScale(4949999n, 'THOUSANDS'), 4900000n);
  assert.equal(roundToScale(1n, 'CENTS'), 1n);
});

test('mapeos: la cuenta hereda la línea del antecesor más cercano; la subcuenta gana', () => {
  const resolved = resolveAccountLines(tree, [{ accountId: '1', reportLineId: 'other' }, { accountId: '15', reportLineId: 'ppe' },
    { accountId: '1590', reportLineId: 'allowance' }]);
  assert.equal(resolved.get('1101'), 'other');
  assert.equal(resolved.get('1500'), 'ppe');
  assert.equal(resolved.get('1590'), 'allowance');
  assert.equal(resolved.get('2400'), undefined);
  assert.deepEqual([...subtree(tree, ['15'])].sort(), ['15', '1500', '1590']);
  assert.equal(natural('ASSET', -500n), -500n, 'contracuenta de activo resta');
  assert.equal(natural('LIABILITY', -500n), 500n);
});

const columns: StatementColumn[] = [{ key: 'current', label: 'c', from: null, to: '2026-04-30' }];

test('situación: ecuación, contracuentas, resultados sin cerrar y sin mapear', () => {
  const lines = [line('cash', 'BALANCE_SHEET', 'ASSET'), line('ppe', 'BALANCE_SHEET', 'ASSET'),
    line('debt', 'BALANCE_SHEET', 'LIABILITY'), line('capital', 'BALANCE_SHEET', 'EQUITY')];
  const accountLines = resolveAccountLines(tree, [{ accountId: '11', reportLineId: 'cash' }, { accountId: '15', reportLineId: 'ppe' },
    { accountId: '2', reportLineId: 'debt' }, { accountId: '3', reportLineId: 'capital' }]);
  const balances = { current: { byAccount: new Map([['1101', 6200000n], ['1500', 1000000n], ['1590', -50000n],
    ['2400', -2000000n], ['3100', -5000000n], ['4100', -300000n], ['5300', 150000n]]) } };
  const report = buildBalanceSheet({ accounts: tree, lines, accountLines, columns, balances,
    results: { current: { priorYears: 0n, currentYear: 150000n } }, scale: 'CENTS', partialDimension: false });
  assert.deepEqual(report.validations, []);
  assert.deepEqual(report.totals.current, { assets: '71500.00', liabilities: '20000.00', equity: '51500.00', difference: '0.00' });
  assert.equal(report.rows.find((row) => row.lineId === 'ppe')!.amounts.current, '9500.00');
  const broken = buildBalanceSheet({ accounts: tree, lines, accountLines, columns, balances,
    results: { current: { priorYears: 0n, currentYear: 0n } }, scale: 'CENTS', partialDimension: false });
  assert.equal(broken.validations[0]!.code, 'EQUATION_MISMATCH');
  const partial = buildBalanceSheet({ accounts: tree, lines, accountLines, columns, balances,
    results: { current: { priorYears: 0n, currentYear: 0n } }, scale: 'CENTS', partialDimension: true });
  assert.equal(partial.validations[0]!.severity, 'WARNING');
  const unmapped = buildBalanceSheet({ accounts: tree, lines, accountLines: resolveAccountLines(tree, [{ accountId: '11', reportLineId: 'cash' }]),
    columns, balances, results: { current: { priorYears: 0n, currentYear: 150000n } }, scale: 'CENTS', partialDimension: false });
  assert.equal(unmapped.totals.current.difference, '0.00', 'Lo no mapeado se muestra aparte y sigue sumando.');
  assert.ok(unmapped.rows.some((row) => row.kind === 'UNMAPPED'));
});

test('resultados: ingresos − gastos, comparativo y contraprueba contra el mayor', () => {
  const lines = [line('income', 'INCOME_STATEMENT', 'INCOME'), line('admin', 'INCOME_STATEMENT', 'EXPENSE', 1),
    line('tech', 'INCOME_STATEMENT', 'EXPENSE', 2)];
  const accountLines = resolveAccountLines(tree, [{ accountId: '4', reportLineId: 'income' }, { accountId: '5300', reportLineId: 'admin' },
    { accountId: '5500', reportLineId: 'tech' }]);
  const report = buildIncomeStatement({ accounts: tree, lines, accountLines,
    columns: [{ key: 'current', label: 'c', from: '2026-04-01', to: '2026-04-30' }, { key: 'comparative', label: 'p', from: '2026-03-01', to: '2026-03-31' }],
    balances: { current: { byAccount: new Map([['4100', -300000n], ['5300', 30040n], ['5500', 40n]]) },
      comparative: { byAccount: new Map([['5300', 200000n]]) } }, scale: 'UNITS' });
  assert.deepEqual(report.totals.current, { income: '3000.00', expense: '300.80', result: '2699.20' });
  assert.deepEqual(report.totals.comparative, { income: '0.00', expense: '2000.00', result: '-2000.00' });
  assert.ok(report.validations.some((item) => item.code === 'ROUNDING_DIFFERENCE'));
  assert.equal(report.rows.find((row) => row.label === 'Resultado del período')!.amounts.current, '2699.00');
});

test('flujo: reparto exacto, precedencia de reglas, traslados internos y cuadre con el efectivo', () => {
  assert.deepEqual(allocate(10000n, [8000n, 2000n]), [8000n, 2000n]);
  assert.deepEqual(allocate(100n, [1n, 1n, 1n]), [34n, 33n, 33n]);
  assert.deepEqual(allocate(-1000n, [-1000n]), [-1000n]);
  const rules: CashFlowRule[] = [
    { reportLineId: 'class', accountIds: null, roleCode: null, operationType: null, accountType: 'INCOME' },
    { reportLineId: 'operation', accountIds: null, roleCode: null, operationType: 'MANUAL_JOURNAL', accountType: null },
    { reportLineId: 'role', accountIds: null, roleCode: 'INTEREST_INCOME', operationType: null, accountType: null },
    { reportLineId: 'account', accountIds: new Set(['4100']), roleCode: null, operationType: null, accountType: null },
    { reportLineId: 'both', accountIds: new Set(['4100']), roleCode: null, operationType: 'LOAN_PAYMENT', accountType: null }
  ];
  const classify = (operationType: string, roles: string[] = []) => classifyCounterpart(rules,
    { accountId: '4100', operationType, accountType: 'INCOME', roles: new Set(roles) });
  assert.equal(classify('LOAN_PAYMENT'), 'both');
  assert.equal(classify('MANUAL_JOURNAL', ['INTEREST_INCOME']), 'account');
  assert.equal(classifyCounterpart(rules.slice(0, 3), { accountId: '4100', operationType: 'MANUAL_JOURNAL', accountType: 'INCOME', roles: new Set(['INTEREST_INCOME']) }), 'role');
  assert.equal(classifyCounterpart(rules.slice(0, 2), { accountId: '4100', operationType: 'MANUAL_JOURNAL', accountType: 'INCOME', roles: new Set() }), 'operation');
  assert.equal(classifyCounterpart(rules.slice(0, 1), { accountId: '1500', operationType: 'X', accountType: 'ASSET', roles: new Set() }), null);

  const reportLines = [line('op', 'CASH_FLOW', 'OPERATING'), line('inv', 'CASH_FLOW', 'INVESTING')];
  const flowRules: CashFlowRule[] = [{ reportLineId: 'op', accountIds: null, roleCode: null, operationType: null, accountType: 'INCOME' }];
  const flow = buildCashFlow({
    lines: [
      { entryId: 'e1', operationType: 'X', accountId: '1101', signed: 300000n, isCash: true, inScope: true },
      { entryId: 'e1', operationType: 'X', accountId: '4100', signed: -300000n, isCash: false, inScope: true },
      { entryId: 'e2', operationType: 'X', accountId: '1101', signed: -1000000n, isCash: true, inScope: true },
      { entryId: 'e2', operationType: 'X', accountId: '1500', signed: 1000000n, isCash: false, inScope: true },
      // Traslado a la caja de otra sucursal: efectivo contra efectivo fuera del filtro.
      { entryId: 'e3', operationType: 'X', accountId: '1101', signed: -50000n, isCash: true, inScope: true },
      { entryId: 'e3', operationType: 'X', accountId: '1101', signed: 50000n, isCash: true, inScope: false }
    ],
    rules: flowRules, reportLines, accountType: new Map(tree.map((item) => [item.id, item.accountType])),
    rolesByAccount: new Map(), openingCash: 1000000n, closingCash: 250000n, scale: 'CENTS'
  });
  assert.deepEqual([flow.totals.operating, flow.totals.unclassified, flow.totals.internal, flow.totals.net],
    ['3000.00', '-10000.00', '-500.00', '-7500.00']);
  assert.deepEqual(flow.validations.map((item) => item.code), ['CASH_FLOW_UNCLASSIFIED']);
  assert.equal(flow.unclassifiedAccounts.get('1500'), -1000000n);
});

test('contrato: sin códigos de cuenta fijos, sin float para dinero, solo asientos asentados', () => {
  const source = ['logic', 'service', 'repository'].map((layer) =>
    readFileSync(new URL(`../src/modules/financial-reporting/financial-reporting.${layer}.ts`, import.meta.url), 'utf8')).join('\n');
  assert.doesNotMatch(source, /'\d+(\.\d+){2,}'|code\s*=\s*'\d+'|code === '\d+'/, 'ningún código de cuenta (como 1.2.01) en el código');
  assert.doesNotMatch(source, /parseFloat|Number\([^)]*(amount|balance|debit|credit)/i, 'ningún importe por punto flotante');
  assert.match(source, /e\.entry_kind = 'POSTING' AND e\.status IN \('POSTED', 'REVERSED'\)/);
  assert.doesNotMatch(source, /INSERT INTO accounting_journal|UPDATE accounting_journal|INSERT INTO accounting_events/);
  const routes = readFileSync(new URL('../src/modules/financial-reporting/financial-reporting.routes.ts', import.meta.url), 'utf8');
  for (const match of routes.matchAll(/financialReportingRouter\.(get|post|patch|delete)\('([^']+)'/g)) {
    assert.match(match[2]!, /^\/accounting\//, 'dentro del módulo Contabilidad del plan');
  }
  assert.match(routes, /get\('\/accounting\/financial-statements\/:statement\/export', exporting,/);
  assert.match(routes, /post\('\/accounting\/financial-reporting\/mappings', manage,/);
  const migration = readFileSync(new URL('../../database/algocredito_upgrade_143_financial_reporting.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(migration, /numeric\(/, 'la configuración de reportes no guarda saldos');
  assert.match(migration, /'SEED_' \|\| grupo\.code/, 'la siembra sale del árbol de la empresa');
});


test('el comparativo de flujo alinea la misma línea y conserva saldos solo presentes en un período', () => {
  const net = { kind:'TOTAL',section:'NET',lineId:null,lineKey:null,label:'Variación',amounts:{current:'100.01'} } satisfies StatementRow;
  const charges = { kind:'UNMAPPED',section:'UNCLASSIFIED',lineId:null,lineKey:null,label:'Sin clasificar',
    amounts:{current:'-25.09'} } satisfies StatementRow;
  const rows = compareCashFlowRows([net],[charges,{...net,amounts:{current:'75.00'}}]);
  assert.deepEqual(rows.map(row=>[row.section,row.amounts]),[
    ['UNCLASSIFIED',{current:'0.00',comparative:'-25.09'}],
    ['NET',{current:'100.01',comparative:'75.00'}]
  ]);
});
