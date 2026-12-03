import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assertAuthorizedBranch } from '../branches/branch-access.service.js';
import { authOf, assignedPortfolioOnly } from '../../shared/http/request-helpers.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import { audit } from '../../shared/utils.js';
import { toCsv, type ExportColumn } from '../exports/export-catalog.js';
import { ACCOUNT_IN_PORTFOLIO_SQL } from './account-portfolio-scope.js';
import { fail } from './account-gates.js';
import { accountsRepository as repository } from './accounts.repository.js';
import { movementConcept, movementKind, referencesOf, type MovementKind } from './account-statement.rules.js';

/**
 * Reporte de movimientos de cuentas por período (2026-11-10, decisión del propietario: resumen y detalle; los reversos
 * como evento propio). Solo lectura del subledger (162): cada movimiento cuenta en su fecha operativa, y un reverso es
 * su propio movimiento en la fecha en que ocurrió, así lo de un mes ya cerrado no cambia (mismo criterio que el reporte
 * de movimientos de Caja, REP-06). El tipo y el concepto se clasifican con las mismas reglas del estado de cuenta.
 *
 * Alcance: empresa por RLS, sucursal por la RLS de `customer_accounts` (el JOIN deja fuera las cuentas que no se ven)
 * y cartera asignada con la misma condición que el listado. El titular solo sale en el archivo con `clients.view`;
 * la nota libre del operador nunca sale.
 */
export const ACCOUNT_MOVEMENTS_MAX_DAYS = 366;
export const ACCOUNT_MOVEMENTS_EXPORT_MAX_ROWS = 10_000;

const isoDate = z.string().date();
/**
 * Filtros de cuenta (2026-11-10, reporte consolidado): producto, sucursal, cuenta (número exacto) y moneda. Se aplican
 * igual al resumen, al detalle y al archivo, así el saldo inicial + neto = saldo final del resumen sigue valiendo.
 */
const accountFilters = {
  from: isoDate,
  to: isoDate,
  productId: z.string().guid('Invalid uuid').optional(),
  branchId: z.string().guid('Invalid uuid').optional(),
  account: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9-]+$/, 'Número de cuenta inválido.').optional(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Moneda inválida.').optional()
};
export const accountMovementsReportSchema = z.object(accountFilters).strict();
/**
 * Movimiento: tipo del catálogo del subledger y estado. ORIGINAL = sin corrección registrada; REVERSED = original con
 * su reverso ya registrado (en cualquier fecha hasta hoy); CORRECTION = el propio reverso o compensación. Como en el
 * estado de cuenta, solo acotan el detalle y el archivo, nunca el resumen.
 */
export const MOVEMENT_STATES = ['ORIGINAL', 'REVERSED', 'CORRECTION'] as const;
const movementFilters = {
  type: z.string().regex(/^[A-Z][A-Z0-9_]{2,31}$/, 'Tipo de movimiento inválido.').optional(),
  state: z.enum(MOVEMENT_STATES).optional()
};
export const accountMovementsExportSchema = z.object({ ...accountFilters, ...movementFilters }).strict();
export const accountMovementsDetailSchema = z.object({
  ...accountFilters, ...movementFilters,
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(25)
}).strict();
type Filters = z.infer<typeof accountMovementsReportSchema>;
type MovementFilters = Filters & { type?: string; state?: typeof MOVEMENT_STATES[number] };

/** Orden fijo de los grupos del resumen: cada operación seguida de su reverso. */
const GROUP_ORDER = ['DEPOSIT', 'DEPOSIT_REVERSAL', 'WITHDRAWAL', 'WITHDRAWAL_REVERSAL', 'TRANSFER_IN', 'TRANSFER_IN_REVERSAL',
  'TRANSFER_OUT', 'TRANSFER_OUT_REVERSAL', 'LOAN_PAYMENT', 'LOAN_PAYMENT:AUTO', 'LOAN_PRINCIPAL_PAYMENT', 'LOAN_PAYMENT_REVERSAL',
  'INTEREST_CREDIT', 'INTEREST_REVERSAL', 'FEE_CHARGE', 'FEE_REFUND', 'BANK_TRANSFER_IN', 'CHECK_DEPOSIT', 'BANK_DEPOSIT_REVERSAL',
  'COMPENSATION', 'OTHER'];
const REVERSAL_KINDS = new Set<MovementKind>(['DEPOSIT_REVERSAL', 'WITHDRAWAL_REVERSAL', 'TRANSFER_IN_REVERSAL',
  'TRANSFER_OUT_REVERSAL', 'LOAN_PAYMENT_REVERSAL', 'INTEREST_REVERSAL', 'FEE_REFUND', 'BANK_DEPOSIT_REVERSAL', 'COMPENSATION']);

const cents = (value: string) => {
  const [whole = '0', fraction = ''] = value.replace('-', '').split('.');
  const amount = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
  return value.startsWith('-') ? -amount : amount;
};
const text = (value: bigint) => {
  const negative = value < 0n, abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};

async function period(client: PoolClient, tenantId: string, filters: Filters) {
  const org = await client.query<{ timezone: string }>('SELECT timezone FROM organizations WHERE id=$1', [tenantId]);
  if (!org.rows[0]) fail(404, 'TENANT_NOT_FOUND', 'Empresa no encontrada.');
  const today = dateInTimeZone(new Date(), org.rows[0].timezone);
  if (filters.from > filters.to) fail(422, 'ACCOUNT_MOVEMENTS_PERIOD_INVALID', 'La fecha inicial debe ser anterior o igual a la final.');
  if (filters.to > today) fail(422, 'ACCOUNT_MOVEMENTS_PERIOD_FUTURE', 'El período no puede terminar después de hoy (fecha de la empresa).');
  const days = (Date.parse(`${filters.to}T00:00:00Z`) - Date.parse(`${filters.from}T00:00:00Z`)) / 86_400_000 + 1;
  if (days > ACCOUNT_MOVEMENTS_MAX_DAYS) {
    fail(422, 'ACCOUNT_MOVEMENTS_PERIOD_TOO_LONG', `El período no puede superar ${ACCOUNT_MOVEMENTS_MAX_DAYS} días.`);
  }
}

/**
 * Cuentas del alcance de quien consulta (empresa, sucursal por RLS y cartera) con los filtros de cuenta. Una sucursal
 * pedida fuera del alcance responde 403, como en el resto de reportes; la RLS de `customer_accounts` sigue aplicando.
 */
function movementScope(req: Request, filters: Filters) {
  const auth = authOf(req);
  if (filters.branchId) assertAuthorizedBranch(req, filters.branchId);
  return { tenantId: auth.tenantId, userId: auth.userId, assignedOnly: assignedPortfolioOnly(req) };
}

type MovementScope = ReturnType<typeof movementScope>;

function accountScope(scope: MovementScope, filters: Filters) {
  const where = ['a.tenant_id=$1'];
  const values: unknown[] = [scope.tenantId, filters.from, filters.to];
  if (filters.productId) { values.push(filters.productId); where.push(`a.product_id=$${values.length}`); }
  if (filters.branchId) { values.push(filters.branchId); where.push(`a.branch_id=$${values.length}`); }
  if (filters.account) { values.push(filters.account.toUpperCase()); where.push(`upper(a.account_number)=$${values.length}`); }
  if (filters.currency) { values.push(filters.currency); where.push(`a.currency=$${values.length}`); }
  if (scope.assignedOnly) { values.push(scope.userId); where.push(ACCOUNT_IN_PORTFOLIO_SQL('a', `$${values.length}`)); }
  return { condition: where.join(' AND '), values };
}

/**
 * Movimientos del período con saldo posterior por cuenta, enlace al original o a su reverso y la entrega de un cierre
 * (187). El saldo posterior se calcula sobre todos los movimientos de la cuenta en el período (saldo al cierre del día
 * anterior + acumulado), y después se aplican el tipo y el estado: filtrar no cambia el saldo de una fila.
 */
function movementQuery(scope: MovementScope, filters: MovementFilters) {
  const { condition, values } = accountScope(scope, filters);
  const outer: string[] = [];
  if (filters.type) { values.push(filters.type); outer.push(`m.movement_type=$${values.length}`); }
  if (filters.state === 'ORIGINAL') outer.push('m.reversal_of IS NULL AND reversed.id IS NULL');
  if (filters.state === 'REVERSED') outer.push('m.reversal_of IS NULL AND reversed.id IS NOT NULL');
  if (filters.state === 'CORRECTION') outer.push('m.reversal_of IS NOT NULL');
  const ctes = `WITH period AS (SELECT m.* FROM customer_account_movements m
        JOIN customer_accounts a ON a.tenant_id=m.tenant_id AND a.id=m.account_id
        WHERE ${condition} AND m.tenant_id=$1 AND m.operational_date BETWEEN $2::date AND $3::date),
      openings AS (SELECT account_id, customer_account_ledger_balance_162($1, account_id, $2::date - 1) AS value
        FROM (SELECT DISTINCT account_id FROM period) d),
      running AS (SELECT p.*, (op.value + sum(CASE WHEN p.direction='CREDIT' THEN p.amount ELSE -p.amount END)
          OVER (PARTITION BY p.account_id ORDER BY p.operational_date, p.sequence ROWS UNBOUNDED PRECEDING))::numeric(20,2) AS balance_after
        FROM period p JOIN openings op ON op.account_id=p.account_id)`;
  const where = outer.length ? `WHERE ${outer.join(' AND ')}` : '';
  /** La misma consulta con otras columnas: conteo, detalle o archivo. */
  const build = (columns: string, joins = '', tail = '') => `${ctes}
    SELECT ${columns}
      FROM running m
      LEFT JOIN customer_account_movements reversed ON reversed.tenant_id=m.tenant_id AND reversed.reversal_of=m.id
      ${joins}
      ${where} ${tail}`;
  return { build, values };
}

const DETAIL_COLUMNS = `m.id, m.account_id AS "accountId", m.operational_date::text AS "operationalDate",
        to_char(m.recorded_at AT TIME ZONE o.timezone, 'YYYY-MM-DD HH24:MI') AS "recordedAt",
        a.account_number AS "accountNumber", c.first_name AS "firstName", c.last_name AS "lastName",
        v.name AS product, b.name AS branch, m.movement_type AS "movementType", t.label AS "typeLabel", m.direction,
        m.amount::text AS amount, m.currency, m.balance_after::text AS "balanceAfter",
        m.document_references AS "references", m.reversal_of AS "reversalOf",
        original.document_references AS "originalReferences", original.operational_date::text AS "originalDate",
        reversed.document_references AS "reversedReferences", reversed.operational_date::text AS "reversedDate",
        closing.id IS NOT NULL AS closing`;
const DETAIL_JOINS = `
      JOIN customer_accounts a ON a.tenant_id=m.tenant_id AND a.id=m.account_id
      JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
      JOIN branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
      JOIN account_movement_types t ON t.code=m.movement_type
      JOIN organizations o ON o.id=m.tenant_id
      LEFT JOIN customer_account_parties holder ON holder.tenant_id=a.tenant_id AND holder.account_id=a.id
        AND holder.role='PRIMARY_HOLDER' AND holder.valid_until IS NULL
      LEFT JOIN clients c ON c.tenant_id=holder.tenant_id AND c.id=holder.client_id
      LEFT JOIN customer_account_movements original ON original.tenant_id=m.tenant_id AND original.id=m.reversal_of
      LEFT JOIN LATERAL (SELECT k.id FROM customer_account_closings k
          LEFT JOIN customer_account_withdrawals w ON w.tenant_id=k.tenant_id AND w.id=k.withdrawal_id
          LEFT JOIN customer_account_transfers tr ON tr.tenant_id=k.tenant_id AND tr.id=k.transfer_id
         WHERE k.tenant_id=m.tenant_id AND k.account_id=m.account_id AND k.status='COMPLETED'
           AND (w.account_movement_id=m.id OR tr.debit_movement_id=m.id) LIMIT 1) closing ON true`;
const DETAIL_ORDER = 'ORDER BY m.operational_date, a.account_number NULLS LAST, m.sequence, m.id';

interface DetailRow { id: string; accountId: string; operationalDate: string; recordedAt: string; accountNumber: string | null;
  firstName: string | null; lastName: string | null; product: string; branch: string; movementType: string; typeLabel: string;
  direction: string; amount: string; currency: string; balanceAfter: string; references: unknown; reversalOf: string | null;
  originalReferences: unknown; originalDate: string | null; reversedReferences: unknown; reversedDate: string | null; closing: boolean }

/** Una fila presentable: concepto con las reglas del estado de cuenta, estado y referencias; titular solo con permiso. */
function present(row: DetailRow, names: boolean) {
  const kind = movementKind(row.movementType, row.direction, row.reversalOf);
  const refs = referencesOf(row.references);
  const state: typeof MOVEMENT_STATES[number] = row.reversalOf ? 'CORRECTION' : row.reversedDate ? 'REVERSED' : 'ORIGINAL';
  return {
    id: row.id, accountId: row.accountId, operationalDate: row.operationalDate, recordedAt: row.recordedAt,
    accountNumber: row.accountNumber, holderName: names ? `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim() || null : null,
    product: row.product, branch: row.branch, movementType: row.movementType, kind,
    concept: movementConcept(kind, row.typeLabel, row.references) + (row.closing ? ' · cierre de cuenta' : ''),
    direction: row.direction, amount: row.amount, currency: row.currency, balanceAfter: row.balanceAfter, state,
    closing: row.closing, voucher: refs.voucher, cashOperation: refs.cashOperation, counterpart: refs.counterpart,
    loan: [refs.loanNumber, refs.loanReceipt].filter(Boolean).join(' · ') || null,
    correctsVoucher: row.reversalOf ? referencesOf(row.originalReferences).voucher : null,
    correctsDate: row.reversalOf ? row.originalDate : null,
    reversedByVoucher: row.reversedDate ? referencesOf(row.reversedReferences).voucher : null,
    reversedOn: row.reversedDate
  };
}

/**
 * Detalle paginado en PostgreSQL con los mismos filtros que el archivo. Solo lectura: no audita ni escribe. El titular
 * solo sale con `clients.view`; la nota libre del operador nunca sale.
 */
export async function accountMovementsDetail(req: Request) {
  const auth = authOf(req), filters = accountMovementsDetailSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const names = hasPermission(auth, 'clients.view');
    const { items, total } = await readAccountMovementPage(client, movementScope(req, filters), filters, names, filters.page, filters.pageSize);
    return { from: filters.from, to: filters.to, total, page: filters.page, pageSize: filters.pageSize,
      holderNamesIncluded: names, items };
  });
}

export async function readAccountMovementPage(
  client: PoolClient, scope: MovementScope, filters: MovementFilters, holderNames: boolean, page: number, limit: number
) {
  await period(client, scope.tenantId, filters);
  const { build, values } = movementQuery(scope, filters);
  const total = (await client.query<{ total: number }>(build('count(*)::int AS total'), values)).rows[0]!.total;
  const rows = await client.query<DetailRow>(
    build(DETAIL_COLUMNS, DETAIL_JOINS, `${DETAIL_ORDER} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`),
    [...values, limit, (page - 1) * limit]);
  return { items: rows.rows.map(row => present(row, holderNames)), total };
}

interface GroupRow { currency: string; movementType: string; typeLabel: string; direction: string; reversal: boolean;
  autoDebit: boolean; count: number; amount: string }

/**
 * Resumen del período por moneda y tipo de movimiento: cantidad, entradas, salidas y neto, y el saldo contable de las
 * cuentas del alcance al inicio y al final (funciones canónicas de 162). Saldo inicial + neto = saldo final. Cuentas:
 * activadas hasta el final del período y no cerradas antes de su inicio.
 */
export async function accountMovementsSummary(req: Request) {
  const auth = authOf(req), filters = accountMovementsReportSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    await period(client, auth.tenantId, filters);
    const { condition, values } = accountScope(movementScope(req, filters), filters);
    const groups = await client.query<GroupRow>(`SELECT m.currency, m.movement_type AS "movementType", t.label AS "typeLabel",
        m.direction, m.reversal_of IS NOT NULL AS reversal,
        COALESCE(m.document_references @> '[{"kind":"AUTODEBIT_MANDATE"}]'::jsonb, false) AS "autoDebit",
        count(*)::int AS count, sum(m.amount)::numeric(20,2)::text AS amount
      FROM customer_account_movements m
      JOIN customer_accounts a ON a.tenant_id=m.tenant_id AND a.id=m.account_id
      JOIN account_movement_types t ON t.code=m.movement_type
      WHERE ${condition} AND m.tenant_id=$1 AND m.operational_date BETWEEN $2::date AND $3::date
      GROUP BY 1,2,3,4,5,6`, values);
    const balances = await client.query<{ currency: string; accounts: number; opening: string; closing: string }>(
      `SELECT a.currency, count(*)::int AS accounts,
          sum(customer_account_ledger_balance_162(a.tenant_id, a.id, $2::date - 1))::numeric(20,2)::text AS opening,
          sum(customer_account_ledger_balance_162(a.tenant_id, a.id, $3::date))::numeric(20,2)::text AS closing
        FROM customer_accounts a JOIN organizations o ON o.id=a.tenant_id
       WHERE ${condition} AND (a.activated_at AT TIME ZONE o.timezone)::date <= $3::date
         AND (a.closed_at IS NULL OR (a.closed_at AT TIME ZONE o.timezone)::date >= $2::date)
       GROUP BY a.currency`, values);

    const merged = new Map<string, { currency: string; group: string; kind: MovementKind; concept: string; reversal: boolean;
      count: number; credits: bigint; debits: bigint }>();
    for (const row of groups.rows) {
      const kind = movementKind(row.movementType, row.direction, row.reversal ? 'reversal' : null);
      const group = kind === 'LOAN_PAYMENT' && row.autoDebit ? 'LOAN_PAYMENT:AUTO' : kind === 'OTHER' || kind === 'COMPENSATION'
        ? `${kind}:${row.movementType}` : kind;
      const key = `${row.currency}|${group}`;
      const entry = merged.get(key) ?? { currency: row.currency, group, kind, reversal: REVERSAL_KINDS.has(kind),
        concept: movementConcept(kind, row.typeLabel, row.autoDebit ? [{ kind: 'AUTODEBIT_MANDATE', reference: 'auto' }] : []),
        count: 0, credits: 0n, debits: 0n };
      entry.count += row.count;
      if (row.direction === 'CREDIT') entry.credits += cents(row.amount); else entry.debits += cents(row.amount);
      merged.set(key, entry);
    }
    const rank = (group: string) => { const index = GROUP_ORDER.indexOf(group.startsWith('OTHER:') ? 'OTHER'
      : group.startsWith('COMPENSATION:') ? 'COMPENSATION' : group); return index < 0 ? GROUP_ORDER.length : index; };
    const items = [...merged.values()].sort((a, b) => a.currency.localeCompare(b.currency) || rank(a.group) - rank(b.group)
      || a.group.localeCompare(b.group));

    const currencies = new Set([...items.map(item => item.currency), ...balances.rows.map(row => row.currency)]);
    const totals = [...currencies].sort().map(currency => {
      const rows = items.filter(item => item.currency === currency);
      const credits = rows.reduce((sum, item) => sum + item.credits, 0n), debits = rows.reduce((sum, item) => sum + item.debits, 0n);
      const balance = balances.rows.find(row => row.currency === currency);
      return { currency, movements: rows.reduce((sum, item) => sum + item.count, 0), credits: text(credits), debits: text(debits),
        net: text(credits - debits), accounts: balance?.accounts ?? 0, openingBalance: balance?.opening ?? '0.00',
        closingBalance: balance?.closing ?? '0.00' };
    });
    return {
      from: filters.from, to: filters.to, totals,
      groups: items.map(item => ({ currency: item.currency, group: item.group, kind: item.kind, concept: item.concept,
        reversal: item.reversal, count: item.count, credits: text(item.credits), debits: text(item.debits),
        net: text(item.credits - item.debits) }))
    };
  });
}

const EXPORT_COLUMNS: ExportColumn[] = [
  { key: 'operationalDate', label: 'Fecha operativa' }, { key: 'recordedAt', label: 'Registrado' },
  { key: 'accountNumber', label: 'Cuenta' }, { key: 'holder', label: 'Titular' }, { key: 'product', label: 'Producto' },
  { key: 'branch', label: 'Sucursal' }, { key: 'concept', label: 'Movimiento' }, { key: 'credit', label: 'Entrada' },
  { key: 'debit', label: 'Salida' }, { key: 'currency', label: 'Moneda' }, { key: 'balanceAfter', label: 'Saldo posterior' },
  { key: 'voucher', label: 'Comprobante' }, { key: 'cashOperation', label: 'Operación de caja' },
  { key: 'counterpart', label: 'Cuenta contraparte' }, { key: 'loan', label: 'Préstamo' },
  { key: 'correctsVoucher', label: 'Corrige comprobante' }, { key: 'correctsDate', label: 'Corrige fecha' },
  // 2026-11-10 (reporte consolidado): al final, para no mover las columnas anteriores.
  { key: 'state', label: 'Estado' }, { key: 'reversedByVoucher', label: 'Revertido por' },
  { key: 'reversedOn', label: 'Revertido el' }, { key: 'closing', label: 'Cierre de cuenta' }
];
export const MOVEMENT_STATE_LABELS: Record<typeof MOVEMENT_STATES[number], string> = {
  ORIGINAL: 'Original', REVERSED: 'Revertido', CORRECTION: 'Corrección'
};

/**
 * Archivo con cada movimiento del resultado filtrado (completo o 422, nunca recortado), con la misma consulta que el
 * detalle. Exige `reports.export`; se audita con sus filtros en la misma transacción y sin bitácora no hay archivo. Los
 * textos pasan por el formateador canónico (`toCsv`), que neutraliza fórmulas.
 */
export async function exportAccountMovements(req: Request) {
  const auth = authOf(req), filters = accountMovementsExportSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    await period(client, auth.tenantId, filters);
    const { build, values } = movementQuery(movementScope(req, filters), filters);
    const count = (await client.query<{ total: number }>(build('count(*)::int AS total'), values)).rows[0]!.total;
    if (count > ACCOUNT_MOVEMENTS_EXPORT_MAX_ROWS) {
      fail(422, 'ACCOUNT_MOVEMENTS_EXPORT_TOO_LARGE',
        `El resultado tiene ${count} movimientos y el archivo admite ${ACCOUNT_MOVEMENTS_EXPORT_MAX_ROWS}: acota las fechas o los filtros.`);
    }
    const rows = await client.query<DetailRow>(build(DETAIL_COLUMNS, DETAIL_JOINS, DETAIL_ORDER), values);
    const names = hasPermission(auth, 'clients.view');
    await audit(client, auth.tenantId, auth.userId, 'REPORT_EXPORTED', 'organization', auth.tenantId, {
      report: 'ACCOUNT_MOVEMENTS', format: 'CSV', rows: count, holderNamesIncluded: names,
      filters: { from: filters.from, to: filters.to, productId: filters.productId ?? null, branchId: filters.branchId ?? null,
        account: filters.account ?? null, currency: filters.currency ?? null, type: filters.type ?? null, state: filters.state ?? null }
    });
    return toCsv(EXPORT_COLUMNS, rows.rows.map(row => {
      const item = present(row, names);
      return {
        operationalDate: item.operationalDate, recordedAt: item.recordedAt, accountNumber: item.accountNumber ?? 'Sin número',
        holder: item.holderName ?? '', product: item.product, branch: item.branch, concept: item.concept,
        credit: item.direction === 'CREDIT' ? item.amount : '', debit: item.direction === 'DEBIT' ? item.amount : '',
        currency: item.currency, balanceAfter: item.balanceAfter, voucher: item.voucher ?? '', cashOperation: item.cashOperation ?? '',
        counterpart: item.counterpart ?? '', loan: item.loan ?? '', correctsVoucher: item.correctsVoucher ?? '',
        correctsDate: item.correctsDate ?? '', state: MOVEMENT_STATE_LABELS[item.state], reversedByVoucher: item.reversedByVoucher ?? '',
        reversedOn: item.reversedOn ?? '', closing: item.closing ? 'Sí' : ''
      };
    }), true);
  });
}
