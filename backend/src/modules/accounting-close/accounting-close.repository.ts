import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import { moneyToMinor } from '../../shared/money.js';

/** Acceso a datos del cierre anual, la adopción, la conciliación y la salud contable (144). */
export const accountingCloseRepository = repository;

const rows = async <T>(client: PoolClient, sql: string, values: unknown[] = []) =>
  (await client.query(sql, values)).rows as T[];

export async function tenantContext(client: PoolClient, tenantId: string) {
  const row = (await client.query(
    `SELECT s.base_currency AS "baseCurrency", coalesce(s.fiscal_year_start_month, 1) AS "startMonth",
            s.initialized_at IS NOT NULL AS initialized,
            (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date::text AS today,
            (SELECT id FROM branches b WHERE b.tenant_id = o.id AND b.is_main ORDER BY b.created_at LIMIT 1) AS "mainBranchId"
       FROM organizations o LEFT JOIN accounting_settings s ON s.tenant_id = o.id
      WHERE o.id = $1`, [tenantId])).rows[0];
  return {
    baseCurrency: (row?.baseCurrency ?? 'DOP') as string,
    startMonth: Number(row?.startMonth ?? 1),
    initialized: Boolean(row?.initialized),
    today: String(row?.today),
    mainBranchId: row?.mainBranchId as string | null
  };
}

// --- Cierre anual -----------------------------------------------------------------

export async function yearEndSettings(client: PoolClient, tenantId: string) {
  return (await client.query(
    `SELECT s.result_account_id AS "resultAccountId", r.code AS "resultAccountCode", r.name AS "resultAccountName",
            s.retained_earnings_account_id AS "retainedEarningsAccountId", e.code AS "retainedEarningsAccountCode",
            e.name AS "retainedEarningsAccountName", s.updated_at AS "updatedAt"
       FROM accounting_year_end_settings s
       JOIN accounting_chart_of_accounts r ON r.tenant_id = s.tenant_id AND r.id = s.result_account_id
       JOIN accounting_chart_of_accounts e ON e.tenant_id = s.tenant_id AND e.id = s.retained_earnings_account_id
      WHERE s.tenant_id = $1`, [tenantId])).rows[0] as {
        resultAccountId: string; resultAccountCode: string; resultAccountName: string;
        retainedEarningsAccountId: string; retainedEarningsAccountCode: string; retainedEarningsAccountName: string;
      } | undefined;
}

export async function saveYearEndSettings(client: PoolClient, input: { tenantId: string; resultAccountId: string;
  retainedEarningsAccountId: string; actorId: string }) {
  await client.query(
    `INSERT INTO accounting_year_end_settings (tenant_id, result_account_id, retained_earnings_account_id, updated_by)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (tenant_id) DO UPDATE SET result_account_id = EXCLUDED.result_account_id,
       retained_earnings_account_id = EXCLUDED.retained_earnings_account_id, updated_by = EXCLUDED.updated_by`,
    [input.tenantId, input.resultAccountId, input.retainedEarningsAccountId, input.actorId]);
}

export async function periodsInRange(client: PoolClient, tenantId: string, start: string, end: string) {
  return rows<{ id: string; periodStart: string; periodEnd: string; status: string }>(client,
    `SELECT id, period_start::text AS "periodStart", period_end::text AS "periodEnd", status
       FROM accounting_periods WHERE tenant_id = $1 AND period_start <= $3::date AND period_end >= $2::date
      ORDER BY period_start`, [tenantId, start, end]);
}

export async function periodForDate(client: PoolClient, tenantId: string, date: string) {
  return (await client.query(
    `SELECT period_id AS id, period_status AS status, starts_on::text AS "periodStart", ends_on::text AS "periodEnd"
       FROM accounting_period_for_date_124($1, $2::date)`, [tenantId, date])).rows[0] as
    { id: string; status: string; periodStart: string; periodEnd: string };
}

export async function unpostedEventsInRange(client: PoolClient, tenantId: string, currency: string, start: string, end: string) {
  return Number((await client.query(
    `SELECT count(*)::int AS n FROM accounting_events
      WHERE tenant_id = $1 AND currency = $2 AND status IN ('PENDING', 'UNMAPPED', 'READY')
        AND business_date BETWEEN $3::date AND $4::date`, [tenantId, currency, start, end])).rows[0].n);
}

/** Saldo del ejercicio de cada cuenta de resultados, por sucursal. */
export async function resultBalances(client: PoolClient, tenantId: string, currency: string, start: string, end: string) {
  const result = await rows<{ accountId: string; accountType: 'INCOME' | 'EXPENSE'; branchId: string; balance: string }>(client,
    `SELECT l.account_id AS "accountId", a.account_type AS "accountType", l.branch_id AS "branchId",
            sum(CASE WHEN l.direction = 'DEBIT' THEN l.amount ELSE -l.amount END)::text AS balance
       FROM accounting_journal_lines l
       JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
       JOIN accounting_chart_of_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
      WHERE l.tenant_id = $1 AND e.currency = $2 AND e.entry_kind = 'POSTING'
        AND e.operational_date BETWEEN $3::date AND $4::date AND a.account_type IN ('INCOME', 'EXPENSE')
      GROUP BY l.account_id, a.account_type, l.branch_id
      ORDER BY l.branch_id, l.account_id`, [tenantId, currency, start, end]);
  return result.map((row) => ({ ...row, balance: moneyToMinor(row.balance) }));
}

const CLOSE_COLUMNS = `id, fiscal_year AS "fiscalYear", currency, period_start::text AS "periodStart",
  period_end::text AS "periodEnd", transfer_date::text AS "transferDate", income_total::text AS "incomeTotal",
  expense_total::text AS "expenseTotal", result_amount::text AS "resultAmount", result_account_id AS "resultAccountId",
  retained_earnings_account_id AS "retainedEarningsAccountId", status, reason, closed_by AS "closedBy",
  closed_at AS "closedAt", reversed_by AS "reversedBy", reversed_at AS "reversedAt", reversal_reason AS "reversalReason"`;

export async function yearCloses(client: PoolClient, tenantId: string) {
  return rows<Record<string, any>>(client, `SELECT ${CLOSE_COLUMNS} FROM accounting_fiscal_year_closes
     WHERE tenant_id = $1 ORDER BY fiscal_year DESC, closed_at DESC`, [tenantId]);
}

export async function yearCloseById(client: PoolClient, tenantId: string, id: string, lock = false) {
  return (await client.query(`SELECT ${CLOSE_COLUMNS} FROM accounting_fiscal_year_closes WHERE tenant_id = $1 AND id = $2
     ${lock ? 'FOR UPDATE' : ''}`, [tenantId, id])).rows[0] as Record<string, any> | undefined;
}

export async function activeYearClose(client: PoolClient, tenantId: string, fiscalYear: number, currency: string) {
  return (await client.query(`SELECT ${CLOSE_COLUMNS} FROM accounting_fiscal_year_closes
     WHERE tenant_id = $1 AND fiscal_year = $2 AND currency = $3 AND status = 'CLOSED'`,
  [tenantId, fiscalYear, currency])).rows[0] as Record<string, any> | undefined;
}

export async function insertYearClose(client: PoolClient, input: {
  tenantId: string; fiscalYear: number; currency: string; periodStart: string; periodEnd: string; transferDate: string;
  income: string; expense: string; result: string; resultAccountId: string; retainedEarningsAccountId: string;
  reason: string; actorId: string;
}) {
  return (await client.query(
    `INSERT INTO accounting_fiscal_year_closes (tenant_id, fiscal_year, currency, period_start, period_end, transfer_date,
       income_total, expense_total, result_amount, result_account_id, retained_earnings_account_id, reason, closed_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [input.tenantId, input.fiscalYear, input.currency, input.periodStart, input.periodEnd, input.transferDate,
      input.income, input.expense, input.result, input.resultAccountId, input.retainedEarningsAccountId,
      input.reason, input.actorId])).rows[0].id as string;
}

export async function markYearCloseReversed(client: PoolClient, input: { tenantId: string; id: string; actorId: string; reason: string }) {
  await client.query(
    `UPDATE accounting_fiscal_year_closes SET status = 'REVERSED', reversed_by = $3, reversed_at = now(), reversal_reason = $4
      WHERE tenant_id = $1 AND id = $2 AND status = 'CLOSED'`, [input.tenantId, input.id, input.actorId, input.reason]);
}

// --- Adopción: integridad histórica ---------------------------------------------------

export async function integrityCounts(client: PoolClient, tenantId: string, currency: string, cutover: string) {
  const row = (await client.query(
    `SELECT
       (SELECT count(*) FROM accounting_journal_entries e
         WHERE e.tenant_id = $1 AND e.currency = $2 AND e.entry_kind = 'POSTING' AND e.operational_date <= $3::date
           AND e.source_type <> 'accounting_adoption')::int AS "postedBeforeCutover",
       ((SELECT count(*) FROM payments p WHERE p.tenant_id = $1 AND p.currency = $2 AND p.operational_date > $3::date)
        + (SELECT count(*) FROM loan_disbursements d JOIN loans l ON l.tenant_id = d.tenant_id AND l.id = d.loan_id
            WHERE d.tenant_id = $1 AND l.currency = $2 AND d.operational_date > $3::date)
        + (SELECT count(*) FROM payments p WHERE p.tenant_id = $1 AND p.currency = $2 AND p.voided_at IS NOT NULL
            AND (p.voided_at AT TIME ZONE 'UTC')::date > $3::date))::int AS "factsAfterCutover",
       (SELECT count(*) FROM payments p
         WHERE p.tenant_id = $1 AND p.currency = $2 AND p.status = 'CONFIRMED'
           AND p.amount <> coalesce((SELECT sum(a.amount) FROM payment_allocations a
                                      WHERE a.tenant_id = p.tenant_id AND a.payment_id = p.id), 0))::int AS "allocationMismatch",
       (SELECT count(*) FROM installments i JOIN loans l ON l.tenant_id = i.tenant_id AND l.id = i.loan_id
         WHERE i.tenant_id = $1 AND l.currency = $2 AND i.is_active
           AND i.paid_amount <> coalesce((SELECT sum(a.amount) FROM payment_allocations a
                JOIN payments p ON p.tenant_id = a.tenant_id AND p.id = a.payment_id
               WHERE a.tenant_id = i.tenant_id AND a.installment_id = i.id AND p.status = 'CONFIRMED'), 0))::int AS "installmentMismatch",
       (SELECT count(*) FROM loans l
         WHERE l.tenant_id = $1 AND l.currency = $2 AND l.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')
           AND l.principal <> coalesce((SELECT sum(i.principal_amount) FROM installments i
                                         WHERE i.tenant_id = l.tenant_id AND i.loan_id = l.id AND i.is_active), 0))::int AS "scheduleMismatch",
       (SELECT count(*) FROM loans l
         WHERE l.tenant_id = $1 AND l.currency = $2
           AND coalesce((SELECT sum(a.principal_amount) FROM payment_allocations a
                JOIN payments p ON p.tenant_id = a.tenant_id AND p.id = a.payment_id
               WHERE p.tenant_id = l.tenant_id AND p.loan_id = l.id AND p.status = 'CONFIRMED'), 0) > l.principal)::int AS "overpaidPrincipal",
       (SELECT count(*) FROM loans l
         WHERE l.tenant_id = $1 AND l.currency = $2 AND l.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')
           AND NOT EXISTS (SELECT 1 FROM loan_disbursements d WHERE d.tenant_id = l.tenant_id AND d.loan_id = l.id
                            AND d.status = 'CONFIRMED'))::int AS "withoutDisbursement",
       (SELECT count(*) FROM cash_sessions s WHERE s.tenant_id = $1 AND s.currency = $2
         AND s.status NOT IN ('CLOSED', 'APPROVED', 'CANCELLED', 'REJECTED'))::int AS "openCashSessions",
       (SELECT count(*) FROM loans l WHERE l.tenant_id = $1 AND l.currency = $2
         AND loan_is_charged_off_140(l.tenant_id, l.id))::int AS "chargedOff",
       (SELECT count(*) FROM accounting_events ev WHERE ev.tenant_id = $1 AND ev.currency = $2
         AND ev.status IN ('PENDING', 'UNMAPPED', 'READY') AND ev.business_date <= $3::date)::int AS "unpostedEvents"`,
    [tenantId, currency, cutover])).rows[0];
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)])) as Record<string, number>;
}

/** Custodias de efectivo con saldo negativo (bóveda, cajero, oficial). */
export async function cashCustodies(client: PoolClient, tenantId: string, currency: string) {
  const result = await rows<{ branchId: string; custody: string; roleCode: string; balance: string }>(client,
    `WITH ambitos AS (
       SELECT id AS branch_id FROM branches WHERE tenant_id = $1 AND status = 'ACTIVE' AND currency = $2
     )
     SELECT a.branch_id AS "branchId", c.custody, c.role_code AS "roleCode",
            CASE c.custody
              WHEN 'VAULT' THEN coalesce((SELECT sum(CASE WHEN direction = 'INFLOW' THEN amount ELSE -amount END)
                FROM cash_vault_movements WHERE tenant_id = $1 AND branch_id = a.branch_id AND currency = $2 AND status = 'POSTED'), 0)
              WHEN 'CASHIER' THEN coalesce((SELECT sum(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END * d.face_value)
                FROM cash_denomination_movements m JOIN currency_denominations d ON d.id = m.denomination_id
               WHERE m.tenant_id = $1 AND m.branch_id = a.branch_id AND m.currency = $2), 0)
              ELSE coalesce((SELECT sum(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END * d.face_value)
                FROM cash_officer_denomination_movements m JOIN currency_denominations d ON d.id = m.denomination_id
               WHERE m.tenant_id = $1 AND m.branch_id = a.branch_id AND m.currency = $2), 0)
            END::numeric(18,2)::text AS balance
       FROM ambitos a
       CROSS JOIN (VALUES ('VAULT', 'VAULT_CASH_CONTROL'), ('CASHIER', 'CASHIER_CASH_CONTROL'),
                          ('OFFICER', 'OFFICER_CASH_CONTROL')) AS c(custody, role_code)`, [tenantId, currency]);
  return result.map((row) => ({ ...row, balance: moneyToMinor(row.balance) }));
}

export async function onBookLoans(client: PoolClient, tenantId: string, currency: string) {
  return (await rows<{ id: string }>(client,
    `SELECT id FROM loans WHERE tenant_id = $1 AND currency = $2 AND status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')
      ORDER BY loan_number`, [tenantId, currency])).map((row) => row.id);
}

export async function bankAccounts(client: PoolClient, tenantId: string, currency: string) {
  return rows<{ id: string; name: string; branchId: string; glAccountId: string; glCode: string; isActive: boolean }>(client,
    `SELECT b.id, b.name, b.branch_id AS "branchId", b.gl_account_id AS "glAccountId", a.code AS "glCode",
            b.is_active AS "isActive"
       FROM accounting_bank_accounts b JOIN accounting_chart_of_accounts a ON a.tenant_id = b.tenant_id AND a.id = b.gl_account_id
      WHERE b.tenant_id = $1 AND b.currency = $2 ORDER BY b.name`, [tenantId, currency]);
}

export async function roleAccount(client: PoolClient, tenantId: string, role: string, branchId: string, currency: string) {
  return (await client.query(
    `SELECT r.account_id AS "accountId" FROM accounting_account_roles r
       JOIN accounting_chart_of_accounts a ON a.tenant_id = r.tenant_id AND a.id = r.account_id
      WHERE r.tenant_id = $1 AND r.role_code = $2 AND r.currency = $4 AND r.status = 'ACTIVE'
        AND (r.branch_id = $3 OR r.branch_id IS NULL) AND a.is_active AND a.allows_posting
      ORDER BY (r.branch_id IS NOT NULL) DESC LIMIT 1`, [tenantId, role, branchId, currency])).rows[0]?.accountId as string | undefined;
}

// --- Adopción: registro -----------------------------------------------------------------

const ADOPTION_COLUMNS = `id, strategy, currency, cutover_date::text AS "cutoverDate", status, integrity,
  integrity_checked_at AS "integrityCheckedAt", opening_offset_account_id AS "openingOffsetAccountId", totals, progress,
  notes, prepared_by AS "preparedBy", prepared_at AS "preparedAt", approved_by AS "approvedBy", approved_at AS "approvedAt",
  completed_at AS "completedAt", canceled_by AS "canceledBy", canceled_at AS "canceledAt", cancel_reason AS "cancelReason"`;

export async function adoptions(client: PoolClient, tenantId: string) {
  return rows<Record<string, any>>(client, `SELECT ${ADOPTION_COLUMNS} FROM accounting_adoptions WHERE tenant_id = $1
     ORDER BY prepared_at DESC`, [tenantId]);
}

export async function adoptionById(client: PoolClient, tenantId: string, id: string, lock = false) {
  return (await client.query(`SELECT ${ADOPTION_COLUMNS} FROM accounting_adoptions WHERE tenant_id = $1 AND id = $2
     ${lock ? 'FOR UPDATE' : ''}`, [tenantId, id])).rows[0] as Record<string, any> | undefined;
}

export async function adoptionLines(client: PoolClient, tenantId: string, adoptionId: string) {
  return rows<{ lineNumber: number; kind: string; accountId: string; accountCode: string; direction: 'DEBIT' | 'CREDIT';
    amount: string; branchId: string; loanId: string | null; loanNumber: string | null; component: string | null; evidence: string }>(client,
    `SELECT l.line_number AS "lineNumber", l.kind, l.account_id AS "accountId", a.code AS "accountCode", l.direction,
            l.amount::text AS amount, l.branch_id AS "branchId", l.loan_id AS "loanId", p.loan_number AS "loanNumber",
            l.component, l.evidence
       FROM accounting_adoption_lines l
       JOIN accounting_chart_of_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
       LEFT JOIN loans p ON p.tenant_id = l.tenant_id AND p.id = l.loan_id
      WHERE l.tenant_id = $1 AND l.adoption_id = $2 ORDER BY l.line_number`, [tenantId, adoptionId]);
}

export async function unpostedEventsUntil(client: PoolClient, tenantId: string, currency: string, until: string | null, limit: number) {
  return rows<{ id: string; businessDate: string; operationType: string; sourceType: string; sourceId: string; status: string }>(client,
    `SELECT id, business_date::text AS "businessDate", operation_type AS "operationType", source_type AS "sourceType",
            source_id AS "sourceId", status
       FROM accounting_events
      WHERE tenant_id = $1 AND currency = $2 AND status IN ('PENDING', 'UNMAPPED', 'READY')
        AND ($3::date IS NULL OR business_date <= $3::date)
      ORDER BY business_date, created_at, id LIMIT $4`, [tenantId, currency, until, limit]);
}

// --- Conciliación, soporte, retención y salud ------------------------------------------------

export async function unbalancedEntries(client: PoolClient, tenantId: string) {
  return rows<{ entryId: string; entryNumber: string; debit: string; credit: string }>(client,
    `SELECT e.id AS "entryId", e.entry_number::text AS "entryNumber", sum(l.debit)::text AS debit, sum(l.credit)::text AS credit
       FROM accounting_journal_entries e JOIN accounting_journal_lines l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
      WHERE e.tenant_id = $1 AND e.entry_kind = 'POSTING'
      GROUP BY e.id, e.entry_number HAVING sum(l.debit) <> sum(l.credit) OR sum(l.debit) <> e.amount
      LIMIT 50`, [tenantId]);
}

export async function entriesWithoutSource(client: PoolClient, tenantId: string) {
  return rows<{ entryId: string; entryNumber: string; sourceType: string; sourceId: string }>(client,
    `SELECT e.id AS "entryId", e.entry_number::text AS "entryNumber", e.source_type AS "sourceType", e.source_id AS "sourceId"
       FROM accounting_journal_entries e
      WHERE e.tenant_id = $1 AND e.entry_kind = 'POSTING'
        AND (e.event_id IS NULL OR NOT accounting_source_exists_124(e.tenant_id, e.source_type, e.source_id))
      LIMIT 50`, [tenantId]);
}

export async function eventQueue(client: PoolClient, tenantId: string) {
  return (await client.query(
    `SELECT count(*) FILTER (WHERE status = 'UNMAPPED')::int AS unmapped,
            count(*) FILTER (WHERE status IN ('PENDING', 'READY'))::int AS pending
       FROM accounting_events WHERE tenant_id = $1 AND status IN ('PENDING', 'UNMAPPED', 'READY')`, [tenantId])).rows[0] as
    { unmapped: number; pending: number };
}

export async function bankStatus(client: PoolClient, tenantId: string) {
  return rows<{ bankAccountId: string; name: string; currency: string; ledgerBalance: string; lastStatementDate: string | null;
    lastStatementBalance: string | null; lastStatus: string | null; unreconciledLines: number }>(client,
    `SELECT b.id AS "bankAccountId", b.name, b.currency,
            coalesce((SELECT sum(CASE WHEN l.direction = 'DEBIT' THEN l.amount ELSE -l.amount END)
               FROM accounting_journal_lines l JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
              WHERE l.tenant_id = b.tenant_id AND l.account_id = b.gl_account_id AND e.entry_kind = 'POSTING'), 0)::numeric(18,2)::text AS "ledgerBalance",
            r.statement_date::text AS "lastStatementDate", r.statement_balance::text AS "lastStatementBalance", r.status AS "lastStatus",
            (SELECT count(*)::int FROM accounting_journal_lines l JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
              WHERE l.tenant_id = b.tenant_id AND l.account_id = b.gl_account_id AND e.entry_kind = 'POSTING'
                AND NOT EXISTS (SELECT 1 FROM accounting_bank_reconciliation_lines m WHERE m.tenant_id = l.tenant_id AND m.journal_line_id = l.id)) AS "unreconciledLines"
       FROM accounting_bank_accounts b
       LEFT JOIN LATERAL (SELECT statement_date, statement_balance, status FROM accounting_bank_reconciliations r
                           WHERE r.tenant_id = b.tenant_id AND r.bank_account_id = b.id ORDER BY statement_date DESC LIMIT 1) r ON true
      WHERE b.tenant_id = $1 ORDER BY b.name`, [tenantId]);
}

export async function fiscalVersusLedger(client: PoolClient, tenantId: string) {
  return (await client.query(
    `SELECT
       (SELECT count(*) FROM fiscal_documents d JOIN accounting_journal_entries e ON e.tenant_id = d.tenant_id AND e.id = d.journal_entry_id
         WHERE d.tenant_id = $1 AND d.status = 'VALID' AND e.status = 'REVERSED'
           AND d.document_kind NOT IN ('DEBIT_NOTE', 'CREDIT_NOTE'))::int AS "validOnReversedEntry",
       (SELECT count(*) FROM fiscal_documents d JOIN payments p ON p.tenant_id = d.tenant_id AND p.id = d.source_id
         WHERE d.tenant_id = $1 AND d.source_type = 'payment' AND d.status = 'VALID' AND p.status <> 'CONFIRMED'
           AND d.document_kind NOT IN ('DEBIT_NOTE', 'CREDIT_NOTE'))::int AS "validOnVoidedPayment",
       (SELECT count(*) FROM fiscal_documents d WHERE d.tenant_id = $1 AND d.status = 'VALID')::int AS "validDocuments"`,
    [tenantId])).rows[0] as { validOnReversedEntry: number; validOnVoidedPayment: number; validDocuments: number };
}

/** Roles indispensables sin cuenta, por sucursal activa y moneda de la sucursal. */
export async function missingRoles(client: PoolClient, tenantId: string, roles: string[]) {
  return rows<{ branchId: string; branchName: string; currency: string; roleCode: string }>(client,
    `SELECT b.id AS "branchId", b.name AS "branchName", b.currency, r.role_code AS "roleCode"
       FROM branches b CROSS JOIN unnest($2::text[]) AS r(role_code)
      WHERE b.tenant_id = $1 AND b.status = 'ACTIVE'
        AND NOT EXISTS (SELECT 1 FROM accounting_account_roles x WHERE x.tenant_id = b.tenant_id AND x.role_code = r.role_code
                         AND x.currency = b.currency AND x.status = 'ACTIVE' AND (x.branch_id = b.id OR x.branch_id IS NULL))
      ORDER BY b.name, r.role_code`, [tenantId, roles]);
}

export async function insertReconciliationRun(client: PoolClient, input: { tenantId: string; asOf: string; status: string;
  summary: unknown; actorId: string | null }) {
  return (await client.query(
    `INSERT INTO accounting_reconciliation_runs (tenant_id, as_of, status, summary, run_by) VALUES ($1,$2,$3,$4::jsonb,$5)
     RETURNING id, run_at AS "runAt"`, [input.tenantId, input.asOf, input.status, JSON.stringify(input.summary), input.actorId])).rows[0];
}

export async function latestReconciliationRun(client: PoolClient, tenantId: string) {
  return (await client.query(
    `SELECT id, as_of::text AS "asOf", status, summary, run_at AS "runAt" FROM accounting_reconciliation_runs
      WHERE tenant_id = $1 ORDER BY run_at DESC LIMIT 1`, [tenantId])).rows[0] as
    { id: string; asOf: string; status: string; summary: Record<string, unknown>; runAt: string } | undefined;
}

export async function healthCounts(client: PoolClient, tenantId: string) {
  return (await client.query(
    `SELECT (SELECT created_at FROM accounting_journal_entries WHERE tenant_id = $1 ORDER BY entry_number DESC LIMIT 1) AS "lastPostingAt",
            (SELECT entry_number::text FROM accounting_journal_entries WHERE tenant_id = $1 ORDER BY entry_number DESC LIMIT 1) AS "lastEntryNumber",
            (SELECT count(*)::int FROM accounting_unmapped_operations WHERE tenant_id = $1 AND status = 'PENDING') AS "unmappedPending",
            accounting_closed_period_violations_144($1) AS "closedPeriodViolations",
            (SELECT max(version) FROM schema_migrations)::int AS "schemaVersion",
            (SELECT initialized_at IS NOT NULL FROM accounting_settings WHERE tenant_id = $1) AS initialized`,
    [tenantId])).rows[0] as { lastPostingAt: string | null; lastEntryNumber: string | null; unmappedPending: number;
      closedPeriodViolations: number; schemaVersion: number; initialized: boolean | null };
}

export async function supports(client: PoolClient, tenantId: string, entryId: string) {
  return rows<Record<string, any>>(client,
    `SELECT s.id, s.kind, s.reference, s.description, s.content_sha256 AS "contentSha256", s.created_at AS "createdAt",
            u.name AS "createdByName"
       FROM accounting_entry_supports s LEFT JOIN users u ON u.id = s.created_by
      WHERE s.tenant_id = $1 AND s.entry_id = $2 ORDER BY s.created_at`, [tenantId, entryId]);
}

export async function derivedSupports(client: PoolClient, tenantId: string, entry: { id: string; sourceType: string; sourceId: string }) {
  const fiscal = await rows<{ id: string; ncf: string; status: string }>(client,
    `SELECT id, ncf, status FROM fiscal_documents WHERE tenant_id = $1 AND journal_entry_id = $2`, [tenantId, entry.id]);
  const receipts = entry.sourceType === 'payment' ? await rows<{ receiptNumber: string }>(client,
    `SELECT receipt_number AS "receiptNumber" FROM payments WHERE tenant_id = $1 AND id = $2`, [tenantId, entry.sourceId]) : [];
  return [
    ...fiscal.map((row) => ({ kind: 'FISCAL_DOCUMENT', reference: row.ncf, description: `Comprobante fiscal ${row.status}`, derived: true })),
    ...receipts.map((row) => ({ kind: 'RECEIPT', reference: row.receiptNumber, description: 'Recibo del cobro', derived: true }))
  ];
}

export async function entryAudit(client: PoolClient, tenantId: string, entryId: string) {
  return (await client.query(
    `SELECT e.id, e.entry_number::text AS "entryNumber", e.entry_type AS "entryType", e.status, e.operation_type AS "operationType",
            e.source_module AS "sourceModule", e.source_type AS "sourceType", e.source_id AS "sourceId",
            e.correlation_id AS "correlationId", e.idempotency_key AS "idempotencyKey", e.operational_date::text AS date,
            e.amount::text AS amount, e.currency, e.description, e.created_at AS "createdAt", e.created_by AS "createdBy", c.name AS "createdByName",
            e.posted_at AS "postedAt", e.posted_by AS "postedBy", p.name AS "postedByName", e.reversal_of_entry_id AS "reversalOfEntryId",
            e.reversed_by_entry_id AS "reversedByEntryId", e.event_id AS "eventId", ev.status AS "eventStatus"
       FROM accounting_journal_entries e
       LEFT JOIN users c ON c.id = e.created_by
       LEFT JOIN users p ON p.id = e.posted_by
       LEFT JOIN accounting_events ev ON ev.tenant_id = e.tenant_id AND ev.id = e.event_id
      WHERE e.tenant_id = $1 AND e.id = $2`, [tenantId, entryId])).rows[0] as Record<string, any> | undefined;
}

export async function auditTrail(client: PoolClient, tenantId: string, ids: string[]) {
  return rows<Record<string, any>>(client,
    `SELECT a.action, a.entity_type AS "entityType", a.entity_id AS "entityId", a.created_at AS "createdAt",
            u.name AS "userName", a.metadata
       FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.tenant_id = $1 AND a.entity_id::text = ANY($2::text[])
      ORDER BY a.created_at LIMIT 200`, [tenantId, ids]);
}

export async function retentionPolicy(client: PoolClient, tenantId: string) {
  return (await client.query(
    `SELECT retention_years AS "retentionYears", legal_basis AS "legalBasis", updated_at AS "updatedAt"
       FROM accounting_retention_policies WHERE tenant_id = $1`, [tenantId])).rows[0] as
    { retentionYears: number; legalBasis: string; updatedAt: string } | undefined;
}

export async function retentionClasses(client: PoolClient) {
  return rows<{ code: string; tableName: string; dateColumn: string; minimumYears: number; description: string }>(client,
    `SELECT code, table_name AS "tableName", date_column AS "dateColumn", minimum_years AS "minimumYears", description
       FROM accounting_retention_classes ORDER BY code`);
}

/** Registro más antiguo y cantidad de cada clase (nombres de catálogo, nunca de entrada del usuario). */
export async function retentionClassStats(client: PoolClient, tenantId: string, tableName: string, dateColumn: string) {
  const row = (await client.query(
    `SELECT min(${dateColumn})::date::text AS oldest, count(*)::int AS records FROM ${tableName} WHERE tenant_id = $1`,
    [tenantId])).rows[0];
  return { oldest: row?.oldest as string | null, records: Number(row?.records ?? 0) };
}
