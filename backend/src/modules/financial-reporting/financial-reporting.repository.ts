import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import { moneyToMinor } from '../../shared/money.js';
import type { AccountNode, ReportLine } from './financial-reporting.logic.js';

/** Acceso a datos de los estados financieros (143): solo lecturas del diario asentado y la configuración. */
export const financialReportingRepository = repository;

export interface LineFilters {
  currency: string;
  branchId: string | null;
  /** Sucursales visibles cuando no hay filtro y la persona no ve toda la empresa. */
  allowedBranchIds: string[] | null;
  productId: string | null;
  officerUserId: string | null;
  cashRegisterId: string | null;
  bankAccountId: string | null;
}

/**
 * Condición común de las líneas: solo asientos de contabilización (POSTED o
 * REVERSED; el reverso es otro asiento y neutraliza al original), de la
 * moneda pedida y dentro de las dimensiones. Los parámetros empiezan en $2.
 */
function lineConditions(filters: LineFilters, start = 2) {
  const values: unknown[] = [filters.currency, filters.branchId, filters.allowedBranchIds, filters.productId,
    filters.officerUserId, filters.cashRegisterId, filters.bankAccountId];
  const p = (offset: number) => `$${start + offset}`;
  const sql = `e.entry_kind = 'POSTING' AND e.status IN ('POSTED', 'REVERSED') AND e.currency = ${p(0)}
    AND (${p(1)}::uuid IS NULL OR l.branch_id = ${p(1)}::uuid)
    AND (${p(2)}::uuid[] IS NULL OR l.branch_id = ANY(${p(2)}::uuid[]))
    AND (${p(3)}::uuid IS NULL OR l.loan_product_id = ${p(3)}::uuid)
    AND (${p(4)}::uuid IS NULL OR l.officer_user_id = ${p(4)}::uuid)
    AND (${p(5)}::uuid IS NULL OR l.cash_register_id = ${p(5)}::uuid)
    AND (${p(6)}::uuid IS NULL OR l.bank_account_id = ${p(6)}::uuid)`;
  return { sql, values, next: start + values.length };
}

export async function settings(client: PoolClient, tenantId: string) {
  const row = (await client.query(
    `SELECT s.base_currency AS "baseCurrency", s.fiscal_year_start_month AS "fiscalYearStartMonth",
            s.initialized_at IS NOT NULL AS initialized, o.name AS "organizationName", o.timezone
       FROM financial_organizations_177 o LEFT JOIN accounting_settings s ON s.tenant_id = o.id
      WHERE o.id = $1`, [tenantId])).rows[0];
  return {
    baseCurrency: (row?.baseCurrency ?? 'DOP') as string,
    fiscalYearStartMonth: Number(row?.fiscalYearStartMonth ?? 1),
    initialized: Boolean(row?.initialized),
    organizationName: String(row?.organizationName ?? ''),
    timezone: String(row?.timezone ?? 'America/Santo_Domingo')
  };
}

export async function ensureSeeded(client: PoolClient, tenantId: string) {
  await client.query('SELECT accounting_seed_report_mappings_143($1)', [tenantId]);
}

export async function accounts(client: PoolClient, tenantId: string): Promise<AccountNode[]> {
  return (await client.query(
    `SELECT id, parent_id AS "parentId", code, name, account_type AS "accountType", normal_balance AS "normalBalance"
       FROM accounting_chart_of_accounts WHERE tenant_id = $1 ORDER BY code`, [tenantId])).rows;
}

export async function reportLines(client: PoolClient, tenantId: string): Promise<ReportLine[]> {
  return (await client.query(
    `SELECT id, statement, line_key AS "lineKey", label, section, sort_order AS "sortOrder"
       FROM accounting_report_lines WHERE tenant_id = $1 AND is_active ORDER BY statement, section, sort_order, label`,
    [tenantId])).rows;
}

export async function reportMappings(client: PoolClient, tenantId: string) {
  return (await client.query(
    `SELECT m.id, m.statement, m.account_id AS "accountId", a.code AS "accountCode", a.name AS "accountName",
            m.report_line_id AS "reportLineId"
       FROM accounting_report_account_mappings m
       JOIN accounting_chart_of_accounts a ON a.tenant_id = m.tenant_id AND a.id = m.account_id
      WHERE m.tenant_id = $1 ORDER BY a.code`, [tenantId])).rows as Array<{
        id: string; statement: string; accountId: string; accountCode: string; accountName: string; reportLineId: string }>;
}

export async function cashFlowRules(client: PoolClient, tenantId: string) {
  return (await client.query(
    `SELECT r.id, r.report_line_id AS "reportLineId", r.account_id AS "accountId", a.code AS "accountCode",
            r.role_code AS "roleCode", r.operation_type AS "operationType", r.account_type AS "accountType"
       FROM accounting_cash_flow_rules r
       LEFT JOIN accounting_chart_of_accounts a ON a.tenant_id = r.tenant_id AND a.id = r.account_id
      WHERE r.tenant_id = $1 ORDER BY r.created_at`, [tenantId])).rows as Array<{
        id: string; reportLineId: string; accountId: string | null; accountCode: string | null; roleCode: string | null;
        operationType: string | null; accountType: string | null }>;
}

export async function cashEquivalents(client: PoolClient, tenantId: string) {
  return (await client.query(
    `SELECT c.id, c.account_id AS "accountId", a.code AS "accountCode", c.role_code AS "roleCode"
       FROM accounting_cash_equivalents c
       LEFT JOIN accounting_chart_of_accounts a ON a.tenant_id = c.tenant_id AND a.id = c.account_id
      WHERE c.tenant_id = $1 ORDER BY a.code NULLS LAST, c.role_code`, [tenantId])).rows as Array<{
        id: string; accountId: string | null; accountCode: string | null; roleCode: string | null }>;
}

/** Roles activos por cuenta (cualquier sucursal o moneda) y cuentas de bancos mapeados. */
export async function accountRoles(client: PoolClient, tenantId: string) {
  const roles = (await client.query(
    `SELECT DISTINCT account_id AS "accountId", role_code AS "roleCode"
       FROM accounting_account_roles WHERE tenant_id = $1 AND status = 'ACTIVE'`, [tenantId])).rows;
  const banks = (await client.query(
    `SELECT gl_account_id AS "accountId" FROM accounting_bank_accounts WHERE tenant_id = $1`, [tenantId])).rows;
  const byAccount = new Map<string, Set<string>>();
  for (const row of roles) {
    byAccount.set(row.accountId, (byAccount.get(row.accountId) ?? new Set()).add(row.roleCode));
  }
  return { byAccount, bankAccountIds: banks.map((row) => row.accountId as string) };
}

/**
 * Suma débitos − créditos por cuenta para cada rango pedido. `from` nulo es
 * «desde el inicio». Una sola lectura de las líneas hasta la fecha mayor.
 */
export async function accountSums(
  client: PoolClient, tenantId: string, filters: LineFilters,
  ranges: ReadonlyArray<{ from: string | null; to: string }>,
  /** 144: el estado de resultados no cuenta el asiento de cierre anual (vacía ingresos y gastos). */
  options: { excludeClosing?: boolean } = {}
): Promise<Array<Map<string, bigint>>> {
  const conditions = lineConditions(filters);
  const closing = options.excludeClosing ? " AND e.operation_type <> 'FISCAL_YEAR_CLOSE'" : '';
  const values: unknown[] = [tenantId, ...conditions.values];
  const columns = ranges.map((range, index) => {
    values.push(range.from, range.to);
    const fromParam = `$${values.length - 1}`;
    const toParam = `$${values.length}`;
    return `coalesce(sum(CASE WHEN l.direction = 'DEBIT' THEN l.amount ELSE -l.amount END)
              FILTER (WHERE (${fromParam}::date IS NULL OR e.operational_date >= ${fromParam}::date)
                        AND e.operational_date <= ${toParam}::date), 0)::text AS r${index}`;
  });
  values.push(ranges.reduce((max, range) => (range.to > max ? range.to : max), ranges[0]!.to));
  const result = await client.query(
    `SELECT l.account_id AS "accountId", ${columns.join(', ')}
       FROM accounting_journal_lines l
       JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
      WHERE l.tenant_id = $1 AND ${conditions.sql}${closing} AND e.operational_date <= $${values.length}::date
      GROUP BY l.account_id`, values);
  return ranges.map((_, index) => new Map(result.rows.map((row) => [row.accountId as string, moneyToMinor(row[`r${index}`])])));
}

/** Balance de comprobación: saldo inicial, débitos, créditos y saldo final por cuenta. */
export async function trialBalanceRows(client: PoolClient, tenantId: string, filters: LineFilters, from: string, to: string) {
  const conditions = lineConditions(filters);
  const result = await client.query(
    `SELECT l.account_id AS "accountId",
            coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END) FILTER (WHERE e.operational_date < $${conditions.next}::date),0)::text AS opening,
            coalesce(sum(l.amount) FILTER (WHERE l.direction='DEBIT' AND e.operational_date >= $${conditions.next}::date),0)::text AS debits,
            coalesce(sum(l.amount) FILTER (WHERE l.direction='CREDIT' AND e.operational_date >= $${conditions.next}::date),0)::text AS credits
       FROM accounting_journal_lines l
       JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
      WHERE l.tenant_id = $1 AND ${conditions.sql} AND e.operational_date <= $${conditions.next + 1}::date
      GROUP BY l.account_id`, [tenantId, ...conditions.values, from, to]);
  return result.rows.map((row) => ({
    accountId: row.accountId as string, opening: moneyToMinor(row.opening),
    debits: moneyToMinor(row.debits), credits: moneyToMinor(row.credits)
  }));
}

/** Movimientos de patrimonio del rango por cuenta y tipo de operación. */
export async function equityMovements(client: PoolClient, tenantId: string, filters: LineFilters, from: string, to: string) {
  const conditions = lineConditions(filters);
  const result = await client.query(
    `SELECT l.account_id AS "accountId", e.operation_type AS "operationType",
            sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END)::text AS amount
       FROM accounting_journal_lines l
       JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
       JOIN accounting_chart_of_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
      WHERE l.tenant_id = $1 AND ${conditions.sql} AND a.account_type = 'EQUITY'
        AND e.operational_date BETWEEN $${conditions.next}::date AND $${conditions.next + 1}::date
      GROUP BY l.account_id, e.operation_type`, [tenantId, ...conditions.values, from, to]);
  return result.rows.map((row) => ({ accountId: row.accountId as string, operationType: row.operationType as string,
    amount: moneyToMinor(row.amount) }));
}

/**
 * Todas las líneas de los asientos del rango que tocan efectivo (en cualquier
 * dimensión), marcando cuáles son efectivo y cuáles cumplen el filtro.
 */
export async function cashFlowLines(
  client: PoolClient, tenantId: string, filters: LineFilters, cashAccountIds: string[], from: string, to: string
) {
  const conditions = lineConditions(filters);
  const cashParam = conditions.next;
  const result = await client.query(
    `WITH asientos AS (
       SELECT DISTINCT e.id
         FROM accounting_journal_entries e
         JOIN accounting_journal_lines l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
        WHERE e.tenant_id = $1 AND ${conditions.sql} AND l.account_id = ANY($${cashParam}::uuid[])
          AND e.operational_date BETWEEN $${cashParam + 1}::date AND $${cashParam + 2}::date
     )
     SELECT e.id AS "entryId", e.operation_type AS "operationType", l.account_id AS "accountId",
            (CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END)::text AS signed,
            l.account_id = ANY($${cashParam}::uuid[]) AS "isCash",
            coalesce((${conditions.sql}), false) AS "inScope"
       FROM asientos
       JOIN accounting_journal_entries e ON e.tenant_id = $1 AND e.id = asientos.id
       JOIN accounting_journal_lines l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
      ORDER BY e.id, l.id`, [tenantId, ...conditions.values, cashAccountIds, from, to]);
  return result.rows.map((row) => ({
    entryId: row.entryId as string, operationType: row.operationType as string, accountId: row.accountId as string,
    signed: moneyToMinor(row.signed), isCash: Boolean(row.isCash), inScope: Boolean(row.inScope)
  }));
}

/**
 * Líneas de diario de unas cuentas en un rango, con su asiento y la operación
 * original que lo generó. Es el último nivel del drill-down.
 */
export async function accountEntryLines(
  client: PoolClient, tenantId: string, filters: LineFilters, accountIds: string[], from: string | null, to: string,
  limit: number, offset: number, options: { runningBalance?: boolean } = {}
) {
  const conditions = lineConditions(filters);
  const p = conditions.next;
  const linesSql = `SELECT l.id AS "lineId", l.account_id AS "accountId", a.code AS "accountCode", a.name AS "accountName",
            e.id AS "entryId", e.entry_number::text AS "entryNumber", e.operational_date::text AS date,
            e.description, e.operation_type AS "operationType", e.status AS "entryStatus",
            e.reversal_of_entry_id AS "reversalOfEntryId", e.source_type AS "sourceType", e.source_id AS "sourceId",
            l.branch_id AS "branchId", b.name AS "branchName", l.loan_id AS "loanId",
            l.loan_product_id AS "loanProductId", l.description AS "lineDescription",
            l.debit::numeric(18,2)::text AS debit, l.credit::numeric(18,2)::text AS credit,
            CASE e.source_type
              WHEN 'payment' THEN (SELECT jsonb_build_object('kind', 'PAYMENT', 'label', 'Recibo ' || x.receipt_number,
                'loanId', x.loan_id) FROM payments x WHERE x.tenant_id = e.tenant_id AND x.id = e.source_id)
              WHEN 'loan_disbursement' THEN (SELECT jsonb_build_object('kind', 'LOAN_DISBURSEMENT', 'label', 'Desembolso ' || p.loan_number,
                'loanId', x.loan_id) FROM loan_disbursements x JOIN loans p ON p.tenant_id = x.tenant_id AND p.id = x.loan_id
                WHERE x.tenant_id = e.tenant_id AND x.id = e.source_id)
              WHEN 'loan_accounting_adjustment' THEN (SELECT jsonb_build_object('kind', 'LOAN_ADJUSTMENT', 'label', x.kind || ' ' || p.loan_number,
                'loanId', x.loan_id) FROM loan_accounting_adjustments x JOIN loans p ON p.tenant_id = x.tenant_id AND p.id = x.loan_id
                WHERE x.tenant_id = e.tenant_id AND x.id = e.source_id)
              WHEN 'loan_charge_off' THEN (SELECT jsonb_build_object('kind', 'LOAN_CHARGE_OFF', 'label', 'Castigo ' || p.loan_number,
                'loanId', x.loan_id) FROM loan_charge_offs x JOIN loans p ON p.tenant_id = x.tenant_id AND p.id = x.loan_id
                WHERE x.tenant_id = e.tenant_id AND x.id = e.source_id)
              WHEN 'loan_workout' THEN (SELECT jsonb_build_object('kind', 'LOAN_WORKOUT', 'label', 'Reestructuración',
                'loanId', x.source_loan_id) FROM loan_workouts x WHERE x.tenant_id = e.tenant_id AND x.id = e.source_id)
              WHEN 'loan_branch_transfer' THEN (SELECT jsonb_build_object('kind', 'LOAN_BRANCH_TRANSFER', 'label', 'Traslado de sucursal',
                'loanId', x.loan_id) FROM loan_branch_transfers x WHERE x.tenant_id = e.tenant_id AND x.id = e.source_id)
              WHEN 'accounting_manual_entry' THEN (SELECT jsonb_build_object('kind', 'MANUAL_ENTRY', 'label', x.description,
                'manualEntryId', x.id) FROM accounting_manual_entries x WHERE x.tenant_id = e.tenant_id AND x.id = e.source_id)
              WHEN 'operational_expense' THEN (SELECT jsonb_build_object('kind', 'OPERATIONAL_EXPENSE', 'label', x.description,
                'expenseId', x.id) FROM accounting_operational_expenses x WHERE x.tenant_id = e.tenant_id AND x.id = e.source_id)
              WHEN 'payroll_period' THEN (SELECT jsonb_build_object('kind', 'PAYROLL', 'label', 'Nómina ' || x.code,
                'payrollPeriodId', x.id) FROM payroll_periods x WHERE x.tenant_id = e.tenant_id AND x.id = e.source_id)
              WHEN 'cash_movement' THEN (SELECT jsonb_build_object('kind', 'CASH_MOVEMENT', 'label', 'Movimiento de caja ' || x.movement_type,
                'cashMovementId', x.id) FROM cash_movements x WHERE x.tenant_id = e.tenant_id AND x.id = e.source_id)
              ELSE jsonb_build_object('kind', upper(e.source_type), 'label', e.source_type)
            END AS source,
            ${options.runningBalance ? 'paged.total AS total, paged.cumulative AS "periodBalance"' : 'count(*) OVER () AS total'}
       FROM accounting_journal_lines l
       JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
       JOIN accounting_chart_of_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
       LEFT JOIN branches b ON b.tenant_id = l.tenant_id AND b.id = l.branch_id
       ${options.runningBalance ? 'JOIN paged ON paged.id = l.id' : ''}
      WHERE l.tenant_id = $1 AND ${conditions.sql} AND l.account_id = ANY($${p}::uuid[])
        AND ($${p + 1}::date IS NULL OR e.operational_date >= $${p + 1}::date) AND e.operational_date <= $${p + 2}::date
      ORDER BY e.operational_date, e.entry_number, l.id
      ${options.runningBalance ? '' : `LIMIT $${p + 3} OFFSET $${p + 4}`}`;
  // H15-01: opening and cumulative values share one SQL snapshot. Only the
  // requested page (and an opening-only sentinel for empty pages) leaves PG.
  // Keep the drill-down query unchanged when no running balance is requested.
  const sql = options.runningBalance ? `
    WITH eligible AS MATERIALIZED (
      SELECT l.id, e.operational_date, e.entry_number, l.debit - l.credit AS delta
        FROM accounting_journal_lines l
        JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
       WHERE l.tenant_id = $1 AND ${conditions.sql} AND l.account_id = ANY($${p}::uuid[])
         AND e.operational_date <= $${p + 2}::date
    ), opening AS (
      SELECT coalesce(sum(delta) FILTER (WHERE operational_date < $${p + 1}::date), 0) AS balance
        FROM eligible
    ), running AS MATERIALIZED (
      SELECT id, operational_date, entry_number, count(*) OVER () AS total, sum(delta) OVER (
        ORDER BY operational_date, entry_number, id
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      ) AS cumulative
        FROM eligible
       WHERE ($${p + 1}::date IS NULL OR operational_date >= $${p + 1}::date)
    ), paged AS MATERIALIZED (
      SELECT * FROM running ORDER BY operational_date, entry_number, id
       LIMIT $${p + 3} OFFSET $${p + 4}
    )
    SELECT opening.balance::text AS "openingBalance", page.*,
           (opening.balance + page."periodBalance")::text AS "runningBalance"
      FROM opening LEFT JOIN LATERAL (${linesSql}) page ON true
     ORDER BY page.date, page."entryNumber"::bigint, page."lineId"` : linesSql;
  const result = await client.query(sql, [tenantId, ...conditions.values, accountIds, from, to, limit, offset]);
  return {
    total: Number(result.rows[0]?.total ?? 0),
    ...(options.runningBalance ? { openingBalance: String(result.rows[0]?.openingBalance ?? '0') } : {}),
    rows: result.rows.filter(row => row.lineId != null).map(({ total: _total, openingBalance: _opening,
      periodBalance: _period, ...row }) => row)
  };
}

/** Libro diario con dimensiones: asientos del rango y sus líneas dentro del filtro. */
export async function journalRows(client: PoolClient, tenantId: string, filters: LineFilters, from: string, to: string,
  limit: number, offset: number) {
  const conditions = lineConditions(filters);
  const p = conditions.next;
  const result = await client.query(
    `SELECT e.id AS "entryId", e.entry_number::text AS "entryNumber", e.operational_date::text AS date,
            e.description, e.operation_type AS "operationType", e.status AS "entryStatus",
            e.source_type AS "sourceType", e.source_id AS "sourceId",
            a.code AS "accountCode", a.name AS "accountName", l.id AS "lineId",
            l.debit::numeric(18,2)::text AS debit, l.credit::numeric(18,2)::text AS credit,
            count(*) OVER () AS total
       FROM accounting_journal_lines l
       JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
       JOIN accounting_chart_of_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
      WHERE l.tenant_id = $1 AND ${conditions.sql} AND e.operational_date BETWEEN $${p}::date AND $${p + 1}::date
      ORDER BY e.operational_date, e.entry_number, l.direction DESC, a.code
      LIMIT $${p + 2} OFFSET $${p + 3}`, [tenantId, ...conditions.values, from, to, limit, offset]);
  return { total: Number(result.rows[0]?.total ?? 0), rows: result.rows.map(({ total: _total, ...row }) => row) };
}

/** Auxiliar de cartera: saldo por préstamo y cuenta de cartera a una fecha. */
export async function portfolioSubledger(client: PoolClient, tenantId: string, filters: LineFilters, asOf: string, roles: string[]) {
  const conditions = lineConditions(filters);
  const p = conditions.next;
  const accountsResult = await client.query(
    `SELECT DISTINCT r.account_id AS "accountId", a.code, a.name, r.role_code AS "roleCode"
       FROM accounting_account_roles r JOIN accounting_chart_of_accounts a ON a.tenant_id = r.tenant_id AND a.id = r.account_id
      WHERE r.tenant_id = $1 AND r.status = 'ACTIVE' AND r.role_code = ANY($2::text[]) ORDER BY a.code`, [tenantId, roles]);
  const accountIds = accountsResult.rows.map((row) => row.accountId as string);
  const balances = await client.query(
    `SELECT l.loan_id AS "loanId", p.loan_number AS "loanNumber", l.account_id AS "accountId",
            sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END)::text AS balance
       FROM accounting_journal_lines l
       JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
       LEFT JOIN loans p ON p.tenant_id = l.tenant_id AND p.id = l.loan_id
      WHERE l.tenant_id = $1 AND ${conditions.sql} AND l.account_id = ANY($${p}::uuid[])
        AND e.operational_date <= $${p + 1}::date
      GROUP BY l.loan_id, p.loan_number, l.account_id`, [tenantId, ...conditions.values, accountIds, asOf]);
  return {
    accounts: accountsResult.rows as Array<{ accountId: string; code: string; name: string; roleCode: string }>,
    balances: balances.rows.map((row) => ({ loanId: row.loanId as string | null, loanNumber: row.loanNumber as string | null,
      accountId: row.accountId as string, balance: moneyToMinor(row.balance) }))
  };
}

export async function periodRange(client: PoolClient, tenantId: string, periodId: string) {
  return (await client.query(
    `SELECT period_start::text AS "from", period_end::text AS "to", fiscal_year AS "fiscalYear"
       FROM accounting_periods WHERE tenant_id = $1 AND id = $2`, [tenantId, periodId])).rows[0] as
    { from: string; to: string; fiscalYear: number } | undefined;
}
