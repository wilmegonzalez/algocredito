import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { config } from '../../core/config/environment.js';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { moneyToMinor } from '../../shared/money.js';
import * as accountingRepository from '../accounting/accounting.repository.js';
import {
  recordExplicitAccountingEvent, retryAccountingEvent, reverseAccountingEvent
} from '../accounting/accounting-ledger.service.js';
import { expectedByLoan, portfolioReconciliationSummary } from '../accounting/loan-accounting.service.js';
import * as data from './accounting-close.repository.js';
import { accountingCloseRepository } from './accounting-close.repository.js';
import {
  balanceOpening, blockingChecks, closingEntry, derivedFingerprint, fiscalYearRange, money, transferEntry, worst,
  type AdoptionLineDraft, type AdoptionStrategy, type IntegrityCheck, type ReconciliationSection, type Severity
} from './accounting-close.logic.js';
import {
  cancelAdoptionSchema, entryParamSchema, idParamSchema, integritySchema, prepareAdoptionSchema, retentionSchema,
  supportSchema, yearClosePreviewSchema, yearCloseReverseSchema, yearCloseSchema, yearEndSettingsSchema
} from './accounting-close.schemas.js';

/**
 * Cierre anual, adopción de la contabilidad en empresas con historia,
 * soporte documental, retención, conciliación y salud contable (144).
 * Todo lo que mueve el mayor pasa por los hechos contables de siempre; nada
 * fabrica movimientos históricos.
 */

function fail(status: number, code: string, message: string, details?: unknown): never {
  throw { status, code, message, ...(details === undefined ? {} : { details }) };
}

const ALL_BRANCHES = { mode: 'ALL' as const, branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] };

/** El cierre, la adopción y la conciliación son de la empresa entera. */
function company<T>(req: Request, work: (client: PoolClient, tenantId: string, userId: string) => Promise<T>) {
  if (!branchContextOf(req).canViewAll) {
    fail(403, 'ACCOUNTING_COMPANY_SCOPE_REQUIRED', 'Esta operación contable es de toda la empresa: requiere acceso a todas las sucursales.');
  }
  const auth = authOf(req);
  return runWithBranchContext(ALL_BRANCHES as never, () =>
    accountingCloseRepository.withTenant(auth.tenantId, (client) => work(client, auth.tenantId, auth.userId)));
}

// ===========================================================================
// Cierre anual.
// ===========================================================================

async function yearClosePlan(client: PoolClient, tenantId: string, fiscalYear: number, requestedCurrency?: string) {
  const ctx = await data.tenantContext(client, tenantId);
  const currency = requestedCurrency ?? ctx.baseCurrency;
  const range = fiscalYearRange(fiscalYear, ctx.startMonth);
  const settings = await data.yearEndSettings(client, tenantId);
  // El período del último día y el del traslado existen aunque no hayan tenido
  // movimiento: sin ellos no habría período que cerrar en blando ni que recibir el traslado.
  if (ctx.initialized && range.end < ctx.today) {
    await data.periodForDate(client, tenantId, range.end);
    await data.periodForDate(client, tenantId, range.transferDate);
  }
  const periods = await data.periodsInRange(client, tenantId, range.start, range.end);
  const last = periods.find((period) => range.end >= period.periodStart && range.end <= period.periodEnd);
  const existing = await data.activeYearClose(client, tenantId, fiscalYear, currency);
  const blockers: Array<{ code: string; message: string; details?: unknown }> = [];
  if (!ctx.initialized) blockers.push({ code: 'ACCOUNTING_NOT_INITIALIZED', message: 'La contabilidad no está inicializada.' });
  if (!settings) blockers.push({ code: 'YEAR_END_SETTINGS_MISSING', message: 'Configura las cuentas de resultado del ejercicio y resultados acumulados.' });
  if (existing) blockers.push({ code: 'YEAR_ALREADY_CLOSED', message: `El ejercicio ${fiscalYear} ya está cerrado en ${currency}.` });
  if (range.end >= ctx.today) blockers.push({ code: 'FISCAL_YEAR_NOT_ENDED', message: `El ejercicio termina el ${range.end}.` });
  const open = periods.filter((period) => period !== last && period.status !== 'CLOSED');
  if (open.length) {
    blockers.push({ code: 'PERIODS_NOT_CLOSED', message: 'Cierra primero todos los períodos del ejercicio salvo el último.',
      details: open.map((period) => ({ periodStart: period.periodStart, status: period.status })) });
  }
  if (!last || last.status !== 'SOFT_CLOSED') {
    blockers.push({ code: 'LAST_PERIOD_NOT_SOFT_CLOSED',
      message: 'El período que contiene el último día del ejercicio debe estar en cierre blando para asentar el cierre.' });
  }
  const unposted = await data.unpostedEventsInRange(client, tenantId, currency, range.start, range.end);
  if (unposted) blockers.push({ code: 'UNPOSTED_EVENTS', message: `${unposted} hechos del ejercicio siguen sin asiento.` });
  const transferPeriod = (await data.periodsInRange(client, tenantId, range.transferDate, range.transferDate))[0];
  if (transferPeriod && !['OPEN', 'REOPENED'].includes(transferPeriod.status)) {
    blockers.push({ code: 'TRANSFER_PERIOD_NOT_OPEN',
      message: `El período del ${range.transferDate} debe estar abierto para trasladar el resultado a resultados acumulados.` });
  }
  const balances = await data.resultBalances(client, tenantId, currency, range.start, range.end);
  const entry = closingEntry(balances, settings?.resultAccountId ?? '00000000-0000-0000-0000-000000000000');
  return { ctx, currency, range, settings, periods, last, existing, blockers, entry };
}

function presentPlan(fiscalYear: number, plan: Awaited<ReturnType<typeof yearClosePlan>>) {
  return {
    fiscalYear, currency: plan.currency, periodStart: plan.range.start, periodEnd: plan.range.end,
    transferDate: plan.range.transferDate, settings: plan.settings ?? null,
    periods: plan.periods, blockers: plan.blockers, canClose: plan.blockers.length === 0,
    incomeTotal: money(plan.entry.income), expenseTotal: money(plan.entry.expense), result: money(plan.entry.result),
    closingLines: plan.entry.lines.length,
    resultByBranch: [...plan.entry.resultByBranch.entries()].map(([branchId, result]) => ({ branchId, result: money(result) }))
  };
}

export async function getYearEnd(req: Request) {
  return company(req, async (client, tenantId) => {
    const ctx = await data.tenantContext(client, tenantId);
    return { settings: await data.yearEndSettings(client, tenantId) ?? null, closes: await data.yearCloses(client, tenantId),
      fiscalYearStartMonth: ctx.startMonth, baseCurrency: ctx.baseCurrency, today: ctx.today };
  });
}

export async function putYearEndSettings(req: Request) {
  const body = yearEndSettingsSchema.parse(req.body);
  return company(req, async (client, tenantId, userId) => {
    await data.saveYearEndSettings(client, { tenantId, ...body, actorId: userId });
    await audit(client, tenantId, userId, 'ACCOUNTING_YEAR_END_SETTINGS_SAVED', 'accounting-settings', tenantId, body);
    return data.yearEndSettings(client, tenantId);
  });
}

export async function previewYearClose(req: Request) {
  const query = yearClosePreviewSchema.parse(req.query);
  return company(req, async (client, tenantId) =>
    presentPlan(query.fiscalYear, await yearClosePlan(client, tenantId, query.fiscalYear, query.currency)));
}

/**
 * Cierra el ejercicio: un asiento de cierre en su último día (ingresos y
 * gastos contra resultado del ejercicio) y, el primer día del siguiente, el
 * traslado a resultados acumulados. Desde ese momento el ejercicio no admite
 * hechos ni asientos.
 */
export async function closeFiscalYear(req: Request) {
  const body = yearCloseSchema.parse(req.body);
  return company(req, async (client, tenantId, userId) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('fiscal-year-close:' || $1::text, 144))`, [tenantId]);
    const plan = await yearClosePlan(client, tenantId, body.fiscalYear, body.currency);
    if (plan.blockers.length) {
      fail(409, 'ACCOUNTING_YEAR_CLOSE_BLOCKED', 'El ejercicio no puede cerrarse todavía.', presentPlan(body.fiscalYear, plan));
    }
    const settings = plan.settings!;
    const branchId = plan.ctx.mainBranchId!;
    const closeId = await data.insertYearClose(client, {
      tenantId, fiscalYear: body.fiscalYear, currency: plan.currency, periodStart: plan.range.start,
      periodEnd: plan.range.end, transferDate: plan.range.transferDate,
      income: money(plan.entry.income), expense: money(plan.entry.expense), result: money(plan.entry.result),
      resultAccountId: settings.resultAccountId, retainedEarningsAccountId: settings.retainedEarningsAccountId,
      reason: body.reason, actorId: userId
    });
    let closingEntryId: string | null = null;
    let transferEntryId: string | null = null;
    if (plan.entry.lines.length) {
      const posted = await recordExplicitAccountingEvent(client, {
        tenantId, operationType: 'FISCAL_YEAR_CLOSE', sourceType: 'accounting_year_close', sourceId: closeId,
        branchId, currency: plan.currency, amount: money(plan.entry.debits), operationalDate: plan.range.end,
        description: `Cierre del ejercicio ${body.fiscalYear}`, actorId: userId,
        lines: plan.entry.lines.map((line) => ({ accountId: line.accountId, direction: line.direction,
          amount: money(line.amountMinor), branchId: line.branchId, description: 'Cierre de resultados del ejercicio' }))
      });
      if (!posted.posted) fail(409, 'ACCOUNTING_YEAR_CLOSE_NOT_POSTED', 'El asiento de cierre no pudo asentarse.');
      closingEntryId = posted.entryId;
    }
    const transfer = transferEntry(plan.entry.transfer, settings.retainedEarningsAccountId);
    if (transfer.length) {
      const amount = transfer.filter((line) => line.direction === 'DEBIT').reduce((sum, line) => sum + line.amountMinor, 0n);
      const posted = await recordExplicitAccountingEvent(client, {
        tenantId, operationType: 'FISCAL_YEAR_RESULT_TRANSFER', sourceType: 'accounting_year_close', sourceId: closeId,
        branchId, currency: plan.currency, amount: money(amount), operationalDate: plan.range.transferDate,
        description: `Traslado del resultado del ejercicio ${body.fiscalYear} a resultados acumulados`, actorId: userId,
        lines: transfer.map((line) => ({ accountId: line.accountId, direction: line.direction, amount: money(line.amountMinor),
          branchId: line.branchId, description: 'Traslado a resultados acumulados' }))
      });
      if (!posted.posted) fail(409, 'ACCOUNTING_YEAR_CLOSE_NOT_POSTED', 'El traslado del resultado no pudo asentarse.');
      transferEntryId = posted.entryId;
    }
    await audit(client, tenantId, userId, 'ACCOUNTING_FISCAL_YEAR_CLOSED', 'accounting-fiscal-year-close', closeId, {
      fiscalYear: body.fiscalYear, currency: plan.currency, result: money(plan.entry.result), closingEntryId, transferEntryId,
      reason: body.reason
    });
    return { id: closeId, closingEntryId, transferEntryId, ...presentPlan(body.fiscalYear, { ...plan, blockers: [] }) };
  });
}

/**
 * Revierte un cierre: solo con el período final sin cerrar (reabrirlo exige
 * el permiso excepcional). Los dos asientos se reversan con enlace; nada se
 * borra.
 */
export async function reverseFiscalYearClose(req: Request) {
  const { id } = idParamSchema.parse(req.params);
  const body = yearCloseReverseSchema.parse(req.body);
  return company(req, async (client, tenantId, userId) => {
    const close = await data.yearCloseById(client, tenantId, id, true);
    if (!close) fail(404, 'ACCOUNTING_YEAR_CLOSE_NOT_FOUND', 'Cierre no encontrado.');
    if (close.status !== 'CLOSED') fail(409, 'ACCOUNTING_YEAR_CLOSE_ALREADY_REVERSED', 'El cierre ya fue revertido.');
    const last = await data.periodForDate(client, tenantId, close.periodEnd);
    if (last.status === 'CLOSED' || last.status === 'CLOSING') {
      fail(409, 'ACCOUNTING_YEAR_CLOSE_PERIOD_CLOSED',
        'El período final del ejercicio está cerrado: reábrelo (permiso excepcional) antes de revertir el cierre.');
    }
    const transfer = await reverseAccountingEvent(client, {
      tenantId, operationType: 'FISCAL_YEAR_RESULT_TRANSFER', sourceType: 'accounting_year_close', sourceId: id,
      operationalDate: close.transferDate, reason: body.reason, actorId: userId
    });
    const closing = await reverseAccountingEvent(client, {
      tenantId, operationType: 'FISCAL_YEAR_CLOSE', sourceType: 'accounting_year_close', sourceId: id,
      operationalDate: close.periodEnd, reason: body.reason, actorId: userId
    });
    await data.markYearCloseReversed(client, { tenantId, id, actorId: userId, reason: body.reason });
    await audit(client, tenantId, userId, 'ACCOUNTING_FISCAL_YEAR_CLOSE_REVERSED', 'accounting-fiscal-year-close', id,
      { fiscalYear: close.fiscalYear, reason: body.reason, closing, transfer });
    return { id, status: 'REVERSED', closing, transfer };
  });
}

// ===========================================================================
// Adopción de la contabilidad.
// ===========================================================================

async function integrity(client: PoolClient, tenantId: string, strategy: AdoptionStrategy, cutover: string, currency: string) {
  const ctx = await data.tenantContext(client, tenantId);
  const counts = await data.integrityCounts(client, tenantId, currency, cutover);
  const custodies = await data.cashCustodies(client, tenantId, currency);
  const negative = custodies.filter((row) => row.balance < 0n);
  const coverage = strategy === 'HISTORICAL_REPLAY'
    ? await accountingRepository.accountingCoverage(client, { tenantId, from: '1900-01-01', to: cutover })
    : [];
  const both: AdoptionStrategy[] = ['OPENING_BALANCE_DATE', 'HISTORICAL_REPLAY'];
  const checks: IntegrityCheck[] = [
    { code: 'ACCOUNTING_NOT_INITIALIZED', count: ctx.initialized ? 0 : 1, blocks: both,
      description: 'La contabilidad (plan de cuentas y configuración) debe estar inicializada.' },
    { code: 'CUTOVER_IN_FUTURE', count: cutover > ctx.today ? 1 : 0, blocks: both,
      description: 'La fecha de corte no puede ser posterior a la fecha operativa.' },
    { code: 'POSTED_BEFORE_CUTOVER', count: counts.postedBeforeCutover!, blocks: ['OPENING_BALANCE_DATE'],
      description: 'Ya hay asientos hasta la fecha de corte: una apertura los duplicaría.' },
    { code: 'FACTS_AFTER_CUTOVER', count: counts.factsAfterCutover!, blocks: ['OPENING_BALANCE_DATE'],
      description: 'Hay cobros, desembolsos o anulaciones posteriores al corte: la apertura se calcula con la cartera al corte.' },
    { code: 'PAYMENT_ALLOCATION_MISMATCH', count: counts.allocationMismatch!, blocks: both,
      description: 'Cobros confirmados cuyo reparto no suma su importe.' },
    { code: 'INSTALLMENT_PAID_MISMATCH', count: counts.installmentMismatch!, blocks: ['HISTORICAL_REPLAY'],
      description: 'Cuotas cuyo pagado no coincide con el reparto de cobros confirmados.' },
    { code: 'SCHEDULE_PRINCIPAL_MISMATCH', count: counts.scheduleMismatch!, blocks: ['HISTORICAL_REPLAY'],
      description: 'Préstamos vigentes cuyo calendario no suma su capital.' },
    { code: 'OVERPAID_PRINCIPAL', count: counts.overpaidPrincipal!, blocks: both,
      description: 'Préstamos con más capital cobrado que prestado.' },
    { code: 'DISBURSED_WITHOUT_RECORD', count: counts.withoutDisbursement!, blocks: ['HISTORICAL_REPLAY'],
      description: 'Préstamos desembolsados sin registro de desembolso: su historia no se puede reconstruir.' },
    { code: 'NEGATIVE_CASH_CUSTODY', count: negative.length, blocks: both,
      description: 'Custodias de efectivo con saldo negativo.',
      samples: negative.slice(0, 5).map((row) => `${row.custody} ${row.branchId}: ${money(row.balance)}`) },
    { code: 'EVENT_COVERAGE', count: coverage.length, blocks: ['HISTORICAL_REPLAY'],
      description: 'Hechos de negocio sin hecho contable canónico (o con un estado que no corresponde): no hay de qué reconstruir.',
      samples: coverage.slice(0, 5).map((row: any) => `${row.sourceType} ${row.sourceId} ${row.problem}`) },
    { code: 'OPEN_CASH_SESSIONS', count: counts.openCashSessions!, blocks: [],
      description: 'Jornadas de caja abiertas: su efectivo entra como custodia del cajero.' },
    { code: 'CHARGED_OFF_LOANS', count: counts.chargedOff!, blocks: [],
      description: 'Préstamos castigados: no entran en la apertura (su capital ya salió de la cartera).' },
    { code: 'UNPOSTED_EVENTS', count: counts.unpostedEvents!, blocks: [],
      description: strategy === 'OPENING_BALANCE_DATE'
        ? 'Hechos contables sin asiento hasta el corte: la apertura los sustituye y quedan anulados con auditoría.'
        : 'Hechos contables sin asiento: son los que la reconstrucción asentará, en orden.' }
  ];
  const blocking = blockingChecks(checks, strategy);
  return { strategy, cutoverDate: cutover, currency, checkedAt: new Date().toISOString(), checks,
    blocking: blocking.map((check) => check.code), passed: blocking.length === 0 };
}

export async function checkIntegrity(req: Request) {
  const body = integritySchema.parse(req.body);
  return company(req, async (client, tenantId) => {
    const ctx = await data.tenantContext(client, tenantId);
    return integrity(client, tenantId, body.strategy, body.cutoverDate, body.currency ?? ctx.baseCurrency);
  });
}

const LOAN_COMPONENTS = [
  { key: 'PRINCIPAL', component: 'ADOPTION_PRINCIPAL', role: 'LOAN_PRINCIPAL_RECEIVABLE', label: 'capital vivo' },
  { key: 'INTEREST', component: 'ADOPTION_INTEREST', role: 'INTEREST_RECEIVABLE', label: 'interés devengado sin cobrar' },
  { key: 'LATE_FEE', component: 'ADOPTION_LATE_FEE', role: 'LATE_FEE_RECEIVABLE', label: 'mora devengada sin cobrar' },
  { key: 'FEES', component: 'ADOPTION_FEE', role: 'LOAN_FEE_RECEIVABLE', label: 'cargos sin cobrar' }
] as const;

const CUSTODY_LABEL: Record<string, string> = { VAULT: 'bóveda', CASHIER: 'cajero', OFFICER: 'oficial de caja' };

/**
 * Lo que la apertura debe decir al corte: la posición de cada préstamo (con la
 * política vigente), el efectivo de cada custodia, el extracto de cada banco
 * y los saldos que la empresa declara. Nada se inventa: lo derivado sale del
 * subledger y lo declarado lleva su evidencia.
 */
async function openingProposal(client: PoolClient, tenantId: string, currency: string, cutover: string, input: {
  offsetAccountId: string;
  bankBalances: Array<{ bankAccountId: string; balance: string; evidence: string }>;
  manualLines: Array<{ accountId: string; branchId: string; direction: 'DEBIT' | 'CREDIT'; amount: string; evidence: string }>;
}) {
  const blockers: Array<{ code: string; message: string }> = [];
  const lines: AdoptionLineDraft[] = [];
  const loanIds = await data.onBookLoans(client, tenantId, currency);
  const expected = loanIds.length ? await expectedByLoan(client, tenantId, loanIds, cutover) : [];
  for (const loan of expected) {
    if (loan.chargedOff) continue;
    for (const item of LOAN_COMPONENTS) {
      const amount = loan.expected[item.key as keyof typeof loan.expected] ?? 0n;
      if (amount <= 0n) continue;
      const accountId = await data.roleAccount(client, tenantId, item.role, loan.branchId, currency);
      if (!accountId) {
        blockers.push({ code: 'ROLE_NOT_CONFIGURED', message: `Sin cuenta para ${item.role} en la sucursal del préstamo ${loan.loanNumber}.` });
        continue;
      }
      lines.push({ kind: 'LOAN_POSITION', accountId, direction: 'DEBIT', amountMinor: amount, branchId: loan.branchId,
        loanId: loan.id, component: item.component, evidence: `Préstamo ${loan.loanNumber}: ${item.label} al ${cutover}.` });
    }
  }
  for (const custody of await data.cashCustodies(client, tenantId, currency)) {
    if (custody.balance === 0n) continue;
    const accountId = await data.roleAccount(client, tenantId, custody.roleCode, custody.branchId, currency);
    if (!accountId) {
      blockers.push({ code: 'ROLE_NOT_CONFIGURED', message: `Sin cuenta para ${custody.roleCode} en una sucursal con efectivo.` });
      continue;
    }
    lines.push({ kind: 'CASH_CUSTODY', accountId, direction: 'DEBIT', amountMinor: custody.balance, branchId: custody.branchId,
      evidence: `Efectivo en ${CUSTODY_LABEL[custody.custody]} según el subledger de caja al ${cutover}.` });
  }
  const balances = new Map(input.bankBalances.map((row) => [row.bankAccountId, row]));
  for (const bank of await data.bankAccounts(client, tenantId, currency)) {
    const declared = balances.get(bank.id);
    if (!declared) {
      if (bank.isActive) blockers.push({ code: 'BANK_BALANCE_REQUIRED', message: `Indica el saldo del extracto de ${bank.name} al ${cutover}.` });
      continue;
    }
    lines.push({ kind: 'BANK_STATEMENT', accountId: bank.glAccountId, direction: 'DEBIT', amountMinor: moneyToMinor(declared.balance),
      branchId: bank.branchId, evidence: declared.evidence });
    balances.delete(bank.id);
  }
  if (balances.size) blockers.push({ code: 'BANK_ACCOUNT_INVALID', message: 'Hay saldos de bancos que no pertenecen a la empresa o a la moneda.' });
  for (const manual of input.manualLines) {
    lines.push({ kind: 'MANUAL', accountId: manual.accountId, direction: manual.direction, amountMinor: moneyToMinor(manual.amount),
      branchId: manual.branchId, evidence: manual.evidence });
  }
  const balanced = balanceOpening(lines, input.offsetAccountId);
  if (!balanced.lines.length) blockers.push({ code: 'NOTHING_TO_OPEN', message: 'No hay saldos que abrir a la fecha de corte.' });
  return { lines: balanced.lines, debits: balanced.debits, credits: balanced.credits, blockers };
}

function linesOut(lines: ReadonlyArray<AdoptionLineDraft>) {
  return lines.map((line, index) => ({ lineNumber: index + 1, kind: line.kind, accountId: line.accountId, direction: line.direction,
    amount: money(line.amountMinor), branchId: line.branchId, loanId: line.loanId ?? null, component: line.component ?? null,
    evidence: line.evidence }));
}

async function adoptionDetail(client: PoolClient, tenantId: string, id: string) {
  const adoption = await data.adoptionById(client, tenantId, id);
  if (!adoption) fail(404, 'ACCOUNTING_ADOPTION_NOT_FOUND', 'Adopción no encontrada.');
  return { ...adoption, lines: await data.adoptionLines(client, tenantId, id) };
}

export async function getAdoptions(req: Request) {
  return company(req, async (client, tenantId) => {
    const ctx = await data.tenantContext(client, tenantId);
    const list = await data.adoptions(client, tenantId);
    const current = list.find((row) => row.status !== 'CANCELED');
    return { baseCurrency: ctx.baseCurrency, today: ctx.today, adoptions: list,
      current: current ? await adoptionDetail(client, tenantId, current.id) : null };
  });
}

/** Prepara la adopción (quien prepara no aprueba). La apertura queda como borrador con cada línea y su evidencia. */
export async function prepareAdoption(req: Request) {
  const body = prepareAdoptionSchema.parse(req.body);
  return company(req, async (client, tenantId, userId) => {
    const ctx = await data.tenantContext(client, tenantId);
    const currency = body.currency ?? ctx.baseCurrency;
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('accounting-adoption:' || $1::text || ':' || $2, 144))`, [tenantId, currency]);
    const live = (await data.adoptions(client, tenantId)).find((row) => row.status !== 'CANCELED' && row.currency === currency);
    if (live) fail(409, 'ACCOUNTING_ADOPTION_EXISTS', live.status === 'COMPLETED'
      ? 'La contabilidad de esta moneda ya fue adoptada.' : 'Ya hay una adopción en curso: apruébala o anúlala.');
    const report = await integrity(client, tenantId, body.strategy, body.cutoverDate, currency);
    if (!report.passed) fail(422, 'ACCOUNTING_ADOPTION_INTEGRITY_FAILED', 'La integridad histórica no permite esta estrategia.', report);
    let proposal: Awaited<ReturnType<typeof openingProposal>> | null = null;
    if (body.strategy === 'OPENING_BALANCE_DATE') {
      proposal = await openingProposal(client, tenantId, currency, body.cutoverDate, {
        offsetAccountId: body.openingOffsetAccountId!, bankBalances: body.bankBalances, manualLines: body.manualLines
      });
      if (proposal.blockers.length) fail(422, 'ACCOUNTING_ADOPTION_PROPOSAL_BLOCKED', 'La apertura no puede prepararse.', proposal.blockers);
    }
    const kinds = (kind: string) => proposal ? proposal.lines.filter((line) => line.kind === kind)
      .reduce((sum, line) => sum + (line.direction === 'DEBIT' ? line.amountMinor : -line.amountMinor), 0n) : 0n;
    const totals = proposal ? {
      debits: money(proposal.debits), credits: money(proposal.credits), lines: proposal.lines.length,
      loans: money(kinds('LOAN_POSITION')), cash: money(kinds('CASH_CUSTODY')), banks: money(kinds('BANK_STATEMENT')),
      manual: money(kinds('MANUAL')), equityOffset: money(-kinds('EQUITY_OFFSET'))
    } : { unpostedEvents: report.checks.find((check) => check.code === 'UNPOSTED_EVENTS')?.count ?? 0 };
    const created = (await client.query(
      `INSERT INTO accounting_adoptions (tenant_id, strategy, currency, cutover_date, integrity, integrity_checked_at,
         opening_offset_account_id, totals, notes, prepared_by)
       VALUES ($1,$2,$3,$4,$5::jsonb,now(),$6,$7::jsonb,$8,$9) RETURNING id`,
      [tenantId, body.strategy, currency, body.cutoverDate, JSON.stringify(report),
        body.strategy === 'OPENING_BALANCE_DATE' ? body.openingOffsetAccountId : null, JSON.stringify(totals),
        body.notes ?? null, userId])).rows[0].id as string;
    for (const line of proposal ? linesOut(proposal.lines) : []) {
      await client.query(
        `INSERT INTO accounting_adoption_lines (tenant_id, adoption_id, line_number, kind, account_id, direction, amount,
           branch_id, loan_id, component, evidence)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [tenantId, created, line.lineNumber, line.kind, line.accountId, line.direction, line.amount, line.branchId,
          line.loanId, line.component, line.evidence]);
    }
    await audit(client, tenantId, userId, 'ACCOUNTING_ADOPTION_PREPARED', 'accounting-adoption', created,
      { strategy: body.strategy, cutoverDate: body.cutoverDate, currency, totals });
    return adoptionDetail(client, tenantId, created);
  });
}

/**
 * Aprueba (otra persona). La apertura vuelve a calcular lo derivado del
 * subledger y exige que coincida con lo preparado; si la cartera cambió, se
 * anula y se prepara de nuevo. La reconstrucción solo queda aprobada: los
 * hechos se asientan por lotes con `replay`.
 */
export async function approveAdoption(req: Request) {
  const { id } = idParamSchema.parse(req.params);
  const outcome = await company(req, async (client, tenantId, userId) => {
    const adoption = await data.adoptionById(client, tenantId, id, true);
    if (!adoption) fail(404, 'ACCOUNTING_ADOPTION_NOT_FOUND', 'Adopción no encontrada.');
    if (adoption.status !== 'DRAFT') fail(409, 'ACCOUNTING_ADOPTION_NOT_DRAFT', 'La adopción ya no está en borrador.');
    if (adoption.preparedBy === userId) fail(409, 'ACCOUNTING_ADOPTION_SELF_APPROVAL', 'Quien prepara la adopción no la aprueba.');
    const report = await integrity(client, tenantId, adoption.strategy, adoption.cutoverDate, adoption.currency);
    if (!report.passed) fail(409, 'ACCOUNTING_ADOPTION_INTEGRITY_FAILED', 'La integridad histórica cambió desde la preparación.', report);
    await client.query(`UPDATE accounting_adoptions SET status='APPROVED', approved_by=$3, approved_at=now()
                         WHERE tenant_id=$1 AND id=$2`, [tenantId, id, userId]);
    await audit(client, tenantId, userId, 'ACCOUNTING_ADOPTION_APPROVED', 'accounting-adoption', id, { strategy: adoption.strategy });
    if (adoption.strategy === 'HISTORICAL_REPLAY') return { replay: true };
    const stored = await data.adoptionLines(client, tenantId, id);
    const proposal = await openingProposal(client, tenantId, adoption.currency, adoption.cutoverDate, {
      offsetAccountId: adoption.openingOffsetAccountId,
      // Solo se compara lo derivado del subledger; bancos y saldos declarados quedan como se prepararon.
      bankBalances: [], manualLines: []
    });
    if (derivedFingerprint(linesOut(proposal.lines)) !== derivedFingerprint(stored)) {
      fail(409, 'ACCOUNTING_ADOPTION_STALE', 'La cartera o la caja cambiaron desde la preparación: anula y prepara de nuevo.');
    }
    const ctx = await data.tenantContext(client, tenantId);
    const debits = stored.filter((line) => line.direction === 'DEBIT').reduce((sum, line) => sum + moneyToMinor(line.amount), 0n);
    const posted = await recordExplicitAccountingEvent(client, {
      tenantId, operationType: 'ADOPTION_OPENING', sourceType: 'accounting_adoption', sourceId: id,
      branchId: ctx.mainBranchId!, currency: adoption.currency, amount: money(debits), operationalDate: adoption.cutoverDate,
      description: `Apertura de la contabilidad al ${adoption.cutoverDate}`, actorId: userId,
      lines: stored.map((line) => ({ accountId: line.accountId, direction: line.direction, amount: line.amount,
        branchId: line.branchId, loanId: line.loanId, description: line.evidence.slice(0, 500) })),
      components: stored.filter((line) => line.kind === 'LOAN_POSITION').map((line) => ({
        component: line.component as 'ADOPTION_PRINCIPAL', amount: line.amount, branchId: line.branchId, loanId: line.loanId! }))
    });
    if (!posted.posted) fail(409, 'ACCOUNTING_ADOPTION_NOT_POSTED', 'La apertura no pudo asentarse.');
    // Los hechos sin asiento hasta el corte quedan sustituidos por la apertura.
    let superseded = 0;
    for (;;) {
      const batch = await data.unpostedEventsUntil(client, tenantId, adoption.currency, adoption.cutoverDate, 500);
      if (!batch.length) break;
      for (const event of batch) {
        await accountingRepository.markEventCanceled(client, { tenantId, eventId: event.id, actorId: userId });
        await audit(client, tenantId, userId, 'ACCOUNTING_EVENT_SUPERSEDED_BY_ADOPTION', 'accounting-event', event.id,
          { adoptionId: id, operationType: event.operationType, sourceType: event.sourceType, sourceId: event.sourceId });
        superseded += 1;
      }
    }
    await client.query(`UPDATE accounting_adoptions SET status='COMPLETED', completed_at=now(), progress=$3::jsonb
                         WHERE tenant_id=$1 AND id=$2`,
    [tenantId, id, JSON.stringify({ entryId: posted.entryId, eventId: posted.eventId, supersededEvents: superseded })]);
    await audit(client, tenantId, userId, 'ACCOUNTING_ADOPTION_COMPLETED', 'accounting-adoption', id,
      { entryId: posted.entryId, supersededEvents: superseded });
    return { replay: false };
  });
  if (outcome.replay) return replayAdoption(req);
  return company(req, (client, tenantId) => adoptionDetail(client, tenantId, id));
}

/**
 * Reconstrucción: asienta, en orden cronológico y cada uno en su propia
 * transacción, los hechos contables canónicos que quedaron sin asiento. Se
 * detiene en el primero que no puede asentarse y lo informa; repetir continúa.
 */
export async function replayAdoption(req: Request) {
  const { id } = idParamSchema.parse(req.params);
  const adoption = await company(req, (client, tenantId) => data.adoptionById(client, tenantId, id));
  if (!adoption) fail(404, 'ACCOUNTING_ADOPTION_NOT_FOUND', 'Adopción no encontrada.');
  if (adoption.strategy !== 'HISTORICAL_REPLAY' || adoption.status !== 'APPROVED') {
    fail(409, 'ACCOUNTING_ADOPTION_NOT_REPLAYABLE', 'Solo una reconstrucción aprobada se ejecuta.');
  }
  const pending = await company(req, (client, tenantId) =>
    data.unpostedEventsUntil(client, tenantId, adoption.currency, null, 200));
  let posted = Number(adoption.progress?.posted ?? 0);
  let lastError: { eventId: string; code: string; message: string } | null = null;
  for (const event of pending) {
    try {
      const result = await company(req, async (client, tenantId, userId) => {
        const outcome = await retryAccountingEvent(client, { tenantId, eventId: event.id, actorId: userId });
        if (outcome.posted) {
          const row = await accountingRepository.eventById(client, tenantId, event.id);
          if (row?.unmappedOperationId) {
            await accountingRepository.resolveUnmapped(client, { tenantId, unmappedId: row.unmappedOperationId,
              resolvedEntryId: outcome.entryId, actorId: userId }).catch(() => undefined);
          }
        }
        return outcome;
      });
      if (!result.posted) {
        lastError = { eventId: event.id, code: 'ACCOUNTING_MAPPING_MISSING',
          message: `Sin cuenta configurada para ${event.operationType}: configura el mapeo y continúa.` };
        break;
      }
      posted += 1;
    } catch (error) {
      const failure = error as { code?: string; message?: string };
      lastError = { eventId: event.id, code: failure.code ?? String(failure.message ?? 'ERROR').split(':')[0]!,
        message: String(failure.message ?? error) };
      break;
    }
  }
  return company(req, async (client, tenantId, userId) => {
    const remaining = (await data.unpostedEventsUntil(client, tenantId, adoption.currency, null, 1)).length;
    const progress = { posted, remaining: remaining > 0, lastError };
    const done = remaining === 0 && !lastError;
    await client.query(`UPDATE accounting_adoptions SET progress=$3::jsonb ${done ? ", status='COMPLETED', completed_at=now()" : ''}
                         WHERE tenant_id=$1 AND id=$2`, [tenantId, id, JSON.stringify(progress)]);
    if (done) {
      await audit(client, tenantId, userId, 'ACCOUNTING_ADOPTION_COMPLETED', 'accounting-adoption', id, { posted });
    }
    return adoptionDetail(client, tenantId, id);
  });
}

export async function cancelAdoption(req: Request) {
  const { id } = idParamSchema.parse(req.params);
  const body = cancelAdoptionSchema.parse(req.body);
  return company(req, async (client, tenantId, userId) => {
    const adoption = await data.adoptionById(client, tenantId, id, true);
    if (!adoption) fail(404, 'ACCOUNTING_ADOPTION_NOT_FOUND', 'Adopción no encontrada.');
    if (adoption.status !== 'DRAFT') fail(409, 'ACCOUNTING_ADOPTION_NOT_DRAFT', 'Solo un borrador se anula.');
    await client.query(`UPDATE accounting_adoptions SET status='CANCELED', canceled_by=$3, canceled_at=now(), cancel_reason=$4
                         WHERE tenant_id=$1 AND id=$2`, [tenantId, id, userId, body.reason]);
    await audit(client, tenantId, userId, 'ACCOUNTING_ADOPTION_CANCELED', 'accounting-adoption', id, { reason: body.reason });
    return adoptionDetail(client, tenantId, id);
  });
}

// ===========================================================================
// Tablero de conciliación.
// ===========================================================================

const CORE_ROLES = ['LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_INCOME', 'LATE_FEE_INCOME', 'OTHER_CHARGE_INCOME',
  'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL', 'INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE'];

async function buildDashboard(client: PoolClient, tenantId: string) {
  const ctx = await data.tenantContext(client, tenantId);
  const sections: ReconciliationSection[] = [];
  const portfolio = await portfolioReconciliationSummary(client, tenantId, ctx.baseCurrency);
  const unexplained = portfolio.components.filter((row) => row.unexplained !== '0.00');
  const pendingOnly = portfolio.components.filter((row) => !row.matches);
  sections.push({ key: 'PORTFOLIO', label: 'Cartera vs mayor',
    status: unexplained.length ? 'ERROR' : pendingOnly.length ? 'WARNING' : 'OK',
    metric: pendingOnly.length ? `${pendingOnly.length} conceptos con diferencia` : 'Cuadra', details: portfolio.components });

  const cash = await accountingRepository.cashReconciliation(client, { tenantId, branchId: null, currency: null });
  const cashRows = (cash as Array<Record<string, any>>);
  const cashMismatch = cashRows.filter((row) => row.accountId && row.subledgerBalance !== row.ledgerBalance);
  const cashNoRole = cashRows.filter((row) => !row.accountId && row.subledgerBalance !== '0.00');
  sections.push({ key: 'CASH', label: 'Caja vs mayor',
    status: cashMismatch.length ? 'ERROR' : cashNoRole.length ? 'WARNING' : 'OK',
    metric: cashMismatch.length ? `${cashMismatch.length} custodias descuadradas` : 'Cuadra',
    details: [...cashMismatch, ...cashNoRole].slice(0, 20) });

  const banks = await data.bankStatus(client, tenantId);
  const banksPending = banks.filter((row) => row.unreconciledLines > 0 || !row.lastStatementDate);
  sections.push({ key: 'BANKS', label: 'Bancos vs mayor', status: banksPending.length ? 'WARNING' : 'OK',
    metric: banks.length ? `${banksPending.length} de ${banks.length} con movimientos sin conciliar` : 'Sin bancos mapeados', details: banks });

  const fiscal = await data.fiscalVersusLedger(client, tenantId);
  const fiscalIssues = fiscal.validOnReversedEntry + fiscal.validOnVoidedPayment;
  sections.push({ key: 'FISCAL', label: 'Documentos fiscales vs mayor', status: fiscalIssues ? 'WARNING' : 'OK',
    metric: fiscalIssues ? `${fiscalIssues} comprobantes vigentes sobre operaciones reversadas` : `${fiscal.validDocuments} comprobantes vigentes`,
    details: fiscal });

  const unbalanced = await data.unbalancedEntries(client, tenantId);
  sections.push({ key: 'UNBALANCED', label: 'Asientos descuadrados', status: unbalanced.length ? 'ERROR' : 'OK',
    metric: String(unbalanced.length), details: unbalanced });

  const queue = await data.eventQueue(client, tenantId);
  const range = { from: `${ctx.today.slice(0, 4)}-01-01`, to: ctx.today };
  const adoptions = await data.adoptions(client, tenantId);
  const opening = adoptions.find((row) => row.status === 'COMPLETED' && row.strategy === 'OPENING_BALANCE_DATE');
  const coverage = (await accountingRepository.accountingCoverage(client, { tenantId, ...range }) as Array<Record<string, any>>)
    .filter((row) => !opening || row.operationalDate > opening.cutoverDate);
  const withoutJournal = queue.unmapped + queue.pending + coverage.length;
  sections.push({ key: 'EVENTS_WITHOUT_JOURNAL', label: 'Operaciones sin asiento', status: withoutJournal ? 'WARNING' : 'OK',
    metric: String(withoutJournal), details: { unmapped: queue.unmapped, pending: queue.pending, factsWithoutEvent: coverage.slice(0, 20) } });

  const orphan = await data.entriesWithoutSource(client, tenantId);
  sections.push({ key: 'JOURNALS_WITHOUT_SOURCE', label: 'Asientos sin origen', status: orphan.length ? 'ERROR' : 'OK',
    metric: String(orphan.length), details: orphan });

  const roles = await data.missingRoles(client, tenantId, CORE_ROLES);
  const yearEnd = await data.yearEndSettings(client, tenantId);
  sections.push({ key: 'MAPPINGS', label: 'Mapeos contables faltantes', status: roles.length || !yearEnd ? 'WARNING' : 'OK',
    metric: `${roles.length} roles sin cuenta${yearEnd ? '' : '; cierre anual sin configurar'}`, details: { roles, yearEndConfigured: Boolean(yearEnd) } });

  const health = await data.healthCounts(client, tenantId);
  sections.push({ key: 'CLOSED_PERIOD_VIOLATIONS', label: 'Asientos en períodos cerrados', status: health.closedPeriodViolations ? 'ERROR' : 'OK',
    metric: String(health.closedPeriodViolations) });

  return { asOf: ctx.today, status: worst(sections.map((section) => section.status)), sections };
}

export async function runReconciliation(req: Request) {
  return company(req, async (client, tenantId, userId) => {
    const dashboard = await buildDashboard(client, tenantId);
    const summary = { status: dashboard.status, sections: dashboard.sections.map(({ key, label, status, metric }) => ({ key, label, status, metric })) };
    const run = await data.insertReconciliationRun(client, { tenantId, asOf: dashboard.asOf, status: dashboard.status, summary, actorId: userId });
    return { ...dashboard, runId: run.id, runAt: run.runAt };
  });
}

export async function latestReconciliation(req: Request) {
  return company(req, async (client, tenantId) => (await data.latestReconciliationRun(client, tenantId)) ?? null);
}

// ===========================================================================
// Salud contable (barata: índices y el último resumen de conciliación).
// ===========================================================================

export async function accountingHealthFor(client: PoolClient, tenantId: string) {
  const counts = await data.healthCounts(client, tenantId);
  const run = await data.latestReconciliationRun(client, tenantId);
  const queue = await data.eventQueue(client, tenantId);
  const runAgeDays = run ? (Date.now() - new Date(run.runAt).getTime()) / 86_400_000 : null;
  const checks: Array<{ key: string; status: Severity; detail: string }> = [
    { key: 'CONFIGURATION', status: counts.initialized ? 'OK' : 'WARNING',
      detail: counts.initialized ? 'Contabilidad inicializada' : 'Contabilidad sin inicializar' },
    { key: 'SCHEMA', status: counts.schemaVersion === config.EXPECTED_SCHEMA_VERSION ? 'OK' : 'ERROR',
      detail: `Esquema ${counts.schemaVersion}; esperado ${config.EXPECTED_SCHEMA_VERSION}` },
    { key: 'LAST_POSTING', status: 'OK', detail: counts.lastPostingAt ? `Asiento ${counts.lastEntryNumber} el ${new Date(counts.lastPostingAt).toISOString()}` : 'Sin asientos' },
    { key: 'UNMAPPED_EVENTS', status: counts.unmappedPending || queue.unmapped ? 'WARNING' : 'OK',
      detail: `${counts.unmappedPending} operaciones sin cuenta; ${queue.pending} hechos pendientes` },
    { key: 'RECONCILIATION', status: !run ? 'WARNING' : run.status === 'ERROR' ? 'ERROR' : run.status === 'WARNING' || (runAgeDays ?? 0) > 7 ? 'WARNING' : 'OK',
      detail: run ? `Última conciliación ${run.status} el ${new Date(run.runAt).toISOString()}` : 'Sin conciliación ejecutada' },
    { key: 'CLOSED_PERIOD_VIOLATIONS', status: counts.closedPeriodViolations ? 'ERROR' : 'OK',
      detail: `${counts.closedPeriodViolations} asientos en períodos cerrados` }
  ];
  return { status: worst(checks.map((check) => check.status)), checkedAt: new Date().toISOString(),
    lastPostingAt: counts.lastPostingAt, checks };
}

export async function getAccountingHealth(req: Request) {
  // Último asiento, conteos y conciliación son de toda la empresa (C-11).
  return company(req, (client, tenantId) => accountingHealthFor(client, tenantId));
}

// ===========================================================================
// Auditoría y soporte documental de asientos.
// ===========================================================================

export async function getEntryAudit(req: Request) {
  const { entryId } = entryParamSchema.parse(req.params);
  const showMetadata = hasPermission(authOf(req), 'audit.view') && !assignedPortfolioOnly(req);
  return company(req, async (client, tenantId) => {
    const entry = await data.entryAudit(client, tenantId, entryId);
    if (!entry) fail(404, 'ACCOUNTING_ENTRY_NOT_FOUND', 'Asiento no encontrado.');
    const ids = [entry.id, entry.eventId, entry.sourceId, entry.reversalOfEntryId, entry.reversedByEntryId].filter(Boolean) as string[];
    return {
      entry,
      supports: [...await data.supports(client, tenantId, entryId),
        ...await data.derivedSupports(client, tenantId, { id: entry.id, sourceType: entry.sourceType, sourceId: entry.sourceId })],
      // La metadata (ubicación, dispositivo, claves técnicas) es de la bitácora:
      // exige su permiso y su alcance. Acción, fecha y usuario quedan para todos.
      trail: (await data.auditTrail(client, tenantId, ids)).map(({ metadata, ...item }) =>
        (showMetadata ? { ...item, metadata } : item))
    };
  });
}

export async function addEntrySupport(req: Request) {
  const { entryId } = entryParamSchema.parse(req.params);
  const body = supportSchema.parse(req.body);
  return company(req, async (client, tenantId, userId) => {
    const entry = await data.entryAudit(client, tenantId, entryId);
    if (!entry) fail(404, 'ACCOUNTING_ENTRY_NOT_FOUND', 'Asiento no encontrado.');
    const row = (await client.query(
      `INSERT INTO accounting_entry_supports (tenant_id, entry_id, kind, reference, description, content_sha256, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id, entry_id, kind, reference) DO NOTHING RETURNING id`,
      [tenantId, entryId, body.kind, body.reference, body.description, body.contentSha256 ?? null, userId])).rows[0];
    if (row) await audit(client, tenantId, userId, 'ACCOUNTING_ENTRY_SUPPORT_ADDED', 'accounting-entry', entryId,
      { kind: body.kind, reference: body.reference });
    return data.supports(client, tenantId, entryId);
  });
}

// ===========================================================================
// Retención.
// ===========================================================================

export const DEFAULT_LEGAL_BASIS = 'Conservación de libros, registros y comprobantes por al menos 10 años '
  + '(Código Tributario, Ley 11-92, deberes formales; normativa comercial dominicana). Validar con asesor legal.';

export async function getRetention(req: Request) {
  return company(req, async (client, tenantId) => {
    const policy = await data.retentionPolicy(client, tenantId);
    const years = policy?.retentionYears ?? 10;
    const classes = [];
    for (const item of await data.retentionClasses(client)) {
      const stats = await data.retentionClassStats(client, tenantId, item.tableName, item.dateColumn);
      const effective = Math.max(years, item.minimumYears);
      classes.push({ ...item, retentionYears: effective, records: stats.records, oldest: stats.oldest,
        oldestRetainedUntil: stats.oldest ? `${Number(stats.oldest.slice(0, 4)) + effective}${stats.oldest.slice(4)}` : null });
    }
    return { policy: policy ?? { retentionYears: 10, legalBasis: DEFAULT_LEGAL_BASIS, updatedAt: null }, classes,
      purge: 'Ningún usuario borra soportes contables. La depuración de lo vencido es un procedimiento de operación con respaldo previo, no una acción de la aplicación.' };
  });
}

export async function putRetention(req: Request) {
  const body = retentionSchema.parse(req.body);
  return company(req, async (client, tenantId, userId) => {
    await client.query(
      `INSERT INTO accounting_retention_policies (tenant_id, retention_years, legal_basis, updated_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id) DO UPDATE SET retention_years = EXCLUDED.retention_years, legal_basis = EXCLUDED.legal_basis,
         updated_by = EXCLUDED.updated_by`, [tenantId, body.retentionYears, body.legalBasis, userId]);
    await audit(client, tenantId, userId, 'ACCOUNTING_RETENTION_POLICY_SAVED', 'accounting-settings', tenantId, body);
    return data.retentionPolicy(client, tenantId);
  });
}

