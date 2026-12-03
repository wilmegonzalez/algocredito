import { minorToMoneyText } from '../../shared/money.js';

/**
 * Estados financieros (143), parte pura. Todo en centavos (bigint): ningún
 * importe pasa por punto flotante. Las cuentas llegan con su saldo del mayor
 * (débitos − créditos) y la estructura de presentación sale de los mapeos de
 * la empresa, nunca de un código de cuenta.
 */

export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';
export type Statement = 'BALANCE_SHEET' | 'INCOME_STATEMENT' | 'CASH_FLOW';
export type Scale = 'CENTS' | 'UNITS' | 'THOUSANDS';
export type Comparison = 'NONE' | 'PREVIOUS_PERIOD' | 'PREVIOUS_YEAR';

export interface AccountNode {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  accountType: AccountType;
  normalBalance: 'DEBIT' | 'CREDIT';
}

export interface ReportLine {
  id: string;
  statement: Statement;
  lineKey: string;
  label: string;
  section: string;
  sortOrder: number;
}

// ---------------------------------------------------------------------------
// Fechas y columnas.
// ---------------------------------------------------------------------------

function parseDate(value: string): Date {
  return new Date(`${value}T00:00:00Z`);
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(value: string, days: number): string {
  const date = parseDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return formatDate(date);
}

/** Resta años respetando el 29 de febrero (pasa al 28). */
export function minusYears(value: string, years: number): string {
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(year - years, month, 0)).getUTCDate();
  return `${year - years}-${String(month).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

export function daysBetweenInclusive(from: string, to: string): number {
  return Math.round((parseDate(to).getTime() - parseDate(from).getTime()) / 86_400_000) + 1;
}

/** Período comparativo: el inmediato anterior de igual duración, o el mismo del año anterior. */
export function comparativeRange(from: string, to: string, comparison: Comparison): { from: string; to: string } | null {
  if (comparison === 'NONE') return null;
  if (comparison === 'PREVIOUS_YEAR') return { from: minusYears(from, 1), to: minusYears(to, 1) };
  const length = daysBetweenInclusive(from, to);
  // Un período que es un mes calendario completo compara con el mes anterior completo.
  const start = parseDate(from);
  const end = parseDate(to);
  const monthEnd = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0));
  if (start.getUTCDate() === 1 && end.getTime() === monthEnd.getTime()) {
    const monthsSpan = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth() + 1;
    const previousStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - monthsSpan, 1));
    return { from: formatDate(previousStart), to: addDays(from, -1) };
  }
  return { from: addDays(from, -length), to: addDays(from, -1) };
}

/** Primer día del ejercicio que contiene `date`. */
export function fiscalYearStart(date: string, startMonth: number): string {
  const [year, month] = date.split('-').map(Number) as [number, number];
  const startYear = month >= startMonth ? year : year - 1;
  return `${startYear}-${String(startMonth).padStart(2, '0')}-01`;
}

// ---------------------------------------------------------------------------
// Presentación y redondeo.
// ---------------------------------------------------------------------------

const SCALE_DIVISOR: Record<Scale, bigint> = { CENTS: 1n, UNITS: 100n, THOUSANDS: 100000n };

/** Redondeo al múltiplo de la escala, mitad alejándose de cero. Devuelve centavos. */
export function roundToScale(minor: bigint, scale: Scale): bigint {
  const divisor = SCALE_DIVISOR[scale];
  if (divisor === 1n) return minor;
  const sign = minor < 0n ? -1n : 1n;
  const absolute = minor * sign;
  return sign * ((absolute + divisor / 2n) / divisor) * divisor;
}

export function money(minor: bigint): string {
  return minorToMoneyText(minor);
}

// ---------------------------------------------------------------------------
// Árbol y mapeos.
// ---------------------------------------------------------------------------

/** Línea de cada cuenta: la del antecesor mapeado más cercano (incluida ella misma). */
export function resolveAccountLines(
  accounts: ReadonlyArray<AccountNode>,
  mappings: ReadonlyArray<{ accountId: string; reportLineId: string }>
): Map<string, string> {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const direct = new Map(mappings.map((mapping) => [mapping.accountId, mapping.reportLineId]));
  const result = new Map<string, string>();
  for (const account of accounts) {
    let cursor: AccountNode | undefined = account;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      const line = direct.get(cursor.id);
      if (line) { result.set(account.id, line); break; }
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
  }
  return result;
}

/** Subárbol (la cuenta y todas sus descendientes). */
export function subtree(accounts: ReadonlyArray<AccountNode>, rootIds: ReadonlyArray<string>): Set<string> {
  const children = new Map<string, string[]>();
  for (const account of accounts) {
    if (!account.parentId) continue;
    children.set(account.parentId, [...(children.get(account.parentId) ?? []), account.id]);
  }
  const result = new Set<string>();
  const stack = [...rootIds];
  while (stack.length) {
    const id = stack.pop()!;
    if (result.has(id)) continue;
    result.add(id);
    stack.push(...(children.get(id) ?? []));
  }
  return result;
}

/** Importe con el signo natural de la sección: activo y gasto deudores; el resto acreedor. */
export function natural(section: string, debitMinusCredit: bigint): bigint {
  return section === 'ASSET' || section === 'EXPENSE' ? debitMinusCredit : -debitMinusCredit;
}

// ---------------------------------------------------------------------------
// Estados de situación y de resultados.
// ---------------------------------------------------------------------------

export interface ColumnBalances {
  /** Por cuenta: débitos − créditos del saldo o movimiento que la columna mide. */
  byAccount: Map<string, bigint>;
}

export interface StatementColumn {
  key: string;
  label: string;
  from: string | null;
  to: string;
}

export interface StatementRow {
  kind: 'LINE' | 'UNMAPPED' | 'SYNTHETIC' | 'SECTION_TOTAL' | 'TOTAL';
  section: string;
  lineId: string | null;
  lineKey: string | null;
  label: string;
  amounts: Record<string, string>;
  accountCount?: number;
}

export function compareCashFlowRows(current: readonly StatementRow[], comparative: readonly StatementRow[]): StatementRow[] {
  const key = (row: StatementRow) => row.lineId ?? `${row.section}:${row.kind}`;
  const byPeriod = [new Map(current.map(row => [key(row), row])),new Map(comparative.map(row => [key(row), row]))];
  const ordered = [...current];
  // Optional contra entries appear just before the net total in either period.
  for (const row of comparative) {
    if (byPeriod[0]!.has(key(row))) continue;
    const net = ordered.findIndex(item => item.section==='NET');
    ordered.splice(net<0 ? ordered.length : net,0,row);
  }
  return ordered.map(row => ({
    ...row, amounts: {
      current: byPeriod[0]!.get(key(row))?.amounts.current ?? '0.00',
      comparative: byPeriod[1]!.get(key(row))?.amounts.current ?? '0.00'
    }
  }));
}

export interface Validation {
  code: string;
  severity: 'ERROR' | 'WARNING';
  message: string;
  column?: string;
}

function sectionRows(
  sections: ReadonlyArray<string>,
  lines: ReadonlyArray<ReportLine>,
  accounts: ReadonlyArray<AccountNode>,
  accountLines: Map<string, string>,
  columns: ReadonlyArray<StatementColumn>,
  balances: Record<string, ColumnBalances>,
  scale: Scale,
  mappingsByColumn?: Readonly<Record<string, Map<string,string>>>
) {
  const rows: StatementRow[] = [];
  const exactTotals: Record<string, Record<string, bigint>> = {};
  const roundingDifferences: Validation[] = [];
  for (const section of sections) {
    exactTotals[section] = {};
    const sectionAccounts = accounts.filter((account) => account.accountType === section);
    const sectionLines = lines.filter((line) => line.section === section).sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
    const lineTotals = new Map<string, Record<string, bigint>>();
    const unmapped: Record<string, bigint> = {};
    const lineAccounts = new Map<string, number>();
    for (const account of sectionAccounts) {
      const counted = new Set<string>();
      for (const column of columns) {
        const mapping = mappingsByColumn?.[column.key] ?? accountLines;
        const lineId = mapping.get(account.id);
        const amount = natural(section, balances[column.key]!.byAccount.get(account.id) ?? 0n);
        if (amount === 0n && !lineId) continue;
        const target = lineId ? (lineTotals.get(lineId) ?? {}) : unmapped;
        target[column.key] = (target[column.key] ?? 0n) + amount;
        if (lineId) {
          lineTotals.set(lineId, target);
          if (amount !== 0n) counted.add(lineId);
        }
      }
      for (const id of counted) lineAccounts.set(id,(lineAccounts.get(id) ?? 0)+1);
    }
    const presented: Record<string, bigint> = {};
    for (const line of sectionLines) {
      const totals = lineTotals.get(line.id) ?? {};
      const amounts: Record<string, string> = {};
      for (const column of columns) {
        const exact = totals[column.key] ?? 0n;
        exactTotals[section]![column.key] = (exactTotals[section]![column.key] ?? 0n) + exact;
        const rounded = roundToScale(exact, scale);
        presented[column.key] = (presented[column.key] ?? 0n) + rounded;
        amounts[column.key] = money(rounded);
      }
      rows.push({ kind: 'LINE', section, lineId: line.id, lineKey: line.lineKey, label: line.label, amounts,
        accountCount: lineAccounts.get(line.id) ?? 0 });
    }
    if (columns.some((column) => (unmapped[column.key] ?? 0n) !== 0n)) {
      const amounts: Record<string, string> = {};
      for (const column of columns) {
        const exact = unmapped[column.key] ?? 0n;
        exactTotals[section]![column.key] = (exactTotals[section]![column.key] ?? 0n) + exact;
        const rounded = roundToScale(exact, scale);
        presented[column.key] = (presented[column.key] ?? 0n) + rounded;
        amounts[column.key] = money(rounded);
      }
      rows.push({ kind: 'UNMAPPED', section, lineId: null, lineKey: null, label: 'Cuentas sin línea de reporte', amounts });
    }
    for (const column of columns) {
      const difference = roundToScale(exactTotals[section]![column.key] ?? 0n, scale) - (presented[column.key] ?? 0n);
      if (difference !== 0n) {
        roundingDifferences.push({ code: 'ROUNDING_DIFFERENCE', severity: 'WARNING', column: column.key,
          message: `Redondeo en ${section}: el total difiere en ${money(difference)} de la suma de líneas redondeadas.` });
      }
    }
  }
  return { rows, exactTotals, roundingDifferences };
}

function totalRow(kind: 'SECTION_TOTAL' | 'TOTAL', section: string, label: string, columns: ReadonlyArray<StatementColumn>,
  amountOf: (column: string) => bigint, scale: Scale): StatementRow {
  return { kind, section, lineId: null, lineKey: null, label,
    amounts: Object.fromEntries(columns.map((column) => [column.key, money(roundToScale(amountOf(column.key), scale))])) };
}

/**
 * Estado de situación financiera a cada fecha de columna. El resultado de
 * ingresos y gastos que aún no se trasladó a patrimonio entra en el
 * patrimonio como dos líneas derivadas: ejercicios anteriores sin cerrar y
 * resultado del ejercicio. Valida ACTIVO = PASIVO + PATRIMONIO.
 */
export function buildBalanceSheet(input: {
  accounts: ReadonlyArray<AccountNode>;
  lines: ReadonlyArray<ReportLine>;
  accountLines: Map<string, string>;
  mappingsByColumn?: Readonly<Record<string, Map<string,string>>>;
  columns: ReadonlyArray<StatementColumn>;
  /** Saldo acumulado a la fecha de cada columna. */
  balances: Record<string, ColumnBalances>;
  /** Por columna: resultado (ingresos − gastos) antes del inicio del ejercicio y del ejercicio a la fecha. */
  results: Record<string, { priorYears: bigint; currentYear: bigint }>;
  scale: Scale;
  partialDimension: boolean;
}) {
  const { rows, exactTotals, roundingDifferences } = sectionRows(['ASSET', 'LIABILITY', 'EQUITY'], input.lines,
    input.accounts, input.accountLines, input.columns, input.balances, input.scale, input.mappingsByColumn);
  const output: StatementRow[] = [];
  const validations: Validation[] = [...roundingDifferences];
  const totals: Record<string, Record<string, bigint>> = { ASSET: {}, LIABILITY: {}, EQUITY: {} };
  for (const section of ['ASSET', 'LIABILITY', 'EQUITY']) {
    output.push(...rows.filter((row) => row.section === section));
    for (const column of input.columns) totals[section]![column.key] = exactTotals[section]![column.key] ?? 0n;
    if (section === 'EQUITY') {
      output.push(totalRow('SECTION_TOTAL', 'EQUITY', 'Resultados de ejercicios anteriores sin cerrar', input.columns,
        (key) => input.results[key]!.priorYears, input.scale));
      output[output.length - 1]!.kind = 'SYNTHETIC';
      output.push(totalRow('SECTION_TOTAL', 'EQUITY', 'Resultado del ejercicio en curso (sin cerrar)', input.columns,
        (key) => input.results[key]!.currentYear, input.scale));
      output[output.length - 1]!.kind = 'SYNTHETIC';
      for (const column of input.columns) {
        totals.EQUITY![column.key]! += input.results[column.key]!.priorYears + input.results[column.key]!.currentYear;
      }
    }
    output.push(totalRow('SECTION_TOTAL', section, `Total ${SECTION_LABELS[section]}`, input.columns,
      (key) => totals[section]![key]!, input.scale));
  }
  output.push(totalRow('TOTAL', 'LIABILITY', 'Total pasivo y patrimonio', input.columns,
    (key) => totals.LIABILITY![key]! + totals.EQUITY![key]!, input.scale));
  const equation: Record<string, string> = {};
  for (const column of input.columns) {
    const difference = totals.ASSET![column.key]! - totals.LIABILITY![column.key]! - totals.EQUITY![column.key]!;
    equation[column.key] = money(difference);
    if (difference !== 0n) {
      validations.push({
        code: input.partialDimension ? 'EQUATION_NOT_APPLICABLE' : 'EQUATION_MISMATCH',
        severity: input.partialDimension ? 'WARNING' : 'ERROR', column: column.key,
        message: input.partialDimension
          ? `Con el filtro aplicado el activo no iguala pasivo + patrimonio (${money(difference)}): el filtro no cubre todas las líneas de cada asiento.`
          : `Activo − (pasivo + patrimonio) = ${money(difference)}.`
      });
    }
  }
  for (const row of output.filter((item) => item.kind === 'UNMAPPED')) {
    validations.push({ code: 'UNMAPPED_ACCOUNTS', severity: 'WARNING',
      message: `Hay cuentas de ${SECTION_LABELS[row.section]} sin línea de reporte; se muestran aparte.` });
  }
  return {
    rows: output,
    totals: Object.fromEntries(input.columns.map((column) => [column.key, {
      assets: money(totals.ASSET![column.key]!), liabilities: money(totals.LIABILITY![column.key]!),
      equity: money(totals.EQUITY![column.key]!), difference: equation[column.key]!
    }])),
    validations
  };
}

export const SECTION_LABELS: Record<string, string> = {
  ASSET: 'activo', LIABILITY: 'pasivo', EQUITY: 'patrimonio', INCOME: 'ingresos', EXPENSE: 'gastos',
  OPERATING: 'actividades de operación', INVESTING: 'actividades de inversión', FINANCING: 'actividades de financiamiento'
};

/** Estado de resultados: INGRESOS − GASTOS = RESULTADO, por columna. */
export function buildIncomeStatement(input: {
  accounts: ReadonlyArray<AccountNode>;
  lines: ReadonlyArray<ReportLine>;
  accountLines: Map<string, string>;
  mappingsByColumn?: Readonly<Record<string, Map<string,string>>>;
  columns: ReadonlyArray<StatementColumn>;
  /** Movimiento del rango de cada columna. */
  balances: Record<string, ColumnBalances>;
  scale: Scale;
}) {
  const { rows, exactTotals, roundingDifferences } = sectionRows(['INCOME', 'EXPENSE'], input.lines, input.accounts,
    input.accountLines, input.columns, input.balances, input.scale, input.mappingsByColumn);
  const output: StatementRow[] = [];
  for (const section of ['INCOME', 'EXPENSE']) {
    output.push(...rows.filter((row) => row.section === section));
    output.push(totalRow('SECTION_TOTAL', section, `Total ${SECTION_LABELS[section]}`, input.columns,
      (key) => exactTotals[section]![key] ?? 0n, input.scale));
  }
  const result = (key: string) => (exactTotals.INCOME![key] ?? 0n) - (exactTotals.EXPENSE![key] ?? 0n);
  output.push(totalRow('TOTAL', 'RESULT', 'Resultado del período', input.columns, result, input.scale));
  const validations: Validation[] = [...roundingDifferences];
  // Contraprueba: el resultado por mapeo es el mismo que el del mayor sin mapeo.
  for (const column of input.columns) {
    let ledger = 0n;
    for (const account of input.accounts) {
      if (account.accountType !== 'INCOME' && account.accountType !== 'EXPENSE') continue;
      ledger -= input.balances[column.key]!.byAccount.get(account.id) ?? 0n;
    }
    if (ledger !== result(column.key)) {
      validations.push({ code: 'RESULT_MISMATCH', severity: 'ERROR', column: column.key,
        message: `El resultado presentado (${money(result(column.key))}) no coincide con el mayor (${money(ledger)}).` });
    }
  }
  for (const row of output.filter((item) => item.kind === 'UNMAPPED')) {
    validations.push({ code: 'UNMAPPED_ACCOUNTS', severity: 'WARNING',
      message: `Hay cuentas de ${SECTION_LABELS[row.section]} sin línea de reporte; se muestran aparte.` });
  }
  return {
    rows: output,
    totals: Object.fromEntries(input.columns.map((column) => [column.key, {
      income: money(exactTotals.INCOME![column.key] ?? 0n), expense: money(exactTotals.EXPENSE![column.key] ?? 0n),
      result: money(result(column.key))
    }])),
    validations
  };
}

// ---------------------------------------------------------------------------
// Cambios en el patrimonio.
// ---------------------------------------------------------------------------

export const EQUITY_MOVEMENT_LABELS: Record<string, string> = {
  OPENING_BALANCE: 'Saldos de apertura',
  MANUAL_JOURNAL: 'Aportes, distribuciones y ajustes registrados',
  ADOPTION_OPENING: 'Apertura por adopción de la contabilidad',
  FISCAL_YEAR_CLOSE: 'Cierre del ejercicio',
  FISCAL_YEAR_RESULT_TRANSFER: 'Traslado a resultados acumulados',
  OTHER: 'Otros movimientos'
};

/**
 * Columnas: cada línea de patrimonio del estado de situación, más resultados
 * sin cerrar. Filas: saldo inicial, movimientos por tipo de operación,
 * resultado del período y saldo final. El saldo final cuadra con el
 * patrimonio del estado de situación.
 */
export function buildEquityChanges(input: {
  accounts: ReadonlyArray<AccountNode>;
  lines: ReadonlyArray<ReportLine>;
  accountLines: Map<string, string>;
  opening: Map<string, bigint>;
  movements: ReadonlyArray<{ accountId: string; operationType: string; amount: bigint }>;
  resultOpening: bigint;
  periodResult: bigint;
  /** 144: lo que el cierre anual sacó de los resultados sin cerrar (negativo si había utilidad). */
  resultClosed?: bigint;
  scale: Scale;
}) {
  const equityLines = input.lines.filter((line) => line.section === 'EQUITY').sort((a, b) => a.sortOrder - b.sortOrder);
  const columns = [...equityLines.map((line) => ({ key: line.id, label: line.label })),
    { key: 'UNMAPPED', label: 'Sin línea de reporte' }, { key: 'RESULTS', label: 'Resultados sin cerrar' }];
  const columnOf = (accountId: string) => input.accountLines.get(accountId) ?? 'UNMAPPED';
  const openingRow: Record<string, bigint> = { RESULTS: input.resultOpening };
  const accountType = new Map(input.accounts.map((account) => [account.id, account.accountType]));
  for (const [accountId, balance] of input.opening) {
    if (accountType.get(accountId) !== 'EQUITY') continue;
    const key = columnOf(accountId);
    openingRow[key] = (openingRow[key] ?? 0n) - balance;
  }
  const movementRows = new Map<string, Record<string, bigint>>();
  for (const movement of input.movements) {
    if (accountType.get(movement.accountId) !== 'EQUITY') continue;
    const group = EQUITY_MOVEMENT_LABELS[movement.operationType] ? movement.operationType : 'OTHER';
    const row = movementRows.get(group) ?? {};
    const key = columnOf(movement.accountId);
    row[key] = (row[key] ?? 0n) - movement.amount;
    movementRows.set(group, row);
  }
  if (input.resultClosed) {
    const row = movementRows.get('FISCAL_YEAR_CLOSE') ?? {};
    row['RESULTS'] = (row['RESULTS'] ?? 0n) + input.resultClosed;
    movementRows.set('FISCAL_YEAR_CLOSE', row);
  }
  const resultRow: Record<string, bigint> = { RESULTS: input.periodResult };
  const closing: Record<string, bigint> = {};
  for (const row of [openingRow, ...movementRows.values(), resultRow]) {
    for (const [key, value] of Object.entries(row)) closing[key] = (closing[key] ?? 0n) + value;
  }
  const present = (row: Record<string, bigint>) => {
    const values: Record<string, string> = {};
    let total = 0n;
    for (const column of columns) {
      values[column.key] = money(roundToScale(row[column.key] ?? 0n, input.scale));
      total += row[column.key] ?? 0n;
    }
    values['TOTAL'] = money(roundToScale(total, input.scale));
    return { values, total };
  };
  const rows = [
    { key: 'OPENING', label: 'Saldo inicial', ...present(openingRow) },
    ...[...movementRows.entries()].map(([group, row]) => ({ key: group, label: EQUITY_MOVEMENT_LABELS[group]!, ...present(row) })),
    { key: 'RESULT', label: 'Resultado del período', ...present(resultRow) },
    { key: 'CLOSING', label: 'Saldo final', ...present(closing) }
  ];
  const usedColumns = columns.filter((column) => column.key !== 'UNMAPPED'
    || rows.some((row) => row.values[column.key] !== '0.00'));
  return {
    columns: usedColumns,
    rows: rows.map((row) => ({ key: row.key, label: row.label, amounts: row.values })),
    closingTotal: rows[rows.length - 1]!.total
  };
}

// ---------------------------------------------------------------------------
// Flujo de efectivo (método directo).
// ---------------------------------------------------------------------------

export interface CashFlowRule {
  reportLineId: string;
  accountIds: Set<string> | null;
  roleCode: string | null;
  operationType: string | null;
  accountType: string | null;
}

export interface CashFlowEntryLine {
  entryId: string;
  operationType: string;
  accountId: string;
  /** Débito − crédito de la línea. */
  signed: bigint;
  isCash: boolean;
  /** La línea cumple los filtros de dimensión (sucursal, producto, …). */
  inScope: boolean;
}

/** Especificidad: operación + cuenta > cuenta > rol > operación > clase. */
export function ruleSpecificity(rule: CashFlowRule): number {
  if (rule.operationType && rule.accountIds) return 5;
  if (rule.accountIds) return 4;
  if (rule.roleCode) return 3 + (rule.operationType ? 0.5 : 0);
  if (rule.operationType && !rule.accountType) return 2;
  if (rule.operationType && rule.accountType) return 2.5;
  return 1;
}

export function classifyCounterpart(
  rules: ReadonlyArray<CashFlowRule>,
  line: { accountId: string; operationType: string; accountType: string; roles: ReadonlySet<string> }
): string | null {
  let best: { rule: CashFlowRule; score: number } | null = null;
  for (const rule of rules) {
    if (rule.accountIds && !rule.accountIds.has(line.accountId)) continue;
    if (rule.roleCode && !line.roles.has(rule.roleCode)) continue;
    if (rule.operationType && rule.operationType !== line.operationType) continue;
    if (rule.accountType && rule.accountType !== line.accountType) continue;
    const score = ruleSpecificity(rule);
    if (!best || score > best.score) best = { rule, score };
  }
  return best?.rule.reportLineId ?? null;
}

/** Reparto proporcional al centavo por mayor residuo: la suma de las partes es exactamente el total. */
export function allocate(total: bigint, weights: ReadonlyArray<bigint>): bigint[] {
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0n);
  if (weightSum === 0n || total === 0n) return weights.map(() => 0n);
  const sign = (total < 0n) !== (weightSum < 0n) ? -1n : 1n;
  const absTotal = total < 0n ? -total : total;
  const absSum = weightSum < 0n ? -weightSum : weightSum;
  const parts = weights.map((weight, index) => {
    const exact = absTotal * (weight < 0n ? -weight : weight);
    return { index, floor: exact / absSum, remainder: exact % absSum, weightSign: weight < 0n ? -1n : 1n };
  });
  let assigned = parts.reduce((sum, part) => sum + part.floor, 0n);
  const order = [...parts].sort((a, b) => (b.remainder > a.remainder ? 1 : b.remainder < a.remainder ? -1 : a.index - b.index));
  for (const part of order) {
    if (assigned >= absTotal) break;
    part.floor += 1n;
    assigned += 1n;
  }
  return parts.map((part) => part.floor * part.weightSign * sign);
}

/**
 * Cada asiento que mueve efectivo en el alcance: su variación de efectivo se
 * reparte entre sus contrapartidas, clasificadas por las reglas. Efectivo
 * contra efectivo fuera del alcance (otra sucursal) es un traslado interno.
 * Valida: flujo neto = efectivo final − efectivo inicial.
 */
export function buildCashFlow(input: {
  lines: ReadonlyArray<CashFlowEntryLine>;
  rules: ReadonlyArray<CashFlowRule>;
  reportLines: ReadonlyArray<ReportLine>;
  accountType: Map<string, string>;
  rolesByAccount: Map<string, Set<string>>;
  openingCash: bigint;
  closingCash: bigint;
  scale: Scale;
}) {
  const byEntry = new Map<string, CashFlowEntryLine[]>();
  for (const line of input.lines) byEntry.set(line.entryId, [...(byEntry.get(line.entryId) ?? []), line]);
  const byLine = new Map<string, bigint>();
  const byLineAccounts = new Map<string, Map<string, bigint>>();
  let unclassified = 0n;
  const unclassifiedAccounts = new Map<string, bigint>();
  let internal = 0n;
  const add = (key: string, accountId: string, amount: bigint) => {
    byLine.set(key, (byLine.get(key) ?? 0n) + amount);
    const accounts = byLineAccounts.get(key) ?? new Map<string, bigint>();
    accounts.set(accountId, (accounts.get(accountId) ?? 0n) + amount);
    byLineAccounts.set(key, accounts);
  };
  for (const lines of byEntry.values()) {
    const cashDelta = lines.filter((line) => line.isCash && line.inScope).reduce((sum, line) => sum + line.signed, 0n);
    if (cashDelta === 0n) continue;
    const counterparts = lines.filter((line) => !(line.isCash && line.inScope));
    // Contrapartidas en sentido contrario al efectivo: son las que lo explican.
    const explaining = counterparts.filter((line) => (cashDelta > 0n ? line.signed < 0n : line.signed > 0n));
    const pool = explaining.length ? explaining : counterparts;
    const shares = allocate(cashDelta, pool.map((line) => -line.signed));
    pool.forEach((line, index) => {
      const share = shares[index]!;
      if (share === 0n) return;
      if (line.isCash) { internal += share; return; }
      const key = classifyCounterpart(input.rules, {
        accountId: line.accountId, operationType: line.operationType,
        accountType: input.accountType.get(line.accountId) ?? '', roles: input.rolesByAccount.get(line.accountId) ?? new Set()
      });
      if (key) add(key, line.accountId, share);
      else {
        unclassified += share;
        unclassifiedAccounts.set(line.accountId, (unclassifiedAccounts.get(line.accountId) ?? 0n) + share);
      }
    });
  }
  const rows: StatementRow[] = [];
  const sectionTotals: Record<string, bigint> = { OPERATING: 0n, INVESTING: 0n, FINANCING: 0n };
  for (const section of ['OPERATING', 'INVESTING', 'FINANCING']) {
    const lines = input.reportLines.filter((line) => line.section === section).sort((a, b) => a.sortOrder - b.sortOrder);
    for (const line of lines) {
      const amount = byLine.get(line.id) ?? 0n;
      sectionTotals[section]! += amount;
      rows.push({ kind: 'LINE', section, lineId: line.id, lineKey: line.lineKey, label: line.label,
        amounts: { current: money(roundToScale(amount, input.scale)) } });
    }
    rows.push({ kind: 'SECTION_TOTAL', section, lineId: null, lineKey: null,
      label: `Flujo neto de ${SECTION_LABELS[section]}`, amounts: { current: money(roundToScale(sectionTotals[section]!, input.scale)) } });
  }
  if (unclassified !== 0n) {
    rows.push({ kind: 'UNMAPPED', section: 'UNCLASSIFIED', lineId: null, lineKey: null, label: 'Flujos sin clasificar',
      amounts: { current: money(roundToScale(unclassified, input.scale)) } });
  }
  if (internal !== 0n) {
    rows.push({ kind: 'SYNTHETIC', section: 'INTERNAL', lineId: null, lineKey: null,
      label: 'Traslados de efectivo con otras sucursales o custodias fuera del filtro',
      amounts: { current: money(roundToScale(internal, input.scale)) } });
  }
  const net = sectionTotals.OPERATING! + sectionTotals.INVESTING! + sectionTotals.FINANCING! + unclassified + internal;
  rows.push({ kind: 'TOTAL', section: 'NET', lineId: null, lineKey: null, label: 'Variación neta del efectivo',
    amounts: { current: money(roundToScale(net, input.scale)) } });
  const validations: Validation[] = [];
  const change = input.closingCash - input.openingCash;
  if (net !== change) {
    validations.push({ code: 'CASH_FLOW_MISMATCH', severity: 'ERROR',
      message: `La variación neta (${money(net)}) no es efectivo final − inicial (${money(change)}).` });
  }
  if (unclassified !== 0n) {
    validations.push({ code: 'CASH_FLOW_UNCLASSIFIED', severity: 'ERROR',
      message: `Hay ${money(unclassified)} de flujos sin regla de clasificación: configura sus cuentas, roles u operaciones.` });
  }
  return {
    rows,
    byLineAccounts,
    unclassifiedAccounts,
    totals: {
      operating: money(sectionTotals.OPERATING!), investing: money(sectionTotals.INVESTING!),
      financing: money(sectionTotals.FINANCING!), unclassified: money(unclassified), internal: money(internal),
      net: money(net), openingCash: money(input.openingCash), closingCash: money(input.closingCash)
    },
    validations
  };
}
