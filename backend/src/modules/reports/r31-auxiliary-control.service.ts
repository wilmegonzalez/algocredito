import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { depositsReconciliation } from '../accounts/account-deposit-reconciliation.js';
import { cashReconciliation, loanReconciliation } from '../accounting/accounting.repository.js';
import { assertAuthorizedBranch, branchContextOf } from '../branches/branch-access.service.js';
import type { ReportColumn } from './report-catalog.js';
import { nativeReport, reportError } from './r31-native-report.js';
import { readHistoricalLoanControl } from './report-loan-control.js';
import { readHistoricalCashControl } from './report-historical-cash-control.js';
import { readSavingsDepositControl, readSavingsInterestControl } from './report-savings-control.js';

const query = z.object({
  asOf: z.iso.date().optional(), from: z.iso.date().optional(),
  branchId: z.uuid().optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional()
}).strict();

const columns: ReportColumn[] = [
  { key: 'rowType', label: 'Registro', type: 'text' }, { key: 'auxiliary', label: 'Auxiliar / origen', type: 'text' },
  { key: 'branch', label: 'Sucursal', type: 'text' }, { key: 'currency', label: 'Moneda', type: 'text' },
  { key: 'account', label: 'Cuenta de mayor', type: 'text' }, { key: 'subledger', label: 'Auxiliar', type: 'money' },
  { key: 'ledger', label: 'Mayor', type: 'money' }, { key: 'difference', label: 'Diferencia', type: 'money' },
  { key: 'status', label: 'Estado', type: 'text' }, { key: 'day', label: 'Fecha', type: 'date' },
  { key: 'amount', label: 'Importe del hecho', type: 'money' }, { key: 'count', label: 'Cantidad', type: 'integer' },
  { key: 'reference', label: 'Referencia', type: 'text' }, { key: 'entry', label: 'Asiento', type: 'text' }, { key: 'issues', label: 'Diferencias o roles pendientes', type: 'integer' }, { key: 'operation', label: 'Operación', type: 'text' }
];

const loanSources = ['payment', 'loan_disbursement', 'loan_workout', 'loan_branch_transfer'];
const cashSources = ['cash_vault_movement', 'cash_movement', 'cash_fund_delivery', 'cash_transfer', 'cash_reconciliation_difference', 'operational_expense_payment'];

export function reconciliationBalance(subledger: string, ledger: string | null): {
  subledger: string; ledger: string | null; difference: string | null; status: string;
} {
  if (ledger === null) return { subledger, ledger, difference: null, status: 'Sin cuenta de control' };
  const difference = moneyToMinor(subledger) - moneyToMinor(ledger);
  return { subledger, ledger, difference: minorToMoneyText(difference), status: difference === 0n ? 'Cuadra' : 'Diferencia' };
}

interface BalanceRow extends ReturnType<typeof reconciliationBalance> {
  auxiliary: string;
  currency: string;
}

export function auxiliaryTotals(rows: BalanceRow[]) {
  const totals = new Map<string, { auxiliary: string; currency: string; subledger: bigint; ledger: bigint; missing: boolean; issues: number; count: number }>();
  for (const row of rows) {
    const key = JSON.stringify([row.auxiliary, row.currency]);
    const group = totals.get(key) ?? {
      auxiliary: row.auxiliary, currency: row.currency, subledger: 0n, ledger: 0n, missing: false, issues: 0, count: 0
    };
    group.subledger += moneyToMinor(row.subledger);
    if (row.ledger === null) group.missing = true;
    else group.ledger += moneyToMinor(row.ledger);
    if (row.difference !== '0.00') group.issues++;
    group.count++;
    totals.set(key, group);
  }
  return [...totals.values()].map(group => {
    const balance = reconciliationBalance(minorToMoneyText(group.subledger), group.missing ? null : minorToMoneyText(group.ledger));
    const status = group.issues ? 'Requiere revisión' : balance.status;
    return { rowType: 'Total', auxiliary: group.auxiliary, currency: group.currency, count: group.count,
      issues: group.issues, ...balance, status };
  });
}

export const auxiliaryControl = nativeReport('ACCOUNTING_AUXILIARY_CONTROL', 'accounting.export', async (db, req, input, day) => {
  const auth = authOf(req);
  const data = query.parse(input);
  if (assignedPortfolioOnly(req)) reportError(403, 'REPORT_PORTFOLIO_SCOPE', 'La conciliación requiere un alcance contable sin cartera asignada.');
  const cutoff = data.asOf ?? day;
  if (cutoff > day) reportError(422, 'REPORT_RANGE_INVALID', 'El corte no puede ser posterior al día operativo.');
  const from = data.from ?? `${cutoff.slice(0, 7)}-01`;
  if (from > cutoff) reportError(422, 'REPORT_RANGE_INVALID', 'La fecha inicial no puede ser posterior al corte.');
  const historical = cutoff < day;
  const scope = branchContextOf(req);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  if (scope.branchId && data.branchId && scope.branchId !== data.branchId) {
    reportError(403, 'BRANCH_ACCESS_DENIED', 'El filtro debe corresponder al contexto de sucursal activo.');
  }
  const branchId = scope.branchId ?? data.branchId ?? null;
  const all = scope.mode === 'ALL' && scope.canViewAll;
  if (!all && !branchId) reportError(403, 'BRANCH_ACCESS_DENIED', 'Selecciona una sucursal autorizada.');
  const currency = data.currency ?? null;
  const filter = { tenantId: auth.tenantId, currency, branchId };
  const notices = [
    historical
      ? 'El corte histórico incluye depósitos, Caja y Bóveda. En Préstamos se usa el mayor preservado con la cartera; para observaciones anteriores se identifica el mayor reconstruido. Ahorros muestra el saldo por acreditar según devengos, acreditaciones y compensaciones.'
      : 'Saldos al día operativo. La fecha inicial filtra el detalle de hechos contables.',
    'La diferencia es auxiliar menos mayor. Las filas sin cuenta de control conservan el importe del mayor indeterminado.',
    'Cada fila de saldo totaliza su cuenta de control autorizada por moneda. Los importes de hechos se muestran por separado.',
    'Una línea sin hecho vinculado puede corresponder a un asiento manual y requiere revisión.'
  ];
  const rows: Record<string, unknown>[] = [];
  const balances: (BalanceRow & Record<string, unknown>)[] = [];
  const scopedAccounts: { id: string; branchId: string; currency: string }[] = [];
  const canLoans = hasPermission(auth, 'loans.view');
  const canCash = hasPermission(auth, 'cash.view');
  const canSavings = hasPermission(auth, 'accounts.view');
  if (historical && (!all || !(canCash || canSavings || canLoans))) {
    reportError(422, 'REPORT_HISTORICAL_CUTOFF_UNAVAILABLE', 'El corte histórico exige el alcance de Todas las sucursales y permiso de al menos un auxiliar.');
  }
  if (canLoans && !historical) {
    for (const row of await loanReconciliation(db, filter)) {
      if (row.accountId) scopedAccounts.push({ id: row.accountId, branchId: row.branchId, currency: row.currency });
      balances.push({ rowType: 'Saldo', auxiliary: 'Préstamos · capital', branch: row.branchName, currency: row.currency,
        account: row.accountCode, day, ...reconciliationBalance(row.subledgerBalance, row.accountId ? row.ledgerBalance : null),
        href: '/contabilidad', hrefQuery: { tab: 'ESTADOS', estado: 'PORTFOLIO_SUBLEDGER' } });
    }
  }
  if (canCash && !historical) {
    for (const row of await cashReconciliation(db, filter)) {
      if (row.accountId) scopedAccounts.push({ id: row.accountId, branchId: row.branchId, currency: row.currency });
      balances.push({ rowType: 'Saldo', auxiliary: { VAULT: 'Bóveda', CASHIER: 'Caja · gavetas', OFFICER: 'Caja · oficiales' }[row.custody],
        branch: row.branchName, currency: row.currency, account: row.accountCode, day,
        ...reconciliationBalance(row.subledgerBalance, row.accountId ? row.ledgerBalance : null) });
    }
  }
  if (canLoans && historical && all) {
    const captured = await readHistoricalLoanControl(db, { ...filter, cutoff });
    for (const row of captured) {
      balances.push({ rowType: row.captured ? 'Auxiliar y mayor capturados' : 'Mayor reconstruido', auxiliary: 'Préstamos · capital expuesto',
        branch: row.branchName, day: cutoff, currency: row.currency, account: row.account,
        reference: row.observedAt, ...reconciliationBalance(row.subledger, row.ledger) });
    }
    if (!captured.length) notices.push('No hay saldos de cartera observados para el ámbito y corte elegidos.');
  }
  if (canCash && historical && all) {
    notices.push('En Bóveda se aplica la fecha local del reverso registrado. En gavetas y oficiales se usa la fecha del movimiento de denominaciones.');
    for (const row of await readHistoricalCashControl(db, { ...filter, cutoff })) {
      balances.push({ rowType: 'Saldo', auxiliary: { VAULT: 'Bóveda', CASHIER: 'Caja · gavetas', OFFICER: 'Caja · oficiales' }[row.custody],
        branch: row.branchName, currency: row.currency, day: cutoff,
        ...reconciliationBalance(row.subledger, row.ledger) });
    }
  }
  if (canSavings && all) {
    notices.push('Ahorros compara créditos menos débitos por sucursal de la cuenta y por sucursal de la línea del mayor. Una línea sin sucursal se identifica aparte.');
    const deposits = await readSavingsDepositControl(db, { ...filter, cutoff });
    for (const row of deposits) {
      balances.push({ rowType: 'Saldo', auxiliary: 'Ahorros · depósitos', branch: row.branchName ?? 'Sin sucursal acreditada',
        currency: row.currency, day: cutoff, account: 'CUSTOMER_DEPOSITS_LIABILITY',
        ...reconciliationBalance(row.subledger, row.ledger) });
    }
    const interests = await readSavingsInterestControl(db, { ...filter, cutoff });
    for (const row of interests) {
      balances.push({ rowType: 'Saldo', auxiliary: 'Ahorros · interés sin acreditar',
        branch: row.branchName ?? 'Sin sucursal acreditada', currency: row.currency, day: cutoff,
        account: 'CUSTOMER_SAVINGS_INTEREST_PAYABLE', ...reconciliationBalance(row.subledger, row.ledger) });
    }
    if (!historical && !branchId) {
      const savings = await depositsReconciliation(db, auth.tenantId);
      const inCurrency = (row: { currency: string }) => !currency || row.currency === currency;
      for (const row of savings.lines.filter(inCurrency)) {
        rows.push({ rowType: 'Control institucional de Ahorros', auxiliary: 'Ahorros · depósitos',
          branch: 'Institucional', currency: row.currency, day,
          account: 'CUSTOMER_DEPOSITS_LIABILITY', ...reconciliationBalance(row.subledger, row.generalLedger) });
      }
      for (const row of savings.interest?.byCurrency.filter(inCurrency) ?? []) {
        rows.push({ rowType: 'Control institucional de Ahorros', auxiliary: 'Ahorros · interés sin acreditar',
          branch: 'Institucional', currency: row.currency, day, account: 'CUSTOMER_SAVINGS_INTEREST_PAYABLE',
          ...reconciliationBalance(row.accruedNotCredited, row.payableBalance) });
      }
      if (!currency) {
        for (const [auxiliary, count] of Object.entries({
          'Depósitos': savings.unlinkedDeposits, 'Retiros': savings.unlinkedWithdrawals,
          'Reversos': savings.unlinkedReversals, 'Transferencias': savings.unlinkedTransfers,
          'Pagos de préstamos': savings.unlinkedLoanPayments
        })) rows.push({ rowType: 'Control institucional de Ahorros', auxiliary, count, status: 'Piezas sin correspondencia', day });
      }
    }
  } else if (canSavings) {
    notices.push('Selecciona Todas las sucursales para habilitar el control de Ahorros. Puedes acotar el resultado desde el filtro de sucursal.');
  }
  if (!canLoans || !canCash || !canSavings) notices.push('Se incluyen únicamente los auxiliares autorizados para esta sesión.');

  rows.unshift(...balances, ...auxiliaryTotals(balances).map(row => ({ ...row, day: cutoff })));

  if (!historical) {
    const result = await db.query(`
      WITH detail AS (
      SELECT 'Hecho contable' AS "rowType", e.id::text AS reference, e.business_date::text AS day, e.currency, e.amount::text, b.name AS branch,
             e.source_type AS auxiliary, e.operation_type AS operation, j.entry_number::text AS entry,
             CASE WHEN e.status='UNMAPPED' THEN 'Pendiente de contabilizar'
                  WHEN e.reversal_of_event_id IS NOT NULL THEN 'Reverso'
                  WHEN e.status='REVERSED' THEN 'Original reversado'
                  ELSE 'Sin asiento de origen visible' END AS status
      FROM accounting_events e
      JOIN branches b ON (b.tenant_id,b.id)=(e.tenant_id,e.branch_id)
      LEFT JOIN accounting_journal_entries j ON (j.tenant_id,j.id)=(e.tenant_id,e.journal_entry_id)
      WHERE e.tenant_id=$1 AND ($2::uuid IS NULL OR e.branch_id=$2) AND ($3::text IS NULL OR e.currency=$3)
        AND e.business_date BETWEEN $4::date AND $5::date
        AND (e.source_type = ANY($6::text[]) OR ($7::boolean AND left(e.source_type,17)='customer_account_'))
        AND (e.status IN ('UNMAPPED','REVERSED') OR e.reversal_of_event_id IS NOT NULL OR (e.status='POSTED' AND j.id IS NULL))
      UNION ALL
      SELECT 'Línea del mayor', l.id::text, j.operational_date::text, l.currency, l.amount::text, b.name,
             'Mayor', l.direction::text, j.entry_number::text, 'Sin hecho contable vinculado'
      FROM accounting_journal_lines l
      JOIN accounting_journal_entries j ON (j.tenant_id,j.id)=(l.tenant_id,l.entry_id)
      LEFT JOIN branches b ON (b.tenant_id,b.id)=(l.tenant_id,l.branch_id)
      WHERE l.tenant_id=$1 AND ($2::uuid IS NULL OR l.branch_id=$2) AND ($3::text IS NULL OR l.currency=$3)
        AND j.entry_kind='POSTING' AND j.operational_date BETWEEN $4::date AND $5::date
        AND (
          EXISTS (SELECT 1 FROM jsonb_to_recordset($8::jsonb) AS r(id uuid, "branchId" uuid, currency text)
                   WHERE r.id=l.account_id AND r."branchId"=l.branch_id AND r.currency=l.currency)
          OR ($9::boolean AND EXISTS (SELECT 1 FROM accounting_account_roles r
               WHERE r.tenant_id=l.tenant_id AND r.currency=l.currency AND r.account_id=l.account_id
                 AND r.role_code IN ('CUSTOMER_DEPOSITS_LIABILITY','CUSTOMER_SAVINGS_INTEREST_PAYABLE')))
        )
        AND NOT EXISTS (SELECT 1 FROM accounting_events e WHERE e.tenant_id=j.tenant_id AND e.journal_entry_id=j.id)
      )
      SELECT * FROM detail ORDER BY day DESC, reference LIMIT 2001`,
    [auth.tenantId, branchId, currency, from, day, [...(canLoans ? loanSources : []), ...(canCash ? cashSources : [])], canSavings, JSON.stringify(scopedAccounts), canSavings && all]);
    if (result.rows.length > 2000) reportError(422, 'REPORT_LIMIT', 'Acota el rango del detalle a 2.000 hechos contables.');
    rows.push(...result.rows);
  }
  return {
    definition: { title: 'Conciliación contable de auxiliares', description: 'Controles y hechos contables de los auxiliares autorizados.',
      columns, supportsDateRange: true },
    pdfPageFormat: 'A3_LANDSCAPE',
    period: { from, to: cutoff, operationalDate: day },
    filters: { Sucursal: branchId, Moneda: currency, Corte: cutoff },
    notices, rows
  };
});
