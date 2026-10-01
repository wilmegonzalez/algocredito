import { minorToMoneyText } from '../../shared/money.js';

/**
 * Cierre anual, adopción, conciliación y salud contable (144), parte pura.
 * Importes en centavos (bigint).
 */

// ---------------------------------------------------------------------------
// Ejercicio fiscal.
// ---------------------------------------------------------------------------

/**
 * Rango del ejercicio `year` con la numeración de la 139: con inicio en enero
 * el ejercicio N es el año N; con otro mes de inicio, el ejercicio N termina
 * en el año N (empieza en el N − 1).
 */
export function fiscalYearRange(year: number, startMonth: number): { start: string; end: string; transferDate: string } {
  const month = String(startMonth).padStart(2, '0');
  const start = startMonth === 1 ? `${year}-01-01` : `${year - 1}-${month}-01`;
  const endYear = startMonth === 1 ? year : year;
  const endMonth = startMonth === 1 ? 12 : startMonth - 1;
  const lastDay = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
  const end = `${endYear}-${String(endMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  const next = new Date(Date.UTC(endYear, endMonth, 1));
  return { start, end, transferDate: next.toISOString().slice(0, 10) };
}

/** Ejercicio al que pertenece una fecha (igual que `accounting_fiscal_year_139`). */
export function fiscalYearOf(date: string, startMonth: number): number {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  if (startMonth === 1) return year;
  return month >= startMonth ? year + 1 : year;
}

// ---------------------------------------------------------------------------
// Asiento de cierre.
// ---------------------------------------------------------------------------

export interface ResultBalance {
  accountId: string;
  accountType: 'INCOME' | 'EXPENSE';
  branchId: string;
  /** Débitos − créditos del ejercicio. */
  balance: bigint;
}

export interface ClosingLine {
  accountId: string;
  direction: 'DEBIT' | 'CREDIT';
  amountMinor: bigint;
  branchId: string;
}

/**
 * Cierra cada cuenta de resultados contra la cuenta de resultado del
 * ejercicio, por sucursal: la cuenta de ingreso (saldo acreedor) se debita, la
 * de gasto se acredita, y el neto de cada sucursal va a resultado. Así el
 * estado de situación de cada sucursal sigue cuadrando después del cierre.
 */
export function closingEntry(balances: ReadonlyArray<ResultBalance>, resultAccountId: string) {
  const lines: ClosingLine[] = [];
  const resultByBranch = new Map<string, bigint>();
  let income = 0n;
  let expense = 0n;
  for (const row of balances) {
    if (row.balance === 0n) continue;
    lines.push({
      accountId: row.accountId, branchId: row.branchId,
      direction: row.balance > 0n ? 'CREDIT' : 'DEBIT',
      amountMinor: row.balance > 0n ? row.balance : -row.balance
    });
    // Resultado = créditos − débitos de resultados.
    resultByBranch.set(row.branchId, (resultByBranch.get(row.branchId) ?? 0n) - row.balance);
    if (row.accountType === 'INCOME') income -= row.balance; else expense += row.balance;
  }
  const transfer: ClosingLine[] = [];
  for (const [branchId, result] of [...resultByBranch.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (result === 0n) continue;
    lines.push({ accountId: resultAccountId, branchId, direction: result > 0n ? 'CREDIT' : 'DEBIT',
      amountMinor: result > 0n ? result : -result });
    transfer.push({ accountId: resultAccountId, branchId, direction: result > 0n ? 'DEBIT' : 'CREDIT',
      amountMinor: result > 0n ? result : -result });
  }
  const debits = lines.filter((line) => line.direction === 'DEBIT').reduce((sum, line) => sum + line.amountMinor, 0n);
  const credits = lines.filter((line) => line.direction === 'CREDIT').reduce((sum, line) => sum + line.amountMinor, 0n);
  return { lines, transfer, resultByBranch, income, expense, result: income - expense, debits, credits };
}

/** Traslado del resultado a resultados acumulados, sucursal por sucursal. */
export function transferEntry(transfer: ReadonlyArray<ClosingLine>, retainedEarningsAccountId: string): ClosingLine[] {
  return transfer.flatMap((line) => [line, {
    accountId: retainedEarningsAccountId, branchId: line.branchId,
    direction: line.direction === 'DEBIT' ? 'CREDIT' as const : 'DEBIT' as const, amountMinor: line.amountMinor
  }]);
}

// ---------------------------------------------------------------------------
// Adopción.
// ---------------------------------------------------------------------------

export type AdoptionStrategy = 'OPENING_BALANCE_DATE' | 'HISTORICAL_REPLAY';

export interface IntegrityCheck {
  code: string;
  count: number;
  /** Estrategias para las que el hallazgo impide continuar. */
  blocks: AdoptionStrategy[];
  description: string;
  samples?: string[];
}

export function blockingChecks(checks: ReadonlyArray<IntegrityCheck>, strategy: AdoptionStrategy) {
  return checks.filter((check) => check.count > 0 && check.blocks.includes(strategy));
}

export interface AdoptionLineDraft {
  kind: 'LOAN_POSITION' | 'CASH_CUSTODY' | 'BANK_STATEMENT' | 'MANUAL' | 'EQUITY_OFFSET';
  accountId: string;
  direction: 'DEBIT' | 'CREDIT';
  amountMinor: bigint;
  branchId: string;
  loanId?: string | null;
  component?: 'ADOPTION_PRINCIPAL' | 'ADOPTION_INTEREST' | 'ADOPTION_LATE_FEE' | 'ADOPTION_FEE' | null;
  evidence: string;
}

/**
 * Cuadra la apertura contra la cuenta de patrimonio elegida, por sucursal: la
 * diferencia entre lo que la empresa tiene y debe es patrimonio de apertura,
 * nunca ingreso. Los importes negativos se vuelven del lado contrario.
 */
export function balanceOpening(lines: ReadonlyArray<AdoptionLineDraft>, offsetAccountId: string) {
  const normalized = lines.filter((line) => line.amountMinor !== 0n).map((line) => line.amountMinor < 0n
    ? { ...line, amountMinor: -line.amountMinor, direction: line.direction === 'DEBIT' ? 'CREDIT' as const : 'DEBIT' as const }
    : { ...line });
  const netByBranch = new Map<string, bigint>();
  for (const line of normalized) {
    netByBranch.set(line.branchId, (netByBranch.get(line.branchId) ?? 0n) + (line.direction === 'DEBIT' ? line.amountMinor : -line.amountMinor));
  }
  const offsets: AdoptionLineDraft[] = [];
  for (const [branchId, net] of [...netByBranch.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (net === 0n) continue;
    offsets.push({ kind: 'EQUITY_OFFSET', accountId: offsetAccountId, branchId, direction: net > 0n ? 'CREDIT' : 'DEBIT',
      amountMinor: net > 0n ? net : -net, evidence: 'Patrimonio de apertura: diferencia entre saldos deudores y acreedores de la sucursal.' });
  }
  const all = [...normalized, ...offsets];
  const debits = all.filter((line) => line.direction === 'DEBIT').reduce((sum, line) => sum + line.amountMinor, 0n);
  const credits = all.filter((line) => line.direction === 'CREDIT').reduce((sum, line) => sum + line.amountMinor, 0n);
  return { lines: all, debits, credits };
}

/** Huella comparable de las líneas derivadas del subledger (préstamos y caja). */
export function derivedFingerprint(lines: ReadonlyArray<{ kind: string; accountId: string; direction: string; amount: string; branchId: string; loanId?: string | null; component?: string | null }>) {
  return lines.filter((line) => line.kind === 'LOAN_POSITION' || line.kind === 'CASH_CUSTODY')
    .map((line) => [line.kind, line.accountId, line.direction, line.amount, line.branchId, line.loanId ?? '', line.component ?? ''].join('|'))
    .sort().join('\n');
}

// ---------------------------------------------------------------------------
// Conciliación y salud.
// ---------------------------------------------------------------------------

export type Severity = 'OK' | 'WARNING' | 'ERROR';

export interface ReconciliationSection {
  key: string;
  label: string;
  status: Severity;
  metric: string;
  details?: unknown;
}

export function worst(statuses: ReadonlyArray<Severity>): Severity {
  if (statuses.includes('ERROR')) return 'ERROR';
  if (statuses.includes('WARNING')) return 'WARNING';
  return 'OK';
}

export function money(minor: bigint): string {
  return minorToMoneyText(minor);
}
