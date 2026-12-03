import { approvedMapping, reportGovernanceAvailable } from '../reports/report-governance.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { assertAuthorizedBranch, branchContextOf } from '../branches/branch-access.service.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { moneyToMinor } from '../../shared/money.js';
import { createDetailedReportCsv, createDetailedReportPdf, createDetailedReportXlsx } from '../reports/report-export.service.js';
import type { DetailedExportReport } from '../reports/report-export.service.js';
import * as data from './financial-reporting.repository.js';
import { financialReportingRepository, type LineFilters } from './financial-reporting.repository.js';
import { closingEntryForScope } from '../accounting/closing-privacy.js';
import {
  addDays, buildBalanceSheet, buildCashFlow, compareCashFlowRows, buildEquityChanges, buildIncomeStatement, comparativeRange,
  fiscalYearStart, money, natural, resolveAccountLines, roundToScale, subtree,
  type AccountNode, type CashFlowRule, type ColumnBalances, type ReportLine, type Scale, type StatementColumn, type Validation
} from './financial-reporting.logic.js';
import {
  accountParamSchema, cashEquivalentSchema, cashFlowRuleSchema, idParamSchema, lineParamSchema, reportLineSchema,
  reportLineUpdateSchema, reportMappingSchema, statementParamSchema, statementQuerySchema,
  type StatementCode, type StatementQuery
} from './financial-reporting.schemas.js';

/**
 * Estados financieros (143). Todo sale de líneas de asientos asentados; la
 * presentación, de los mapeos de la empresa. Ningún estado escribe nada salvo
 * la configuración de mapeos (y la auditoría de exportaciones).
 */

function fail(status: number, code: string, message: string): never {
  throw { status, code, message };
}

const PORTFOLIO_ROLES = [
  'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE',
  'CREDIT_LOSS_ALLOWANCE', 'LOAN_FEE_DEFERRED_INCOME', 'WORKOUT_CAPITALIZATION'
];

interface Context {
  tenantId: string;
  filters: LineFilters;
  from: string;
  to: string;
  comparative: { from: string; to: string } | null;
  fiscalYearStart: string;
  scale: Scale;
  partialDimension: boolean;
  query: StatementQuery;
  organizationName: string;
  timezone: string;
  canViewAll: boolean;
}

async function context(req: Request, client: PoolClient, query: StatementQuery): Promise<Context> {
  const auth = authOf(req);
  const settings = await data.settings(client, auth.tenantId);
  let from = query.from;
  let to = query.to;
  if (query.periodId) {
    const period = await data.periodRange(client, auth.tenantId, query.periodId);
    if (!period) fail(404, 'ACCOUNTING_PERIOD_NOT_FOUND', 'Período contable no encontrado.');
    from = period.from;
    to = period.to;
  }
  const fyStart = fiscalYearStart(to!, settings.fiscalYearStartMonth);
  // Sin fecha inicial el período es el mes de la fecha de corte; el acumulado del ejercicio es otra columna.
  from ??= `${to!.slice(0, 7)}-01`;
  if (from > to!) fail(422, 'FINANCIAL_REPORT_RANGE_INVALID', 'La fecha inicial es posterior a la final.');
  const branchContext = branchContextOf(req);
  if (query.branchId) assertAuthorizedBranch(req, query.branchId);
  const restrict = !query.branchId && !branchContext.canViewAll;
  const filters: LineFilters = {
    currency: query.currency ?? settings.baseCurrency,
    branchId: query.branchId ?? null,
    allowedBranchIds: restrict ? branchContext.allowedBranchIds : null,
    productId: query.productId ?? null,
    officerUserId: query.officerUserId ?? null,
    cashRegisterId: query.cashRegisterId ?? null,
    bankAccountId: query.bankAccountId ?? null
  };
  return {
    tenantId: auth.tenantId, filters, from, to: to!, comparative: comparativeRange(from, to!, query.comparison),
    fiscalYearStart: fyStart, scale: query.scale, query,
    partialDimension: Boolean(filters.branchId || filters.allowedBranchIds || filters.productId || filters.officerUserId
      || filters.cashRegisterId || filters.bankAccountId),
    organizationName: settings.organizationName, timezone: settings.timezone, canViewAll: branchContext.canViewAll
  };
}

async function structure(client: PoolClient, tenantId: string) {
  await data.ensureSeeded(client, tenantId);
  const [accounts, lines, mappings] = await Promise.all([
    data.accounts(client, tenantId), data.reportLines(client, tenantId), data.reportMappings(client, tenantId)
  ]);
  return {
    accounts, lines,
    mappings,
    lineOf: (statement: 'BALANCE_SHEET' | 'INCOME_STATEMENT') => resolveAccountLines(accounts,
      mappings.filter((mapping) => mapping.statement === statement))
  };
}

async function statementMappings(client:PoolClient, tenantId:string, s:Awaited<ReturnType<typeof structure>>,
  statement:'BALANCE_SHEET'|'INCOME_STATEMENT', columns:readonly StatementColumn[]) {
  const lines = s.lines.filter(line=>line.statement===statement);
  const validIds=new Set(lines.map(line=>line.id));
  const legacy=resolveAccountLines(s.accounts,s.mappings.filter(mapping=>mapping.statement===statement && validIds.has(mapping.reportLineId)));
  if (!await reportGovernanceAvailable(client)) return {legacy,lines,mappingsByColumn:undefined,versions:undefined};
  const cuts=await Promise.all([...new Set(columns.map(column=>column.to))].map(async on=>[on,await approvedMapping(client,tenantId,on)] as const));
  const byDate=new Map(cuts);
  const mappingsByColumn=Object.fromEntries(columns.map(column=>{
    const version=byDate.get(column.to);
    return [column.key,version ? resolveAccountLines(s.accounts,version.payload.entries.filter(x=>validIds.has(x.lineId))
      .map(x=>({accountId:x.accountId,reportLineId:x.lineId}))) : legacy];
  }));
  const versions=Object.fromEntries(columns.map(column=>[column.key,byDate.get(column.to)?.effectiveOn ?? 'Configuración de origen']));
  const used=new Set(Object.values(mappingsByColumn).flatMap(mapping=>[...mapping.values()]));
  return {legacy,lines:lines.filter(line=>used.has(line.id)),mappingsByColumn,versions};
}

const RESULT_TYPES = new Set(['INCOME', 'EXPENSE']);

/** Resultado del mayor (ingresos − gastos) a partir de débitos − créditos por cuenta. */
function resultOf(accounts: ReadonlyArray<AccountNode>, sums: Map<string, bigint>) {
  let result = 0n;
  for (const account of accounts) if (RESULT_TYPES.has(account.accountType)) result -= sums.get(account.id) ?? 0n;
  return result;
}

function columnsFor(ctx: Context, kind: 'POINT' | 'RANGE'): StatementColumn[] {
  const columns: StatementColumn[] = [{ key: 'current', label: kind === 'POINT' ? `Al ${ctx.to}` : `${ctx.from} a ${ctx.to}`,
    from: kind === 'POINT' ? null : ctx.from, to: ctx.to }];
  if (ctx.comparative) {
    columns.push({ key: 'comparative', label: kind === 'POINT' ? `Al ${ctx.comparative.to}` : `${ctx.comparative.from} a ${ctx.comparative.to}`,
      from: kind === 'POINT' ? null : ctx.comparative.from, to: ctx.comparative.to });
  }
  if (kind === 'RANGE' && ctx.query.ytd) {
    columns.push({ key: 'ytd', label: `Acumulado del ejercicio (${ctx.fiscalYearStart} a ${ctx.to})`, from: ctx.fiscalYearStart, to: ctx.to });
  }
  return columns;
}

function header(ctx: Context, statement: StatementCode) {
  return {
    statement, from: ctx.from, to: ctx.to, comparative: ctx.comparative, fiscalYearStart: ctx.fiscalYearStart,
    currency: ctx.filters.currency, scale: ctx.scale,
    filters: { branchId: ctx.filters.branchId, productId: ctx.filters.productId, officerUserId: ctx.filters.officerUserId,
      cashRegisterId: ctx.filters.cashRegisterId, bankAccountId: ctx.filters.bankAccountId,
      restrictedToBranches: ctx.filters.allowedBranchIds },
    source: 'Líneas de asientos asentados (POSTED y sus reversos) del diario general'
  };
}

async function balanceSheet(client: PoolClient, ctx: Context) {
  const s = await structure(client, ctx.tenantId);
  const columns = columnsFor(ctx, 'POINT');
  const ranges = columns.flatMap((column) => {
    const start = fiscalYearStart(column.to, Number(ctx.fiscalYearStart.slice(5, 7)));
    return [{ from: null, to: column.to }, { from: null, to: addDays(start, -1) }];
  });
  const sums = await data.accountSums(client, ctx.tenantId, ctx.filters, ranges);
  const balances: Record<string, ColumnBalances> = {};
  const results: Record<string, { priorYears: bigint; currentYear: bigint }> = {};
  columns.forEach((column, index) => {
    const cumulative = sums[index * 2]!;
    const beforeYear = sums[index * 2 + 1]!;
    balances[column.key] = { byAccount: cumulative };
    const prior = resultOf(s.accounts, beforeYear);
    results[column.key] = { priorYears: prior, currentYear: resultOf(s.accounts, cumulative) - prior };
  });
  const m = await statementMappings(client,ctx.tenantId,s,'BALANCE_SHEET',columns);
  const built = buildBalanceSheet({ accounts: s.accounts, lines: m.lines,
    accountLines: m.legacy, mappingsByColumn:m.mappingsByColumn, columns, balances, results, scale: ctx.scale, partialDimension: ctx.partialDimension });
  return { ...header(ctx, 'BALANCE_SHEET'), columns, mappingVersions:m.versions, ...built };
}

async function incomeStatement(client: PoolClient, ctx: Context) {
  const s = await structure(client, ctx.tenantId);
  const columns = columnsFor(ctx, 'RANGE');
  const sums = await data.accountSums(client, ctx.tenantId, ctx.filters, columns.map((column) => ({ from: column.from, to: column.to })),
    { excludeClosing: true });
  const balances = Object.fromEntries(columns.map((column, index) => [column.key, { byAccount: sums[index]! }]));
  const m = await statementMappings(client,ctx.tenantId,s,'INCOME_STATEMENT',columns);
  const built = buildIncomeStatement({ accounts: s.accounts, lines: m.lines,
    accountLines: m.legacy, mappingsByColumn:m.mappingsByColumn, columns, balances, scale: ctx.scale });
  return { ...header(ctx, 'INCOME_STATEMENT'), columns, mappingVersions:m.versions, ...built };
}

async function trialBalance(client: PoolClient, ctx: Context) {
  const accounts = await data.accounts(client, ctx.tenantId);
  const rows = await data.trialBalanceRows(client, ctx.tenantId, ctx.filters, ctx.from, ctx.to);
  const comparative = ctx.comparative
    ? (await data.accountSums(client, ctx.tenantId, ctx.filters, [{ from: null, to: ctx.comparative.to }]))[0]!
    : null;
  const byId = new Map(accounts.map((account) => [account.id, account]));
  let debits = 0n; let credits = 0n; let opening = 0n; let closing = 0n;
  const output = rows.map((row) => {
    const account = byId.get(row.accountId)!;
    const closingBalance = row.opening + row.debits - row.credits;
    debits += row.debits; credits += row.credits; opening += row.opening; closing += closingBalance;
    return {
      accountId: row.accountId, accountCode: account.code, accountName: account.name, accountType: account.accountType,
      normalBalance: account.normalBalance,
      opening: money(roundToScale(row.opening, ctx.scale)), debits: money(roundToScale(row.debits, ctx.scale)),
      credits: money(roundToScale(row.credits, ctx.scale)), closing: money(roundToScale(closingBalance, ctx.scale)),
      // Saldo en su naturaleza: una contracuenta aparece negativa en su clase.
      closingNatural: money(roundToScale(natural(account.accountType === 'EXPENSE' ? 'EXPENSE' : account.accountType, closingBalance), ctx.scale)),
      comparativeClosing: comparative ? money(roundToScale(comparative.get(row.accountId) ?? 0n, ctx.scale)) : null
    };
  }).filter((row) => !(row.opening === '0.00' && row.debits === '0.00' && row.credits === '0.00'))
    .sort((left, right) => left.accountCode.localeCompare(right.accountCode));
  const validations: Validation[] = [];
  if (debits !== credits && !ctx.partialDimension) {
    validations.push({ code: 'TRIAL_BALANCE_UNBALANCED', severity: 'ERROR', message: `Débitos ${money(debits)} ≠ créditos ${money(credits)}.` });
  }
  if (closing !== 0n && !ctx.partialDimension) {
    validations.push({ code: 'TRIAL_BALANCE_CLOSING_UNBALANCED', severity: 'ERROR', message: `Los saldos finales suman ${money(closing)}.` });
  }
  return { ...header(ctx, 'TRIAL_BALANCE'), rows: output,
    totals: { opening: money(opening), debits: money(debits), credits: money(credits), closing: money(closing) }, validations };
}

async function equityChanges(client: PoolClient, ctx: Context) {
  const s = await structure(client, ctx.tenantId);
  const [beforeFrom, atTo] = await data.accountSums(client, ctx.tenantId, ctx.filters,
    [{ from: null, to: addDays(ctx.from, -1) }, { from: null, to: ctx.to }]);
  const movements = await data.equityMovements(client, ctx.tenantId, ctx.filters, ctx.from, ctx.to);
  const [beforeFromOpen, atToOpen] = await data.accountSums(client, ctx.tenantId, ctx.filters,
    [{ from: null, to: addDays(ctx.from, -1) }, { from: null, to: ctx.to }], { excludeClosing: true });
  const resultOpening = resultOf(s.accounts, beforeFrom!);
  // El resultado real del período, sin el asiento de cierre; lo que el cierre
  // trasladó a patrimonio se muestra en su propia fila.
  const periodResult = resultOf(s.accounts, atToOpen!) - resultOf(s.accounts, beforeFromOpen!);
  const resultClosed = (resultOf(s.accounts, atTo!) - resultOpening) - periodResult;
  const built = buildEquityChanges({ accounts: s.accounts, lines: s.lines.filter((line) => line.statement === 'BALANCE_SHEET'),
    accountLines: s.lineOf('BALANCE_SHEET'), opening: beforeFrom!, movements, resultOpening, periodResult, resultClosed,
    scale: ctx.scale });
  // Contraprueba: el saldo final es el patrimonio del estado de situación a la misma fecha.
  let equityAtTo = resultOf(s.accounts, atTo!);
  for (const account of s.accounts) if (account.accountType === 'EQUITY') equityAtTo -= atTo!.get(account.id) ?? 0n;
  const validations: Validation[] = [];
  if (equityAtTo !== built.closingTotal) {
    validations.push({ code: 'EQUITY_CHANGES_MISMATCH', severity: 'ERROR',
      message: `Saldo final ${money(built.closingTotal)} ≠ patrimonio del estado de situación ${money(equityAtTo)}.` });
  }
  return { ...header(ctx, 'EQUITY_CHANGES'), columns: built.columns, rows: built.rows,
    totals: { closing: money(built.closingTotal), balanceSheetEquity: money(equityAtTo) }, validations };
}

async function cashContext(client: PoolClient, ctx: Context, accounts: AccountNode[]) {
  const [equivalents, rules, roles] = await Promise.all([
    data.cashEquivalents(client, ctx.tenantId), data.cashFlowRules(client, ctx.tenantId), data.accountRoles(client, ctx.tenantId)
  ]);
  const explicit = equivalents.filter((row) => row.accountId).map((row) => row.accountId!);
  const roleCodes = new Set(equivalents.filter((row) => row.roleCode).map((row) => row.roleCode!));
  const roleAccounts = [...roles.byAccount.entries()].filter(([, codes]) => [...codes].some((code) => roleCodes.has(code)))
    .map(([accountId]) => accountId);
  const cash = subtree(accounts, [...explicit, ...roleAccounts, ...roles.bankAccountIds]);
  const cashRules: CashFlowRule[] = rules.map((rule) => ({
    reportLineId: rule.reportLineId, accountIds: rule.accountId ? subtree(accounts, [rule.accountId]) : null,
    roleCode: rule.roleCode, operationType: rule.operationType, accountType: rule.accountType
  }));
  return { cash, cashRules, roles };
}

function cashFlowColumns(ctx: Context) {
  return columnsFor(ctx,'RANGE').filter(column=>column.key!=='ytd');
}

async function cashFlowPeriods(client: PoolClient, ctx: Context, s: Awaited<ReturnType<typeof structure>>) {
  const { cash, cashRules, roles } = await cashContext(client, ctx, s.accounts);
  const cashIds = [...cash];
  const columns = cashFlowColumns(ctx);
  const sums = await data.accountSums(client, ctx.tenantId, ctx.filters,columns.flatMap(column=>[
    {from:null,to:addDays(column.from!, -1)},{from:null,to:column.to}
  ]));
  const sumCash = (balances: Map<string,bigint>) => cashIds.reduce((total,id)=>total+(balances.get(id) ?? 0n),0n);
  const accountType = new Map(s.accounts.map(account=>[account.id,account.accountType]));
  const reportLines = s.lines.filter(line=>line.statement==='CASH_FLOW');
  const periods = await Promise.all(columns.map(async (column,index) => {
    const lines = cashIds.length ? await data.cashFlowLines(client,ctx.tenantId,ctx.filters,cashIds,column.from!,column.to) : [];
    return buildCashFlow({lines,rules:cashRules,reportLines,accountType,rolesByAccount:roles.byAccount,
      openingCash:sumCash(sums[index*2]!),closingCash:sumCash(sums[index*2+1]!),scale:ctx.scale});
  }));
  return { cash,columns,periods };
}

async function cashFlow(client: PoolClient, ctx: Context) {
  const s = await structure(client, ctx.tenantId);
  const { cash,columns,periods } = await cashFlowPeriods(client,ctx,s);
  const [current,comparative] = periods;
  const accountName = new Map(s.accounts.map(account=>[account.id,`${account.code} ${account.name}`]));
  const validations = [...current!.validations,...(comparative?.validations.map(item=>({
    ...item,column:'comparative',message:`Comparativo: ${item.message}`
  })) ?? [])];
  if (!cash.size) validations.push({code:'CASH_EQUIVALENTS_MISSING',severity:'ERROR',message:'No hay cuentas de efectivo y equivalentes configuradas.'});
  return { ...header(ctx,'CASH_FLOW'),method:'DIRECT',columns,
    rows:comparative ? compareCashFlowRows(current!.rows,comparative.rows) : current!.rows,
    totals:current!.totals,comparativeTotals:comparative?.totals,validations,
    cashAccounts:s.accounts.filter(account=>cash.has(account.id)).map(account=>({accountId:account.id,code:account.code,name:account.name})),
    unclassifiedAccounts:[...current!.unclassifiedAccounts.entries()].map(([accountId,amount])=>({accountId,account:accountName.get(accountId) ?? accountId,amount:money(amount)}))
  };
}

async function portfolioSubledger(client: PoolClient, ctx: Context) {
  const subledger = await data.portfolioSubledger(client, ctx.tenantId, ctx.filters, ctx.to, PORTFOLIO_ROLES);
  const accountIds = [...new Set(subledger.accounts.map((account) => account.accountId))];
  const loans = new Map<string, { loanId: string | null; loanNumber: string | null; balances: Record<string, bigint> }>();
  const totals: Record<string, { withLoan: bigint; withoutLoan: bigint }> = {};
  for (const row of subledger.balances) {
    const key = row.loanId ?? 'NONE';
    const loan = loans.get(key) ?? { loanId: row.loanId, loanNumber: row.loanNumber, balances: {} };
    loan.balances[row.accountId] = (loan.balances[row.accountId] ?? 0n) + row.balance;
    loans.set(key, loan);
    const total = totals[row.accountId] ?? { withLoan: 0n, withoutLoan: 0n };
    if (row.loanId) total.withLoan += row.balance; else total.withoutLoan += row.balance;
    totals[row.accountId] = total;
  }
  const [control] = await data.accountSums(client, ctx.tenantId, ctx.filters, [{ from: null, to: ctx.to }]);
  const validations: Validation[] = [];
  const accountRows = [...new Map(subledger.accounts.map((account) => [account.accountId, account])).values()].map((account) => {
    const total = totals[account.accountId] ?? { withLoan: 0n, withoutLoan: 0n };
    const controlBalance = control!.get(account.accountId) ?? 0n;
    if (total.withoutLoan !== 0n) {
      validations.push({ code: 'SUBLEDGER_LINES_WITHOUT_LOAN', severity: 'WARNING',
        message: `${account.code}: ${money(total.withoutLoan)} en líneas sin préstamo (asientos anteriores a la dimensión de préstamo).` });
    }
    if (total.withLoan + total.withoutLoan !== controlBalance) {
      validations.push({ code: 'SUBLEDGER_CONTROL_MISMATCH', severity: 'ERROR',
        message: `${account.code}: auxiliar ${money(total.withLoan + total.withoutLoan)} ≠ mayor ${money(controlBalance)}.` });
    }
    return { accountId: account.accountId, code: account.code, name: account.name, roleCode: account.roleCode,
      subledger: money(total.withLoan), withoutLoan: money(total.withoutLoan), control: money(controlBalance) };
  });
  const rows = [...loans.values()].filter((loan) => loan.loanId)
    .filter((loan) => Object.values(loan.balances).some((value) => value !== 0n))
    .sort((left, right) => String(left.loanNumber).localeCompare(String(right.loanNumber)))
    .map((loan) => ({ loanId: loan.loanId, loanNumber: loan.loanNumber,
      balances: Object.fromEntries(accountIds.map((id) => [id, money(roundToScale(loan.balances[id] ?? 0n, ctx.scale))])) }));
  return { ...header(ctx, 'PORTFOLIO_SUBLEDGER'), asOf: ctx.to, accounts: accountRows, rows, validations,
    operationalReconciliation: '/accounting/reports/portfolio-reconciliation' };
}

async function journal(client: PoolClient, ctx: Context) {
  const page = await data.journalRows(client, ctx.tenantId, ctx.filters, ctx.from, ctx.to, ctx.query.limit,
    (ctx.query.page - 1) * ctx.query.limit);
  let debit = 0n; let credit = 0n;
  for (const row of page.rows) { debit += moneyToMinor(row.debit); credit += moneyToMinor(row.credit); }
  return { ...header(ctx, 'JOURNAL'), rows: page.rows.map((row) => closingEntryForScope(row, ctx.canViewAll)), total: page.total, page: ctx.query.page, limit: ctx.query.limit,
    pageTotals: { debit: money(debit), credit: money(credit) }, validations: [] };
}

async function generalLedger(client: PoolClient, ctx: Context) {
  if (!ctx.query.accountId) fail(422, 'FINANCIAL_REPORT_ACCOUNT_REQUIRED', 'El libro mayor se consulta por cuenta.');
  const accounts = await data.accounts(client, ctx.tenantId);
  const account = accounts.find((item) => item.id === ctx.query.accountId);
  if (!account) fail(404, 'ACCOUNTING_ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
  const ids = [...subtree(accounts, [account.id])];
  const page = await data.accountEntryLines(client, ctx.tenantId, ctx.filters, ids, ctx.from, ctx.to, ctx.query.limit,
    (ctx.query.page - 1) * ctx.query.limit, { runningBalance: true });
  const openingBalance = moneyToMinor(page.openingBalance ?? '0');
  const rows = page.rows.map(row => ({ ...closingEntryForScope(row, ctx.canViewAll), runningBalance: money(moneyToMinor(row.runningBalance)) }));
  return { ...header(ctx, 'GENERAL_LEDGER'), account: { id: account.id, code: account.code, name: account.name,
    accountType: account.accountType, normalBalance: account.normalBalance },
  openingBalance: money(openingBalance), rows, total: page.total, page: ctx.query.page, limit: ctx.query.limit, validations: [] };
}

async function build(client: PoolClient, statement: StatementCode, ctx: Context) {
  switch (statement) {
    case 'BALANCE_SHEET': return balanceSheet(client, ctx);
    case 'INCOME_STATEMENT': return incomeStatement(client, ctx);
    case 'TRIAL_BALANCE': return trialBalance(client, ctx);
    case 'EQUITY_CHANGES': return equityChanges(client, ctx);
    case 'CASH_FLOW': return cashFlow(client, ctx);
    case 'PORTFOLIO_SUBLEDGER': return portfolioSubledger(client, ctx);
    case 'JOURNAL': return journal(client, ctx);
    case 'GENERAL_LEDGER': return generalLedger(client, ctx);
  }
}

export async function getStatement(req: Request) {
  const auth = authOf(req);
  const { statement } = statementParamSchema.parse(req.params);
  const query = statementQuerySchema.parse(req.query);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) =>
    build(client, statement, await context(req, client, query)));
}

// ---------------------------------------------------------------------------
// Drill-down: línea → cuentas → líneas de diario → operación original.
// ---------------------------------------------------------------------------

export async function getLineAccounts(req: Request) {
  const auth = authOf(req);
  const { statement, lineId } = lineParamSchema.parse(req.params);
  const query = statementQuerySchema.parse(req.query);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    const ctx = await context(req, client, query);
    const s = await structure(client, ctx.tenantId);
    const line = s.lines.find((item) => item.id === lineId);
    const unmappedSection = lineId.startsWith('UNMAPPED-') ? lineId.slice('UNMAPPED-'.length).toUpperCase() : null;
    if (!line && !unmappedSection) fail(404, 'FINANCIAL_REPORT_LINE_NOT_FOUND', 'Línea de reporte no encontrada.');
    if (statement === 'CASH_FLOW') {
      if (line && line.statement!=='CASH_FLOW') fail(404,'FINANCIAL_REPORT_LINE_NOT_FOUND','Línea de reporte no encontrada.');
      const { columns,periods } = await cashFlowPeriods(client,ctx,s);
      const sources = periods.map(period=>unmappedSection ? period.unclassifiedAccounts : period.byLineAccounts.get(lineId) ?? new Map<string,bigint>());
      const ids = new Set(sources.flatMap(source => [...source.keys()]));
      const byId = new Map(s.accounts.map(account=>[account.id,account]));
      return { statement,line:line ?? {id:lineId,label:'Flujos sin clasificar'},from:ctx.from,to:ctx.to,
        columns,totals:periods[0]!.totals,
        accounts:[...ids].map(accountId=>({accountId,accountCode:byId.get(accountId)?.code,accountName:byId.get(accountId)?.name,
          amounts:Object.fromEntries(columns.map((column,index)=>[column.key,money(sources[index]!.get(accountId) ?? 0n)]))
        })).sort((left,right)=>String(left.accountCode).localeCompare(String(right.accountCode))) };
    }
    if (line && line.statement!==statement) fail(404,'FINANCIAL_REPORT_LINE_NOT_FOUND','Línea de reporte no encontrada.');
    const section = line?.section ?? unmappedSection!;
    const columns = columnsFor(ctx, statement === 'BALANCE_SHEET' ? 'POINT' : 'RANGE');
    const m=await statementMappings(client,ctx.tenantId,s,statement,columns);
    const memberOf=(column:string,accountId:string)=>{
      const mapped=(m.mappingsByColumn?.[column] ?? m.legacy).get(accountId);
      return line ? mapped===line.id : !mapped;
    };
    const members=s.accounts.filter(account=>account.accountType===section && columns.some(column=>memberOf(column.key,account.id)));
    const sums = await data.accountSums(client, ctx.tenantId, ctx.filters, columns.map((column) => ({ from: column.from, to: column.to })),
      { excludeClosing: statement === 'INCOME_STATEMENT' });
    const accounts = members.map((account) => ({
      accountId: account.id, accountCode: account.code, accountName: account.name, normalBalance: account.normalBalance,
      amounts: Object.fromEntries(columns.map((column, index) => [column.key,
        money(roundToScale(natural(section,memberOf(column.key,account.id) ? sums[index]!.get(account.id) ?? 0n : 0n), ctx.scale))]))
    })).filter((account) => Object.values(account.amounts).some((value) => value !== '0.00'));
    return { statement, line: line ?? { id: lineId, label: 'Cuentas sin línea de reporte', section }, columns, accounts };
  });
}

export async function getAccountLines(req: Request) {
  const auth = authOf(req);
  const { accountId } = accountParamSchema.parse(req.params);
  const query = statementQuerySchema.parse(req.query);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    const ctx = await context(req, client, query);
    const accounts = await data.accounts(client, ctx.tenantId);
    const account = accounts.find((item) => item.id === accountId);
    if (!account) fail(404, 'ACCOUNTING_ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
    const ids = [...subtree(accounts, [accountId])];
    // Balance: saldo acumulado; resultados: movimiento del rango.
    const from = RESULT_TYPES.has(account.accountType) ? ctx.from : null;
    const page = await data.accountEntryLines(client, ctx.tenantId, ctx.filters, ids, from, ctx.to, ctx.query.limit,
      (ctx.query.page - 1) * ctx.query.limit);
    return { account: { id: account.id, code: account.code, name: account.name, accountType: account.accountType },
      from, to: ctx.to, rows: page.rows.map((row) => closingEntryForScope(row, ctx.canViewAll)), total: page.total, page: ctx.query.page, limit: ctx.query.limit };
  });
}

// ---------------------------------------------------------------------------
// Configuración de mapeos.
// ---------------------------------------------------------------------------

export async function getConfiguration(req: Request) {
  const auth = authOf(req);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    const s = await structure(client, auth.tenantId);
    const [rules, equivalents] = await Promise.all([data.cashFlowRules(client, auth.tenantId), data.cashEquivalents(client, auth.tenantId)]);
    const postable = new Set((await client.query(
      `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND allows_posting`, [auth.tenantId])).rows.map((row) => row.id));
    const unmapped = (statement: 'BALANCE_SHEET' | 'INCOME_STATEMENT', types: string[]) => {
      const lineOf = s.lineOf(statement);
      return s.accounts.filter((account) => types.includes(account.accountType) && postable.has(account.id) && !lineOf.has(account.id))
        .map((account) => ({ accountId: account.id, code: account.code, name: account.name, accountType: account.accountType }));
    };
    return {
      lines: s.lines, mappings: s.mappings, cashFlowRules: rules, cashEquivalents: equivalents,
      unmapped: { BALANCE_SHEET: unmapped('BALANCE_SHEET', ['ASSET', 'LIABILITY', 'EQUITY']),
        INCOME_STATEMENT: unmapped('INCOME_STATEMENT', ['INCOME', 'EXPENSE']) }
    };
  });
}

function requireCompany(req: Request) {
  if (!branchContextOf(req).canViewAll) {
    fail(403, 'FINANCIAL_REPORT_COMPANY_SCOPE_REQUIRED', 'Los mapeos de reportes son de toda la empresa.');
  }
}

export async function createReportLine(req: Request) {
  requireCompany(req);
  const auth = authOf(req);
  const body = reportLineSchema.parse(req.body);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    await data.ensureSeeded(client, auth.tenantId);
    const row = (await client.query(
      `INSERT INTO accounting_report_lines (tenant_id, statement, line_key, label, section, sort_order, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [auth.tenantId, body.statement, body.lineKey, body.label, body.section, body.sortOrder, auth.userId])).rows[0];
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNTING_REPORT_LINE_SAVED', 'accounting-report-line', row.id, body);
    return { id: row.id, ...body };
  });
}

export async function updateReportLine(req: Request) {
  requireCompany(req);
  const auth = authOf(req);
  const { id } = idParamSchema.parse(req.params);
  const body = reportLineUpdateSchema.parse(req.body);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    if (await reportGovernanceAvailable(client) && (await client.query(
      "SELECT 1 FROM accounting_report_lines WHERE tenant_id=$1 AND id=$2 AND statement IN ('BALANCE_SHEET','INCOME_STATEMENT')",
      [auth.tenantId,id])).rowCount) fail(409,'REPORT_MAPPING_GOVERNED','Crea otra línea y propón una nueva versión para conservar los cortes anteriores.');
    const row = (await client.query(
      `UPDATE accounting_report_lines SET label = coalesce($3, label), sort_order = coalesce($4, sort_order),
              is_active = coalesce($5, is_active)
        WHERE tenant_id = $1 AND id = $2 RETURNING id, label, sort_order AS "sortOrder", is_active AS "isActive"`,
      [auth.tenantId, id, body.label ?? null, body.sortOrder ?? null, body.isActive ?? null])).rows[0];
    if (!row) fail(404, 'FINANCIAL_REPORT_LINE_NOT_FOUND', 'Línea de reporte no encontrada.');
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNTING_REPORT_LINE_SAVED', 'accounting-report-line', id, body);
    return row;
  });
}

/** Mapea (o remapea) una cuenta o grupo a una línea: sus descendientes la heredan. */
export async function mapAccount(req: Request) {
  requireCompany(req);
  const auth = authOf(req);
  const body = reportMappingSchema.parse(req.body);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    await data.ensureSeeded(client, auth.tenantId);
    if (await reportGovernanceAvailable(client)) fail(409,'REPORT_MAPPING_GOVERNED','Propón una versión en Mapeos de presentación.');
    const row = (await client.query(
      `INSERT INTO accounting_report_account_mappings (tenant_id, statement, account_id, report_line_id, created_by)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (tenant_id, statement, account_id) DO UPDATE SET report_line_id = EXCLUDED.report_line_id
       RETURNING id`, [auth.tenantId, body.statement, body.accountId, body.reportLineId, auth.userId])).rows[0];
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNTING_REPORT_MAPPING_SAVED', 'accounting-report-mapping', row.id, body);
    return { id: row.id, ...body };
  });
}

export async function unmapAccount(req: Request) {
  requireCompany(req);
  const auth = authOf(req);
  const { id } = idParamSchema.parse(req.params);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    if (await reportGovernanceAvailable(client)) fail(409,'REPORT_MAPPING_GOVERNED','Propón una versión en Mapeos de presentación.');
    const deleted = await client.query(`DELETE FROM accounting_report_account_mappings WHERE tenant_id=$1 AND id=$2 RETURNING id`, [auth.tenantId, id]);
    if (!deleted.rowCount) fail(404, 'FINANCIAL_REPORT_MAPPING_NOT_FOUND', 'Mapeo no encontrado.');
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNTING_REPORT_MAPPING_DELETED', 'accounting-report-mapping', id, {});
    return { id, deleted: true };
  });
}

export async function createCashFlowRule(req: Request) {
  requireCompany(req);
  const auth = authOf(req);
  const body = cashFlowRuleSchema.parse(req.body);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    await data.ensureSeeded(client, auth.tenantId);
    const row = (await client.query(
      `INSERT INTO accounting_cash_flow_rules (tenant_id, report_line_id, account_id, role_code, operation_type, account_type, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [auth.tenantId, body.reportLineId, body.accountId ?? null, body.roleCode ?? null, body.operationType ?? null,
        body.accountType ?? null, auth.userId])).rows[0];
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNTING_CASH_FLOW_RULE_SAVED', 'accounting-cash-flow-rule', row.id, body);
    return { id: row.id, ...body };
  });
}

export async function deleteCashFlowRule(req: Request) {
  requireCompany(req);
  const auth = authOf(req);
  const { id } = idParamSchema.parse(req.params);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    const deleted = await client.query(`DELETE FROM accounting_cash_flow_rules WHERE tenant_id=$1 AND id=$2 RETURNING id`, [auth.tenantId, id]);
    if (!deleted.rowCount) fail(404, 'FINANCIAL_REPORT_RULE_NOT_FOUND', 'Regla no encontrada.');
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNTING_CASH_FLOW_RULE_DELETED', 'accounting-cash-flow-rule', id, {});
    return { id, deleted: true };
  });
}

export async function addCashEquivalent(req: Request) {
  requireCompany(req);
  const auth = authOf(req);
  const body = cashEquivalentSchema.parse(req.body);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    await data.ensureSeeded(client, auth.tenantId);
    const row = (await client.query(
      `INSERT INTO accounting_cash_equivalents (tenant_id, account_id, role_code, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
      [auth.tenantId, body.accountId ?? null, body.roleCode ?? null, auth.userId])).rows[0];
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNTING_CASH_EQUIVALENT_SAVED', 'accounting-cash-equivalent', row.id, body);
    return { id: row.id, ...body };
  });
}

export async function removeCashEquivalent(req: Request) {
  requireCompany(req);
  const auth = authOf(req);
  const { id } = idParamSchema.parse(req.params);
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    const deleted = await client.query(`DELETE FROM accounting_cash_equivalents WHERE tenant_id=$1 AND id=$2 RETURNING id`, [auth.tenantId, id]);
    if (!deleted.rowCount) fail(404, 'FINANCIAL_REPORT_RULE_NOT_FOUND', 'Configuración no encontrada.');
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNTING_CASH_EQUIVALENT_DELETED', 'accounting-cash-equivalent', id, {});
    return { id, deleted: true };
  });
}

// ---------------------------------------------------------------------------
// Exportación con la infraestructura de reportes existente (PDF / XLSX).
// ---------------------------------------------------------------------------

const TITLES: Record<StatementCode, string> = {
  JOURNAL: 'Libro diario', GENERAL_LEDGER: 'Libro mayor', TRIAL_BALANCE: 'Balance de comprobación',
  BALANCE_SHEET: 'Estado de situación financiera', INCOME_STATEMENT: 'Estado de resultados',
  EQUITY_CHANGES: 'Estado de cambios en el patrimonio', CASH_FLOW: 'Estado de flujo de efectivo',
  PORTFOLIO_SUBLEDGER: 'Auxiliar de cartera'
};

type Column = { key: string; label: string; type: 'text' | 'money' | 'date' | 'integer' };

/** Filas planas y columnas de un estado ya calculado, para exportarlo. */
export function exportTable(statement: StatementCode, report: Record<string, any>): { columns: Column[]; rows: Record<string, unknown>[] } {
  switch (statement) {
    case 'BALANCE_SHEET':
    case 'INCOME_STATEMENT':
    case 'CASH_FLOW': {
      const columns: Column[] = [{ key: 'label', label: 'Concepto', type: 'text' },
        ...report.columns.map((column: StatementColumn) => ({ key: column.key, label: column.label, type: 'money' as const }))];
      return { columns, rows: report.rows.map((row: any) => ({ label: row.label, ...row.amounts })) };
    }
    case 'EQUITY_CHANGES':
      return { columns: [{ key: 'label', label: 'Concepto', type: 'text' },
        ...report.columns.map((column: { key: string; label: string }) => ({ key: column.key, label: column.label, type: 'money' as const })),
        { key: 'TOTAL', label: 'Total', type: 'money' }],
      rows: report.rows.map((row: any) => ({ label: row.label, ...row.amounts })) };
    case 'TRIAL_BALANCE':
      return { columns: [{ key: 'accountCode', label: 'Cuenta', type: 'text' }, { key: 'accountName', label: 'Nombre', type: 'text' },
        { key: 'opening', label: 'Saldo inicial', type: 'money' }, { key: 'debits', label: 'Débitos', type: 'money' },
        { key: 'credits', label: 'Créditos', type: 'money' }, { key: 'closing', label: 'Saldo final', type: 'money' },
        ...(report.comparative ? [{ key: 'comparativeClosing', label: 'Saldo comparativo', type: 'money' as const }] : [])],
      rows: report.rows };
    case 'PORTFOLIO_SUBLEDGER':
      return { columns: [{ key: 'loanNumber', label: 'Préstamo', type: 'text' },
        ...report.accounts.map((account: any) => ({ key: account.accountId, label: `${account.code} ${account.name}`, type: 'money' as const }))],
      rows: report.rows.map((row: any) => ({ loanNumber: row.loanNumber, ...row.balances })) };
    case 'JOURNAL':
      return { columns: [{ key: 'entryNumber', label: 'Asiento', type: 'text' }, { key: 'date', label: 'Fecha', type: 'date' },
        { key: 'description', label: 'Descripción', type: 'text' }, { key: 'accountCode', label: 'Cuenta', type: 'text' },
        { key: 'debit', label: 'Débito', type: 'money' }, { key: 'credit', label: 'Crédito', type: 'money' }], rows: report.rows };
    case 'GENERAL_LEDGER':
      return { columns: [{ key: 'date', label: 'Fecha', type: 'date' }, { key: 'entryNumber', label: 'Asiento', type: 'text' },
        { key: 'description', label: 'Descripción', type: 'text' }, { key: 'debit', label: 'Débito', type: 'money' },
        { key: 'credit', label: 'Crédito', type: 'money' }, { key: 'runningBalance', label: 'Saldo', type: 'money' }], rows: report.rows };
  }
}

/*
 * Los libros por líneas (diario y mayor) se consultan por páginas en pantalla,
 * pero el archivo exportado es el libro completo del filtro: antes salía solo
 * la primera página (hasta 1000 líneas) sin aviso. Mismas funciones y mismos
 * importes; solo cambia cuántas líneas se piden. Por encima del límite
 * se solicita un rango más acotado antes de entregar el archivo.
 */
const EXPORT_BOOK_LINE_LIMIT = 100_000;
const LINE_BOOKS = new Set<StatementCode>(['JOURNAL', 'GENERAL_LEDGER']);

export async function exportStatement(req: Request) {
  const auth = authOf(req);
  const { statement } = statementParamSchema.parse(req.params);
  const parsed = statementQuerySchema.parse({ ...req.query, limit: req.query.limit ?? '1000' });
  const query = LINE_BOOKS.has(statement) ? { ...parsed, page: 1, limit: EXPORT_BOOK_LINE_LIMIT } : parsed;
  const format = query.format ?? 'xlsx';
  return financialReportingRepository.withTenant(auth.tenantId, async (client) => {
    const ctx = await context(req, client, query);
    const report = await build(client, statement, ctx) as Record<string, any>;
    const table = exportTable(statement, report);
    const incomplete = LINE_BOOKS.has(statement) && Number(report.total ?? 0) !== table.rows.length;
    if (incomplete) {
      fail(422, 'REPORT_EXPORT_LIMIT', 'Acota el rango para exportar todas las líneas.');
    }
    const bookTotals = statement === 'JOURNAL' ? report.pageTotals
      : statement === 'GENERAL_LEDGER' ? { 'Saldo inicial': report.openingBalance } : {};
    const controls = statement === 'PORTFOLIO_SUBLEDGER'
      ? report.accounts.flatMap((account: { code: string; subledger: string; withoutLoan: string; control: string }) => [
          { label: `${account.code} · Auxiliar`, value: account.subledger, type: 'money' as const },
          { label: `${account.code} · Sin préstamo`, value: account.withoutLoan, type: 'money' as const },
          { label: `${account.code} · Mayor`, value: account.control, type: 'money' as const }
        ]) : [];
    const summary: DetailedExportReport['summary'] = [
      ...Object.entries((bookTotals ?? {}) as Record<string, string>).map(([label, value]) => ({ label, value, type: 'money' as const })),
      ...controls,
      ...Object.entries((report.totals ?? {}) as Record<string, unknown>).flatMap(([key, value]) =>
        typeof value === 'object' && value
          ? Object.entries(value as Record<string, string>).map(([name, amount]) => ({ label: `${key} · ${name}`, value: amount, type: 'text' as const }))
          : [{ label: key, value: String(value), type: 'text' as const }]),
      ...Object.entries((report.comparativeTotals ?? {}) as Record<string,string>).map(([key,value])=>({
        label:`Comparativo · ${key}`,value,type:'money' as const
      })),
      ...Object.entries((report.mappingVersions ?? {}) as Record<string,string>).map(([key,value])=>({
        label:`Mapeo · ${key}`,value,type:'text' as const
      })),
      ...((report.validations ?? []) as Validation[]).map((item) => ({ label: item.severity === 'ERROR' ? 'Error' : 'Advertencia', value: item.message, type: 'text' as const }))
    ];
    const exported: DetailedExportReport = {
      definition: { title: TITLES[statement], description: 'Consulta del diario asentado.',
        columns: format === 'csv' ? [
          { key: 'recordType', label: 'Tipo de fila', type: 'text' },
          ...table.columns,
          { key: 'currency', label: 'Moneda', type: 'text' },
          { key: 'from', label: 'Desde', type: 'date' },
          { key: 'to', label: 'Hasta', type: 'date' },
          { key: 'controlLabel', label: 'Total o control', type: 'text' },
          { key: 'controlValue', label: 'Valor de total o control', type: 'number' }
        ] : table.columns,
        supportsDateRange: true },
      organization: { name: ctx.organizationName, timezone: ctx.timezone, currency: ctx.filters.currency },
      period: { from: ctx.from, to: ctx.to, operationalDate: ctx.to },
      filters: { Moneda: ctx.filters.currency, Sucursal: ctx.filters.branchId, Producto: ctx.filters.productId,
        Comparativo: ctx.comparative ? `${ctx.comparative.from} a ${ctx.comparative.to}` : null, Escala: ctx.scale },
      summary,
      rows: format === 'csv' ? [
        ...table.rows.map(row => ({ ...row, recordType: 'Detalle' })),
        ...summary.map(item => ({ recordType: 'Resumen', controlLabel: item.label, controlValue: item.value }))
      ].map(row => ({ ...row, currency: ctx.filters.currency, from: ctx.from, to: ctx.to })) : table.rows
    };
    const render = { pdf: createDetailedReportPdf, xlsx: createDetailedReportXlsx, csv: createDetailedReportCsv }[format];
    const buffer = await render(exported);
    await audit(client, auth.tenantId, auth.userId, 'REPORT_EXPORTED', 'organization', auth.tenantId,
      { reportCode: `FINANCIAL_${statement}`, format: format.toUpperCase(), period: { from: ctx.from, to: ctx.to }, rowCount: table.rows.length });
    return { buffer, format, fileName: `${statement.toLowerCase()}-${ctx.from}-${ctx.to}.${format}` };
  });
}

export type { ReportLine };
