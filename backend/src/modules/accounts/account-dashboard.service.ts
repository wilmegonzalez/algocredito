import type { Request } from 'express';
import { z } from 'zod';
import { assertAuthorizedBranch } from '../branches/branch-access.service.js';
import { authOf, assignedPortfolioOnly } from '../../shared/http/request-helpers.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import { ACCOUNT_IN_PORTFOLIO_SQL } from './account-portfolio-scope.js';
import { accountActivityJoinSql } from './account-dormancy.js';
import { fail } from './account-gates.js';
import { accountsRepository as repository } from './accounts.repository.js';

/**
 * Panel de Cuentas de ahorro (2026-11-13): vista ejecutiva y operativa de solo lectura, propia del módulo.
 *
 * Todo se agrega en PostgreSQL sobre el subledger inmutable (162); no se carga ningún movimiento en el navegador.
 * Fecha de corte: `to`. El saldo es a esa fecha (saldo inicial = al cierre del día anterior a `from`); depósitos,
 * retiros, intereses y comisiones son movimientos acumulados dentro de [from, to] en su fecha operativa. Un reverso
 * es su propio movimiento en la fecha en que ocurrió (mismo criterio que el reporte de movimientos) y se presenta
 * aparte del bruto. Las transferencias internas nunca cuentan como captación ni como retiro: se informan aparte y,
 * con todo el alcance, se anulan entre sí. Solo hay movimientos confirmados; lo pendiente (solicitudes, depósitos
 * bancarios en tránsito, intereses devengados sin acreditar) se informa en bloques propios y nunca en el saldo.
 * Cada moneda tiene su propio bloque: nunca se suman monedas distintas.
 *
 * Alcance: empresa y sucursal por RLS (`customer_accounts`), sucursal pedida validada con `assertAuthorizedBranch`
 * (403 fuera de alcance) y cartera asignada con la misma condición que el listado. Los conteos de estado
 * (activas, suspendidas, inactivas) son el estado actual de las cuentas; no se reconstruyen históricamente.
 */
export const ACCOUNT_DASHBOARD_MAX_DAYS = 366;

export const accountDashboardSchema = z.object({
  from: z.string().date(),
  to: z.string().date(),
  productId: z.string().guid('Invalid uuid').optional(),
  branchId: z.string().guid('Invalid uuid').optional(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Moneda inválida.').optional()
}).strict();
type Filters = z.infer<typeof accountDashboardSchema>;

/** Depósitos de captación: efectivo, transferencia bancaria y cheque confirmados. */
const DEPOSIT_TYPES = `'CASH_DEPOSIT','BANK_TRANSFER_IN','CHECK_DEPOSIT'`;
const LOAN_TYPES = `'LOAN_PAYMENT','LOAN_PRINCIPAL_PAYMENT'`;

const cents = (value: string | null) => {
  if (!value) return 0n;
  const [whole = '0', fraction = ''] = value.replace('-', '').split('.');
  const amount = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
  return value.startsWith('-') ? -amount : amount;
};
const text = (value: bigint) => {
  const negative = value < 0n, abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};

type Bucket = 'day' | 'week' | 'month';
const DAY = 86_400_000;
const asDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);
/** Inicio del tramo (lunes para semana, día 1 para mes) como en `date_trunc` de PostgreSQL. */
function bucketStart(date: string, bucket: Bucket) {
  const d = asDate(date);
  if (bucket === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  if (bucket === 'month') d.setUTCDate(1);
  return iso(d);
}
function nextBucket(start: string, bucket: Bucket) {
  const d = asDate(start);
  if (bucket === 'day') d.setUTCDate(d.getUTCDate() + 1);
  else if (bucket === 'week') d.setUTCDate(d.getUTCDate() + 7);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return iso(d);
}
export function bucketFor(from: string, to: string): Bucket {
  const days = (asDate(to).getTime() - asDate(from).getTime()) / DAY + 1;
  return days <= 62 ? 'day' : days <= 183 ? 'week' : 'month';
}

/** Cuentas del alcance con los filtros: devuelve la condición y los valores base ($1 = empresa). */
function scope(req: Request, filters: Filters) {
  const auth = authOf(req);
  if (filters.branchId) assertAuthorizedBranch(req, filters.branchId);
  const values: unknown[] = [auth.tenantId];
  const where = ['a.tenant_id=$1'];
  if (filters.productId) { values.push(filters.productId); where.push(`a.product_id=$${values.length}`); }
  if (filters.branchId) { values.push(filters.branchId); where.push(`a.branch_id=$${values.length}`); }
  if (filters.currency) { values.push(filters.currency); where.push(`a.currency=$${values.length}`); }
  if (assignedPortfolioOnly(req)) { values.push(auth.userId); where.push(ACCOUNT_IN_PORTFOLIO_SQL('a', `$${values.length}`)); }
  return { condition: where.join(' AND '), values };
}
const bind = (values: unknown[], value: unknown) => { values.push(value); return `$${values.length}`; };

interface AggRow {
  currency: string; product_id: string | null; branch_id: string | null; gp: number; gb: number; accounts: number; funded: number;
  new_accounts: number; opening: string; closing: string; deposits: string; deposit_reversals: string; withdrawals: string;
  withdrawal_reversals: string; transfers: string; loans: string; interest_credited: string; interest_reversed: string;
  fee_charged: string; fee_refunded: string; net: string;
}

export async function accountDashboard(req: Request) {
  const auth = authOf(req), filters = accountDashboardSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const org = await client.query<{ timezone: string }>('SELECT timezone FROM organizations WHERE id=$1', [auth.tenantId]);
    if (!org.rows[0]) fail(404, 'TENANT_NOT_FOUND', 'Empresa no encontrada.');
    const today = dateInTimeZone(new Date(), org.rows[0].timezone);
    if (filters.from > filters.to) fail(422, 'ACCOUNT_DASHBOARD_PERIOD_INVALID', 'La fecha inicial debe ser anterior o igual a la final.');
    if (filters.to > today) fail(422, 'ACCOUNT_DASHBOARD_PERIOD_FUTURE', 'El período no puede terminar después de hoy (fecha de la empresa).');
    const days = (asDate(filters.to).getTime() - asDate(filters.from).getTime()) / DAY + 1;
    if (days > ACCOUNT_DASHBOARD_MAX_DAYS) {
      fail(422, 'ACCOUNT_DASHBOARD_PERIOD_TOO_LONG', `El período no puede superar ${ACCOUNT_DASHBOARD_MAX_DAYS} días.`);
    }
    const bucket = bucketFor(filters.from, filters.to);

    // 1) Una pasada por el subledger: una fila por cuenta con todas sus magnitudes, agregada por moneda, producto y sucursal.
    const base = scope(req, filters);
    const aValues = [...base.values];
    const pFrom = bind(aValues, filters.from), pTo = bind(aValues, filters.to);
    const signed = `CASE WHEN m.direction='CREDIT' THEN m.amount ELSE -m.amount END`;
    const inPeriod = `m.operational_date BETWEEN ${pFrom}::date AND ${pTo}::date`;
    const aggregated = await client.query<AggRow>(`
      WITH scope AS (
        SELECT a.id, a.currency, a.product_id, a.branch_id, (a.activated_at AT TIME ZONE o.timezone)::date AS activated_on
          FROM customer_accounts a JOIN organizations o ON o.id=a.tenant_id
         WHERE ${base.condition} AND a.activated_at IS NOT NULL AND (a.activated_at AT TIME ZONE o.timezone)::date <= ${pTo}::date),
      per_account AS (
        SELECT s.id, s.currency, s.product_id, s.branch_id, s.activated_on,
          COALESCE(sum(${signed}) FILTER (WHERE m.operational_date < ${pFrom}::date), 0) AS opening,
          COALESCE(sum(${signed}), 0) AS closing,
          COALESCE(sum(m.amount) FILTER (WHERE ${inPeriod} AND m.reversal_of IS NULL AND m.movement_type IN (${DEPOSIT_TYPES})), 0) AS deposits,
          COALESCE(sum(m.amount) FILTER (WHERE ${inPeriod} AND m.reversal_of IS NOT NULL AND m.movement_type IN (${DEPOSIT_TYPES})), 0) AS deposit_reversals,
          COALESCE(sum(m.amount) FILTER (WHERE ${inPeriod} AND m.reversal_of IS NULL AND m.movement_type='CASH_WITHDRAWAL'), 0) AS withdrawals,
          COALESCE(sum(m.amount) FILTER (WHERE ${inPeriod} AND m.reversal_of IS NOT NULL AND m.movement_type='CASH_WITHDRAWAL'), 0) AS withdrawal_reversals,
          COALESCE(sum(${signed}) FILTER (WHERE ${inPeriod} AND m.movement_type IN ('TRANSFER_IN','TRANSFER_OUT')), 0) AS transfers,
          COALESCE(sum(${signed}) FILTER (WHERE ${inPeriod} AND m.movement_type IN (${LOAN_TYPES})), 0) AS loans,
          COALESCE(sum(m.amount) FILTER (WHERE ${inPeriod} AND m.reversal_of IS NULL AND m.movement_type='INTEREST_CREDIT'), 0) AS interest_credited,
          COALESCE(sum(m.amount) FILTER (WHERE ${inPeriod} AND m.reversal_of IS NOT NULL AND m.movement_type='INTEREST_CREDIT'), 0) AS interest_reversed,
          COALESCE(sum(m.amount) FILTER (WHERE ${inPeriod} AND m.reversal_of IS NULL AND m.movement_type='FEE_DEBIT'), 0) AS fee_charged,
          COALESCE(sum(m.amount) FILTER (WHERE ${inPeriod} AND m.reversal_of IS NOT NULL AND m.movement_type='FEE_DEBIT'), 0) AS fee_refunded,
          COALESCE(sum(${signed}) FILTER (WHERE ${inPeriod}), 0) AS net
        FROM scope s
        LEFT JOIN customer_account_movements m ON m.tenant_id=$1 AND m.account_id=s.id AND m.operational_date <= ${pTo}::date
        GROUP BY s.id, s.currency, s.product_id, s.branch_id, s.activated_on)
      SELECT currency, product_id, branch_id, GROUPING(product_id)::int AS gp, GROUPING(branch_id)::int AS gb,
        count(*)::int AS accounts, count(*) FILTER (WHERE closing > 0)::int AS funded,
        count(*) FILTER (WHERE activated_on BETWEEN ${pFrom}::date AND ${pTo}::date)::int AS new_accounts,
        sum(opening)::numeric(20,2)::text AS opening, sum(closing)::numeric(20,2)::text AS closing,
        sum(deposits)::numeric(20,2)::text AS deposits, sum(deposit_reversals)::numeric(20,2)::text AS deposit_reversals,
        sum(withdrawals)::numeric(20,2)::text AS withdrawals, sum(withdrawal_reversals)::numeric(20,2)::text AS withdrawal_reversals,
        sum(transfers)::numeric(20,2)::text AS transfers, sum(loans)::numeric(20,2)::text AS loans,
        sum(interest_credited)::numeric(20,2)::text AS interest_credited, sum(interest_reversed)::numeric(20,2)::text AS interest_reversed,
        sum(fee_charged)::numeric(20,2)::text AS fee_charged, sum(fee_refunded)::numeric(20,2)::text AS fee_refunded,
        sum(net)::numeric(20,2)::text AS net
      FROM per_account
      GROUP BY GROUPING SETS ((currency), (currency, product_id), (currency, branch_id))`, aValues);

    // 2) Serie por tramo (día, semana o mes): una agregación por tramo y moneda.
    const sValues = [...base.values];
    const sFrom = bind(sValues, filters.from), sTo = bind(sValues, filters.to);
    const sSigned = signed;
    const sPeriod = `m.operational_date BETWEEN ${sFrom}::date AND ${sTo}::date`;
    const seriesRows = await client.query<{ bucket: string; currency: string; deposits: string; withdrawals: string; net: string; reversals: string }>(`
      SELECT date_trunc('${bucket}', m.operational_date)::date::text AS bucket, a.currency,
        COALESCE(sum(m.amount) FILTER (WHERE m.reversal_of IS NULL AND m.movement_type IN (${DEPOSIT_TYPES})), 0)::numeric(20,2)::text AS deposits,
        COALESCE(sum(m.amount) FILTER (WHERE m.reversal_of IS NULL AND m.movement_type='CASH_WITHDRAWAL'), 0)::numeric(20,2)::text AS withdrawals,
        COALESCE(sum(m.amount) FILTER (WHERE m.reversal_of IS NOT NULL AND m.movement_type IN (${DEPOSIT_TYPES},'CASH_WITHDRAWAL')), 0)::numeric(20,2)::text AS reversals,
        COALESCE(sum(${sSigned}), 0)::numeric(20,2)::text AS net
      FROM customer_account_movements m
      JOIN customer_accounts a ON a.tenant_id=m.tenant_id AND a.id=m.account_id
      WHERE ${base.condition} AND m.tenant_id=$1 AND a.activated_at IS NOT NULL AND ${sPeriod}
      GROUP BY 1, 2`, sValues);
    // Captación neta por tramo: depósitos − reversos de depósito − (retiros − reversos de retiro); se calcula aparte
    // para no confundir el neto de todos los tipos (saldo) con el de captación.
    const netCaptureRows = await client.query<{ bucket: string; currency: string; capture: string }>(`
      SELECT date_trunc('${bucket}', m.operational_date)::date::text AS bucket, a.currency,
        COALESCE(sum(${sSigned}) FILTER (WHERE m.movement_type IN (${DEPOSIT_TYPES},'CASH_WITHDRAWAL')), 0)::numeric(20,2)::text AS capture
      FROM customer_account_movements m
      JOIN customer_accounts a ON a.tenant_id=m.tenant_id AND a.id=m.account_id
      WHERE ${base.condition} AND m.tenant_id=$1 AND a.activated_at IS NOT NULL AND ${sPeriod}
      GROUP BY 1, 2`, sValues);
    const openingsValues = [...base.values];
    const oFrom = bind(openingsValues, filters.from), oTo = bind(openingsValues, filters.to);
    const openings = await client.query<{ bucket: string; currency: string; count: number }>(`
      SELECT date_trunc('${bucket}', (a.activated_at AT TIME ZONE o.timezone)::date)::date::text AS bucket, a.currency, count(*)::int AS count
        FROM customer_accounts a JOIN organizations o ON o.id=a.tenant_id
       WHERE ${base.condition} AND a.activated_at IS NOT NULL
         AND (a.activated_at AT TIME ZONE o.timezone)::date BETWEEN ${oFrom}::date AND ${oTo}::date
       GROUP BY 1, 2`, openingsValues);

    // 3) Estado actual de las cuentas y operaciones pendientes (nunca entran en saldos ni en movimientos).
    const stateValues = [...base.values];
    const states = await client.query<{ currency: string; active: number; suspended: number; pending: number; dormant: number; approaching: number }>(`
      SELECT a.currency, count(*) FILTER (WHERE a.status='ACTIVE')::int AS active,
        count(*) FILTER (WHERE a.status='SUSPENDED')::int AS suspended,
        count(*) FILTER (WHERE a.status='PENDING_APPROVAL')::int AS pending,
        count(*) FILTER (WHERE activity.state='DORMANT')::int AS dormant,
        count(*) FILTER (WHERE activity.state='APPROACHING')::int AS approaching
      FROM customer_accounts a
      JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
      ${accountActivityJoinSql('a', 'v')}
      WHERE ${base.condition} GROUP BY a.currency`, stateValues);
    const pendingWithdrawals = await client.query<{ currency: string; count: number; amount: string }>(`
      SELECT w.currency, count(*)::int AS count, COALESCE(sum(w.amount),0)::numeric(20,2)::text AS amount
        FROM customer_account_withdrawals w JOIN customer_accounts a ON a.tenant_id=w.tenant_id AND a.id=w.account_id
       WHERE ${base.condition} AND w.status IN ('PENDING_APPROVAL','APPROVED') GROUP BY w.currency`, [...base.values]);
    const pendingTransfers = await client.query<{ currency: string; count: number; amount: string }>(`
      SELECT a.currency, count(*)::int AS count, COALESCE(sum(t.amount),0)::numeric(20,2)::text AS amount
        FROM customer_account_transfers t JOIN customer_accounts a ON a.tenant_id=t.tenant_id AND a.id=t.origin_account_id
       WHERE ${base.condition} AND t.status IN ('PENDING','PROCESSING') GROUP BY a.currency`, [...base.values]);
    const inTransit = await client.query<{ currency: string; count: number; amount: string }>(`
      SELECT d.currency, count(*)::int AS count, COALESCE(sum(d.amount),0)::numeric(20,2)::text AS amount
        FROM customer_account_bank_deposits d JOIN customer_accounts a ON a.tenant_id=d.tenant_id AND a.id=d.account_id
       WHERE ${base.condition} AND d.status='RECEIVED' GROUP BY d.currency`, [...base.values]);
    const accrued = await client.query<{ currency: string; amount: string }>(`
      SELECT a.currency, COALESCE(sum(x.amount),0)::numeric(20,2)::text AS amount
        FROM customer_account_interest_accruals x JOIN customer_accounts a ON a.tenant_id=x.tenant_id AND a.id=x.account_id
       WHERE ${base.condition} AND x.status='ACCRUED' GROUP BY a.currency`, [...base.values]);

    // 4) Nombres de producto y sucursal (consulta pequeña por identificadores ya agregados).
    const productIds = [...new Set(aggregated.rows.map(row => row.product_id).filter((id): id is string => !!id))];
    const branchIds = [...new Set(aggregated.rows.map(row => row.branch_id).filter((id): id is string => !!id))];
    const products = productIds.length ? await client.query<{ id: string; code: string; name: string | null }>(
      `SELECT p.id, p.code, v.name FROM account_products p
         LEFT JOIN account_product_versions v ON v.tenant_id=p.tenant_id AND v.product_id=p.id AND v.version=p.current_version
        WHERE p.tenant_id=$1 AND p.id = ANY($2::uuid[])`, [auth.tenantId, productIds]) : { rows: [] };
    const branches = branchIds.length ? await client.query<{ id: string; name: string }>(
      'SELECT id, name FROM branches WHERE tenant_id=$1 AND id = ANY($2::uuid[])', [auth.tenantId, branchIds]) : { rows: [] };
    const productName = new Map(products.rows.map(row => [row.id, row.name || row.code]));
    const branchName = new Map(branches.rows.map(row => [row.id, row.name]));

    const currencies = [...new Set([...aggregated.rows.map(row => row.currency), ...states.rows.map(row => row.currency)])].sort();
    const by = <T extends { currency: string }>(rows: T[], currency: string) => rows.find(row => row.currency === currency);

    const blocks = currencies.map(currency => {
      const rows = aggregated.rows.filter(row => row.currency === currency);
      const total = rows.find(row => row.gp === 1 && row.gb === 1);
      const metrics = (row: AggRow | undefined) => {
        const deposits = cents(row?.deposits ?? null), depositReversals = cents(row?.deposit_reversals ?? null);
        const withdrawals = cents(row?.withdrawals ?? null), withdrawalReversals = cents(row?.withdrawal_reversals ?? null);
        return { deposits, depositReversals, withdrawals, withdrawalReversals,
          netCapture: deposits - depositReversals - (withdrawals - withdrawalReversals) };
      };
      const t = metrics(total);
      const opening = cents(total?.opening ?? null), closing = cents(total?.closing ?? null);
      const transfers = cents(total?.transfers ?? null), loans = cents(total?.loans ?? null);
      const interestCredited = cents(total?.interest_credited ?? null), interestReversed = cents(total?.interest_reversed ?? null);
      const feeCharged = cents(total?.fee_charged ?? null), feeRefunded = cents(total?.fee_refunded ?? null);
      const interestNet = interestCredited - interestReversed, feesNet = feeRefunded - feeCharged;
      const periodNet = cents(total?.net ?? null);
      const other = periodNet - t.netCapture - transfers - loans - interestNet - feesNet;
      const state = by(states.rows, currency);

      // Serie continua: todos los tramos del período, con ceros donde no hubo movimientos.
      const byBucket = (list: Array<{ bucket: string; currency: string }>) =>
        new Map(list.filter(row => row.currency === currency).map(row => [row.bucket, row]));
      const mv = byBucket(seriesRows.rows), cap = byBucket(netCaptureRows.rows), opn = byBucket(openings.rows);
      const series: Array<Record<string, string | number>> = [];
      let running = opening;
      for (let start = bucketStart(filters.from, bucket); start <= filters.to; start = nextBucket(start, bucket)) {
        const row = mv.get(start) as { deposits: string; withdrawals: string; reversals: string; net: string } | undefined;
        const capture = (cap.get(start) as { capture: string } | undefined)?.capture ?? '0.00';
        running += cents(row?.net ?? null);
        const end = nextBucket(start, bucket);
        series.push({ start: start < filters.from ? filters.from : start, end: iso(new Date(Math.min(asDate(end).getTime() - DAY, asDate(filters.to).getTime()))),
          deposits: row?.deposits ?? '0.00', withdrawals: row?.withdrawals ?? '0.00', reversals: row?.reversals ?? '0.00',
          netCapture: capture, balance: text(running), newAccounts: (opn.get(start) as { count: number } | undefined)?.count ?? 0 });
      }

      const dimension = (kind: 'product' | 'branch') => rows
        .filter(row => kind === 'product' ? row.gp === 0 && row.gb === 1 : row.gb === 0 && row.gp === 1)
        .map(row => {
          const m = metrics(row), id = (kind === 'product' ? row.product_id : row.branch_id)!;
          return { id, name: (kind === 'product' ? productName.get(id) : branchName.get(id)) ?? '—', accounts: row.accounts,
            fundedAccounts: row.funded, newAccounts: row.new_accounts, balance: row.closing, deposits: text(m.deposits),
            withdrawals: text(m.withdrawals), netCapture: text(m.netCapture) };
        })
        .sort((a, b) => Number(cents(b.balance) - cents(a.balance)) || a.name.localeCompare(b.name));

      const pw = by(pendingWithdrawals.rows, currency), pt = by(pendingTransfers.rows, currency), it = by(inTransit.rows, currency);
      return {
        currency,
        balance: { opening: text(opening), closing: text(closing), change: text(closing - opening) },
        accounts: { total: total?.accounts ?? 0, funded: total?.funded ?? 0, active: state?.active ?? 0, suspended: state?.suspended ?? 0,
          pendingApproval: state?.pending ?? 0, dormant: state?.dormant ?? 0, approachingDormancy: state?.approaching ?? 0,
          opened: total?.new_accounts ?? 0 },
        period: { deposits: text(t.deposits), depositReversals: text(t.depositReversals), withdrawals: text(t.withdrawals),
          withdrawalReversals: text(t.withdrawalReversals), netCapture: text(t.netCapture) },
        interest: { credited: text(interestCredited), reversed: text(interestReversed), netCredited: text(interestNet),
          accruedPending: by(accrued.rows, currency)?.amount ?? '0.00' },
        fees: { charged: text(feeCharged), refunded: text(feeRefunded), netCharged: text(feeCharged - feeRefunded) },
        // Puente del saldo: saldo inicial + cada grupo de movimientos = saldo final.
        bridge: { opening: text(opening), captureNet: text(t.netCapture), transfers: text(transfers), loanPayments: text(loans),
          interest: text(interestNet), fees: text(feesNet), other: text(other), closing: text(closing) },
        pending: {
          withdrawals: { count: pw?.count ?? 0, amount: pw?.amount ?? '0.00' },
          transfers: { count: pt?.count ?? 0, amount: pt?.amount ?? '0.00' },
          bankDepositsInTransit: { count: it?.count ?? 0, amount: it?.amount ?? '0.00' }
        },
        series, byProduct: dimension('product'), byBranch: dimension('branch')
      };
    });
    return { from: filters.from, to: filters.to, asOf: today, bucket, currencies, blocks };
  });
}
