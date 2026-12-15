import { schedulePaidByLoanSql, schedulePaidSql } from '../loans/loan-balance.sql.js';
import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import type { ReportFilters } from './reports.schemas.js';
import type { DetailedReportFilters } from './reports.schemas.js';
import { reportSortExpressions, type ReportCode } from './report-catalog.js';
import {
  DISBURSED_LOAN_STATUSES, LIVE_LOAN_STATUSES_SQL, statusListSql
} from '../../shared/loan-status.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { clientNameSql } from '../../shared/client-display-name.js';

export const reportsRepository = repository;

const loanScope = (alias: string) => `
  ${alias}.tenant_id = $1
  AND ($2::uuid IS NULL OR ${alias}.product_id = $2)
  AND ($3::text = '' OR ${alias}.status::text = $3)
  AND ($4::uuid IS NULL OR ${alias}.assigned_to = $4)
  AND ($5::uuid IS NULL OR ${alias}.client_id = $5)
  AND ($6::boolean = false OR ${alias}.assigned_to = $7)
  AND $8::date <= $9::date
  AND $10::date IS NOT NULL
`;

/*
 * REP-10: inicio del día local de la empresa para una fecha del filtro.
 *
 * `created_at` es timestamptz; compararlo con una fecha la convierte en la
 * medianoche de la zona de la sesión de PostgreSQL, que no es la de la empresa.
 * La fecha local se interpreta en `organizations.timezone` (autoridad de la
 * fecha operativa) y queda como instante: el rango sigue usando el índice y
 * respeta los cambios de horario. `dateExpr` es una fecha SQL (p. ej. `$3::date
 * + 1` para el fin exclusivo); `$1` es siempre la empresa.
 */
function tenantDayStart(dateExpr: string): string {
  return `((${dateExpr})::timestamp AT TIME ZONE (SELECT organization.timezone
    FROM financial_organizations_177 organization WHERE organization.id=$1))`;
}

function parameters(tenantId: string, filters: ReportFilters): unknown[] {
  return [
    tenantId,
    filters.productId || null,
    filters.status,
    filters.userId || null,
    filters.clientId || null,
    filters.assignedOnly,
    filters.currentUserId,
    filters.from,
    filters.to,
    filters.operationalDate
  ];
}

export async function operationalContext(
  client: PoolClient,
  tenantId: string
) {
  const result = await client.query(
    `SELECT name, currency, timezone,
            cash_module_enabled AS "cashModuleEnabled",
            (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text
              AS "operationalDate"
     FROM financial_organizations_177 WHERE id = $1`,
    [tenantId]
  );
  return result.rows[0];
}

/**
 * Clientes que quien consulta puede elegir en un filtro de reportes.
 *
 * Es un directorio de nombres: sigue la misma regla que la ficha. Excluye
 * archivados y anonimizados sin el permiso de archivo, y con cartera asignada
 * muestra solo sus clientes. Quien no tiene `clients.view` no recibe la lista
 * (lo decide el servicio). Parámetros: $1 empresa, $2 lee archivados, $3 solo
 * cartera asignada, $4 usuario.
 */
const CLIENT_OPTION_SCOPE_SQL = `
    FROM clients option_client
    WHERE option_client.tenant_id = $1
      AND ($2::boolean OR (option_client.is_archived = false AND option_client.is_anonymized = false))
      AND ($3::boolean = false OR option_client.assigned_to = $4::uuid OR EXISTS (
        SELECT 1 FROM loans option_loan
         WHERE option_loan.tenant_id = option_client.tenant_id
           AND option_loan.client_id = option_client.id
           AND option_loan.assigned_to = $4::uuid))`;
const clientOptionsSql = (selectedOnly = false) => `COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', option_client.id,
      'name', ${clientNameSql('option_client')}
    ) ORDER BY option_client.first_name, option_client.last_name, option_client.id)
    ${CLIENT_OPTION_SCOPE_SQL}
    ${selectedOnly ? 'AND option_client.id = $5::uuid' : ''}
  ), '[]'::jsonb)`;
const CLIENT_OPTIONS_SQL = clientOptionsSql();

export type ClientOptionScope = {
  readArchivedClients: boolean;
  assignedOnly: boolean;
  userId: string | null;
};

function clientOptionParameters(scope: ClientOptionScope): unknown[] {
  return [scope.readArchivedClients, scope.assignedOnly, scope.userId];
}

export async function lookupReportClients(
  client: PoolClient, tenantId: string, scope: ClientOptionScope, search: string, page: number
) {
  const limit = 25;
  const result = await client.query<{ id: string; name: string }>(
    `SELECT option_client.id, ${clientNameSql('option_client')} AS name
     ${CLIENT_OPTION_SCOPE_SQL}
       AND strpos(lower(${clientNameSql('option_client')}), lower($5)) > 0
     ORDER BY option_client.first_name, option_client.last_name, option_client.id
     LIMIT $6 OFFSET $7`,
    [tenantId, ...clientOptionParameters(scope), search, limit + 1, (page - 1) * limit]
  );
  return { items: result.rows.slice(0, limit), page, hasMore: result.rows.length > limit };
}

export async function reportData(
  client: PoolClient,
  tenantId: string,
  filters: ReportFilters
) {
  const params = parameters(tenantId, filters);
  const portfolio = await client.query(
    `WITH valid_loans AS (
       SELECT loan.*
       FROM loans loan
       WHERE ${loanScope('loan')}
         AND EXISTS (
           SELECT 1 FROM loan_disbursements disbursement
           WHERE disbursement.tenant_id = loan.tenant_id
             AND disbursement.loan_id = loan.id
             AND disbursement.status = 'CONFIRMED'
             AND disbursement.operational_date <= $10::date
         )
     ),
     paid AS (
       ${schedulePaidByLoanSql({
         tenantParam: '$1',
         extraJoin: 'JOIN valid_loans loan ON loan.id = pago.loan_id',
         extraWhere: 'AND pago.operational_date <= $10::date'
       })}
     ),
     schedule AS (
       SELECT installment.loan_id,
              SUM(
                CASE WHEN installment.due_date < $10::date
                  THEN GREATEST(installment.total_amount - installment.paid_amount, 0)
                  ELSE 0 END
              ) AS overdue,
              /*
               * Capital pendiente: programado menos el capital asignado por
               * los cobros confirmados a la fecha, la misma fuente que la
               * ficha, cobranza y análisis de cartera.
               */
              SUM(
                CASE installment.status
                  WHEN 'PAID' THEN 0
                  WHEN 'PENDING' THEN installment.principal_amount
                  ELSE GREATEST(installment.principal_amount - COALESCE((
                    -- Solo una cuota parcial tiene capital asignado y saldo a
                    -- la vez; las demás no necesitan mirar las asignaciones.
                    SELECT SUM(allocation.principal_amount)
                      FROM payment_allocations allocation
                      JOIN payments payment
                        ON payment.tenant_id = allocation.tenant_id
                       AND payment.id = allocation.payment_id
                       AND payment.status = 'CONFIRMED'
                       AND payment.operational_date <= $10::date
                     WHERE allocation.tenant_id = installment.tenant_id
                       AND allocation.installment_id = installment.id
                  ), 0), 0)
                END
              ) AS principal_pending,
              SUM(
                CASE WHEN installment.due_date <= $10::date
                  THEN installment.interest_amount ELSE 0 END
              ) AS interest_generated
       FROM installments installment
       JOIN valid_loans loan ON loan.id = installment.loan_id
       WHERE installment.tenant_id = $1 AND installment.is_active = true
       GROUP BY installment.loan_id
     )
     SELECT loan.currency,
            ROUND(SUM(loan.total_payable), 2)::text AS "totalPortfolio",
            ROUND(SUM(
              CASE WHEN loan.status::text = 'PAID'
                THEN loan.total_payable ELSE 0 END
            ), 2)::text AS "paidPortfolio",
            ROUND(SUM(
              CASE WHEN loan.status::text IN (${LIVE_LOAN_STATUSES_SQL})
                THEN GREATEST(loan.total_payable - COALESCE(paid.amount, 0), 0)
                ELSE 0 END
            ), 2)::text AS "activePortfolio",
            ROUND(SUM(CASE WHEN ${liveLoan('loan')}
              THEN COALESCE(schedule.overdue, 0) ELSE 0 END), 2)::text
              AS "overduePortfolio",
            ROUND(SUM(CASE WHEN ${liveLoan('loan')}
              THEN COALESCE(schedule.principal_pending, 0) ELSE 0 END), 2)::text
              AS "principalPending",
            ROUND(SUM(COALESCE(schedule.interest_generated, 0)), 2)::text
              AS "interestGenerated"
     FROM valid_loans loan
     LEFT JOIN paid ON paid.loan_id = loan.id
     LEFT JOIN schedule ON schedule.loan_id = loan.id
     GROUP BY loan.currency
     ORDER BY loan.currency`,
    params
  );
  const collections = await client.query(
    `SELECT payment.currency,
            ROUND(SUM(payment.amount), 2)::text AS "collections",
            ROUND(SUM(
              COALESCE((receipt.snapshot->'allocation'->>'capital')::numeric, 0)
            ), 2)::text AS "capitalCollected",
            ROUND(SUM(
              COALESCE((receipt.snapshot->'allocation'->>'interest')::numeric, 0)
            ), 2)::text AS "interestCollected",
            ROUND(SUM(
              COALESCE((receipt.snapshot->'allocation'->>'lateFee')::numeric, 0)
              + COALESCE((receipt.snapshot->'allocation'->>'charges')::numeric, 0)
              + COALESCE((receipt.snapshot->'allocation'->>'other')::numeric, 0)
            ), 2)::text AS "lateFeesAndCharges"
     FROM payments payment
     JOIN loans loan
       ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
     LEFT JOIN payment_receipts receipt
       ON receipt.tenant_id = payment.tenant_id
      AND receipt.payment_id = payment.id
     WHERE ${loanScope('loan')}
       AND payment.status = 'CONFIRMED'
       AND payment.operational_date BETWEEN $8::date AND $9::date
     GROUP BY payment.currency
     ORDER BY payment.currency`,
    params
  );
  const cashFlow = await client.query(
    `WITH movements AS (
       SELECT payment.operational_date AS movement_date,
              payment.currency,
              SUM(payment.amount) AS inflow,
              0::numeric AS outflow
       FROM payments payment
       JOIN loans loan
         ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
       WHERE ${loanScope('loan')}
         AND payment.status = 'CONFIRMED'
         AND payment.operational_date BETWEEN $8::date AND $9::date
       GROUP BY payment.operational_date, payment.currency
       UNION ALL
       SELECT disbursement.operational_date, loan.currency,
              0::numeric, SUM(loan.principal)
       FROM loan_disbursements disbursement
       JOIN loans loan
         ON loan.tenant_id = disbursement.tenant_id
        AND loan.id = disbursement.loan_id
       WHERE ${loanScope('loan')}
         AND disbursement.status = 'CONFIRMED'
         -- El desembolso interno de una reestructuración no es salida de dinero.
         AND disbursement.origin = 'REAL_DISBURSEMENT'
         AND disbursement.operational_date BETWEEN $8::date AND $9::date
       GROUP BY disbursement.operational_date, loan.currency
     )
     SELECT movement_date::text AS date, currency,
            ROUND(SUM(inflow), 2)::text AS inflow,
            ROUND(SUM(outflow), 2)::text AS outflow,
            ROUND(SUM(inflow - outflow), 2)::text AS net
     FROM movements
     GROUP BY movement_date, currency
     ORDER BY movement_date, currency`,
    params
  );
  const loansByStatus = await client.query(
    `SELECT loan.status::text AS status, COUNT(*)::int AS count,
            loan.currency, ROUND(SUM(loan.total_payable), 2)::text AS amount
     FROM loans loan
     WHERE ${loanScope('loan')}
       AND loan.created_at < ${tenantDayStart('$9::date + 1')}
     GROUP BY loan.status, loan.currency
     ORDER BY loan.status, loan.currency`,
    params
  );
  const collectors = await client.query(
    `WITH scoped_loans AS (
       SELECT loan.* FROM loans loan WHERE ${loanScope('loan')}
     ),
     assigned AS (
       SELECT assigned_to,
              COUNT(*)::int AS loans,
              COUNT(DISTINCT client_id)::int AS clients
       FROM scoped_loans
       WHERE assigned_to IS NOT NULL
       GROUP BY assigned_to
     ),
     collected AS (
       SELECT payment.received_by AS user_id, payment.currency,
              SUM(payment.amount) AS amount, COUNT(*)::int AS payments
       FROM payments payment
       JOIN scoped_loans loan ON loan.id = payment.loan_id
       WHERE payment.tenant_id = $1
         AND payment.status = 'CONFIRMED'
         AND payment.operational_date BETWEEN $8::date AND $9::date
       GROUP BY payment.received_by, payment.currency
     ),
     overdue AS (
       SELECT loan.assigned_to AS user_id, loan.currency,
              SUM(GREATEST(installment.total_amount - installment.paid_amount, 0))
                AS amount
       FROM installments installment
       JOIN scoped_loans loan ON loan.id = installment.loan_id
       WHERE installment.tenant_id = $1
         AND installment.is_active = true
         AND installment.due_date < $10::date
         AND installment.total_amount > installment.paid_amount
         AND loan.assigned_to IS NOT NULL
         AND ${liveLoan('loan')}
       GROUP BY loan.assigned_to, loan.currency
     ),
     active_members AS (
       SELECT user_account.id, user_account.name,
              COALESCE(assigned.loans, 0)::int AS loans,
              COALESCE(assigned.clients, 0)::int AS clients
       FROM memberships membership
       JOIN users user_account ON user_account.id = membership.user_id
       LEFT JOIN assigned ON assigned.assigned_to = user_account.id
       WHERE membership.tenant_id = $1
         AND membership.is_active = true
         AND (membership_is_owner_237(membership.tenant_id,membership.id)
              OR assigned.assigned_to IS NOT NULL
              OR EXISTS (SELECT FROM collected WHERE collected.user_id=user_account.id)
              OR membership.assigned_portfolio_scope
              OR membership_effective_permissions_058(membership.tenant_id,membership.id)
                   && ARRAY['payments.create','portfolio.assigned'])
     )
     SELECT member.id, member.name,
            member.loans AS "assignedLoans",
            member.clients AS "assignedClients",
            COALESCE(currency.value, organization.currency) AS currency,
            ROUND(COALESCE(collected.amount, 0), 2)::text AS collected,
            COALESCE(collected.payments, 0)::int AS payments,
            ROUND(COALESCE(overdue.amount, 0), 2)::text AS overdue
     FROM active_members member
     JOIN financial_organizations_177 organization ON organization.id = $1
     LEFT JOIN LATERAL (
       SELECT item.currency AS value
       FROM collected item WHERE item.user_id = member.id
       UNION
       SELECT item.currency
       FROM overdue item WHERE item.user_id = member.id
     ) currency ON true
     LEFT JOIN collected
       ON collected.user_id = member.id
      AND collected.currency = currency.value
     LEFT JOIN overdue
       ON overdue.user_id = member.id
      AND overdue.currency = currency.value
     ORDER BY COALESCE(collected.amount, 0) DESC, member.name`,
    params
  );
  // Ranking de clientes con nombre: solo para quien puede ver clientes.
  const delinquentClients = !filters.clientsVisible ? { rows: [] } : await client.query(
    `SELECT client.id, ${clientNameSql('client')} AS name,
            loan.id AS "loanId", loan.loan_number AS "loanNumber", loan.currency,
            MIN(installment.due_date)::text AS "oldestDueDate",
            ($10::date - MIN(installment.due_date))::int AS "daysOverdue",
            ROUND(SUM(
              GREATEST(installment.total_amount - installment.paid_amount, 0)
            ), 2)::text AS overdue
     FROM installments installment
     JOIN loans loan
       ON loan.tenant_id = installment.tenant_id AND loan.id = installment.loan_id
     JOIN clients client
       ON client.tenant_id = loan.tenant_id AND client.id = loan.client_id
     WHERE ${loanScope('loan')}
       AND installment.is_active = true
       AND installment.due_date < $10::date
       AND installment.total_amount > installment.paid_amount
       AND ${liveLoan('loan')}
     GROUP BY client.id, loan.id
     ORDER BY SUM(
       GREATEST(installment.total_amount - installment.paid_amount, 0)
     ) DESC
     LIMIT 20`,
    params
  );
  const upcoming = await client.query(
    `SELECT installment.id, installment.due_date::text AS "dueDate",
            installment.installment_number AS "installmentNumber",
            ROUND(
              installment.total_amount - installment.paid_amount, 2
            )::text AS amount,
            loan.id AS "loanId", loan.loan_number AS "loanNumber", loan.currency,
            client.id AS "clientId",
            ${clientNameSql('client')} AS "clientName"
     FROM installments installment
     JOIN loans loan
       ON loan.tenant_id = installment.tenant_id AND loan.id = installment.loan_id
     JOIN clients client
       ON client.tenant_id = loan.tenant_id AND client.id = loan.client_id
     WHERE ${loanScope('loan')}
       AND installment.is_active = true
       AND installment.due_date BETWEEN $10::date AND $10::date + 30
       AND installment.total_amount > installment.paid_amount
       AND ${liveLoan('loan')}
     ORDER BY installment.due_date, loan.loan_number
     LIMIT 100`,
    params
  );
  const reversals = await client.query(
    `WITH reversed_payments AS (
       SELECT payment.currency, COUNT(*)::int AS count,
              SUM(payment.amount) AS amount
       FROM payments payment
       JOIN loans loan
         ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
       JOIN financial_organizations_177 organization ON organization.id = payment.tenant_id
       WHERE ${loanScope('loan')}
         AND payment.status = 'VOIDED'
         AND (payment.voided_at AT TIME ZONE organization.timezone)::date
           BETWEEN $8::date AND $9::date
       GROUP BY payment.currency
     ),
     reversed_disbursements AS (
       SELECT loan.currency, COUNT(*)::int AS count,
              SUM(loan.principal) AS amount
       FROM loan_disbursements disbursement
       JOIN loans loan
         ON loan.tenant_id = disbursement.tenant_id
        AND loan.id = disbursement.loan_id
       JOIN financial_organizations_177 organization ON organization.id = loan.tenant_id
       WHERE ${loanScope('loan')}
         AND disbursement.status = 'REVERSED'
         AND (disbursement.reversed_at AT TIME ZONE organization.timezone)::date
           BETWEEN $8::date AND $9::date
       GROUP BY loan.currency
     )
     SELECT 'PAYMENT' AS type, currency, count,
            ROUND(amount, 2)::text AS amount FROM reversed_payments
     UNION ALL
     SELECT 'DISBURSEMENT', currency, count,
            ROUND(amount, 2)::text FROM reversed_disbursements
     ORDER BY type, currency`,
    params
  );
  const options = await client.query(
    `SELECT jsonb_build_object(
       'products', COALESCE((
         SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY name)
         FROM loan_products WHERE tenant_id = $1
       ), '[]'::jsonb),
       'users', COALESCE((
         SELECT jsonb_agg(
           jsonb_build_object('id', user_account.id, 'name', user_account.name)
           ORDER BY user_account.name
         )
         FROM memberships membership
         JOIN users user_account ON user_account.id = membership.user_id
         WHERE membership.tenant_id = $1 AND membership.is_active = true
       ), '[]'::jsonb),
       'clients', ${filters.clientsVisible ? CLIENT_OPTIONS_SQL : `'[]'::jsonb`}
     ) AS value`,
    filters.clientsVisible
      ? [tenantId, ...clientOptionParameters({
        readArchivedClients: filters.readArchivedClients ?? false,
        assignedOnly: filters.assignedOnly,
        userId: filters.currentUserId
      })]
      : [tenantId]
  );
  return {
    portfolio: portfolio.rows,
    collections: collections.rows,
    cashFlow: cashFlow.rows,
    loansByStatus: loansByStatus.rows,
    collectors: collectors.rows,
    delinquentClients: delinquentClients.rows,
    upcoming: upcoming.rows,
    reversals: reversals.rows,
    options: options.rows[0]?.value ?? { products: [], users: [], clients: [] }
  };
}

/*
 * Deuda viva: una reestructuración cancela el préstamo de origen sin
 * desactivar sus cuotas, y su deuda pasa al préstamo resultante. Vencido,
 * aging, proyección y capital pendiente solo cuentan préstamos vivos, como ya
 * hacen la bandeja, la agenda y el análisis de cartera; si no, la misma deuda
 * se cuenta dos veces. Sin `::text`: el cast esconde las estadísticas del enum.
 */
const liveLoan = (alias: string) => `${alias}.status IN (${LIVE_LOAN_STATUSES_SQL})`;

const detailedLoanScope = (alias: string, includeLoanStatus = true) => `
  ${alias}.tenant_id = $1
  AND ($4::uuid IS NULL OR ${alias}.product_id = $4)
  ${includeLoanStatus ? `AND ($5::text = '' OR ${alias}.status::text = $5)` : ''}
  AND ($6::uuid IS NULL OR ${alias}.assigned_to = $6)
  AND ($7::uuid IS NULL OR ${alias}.client_id = $7)
  AND ($8::uuid IS NULL OR ${alias}.servicing_branch_id = $8)
  AND ($9::boolean = false OR ${alias}.assigned_to = $10)
`;

function detailedParameters(
  tenantId: string,
  filters: DetailedReportFilters,
  page: number,
  pageSize: number | null
): unknown[] {
  return [
    tenantId,
    filters.from,
    filters.to,
    filters.productId || null,
    filters.status,
    filters.userId || null,
    filters.clientId || null,
    filters.branchId || null,
    filters.assignedOnly,
    filters.currentUserId,
    filters.operationalDate,
    filters.search ? `%${filters.search}%` : '',
    pageSize,
    (page - 1) * (pageSize ?? 0),
    filters.readArchivedClients ?? false
  ];
}

export interface DetailedReportData {
  rows: Record<string, unknown>[];
  total: number;
  summary: Array<{
    label: string;
    value: string | number;
    type: 'money' | 'integer' | 'text';
    currency?: string;
    /** Concepto estable del importe (DIS-03), independiente de la etiqueta. */
    metric?: string;
  }>;
}

type SummaryItem = DetailedReportData['summary'][number];

/** Totales por moneda del resultado filtrado completo, no de la página. */
interface CurrencyTotals {
  currency: string;
  rows: number;
  amount: string | null;
  debit: string | null;
  credit: string | null;
  overdue?: string | null;
  externalGross?: string | null;
  externalReversals?: string | null;
  internalWorkout?: string | null;
}

/*
 * Resumen de desembolsos (DIS-03, opción C), por moneda del resultado
 * completo. El neto externo se deriva en centavos exactos: bruto − reversos.
 * Con una moneda las etiquetas no llevan sufijo; con varias, sí.
 */
function disbursementSummary(byCurrency: CurrencyTotals[]): SummaryItem[] {
  const suffix = (currency: string) => byCurrency.length > 1 ? ` ${currency}` : '';
  return byCurrency.flatMap((line) => {
    const gross = moneyToMinor(line.externalGross ?? '0');
    const reversals = moneyToMinor(line.externalReversals ?? '0');
    const item = (metric: string, label: string, value: string) => ({
      label: `${label}${suffix(line.currency)}`, value, type: 'money' as const,
      currency: line.currency, metric
    });
    return [
      item('EXTERNAL_GROSS', 'Bruto externo', minorToMoneyText(gross)),
      item('EXTERNAL_REVERSALS', 'Reversos externos', minorToMoneyText(reversals)),
      item('EXTERNAL_NET', 'Neto externo', minorToMoneyText(gross - reversals)),
      item('INTERNAL_WORKOUT', 'Reestructuración interna',
        minorToMoneyText(moneyToMinor(line.internalWorkout ?? '0')))
    ];
  });
}

const INTERNAL_COLUMNS = new Set([
  '_total', '_amountTotal', '_debitTotal', '_creditTotal',
  '_amount', '_debit', '_credit', '_currency', '_currencyMin', '_currencyMax',
  '_overdue', '_overdueTotal',
  '_metric_externalGross', '_metric_externalReversals', '_metric_internalWorkout'
]);

/*
 * Totales del resumen.
 *
 * Con una sola moneda se conserva el total de siempre (`Total`, con la moneda
 * del resultado, no la de la primera fila). Con varias, cada moneda tiene su
 * propio total: sin tipo de cambio canónico, sumar DOP y USD no es una cifra
 * financiera válida.
 */
function moneySummary(
  first: Record<string, unknown> | undefined,
  byCurrency: CurrencyTotals[] | null
): SummaryItem[] {
  if (byCurrency) {
    return byCurrency.flatMap((line) => [
      ...(line.amount == null ? [] : [{
        label: `Total ${line.currency}`, value: line.amount, type: 'money' as const, currency: line.currency
      }]),
      ...(line.debit == null ? [] : [{
        label: `Total débitos ${line.currency}`, value: line.debit, type: 'money' as const, currency: line.currency
      }]),
      ...(line.credit == null ? [] : [{
        label: `Total créditos ${line.currency}`, value: line.credit, type: 'money' as const, currency: line.currency
      }]),
      ...(line.overdue == null ? [] : [{
        label: `Total vencido ${line.currency}`, value: line.overdue, type: 'money' as const, currency: line.currency
      }])
    ]);
  }
  if (!first) return [];
  const currency = String(first._currencyMin ?? first.currency ?? 'DOP');
  return [
    ...(first._amountTotal == null ? [] : [{
      label: 'Total', value: String(first._amountTotal), type: 'money' as const, currency
    }]),
    ...(first._debitTotal == null ? [] : [{
      label: 'Total débitos', value: String(first._debitTotal), type: 'money' as const, currency
    }]),
    ...(first._creditTotal == null ? [] : [{
      label: 'Total créditos', value: String(first._creditTotal), type: 'money' as const, currency
    }]),
    ...(first._overdueTotal == null ? [] : [{
      label: 'Total vencido', value: String(first._overdueTotal), type: 'money' as const, currency
    }])
  ];
}

function unpackRows(
  rows: Record<string, unknown>[],
  byCurrency: CurrencyTotals[] | null = null,
  disbursements = false
): DetailedReportData {
  const first = rows[0];
  const total = byCurrency
    ? byCurrency.reduce((sum, line) => sum + line.rows, 0)
    : Number(first?._total ?? 0);
  const summary: SummaryItem[] = first || byCurrency?.length
    ? [
        { label: 'Registros', value: total, type: 'integer' as const },
        ...(disbursements && byCurrency
          ? disbursementSummary(byCurrency)
          : moneySummary(first, byCurrency))
      ]
    : [{ label: 'Registros', value: 0, type: 'integer' as const }];
  return {
    rows: rows.map((row) => Object.fromEntries(
      Object.entries(row).filter(([key]) => !INTERNAL_COLUMNS.has(key))
    )),
    total,
    summary
  };
}

async function runDetailedQuery(
  client: PoolClient,
  sql: string,
  parameters: unknown[]
): Promise<DetailedReportData> {
  // Cada familia usa un subconjunto de filtros. El CTE tipa el contrato
  // completo para que PostgreSQL acepte parámetros opcionales no usados sin
  // inferencias ambiguas y mantenga una firma uniforme entre reportes.
  const bindings = `report_bindings AS (
    SELECT $1::uuid AS tenant_id,$2::date AS date_from,$3::date AS date_to,
      $4::uuid AS product_id,$5::text AS status,$6::uuid AS user_id,
      $7::uuid AS client_id,$8::uuid AS branch_id,$9::boolean AS assigned_only,
      $10::uuid AS current_user_id,$11::date AS operational_date,
      $12::text AS search,$13::int AS page_size,$14::int AS page_offset,
      $15::boolean AS read_archived_clients
  )`;
  const boundSql = sql.trimStart().startsWith('WITH ')
    ? sql.replace(/^\s*WITH\s+/, `WITH ${bindings}, `)
    : `WITH ${bindings} ${sql}`;
  const result = await client.query(boundSql, parameters);
  const fields = new Set((result.fields ?? []).map((field) => field.name));
  const first = result.rows[0];
  const mixedCurrencies = Boolean(first) && fields.has('_currency')
    && first._currencyMin !== first._currencyMax;
  // Página vacía más allá del resultado: el conteo del filtro sigue siendo
  // el del resultado completo (lo da la misma consulta sin página).
  const pageBeyondResult = !first && fields.has('_total') && Number(parameters[13] ?? 0) > 0;
  // DIS-03: el resumen de desembolsos siempre es del resultado completo.
  const disbursements = fields.has('_metric_externalGross');
  if (!mixedCurrencies && !pageBeyondResult && !(disbursements && first)) {
    return unpackRows(result.rows);
  }
  /*
   * La misma consulta, sin página (LIMIT NULL): mismos filtros, mismo alcance
   * y misma población que las filas. Solo se ejecuta con varias monedas o
   * cuando la página pedida queda fuera del resultado.
   */
  const unpaged = [...parameters];
  unpaged[12] = null;
  unpaged[13] = 0;
  const column = (name: string) => fields.has(name)
    ? `ROUND(SUM("${name}"),2)::text` : 'NULL::text';
  const currencyColumn = fields.has('_currency') ? '"_currency"' : `'-'::text`;
  const totals = await client.query<CurrencyTotals>(
    `SELECT ${currencyColumn} AS currency, COUNT(*)::int AS rows,
       ${column('_amount')} AS amount, ${column('_debit')} AS debit,
       ${column('_credit')} AS credit,
       ${column('_overdue')} AS overdue,
       ${column('_metric_externalGross')} AS "externalGross",
       ${column('_metric_externalReversals')} AS "externalReversals",
       ${column('_metric_internalWorkout')} AS "internalWorkout"
     FROM (${boundSql}) report
     GROUP BY 1 ORDER BY 1`,
    unpaged
  );
  if (disbursements && first) return unpackRows(result.rows, totals.rows, true);
  if (!mixedCurrencies) {
    const rowCount = totals.rows.reduce((sum, line) => sum + line.rows, 0);
    return { rows: [], total: rowCount, summary: [{ label: 'Registros', value: rowCount, type: 'integer' }] };
  }
  return unpackRows(result.rows, totals.rows);
}

/*
 * REP-08: el saldo es el del módulo de préstamos (`loans.service`): total
 * pagadero menos lo pagado al calendario, con suelo en cero, solo cuando el
 * dinero salió (DISBURSED, ACTIVE, PAID, DEFAULTED); en cualquier otro estado
 * es 0. Antes de desembolsar el préstamo no debe nada —su monto y su total
 * pactado siguen en `principal` y `totalPayable`— y el origen CANCELED de una
 * reestructuración ya no debe lo que vive en el préstamo resultante. El
 * vencido de la fila, como en el resto de reportes, solo es de préstamos vivos.
 */
const loanReportBalance = `CASE WHEN loan.status IN (${statusListSql(DISBURSED_LOAN_STATUSES)})
  THEN GREATEST(loan.total_payable-COALESCE(paid.amount,0),0) ELSE 0 END`;

function loanDetailQuery(code: ReportCode, sortPrefix: string): string {
  const extra = code === 'PORTFOLIO'
    ? `AND loan.status::text IN ('DISBURSED','ACTIVE','DEFAULTED')`
    : code === 'OVERDUE_LOANS'
      ? `AND COALESCE(schedule.overdue, 0) > 0 AND ${liveLoan('loan')}`
      : code === 'ENDING_SOON'
        ? `AND schedule.end_date BETWEEN $2::date AND $3::date
           AND ${loanReportBalance} > 0`
        : code === 'COMPLETED_LOANS'
          ? `AND loan.status::text = 'PAID'
             AND paid.completed_date BETWEEN $2::date AND $3::date`
        : code === 'LOANS'
          ? `AND loan.created_at >= ${tenantDayStart('$2::date')}
             AND loan.created_at < ${tenantDayStart('$3::date + 1')}`
          : `AND loan.created_at < ${tenantDayStart('$3::date + 1')}`;
  return `WITH paid AS (
      ${schedulePaidByLoanSql({
        tenantParam: '$1',
        extraSelect: 'MAX(pago.operational_date) AS completed_date',
        extraWhere: 'AND pago.operational_date <= $11::date'
      })}
    ), schedule AS (
      SELECT installment.loan_id,
        SUM(CASE WHEN installment.due_date < $11::date
          THEN GREATEST(installment.total_amount-installment.paid_amount,0)
          ELSE 0 END) AS overdue,
        MIN(installment.due_date) FILTER (
          WHERE installment.total_amount > installment.paid_amount
        ) AS next_due_date,
        MAX(installment.due_date) AS end_date
      FROM installments installment
      WHERE installment.tenant_id = $1 AND installment.is_active = true
      GROUP BY installment.loan_id
    )
    SELECT loan.id AS "loanId", loan.loan_number AS "loanNumber",
      client.id AS "clientId",
      ${clientNameSql('client')} AS "clientName",
      product.name AS product, loan.status::text AS status, loan.currency,
      loan.principal::text AS principal, loan.total_payable::text AS "totalPayable",
      ROUND(${loanReportBalance},2)::text AS balance,
      ROUND(CASE WHEN ${liveLoan('loan')} THEN COALESCE(schedule.overdue,0) ELSE 0 END,2)::text AS overdue,
      schedule.next_due_date::text AS "nextDueDate",
      schedule.end_date::text AS "endDate",
      paid.completed_date::text AS "completedDate",
      user_account.name AS "assignedTo",
      COUNT(*) OVER()::int AS _total,
      ROUND(SUM(${loanReportBalance}) OVER(),2)::text AS "_amountTotal",
      (${loanReportBalance})::numeric AS "_amount", loan.currency AS "_currency",
      MIN(loan.currency) OVER() AS "_currencyMin", MAX(loan.currency) OVER() AS "_currencyMax"
    FROM loans loan
    JOIN clients client ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id
    LEFT JOIN loan_products product ON product.tenant_id=loan.tenant_id AND product.id=loan.product_id
    LEFT JOIN users user_account ON user_account.id=loan.assigned_to
    LEFT JOIN paid ON paid.loan_id=loan.id
    LEFT JOIN schedule ON schedule.loan_id=loan.id
    WHERE ${detailedLoanScope('loan')} ${extra}
      AND ($12::text = '' OR loan.loan_number ILIKE $12
        OR ${clientNameSql('client')} ILIKE $12)
    ORDER BY ${sortPrefix}COALESCE(schedule.next_due_date, schedule.end_date) NULLS LAST,
      loan.loan_number, loan.id
    LIMIT $13 OFFSET $14`;
}

function installmentDetailQuery(projection: boolean, sortPrefix: string): string {
  return `SELECT installment.id AS "installmentId",
      installment.due_date::text AS "dueDate",
      installment.installment_number AS "installmentNumber",
      loan.id AS "loanId", loan.loan_number AS "loanNumber",
      client.id AS "clientId",
      ${clientNameSql('client')} AS "clientName",
      loan.currency,
      ROUND(installment.total_amount,2)::text AS amount,
      ROUND(GREATEST(installment.total_amount-installment.paid_amount,0),2)::text AS outstanding,
      installment.status::text AS status,
      COUNT(*) OVER()::int AS _total,
      ROUND(SUM(GREATEST(installment.total_amount-installment.paid_amount,0)) OVER(),2)::text AS "_amountTotal",
      (GREATEST(installment.total_amount-installment.paid_amount,0))::numeric AS "_amount", loan.currency AS "_currency",
      MIN(loan.currency) OVER() AS "_currencyMin", MAX(loan.currency) OVER() AS "_currencyMax"
    FROM installments installment
    JOIN loans loan ON loan.tenant_id=installment.tenant_id AND loan.id=installment.loan_id
    JOIN clients client ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id
    WHERE ${detailedLoanScope('loan', false)}
      AND installment.is_active=true
      AND ($5::text='' OR installment.status::text=$5)
      ${projection ? `AND installment.total_amount>installment.paid_amount AND ${liveLoan('loan')}` : ''}
      AND installment.due_date BETWEEN $2::date AND $3::date
      AND ($12::text = '' OR loan.loan_number ILIKE $12
        OR ${clientNameSql('client')} ILIKE $12)
    ORDER BY ${sortPrefix}installment.due_date, loan.loan_number, installment.installment_number, installment.id
    LIMIT $13 OFFSET $14`;
}

function agingDetailQuery(): string {
  return `WITH overdue_loans AS (
      SELECT loan.id, loan.client_id, loan.currency,
        GREATEST($11::date-MIN(installment.due_date),0)::int AS days_overdue,
        SUM(GREATEST(installment.total_amount-installment.paid_amount,0)) AS amount
      FROM installments installment
      JOIN loans loan ON loan.tenant_id=installment.tenant_id AND loan.id=installment.loan_id
      JOIN clients client ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id
      WHERE ${detailedLoanScope('loan')} AND installment.is_active=true
        AND installment.total_amount>installment.paid_amount
        AND ${liveLoan('loan')}
        AND ($12::text='' OR loan.loan_number ILIKE $12
          OR ${clientNameSql('client')} ILIKE $12)
      GROUP BY loan.id
    ), bucketed AS (
      SELECT currency, client_id, amount,
        CASE WHEN days_overdue=0 THEN 'Al día'
          WHEN days_overdue<=30 THEN '1 a 30 días'
          WHEN days_overdue<=60 THEN '31 a 60 días'
          WHEN days_overdue<=90 THEN '61 a 90 días'
          WHEN days_overdue<=120 THEN '91 a 120 días'
          ELSE 'Más de 120 días' END AS bucket_name,
        CASE WHEN days_overdue=0 THEN 1 WHEN days_overdue<=30 THEN 2
          WHEN days_overdue<=60 THEN 3 WHEN days_overdue<=90 THEN 4
          WHEN days_overdue<=120 THEN 5 ELSE 6 END AS bucket_order
      FROM overdue_loans
    ), grouped AS (
      SELECT bucket_name, bucket_order, currency, COUNT(*)::int AS loans,
        COUNT(DISTINCT client_id)::int AS clients, ROUND(SUM(amount),2)::text AS amount
      FROM bucketed GROUP BY bucket_name,bucket_order,currency
    )
    SELECT bucket_name AS "bucketName", loans, clients, currency, amount,
      COUNT(*) OVER()::int AS _total,
      ROUND(SUM(amount::numeric) OVER(),2)::text AS "_amountTotal",
      (amount::numeric)::numeric AS "_amount", currency AS "_currency",
      MIN(currency) OVER() AS "_currencyMin", MAX(currency) OVER() AS "_currencyMax"
    FROM grouped ORDER BY bucket_order,currency LIMIT $13 OFFSET $14`;
}

function paymentDetailQuery(monthly = false): string {
  if (monthly) {
    return `WITH grouped AS (
      SELECT to_char(date_trunc('month',payment.operational_date),'YYYY-MM') AS month,
        payment.currency, COUNT(*)::int AS payments,
        ROUND(SUM(payment.amount),2)::text AS amount
      FROM payments payment
      JOIN loans loan ON loan.tenant_id=payment.tenant_id AND loan.id=payment.loan_id
      JOIN clients client ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id
      WHERE ${detailedLoanScope('loan')} AND payment.status='CONFIRMED'
        AND payment.operational_date BETWEEN $2::date AND $3::date
        AND ($8::uuid IS NULL OR payment.collection_branch_id=$8)
        AND ($12::text='' OR payment.receipt_number ILIKE $12
          OR loan.loan_number ILIKE $12
          OR ${clientNameSql('client')} ILIKE $12)
      GROUP BY date_trunc('month',payment.operational_date),payment.currency
    ) SELECT month,currency,payments,amount,COUNT(*) OVER()::int AS _total,
        ROUND(SUM(amount::numeric) OVER(),2)::text AS "_amountTotal",
      (amount::numeric)::numeric AS "_amount", currency AS "_currency",
      MIN(currency) OVER() AS "_currencyMin", MAX(currency) OVER() AS "_currencyMax"
      FROM grouped ORDER BY month DESC,currency LIMIT $13 OFFSET $14`;
  }
  return `SELECT payment.id AS "paymentId", payment.operational_date::text AS "operationalDate",
      payment.receipt_number AS "receiptNumber", payment.method::text AS method,
      payment.reference, payment.amount::text AS amount, payment.currency,
      distribution.principal::text AS "paidPrincipal", distribution.interest::text AS "paidInterest",
      distribution.charges::text AS "paidCharges", distribution.late_fee::text AS "paidLateFee",
      loan.id AS "loanId",loan.loan_number AS "loanNumber",client.id AS "clientId",
      ${clientNameSql('client')} AS "clientName",
      user_account.name AS "receivedBy",COUNT(*) OVER()::int AS _total,
      ROUND(SUM(payment.amount) OVER(),2)::text AS "_amountTotal",
      (payment.amount)::numeric AS "_amount", payment.currency AS "_currency",
      MIN(payment.currency) OVER() AS "_currencyMin", MAX(payment.currency) OVER() AS "_currencyMax"
    FROM payments payment
    JOIN loans loan ON loan.tenant_id=payment.tenant_id AND loan.id=payment.loan_id
    JOIN clients client ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id
    LEFT JOIN users user_account ON user_account.id=payment.received_by
    LEFT JOIN LATERAL (
      SELECT sum(allocation.principal_amount) AS principal, sum(allocation.interest_amount) AS interest,
             sum(allocation.charges_amount) AS charges, sum(allocation.late_fee_amount) AS late_fee
        FROM payment_allocations allocation
       WHERE allocation.tenant_id=payment.tenant_id AND allocation.payment_id=payment.id
    ) distribution ON true
    WHERE ${detailedLoanScope('loan')} AND payment.status='CONFIRMED'
      AND payment.operational_date BETWEEN $2::date AND $3::date
      AND ($8::uuid IS NULL OR payment.collection_branch_id=$8)
      AND ($12::text='' OR payment.receipt_number ILIKE $12
        OR loan.loan_number ILIKE $12
        OR ${clientNameSql('client')} ILIKE $12)
    ORDER BY payment.operational_date DESC,payment.created_at DESC,payment.id
    LIMIT $13 OFFSET $14`;
}

function principalPrepaymentDetailQuery(): string {
  return `SELECT payment.id AS "paymentId",
      payment.operational_date::text AS "operationalDate",
      payment.receipt_number AS "receiptNumber", payment.method::text AS method,
      payment.principal_strategy::text AS strategy, payment.reference,
      payment.amount::text AS amount, payment.currency,
      loan.id AS "loanId", loan.loan_number AS "loanNumber",
      client.id AS "clientId",
      ${clientNameSql('client')} AS "clientName",
      user_account.name AS "receivedBy", COUNT(*) OVER()::int AS _total,
      ROUND(SUM(payment.amount) OVER(),2)::text AS "_amountTotal",
      (payment.amount)::numeric AS "_amount", payment.currency AS "_currency",
      MIN(payment.currency) OVER() AS "_currencyMin", MAX(payment.currency) OVER() AS "_currencyMax"
    FROM payments payment
    JOIN loans loan ON loan.tenant_id=payment.tenant_id AND loan.id=payment.loan_id
    JOIN clients client ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id
    LEFT JOIN users user_account ON user_account.id=payment.received_by
    WHERE ${detailedLoanScope('loan')} AND payment.status='CONFIRMED'
      AND payment.payment_type::text='PRINCIPAL'
      AND payment.operational_date BETWEEN $2::date AND $3::date
      AND ($8::uuid IS NULL OR payment.collection_branch_id=$8)
      AND ($12::text='' OR payment.receipt_number ILIKE $12
        OR loan.loan_number ILIKE $12
        OR ${clientNameSql('client')} ILIKE $12)
    ORDER BY payment.operational_date DESC,payment.created_at DESC
    LIMIT $13 OFFSET $14`;
}

function workoutDetailQuery(): string {
  return `SELECT workout.id AS "workoutId",
      (workout.requested_at AT TIME ZONE organization.timezone)::date::text AS "requestedDate",
      workout.workout_type AS "workoutType", workout.status,
      source.id AS "loanId", source.loan_number AS "sourceLoanNumber",
      resulting.id AS "resultingLoanId",
      resulting.loan_number AS "resultingLoanNumber",
      client.id AS "clientId",
      ${clientNameSql('client')} AS "clientName",
      requester.name AS "requestedBy", workout.reason,
      COUNT(*) OVER()::int AS _total
    FROM loan_workouts workout
    JOIN loans source ON source.tenant_id=workout.tenant_id
      AND source.id=workout.source_loan_id
    JOIN clients client ON client.tenant_id=source.tenant_id
      AND client.id=source.client_id
    JOIN financial_organizations_177 organization ON organization.id=workout.tenant_id
    JOIN users requester ON requester.id=workout.requested_by
    LEFT JOIN loans resulting ON resulting.tenant_id=workout.tenant_id
      AND resulting.id=workout.resulting_loan_id
    WHERE ${detailedLoanScope('source', false)}
      AND ($5::text='' OR workout.status=$5)
      AND (workout.requested_at AT TIME ZONE organization.timezone)::date
        BETWEEN $2::date AND $3::date
      AND ($12::text='' OR source.loan_number ILIKE $12
        OR resulting.loan_number ILIKE $12
        OR ${clientNameSql('client')} ILIKE $12)
    ORDER BY workout.requested_at DESC LIMIT $13 OFFSET $14`;
}

function promiseDetailQuery(): string {
  return `SELECT promise.id AS "promiseId",promise.promised_date::text AS "promisedDate",
      promise.promised_amount::text AS amount,loan.currency,promise.status,
      loan.id AS "loanId",loan.loan_number AS "loanNumber",client.id AS "clientId",
      ${clientNameSql('client')} AS "clientName",
      user_account.name AS "recordedBy",COUNT(*) OVER()::int AS _total,
      ROUND(SUM(promise.promised_amount) OVER(),2)::text AS "_amountTotal",
      (promise.promised_amount)::numeric AS "_amount", loan.currency AS "_currency",
      MIN(loan.currency) OVER() AS "_currencyMin", MAX(loan.currency) OVER() AS "_currencyMax"
    FROM payment_promises promise
    JOIN loans loan ON loan.tenant_id=promise.tenant_id AND loan.id=promise.loan_id
    JOIN clients client ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id
    LEFT JOIN users user_account ON user_account.id=promise.recorded_by
    WHERE ${detailedLoanScope('loan', false)}
      AND promise.promised_date BETWEEN $2::date AND $3::date
      AND ($5::text='' OR promise.status=$5)
      AND ($8::uuid IS NULL OR promise.servicing_branch_id=$8)
      AND ($12::text='' OR loan.loan_number ILIKE $12
        OR ${clientNameSql('client')} ILIKE $12)
    ORDER BY promise.promised_date,promise.created_at DESC LIMIT $13 OFFSET $14`;
}

/*
 * REP-09: la moneda de una fila es la de los préstamos del cliente (una fila
 * por cliente y moneda) y da sentido a su saldo y vencido. Un cliente sin
 * préstamos no tiene moneda ni importes: moneda, saldo y vencido van nulos
 * (la pantalla muestra «—»), no DOP con ceros, y no entra en los totales por
 * moneda. Préstamos activos sí es 0: es un conteo.
 */
function clientDetailQuery(code: ReportCode): string {
  const extra = code === 'ACTIVE_CLIENTS'
    ? `AND client.status::text='ACTIVE'`
    : code === 'DELINQUENT_CLIENTS'
      ? `AND COALESCE(portfolio.overdue,0)>0`
      : '';
  return `WITH portfolio AS (
      SELECT loan.client_id,loan.currency,
        COUNT(*) FILTER (WHERE loan.status::text IN ('DISBURSED','ACTIVE','DEFAULTED'))::int AS active_loans,
        SUM(CASE WHEN loan.status::text IN ('DISBURSED','ACTIVE','DEFAULTED')
          THEN GREATEST(loan.total_payable-COALESCE(paid.amount,0),0) ELSE 0 END) AS balance,
        SUM(CASE WHEN ${liveLoan('loan')} THEN COALESCE(schedule.overdue,0) ELSE 0 END) AS overdue
      FROM loans loan
      LEFT JOIN LATERAL (SELECT ${schedulePaidSql('loan', 'AND pago.operational_date<=$11::date')} AS amount) paid ON true
      LEFT JOIN LATERAL (SELECT SUM(GREATEST(installment.total_amount-installment.paid_amount,0)) AS overdue
        FROM installments installment WHERE installment.tenant_id=loan.tenant_id
          AND installment.loan_id=loan.id AND installment.is_active=true
          AND installment.due_date<$11::date) schedule ON true
      WHERE loan.tenant_id=$1
        AND ($6::uuid IS NULL OR loan.assigned_to=$6)
        AND ($8::uuid IS NULL OR loan.servicing_branch_id=$8)
        AND ($9::boolean=false OR loan.assigned_to=$10)
      GROUP BY loan.client_id,loan.currency
    ) SELECT client.id AS "clientId",
      ${clientNameSql('client')} AS "clientName",
      CASE client.party_type WHEN 'COMPANY' THEN 'Empresa' ELSE 'Persona natural' END AS "partyTypeLabel",
      client.document_number AS "documentNumber",client.phone,client.email,
      client.status::text AS status,portfolio.currency,
      COALESCE(portfolio.active_loans,0)::int AS "activeLoans",
      ROUND(portfolio.balance,2)::text AS balance,
      ROUND(portfolio.overdue,2)::text AS overdue,
      COUNT(*) OVER()::int AS _total,
      ROUND(SUM(portfolio.balance) OVER(),2)::text AS "_amountTotal",
      portfolio.balance::numeric AS "_amount", portfolio.currency AS "_currency",
      MIN(portfolio.currency) OVER() AS "_currencyMin", MAX(portfolio.currency) OVER() AS "_currencyMax"
    FROM clients client LEFT JOIN portfolio ON portfolio.client_id=client.id
    WHERE client.tenant_id=$1
      AND ($15::boolean OR (client.is_archived=false AND client.is_anonymized=false))
      ${code === 'CLIENTS' ? "AND ($16::text='' OR client.party_type=$16::text)" : ''}
      AND ($7::uuid IS NULL OR client.id=$7)
      AND ($5::text='' OR client.status::text=$5)
      AND ($8::uuid IS NULL OR client.servicing_branch_id=$8)
      AND ($6::uuid IS NULL OR client.assigned_to=$6)
      ${extra}
      AND ($12::text='' OR ${clientNameSql('client')} ILIKE $12
        OR ((SELECT current_setting('app.client_read_personal', true) IS DISTINCT FROM 'false')
          AND (client.document_number ILIKE $12 OR client.phone ILIKE $12)))
    ORDER BY client.first_name,client.last_name,client.id,portfolio.currency LIMIT $13 OFFSET $14`;
}

/*
 * DIS-03 — desembolsos (opción C).
 *
 * Cada fila es un hecho de `loan_disbursements` y se conservan todas:
 * vigentes, reversados e internos. El origen es estructural (`origin`, 121):
 * `REAL_DISBURSEMENT` entregó dinero (EXTERNAL); `WORKOUT_RESTRUCTURE_INTERNAL`
 * es el desembolso interno del préstamo resultante de una reestructuración
 * (método INTERNAL) y no tiene reverso. El reverso es `status = 'REVERSED'`,
 * que el servicio de reverso fija junto con su `financial_reversals`. El
 * importe y la moneda son los del hecho, no el capital actual del préstamo.
 *
 * Las columnas `_metric_*` reparten el importe por concepto para el resumen
 * por moneda del resultado completo: bruto externo, reversos externos e
 * interno. El neto externo es bruto − reversos y nunca incluye lo interno.
 */
function disbursementDetailQuery(): string {
  const amount = 'COALESCE(disbursement.amount, loan.principal)';
  const currency = 'COALESCE(disbursement.currency, loan.currency)';
  const external = `disbursement.origin='REAL_DISBURSEMENT'`;
  return `SELECT disbursement.id AS "disbursementId",
      disbursement.operational_date::text AS "operationalDate",
      disbursement.status,ROUND(${amount},2)::text AS amount,${currency} AS currency,
      CASE WHEN ${external} THEN 'EXTERNAL' ELSE 'WORKOUT_INTERNAL' END AS origin,
      CASE WHEN ${external} THEN 'Externo' ELSE 'Reestructuración interna' END AS "originLabel",
      disbursement.method,
      CASE disbursement.method WHEN 'CASH' THEN 'Efectivo' WHEN 'TRANSFER' THEN 'Transferencia'
        WHEN 'CHECK' THEN 'Cheque' ELSE 'Interno' END AS "methodLabel",
      loan.id AS "loanId",loan.loan_number AS "loanNumber",client.id AS "clientId",
      ${clientNameSql('client')} AS "clientName",
      user_account.name AS "disbursedBy",COUNT(*) OVER()::int AS _total,
      ${currency} AS "_currency",
      MIN(${currency}) OVER() AS "_currencyMin", MAX(${currency}) OVER() AS "_currencyMax",
      CASE WHEN ${external} THEN ${amount} ELSE 0 END AS "_metric_externalGross",
      CASE WHEN ${external} AND disbursement.status='REVERSED' THEN ${amount} ELSE 0 END
        AS "_metric_externalReversals",
      CASE WHEN ${external} THEN 0 ELSE ${amount} END AS "_metric_internalWorkout"
    FROM loan_disbursements disbursement
    JOIN loans loan ON loan.tenant_id=disbursement.tenant_id AND loan.id=disbursement.loan_id
    JOIN clients client ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id
    LEFT JOIN users user_account ON user_account.id=disbursement.disbursed_by
    WHERE ${detailedLoanScope('loan', false)}
      AND disbursement.operational_date BETWEEN $2::date AND $3::date
      AND ($5::text='' OR disbursement.status=$5)
      AND ($12::text='' OR loan.loan_number ILIKE $12
        OR ${clientNameSql('client')} ILIKE $12)
    ORDER BY disbursement.operational_date DESC,disbursement.disbursed_at DESC
    LIMIT $13 OFFSET $14`;
}

function cashFlowDetailQuery(): string {
  return `WITH movements AS (
      SELECT payment.operational_date AS date,payment.currency,
        SUM(payment.amount) AS inflow,0::numeric AS outflow
      FROM payments payment JOIN loans loan
        ON loan.tenant_id=payment.tenant_id AND loan.id=payment.loan_id
      WHERE ${detailedLoanScope('loan')} AND payment.status='CONFIRMED'
        AND payment.operational_date BETWEEN $2::date AND $3::date
        AND ($8::uuid IS NULL OR payment.collection_branch_id=$8)
      GROUP BY payment.operational_date,payment.currency
      UNION ALL
      SELECT disbursement.operational_date,loan.currency,0,SUM(loan.principal)
      FROM loan_disbursements disbursement JOIN loans loan
        ON loan.tenant_id=disbursement.tenant_id AND loan.id=disbursement.loan_id
      WHERE ${detailedLoanScope('loan')} AND disbursement.status='CONFIRMED'
        AND disbursement.origin='REAL_DISBURSEMENT'
        AND disbursement.operational_date BETWEEN $2::date AND $3::date
      GROUP BY disbursement.operational_date,loan.currency
    ), grouped AS (SELECT date,currency,ROUND(SUM(inflow),2)::text AS inflow,
      ROUND(SUM(outflow),2)::text AS outflow,ROUND(SUM(inflow-outflow),2)::text AS net
      FROM movements GROUP BY date,currency)
    SELECT date::text,currency,inflow,outflow,net,COUNT(*) OVER()::int AS _total,
      ROUND(SUM(net::numeric) OVER(),2)::text AS "_amountTotal",
      (net::numeric)::numeric AS "_amount", currency AS "_currency",
      MIN(currency) OVER() AS "_currencyMin", MAX(currency) OVER() AS "_currencyMax"
    FROM grouped ORDER BY date DESC,currency LIMIT $13 OFFSET $14`;
}

/*
 * REP-07: una fila por cobrador y moneda real de su actividad, como el panel
 * de cobradores del resumen general. Antes el vencido se unía solo a la moneda
 * de lo cobrado y el de otra moneda se perdía. El vencido sigue siendo la
 * autoridad de siempre (cuotas activas vencidas con saldo de préstamos vivos);
 * cartera, clientes y cobrado se informan por la moneda de la fila. Un
 * cobrador sin actividad (sin cartera, cobros ni vencido en el alcance)
 * conserva su fila sin moneda ni importes (REP-07.1, como REP-09): no recibe
 * la moneda de la empresa ni entra en los totales; sus conteos son 0.
 */
function collectorDetailQuery(): string {
  return `WITH scoped AS (SELECT loan.* FROM loans loan WHERE ${detailedLoanScope('loan')}),
    assigned AS (SELECT assigned_to AS user_id,currency,COUNT(*)::int AS loans,
      COUNT(DISTINCT client_id)::int AS clients FROM scoped
      WHERE assigned_to IS NOT NULL GROUP BY assigned_to,currency),
    collected AS (SELECT payment.received_by AS user_id,payment.currency,
      COUNT(*)::int AS payments,SUM(payment.amount) AS amount
      FROM payments payment JOIN scoped loan ON loan.id=payment.loan_id
      WHERE payment.tenant_id=$1 AND payment.status='CONFIRMED'
        AND payment.operational_date BETWEEN $2::date AND $3::date
        AND ($8::uuid IS NULL OR payment.collection_branch_id=$8)
      GROUP BY payment.received_by,payment.currency),
    overdue AS (SELECT loan.assigned_to AS user_id,loan.currency,
      SUM(GREATEST(installment.total_amount-installment.paid_amount,0)) AS amount
      FROM installments installment JOIN scoped loan ON loan.id=installment.loan_id
      WHERE installment.tenant_id=$1 AND installment.is_active=true
        AND installment.due_date<$11::date AND installment.total_amount>installment.paid_amount
        AND ${liveLoan('loan')}
      GROUP BY loan.assigned_to,loan.currency), combined AS (
      SELECT user_account.id AS "collectorId",user_account.name AS "collectorName",
        COALESCE(assigned.loans,0)::int AS "assignedLoans",
        COALESCE(assigned.clients,0)::int AS "assignedClients",
        activity.currency,
        COALESCE(collected.payments,0)::int AS payments,
        CASE WHEN activity.currency IS NOT NULL
          THEN ROUND(COALESCE(collected.amount,0),2)::text END AS collected,
        CASE WHEN activity.currency IS NOT NULL
          THEN ROUND(COALESCE(overdue.amount,0),2)::text END AS overdue
      FROM memberships membership JOIN users user_account ON user_account.id=membership.user_id
      LEFT JOIN LATERAL (
        SELECT item.currency FROM assigned item WHERE item.user_id=user_account.id
        UNION SELECT item.currency FROM collected item WHERE item.user_id=user_account.id
        UNION SELECT item.currency FROM overdue item WHERE item.user_id=user_account.id
      ) activity ON true
      LEFT JOIN assigned ON assigned.user_id=user_account.id
        AND assigned.currency=activity.currency
      LEFT JOIN collected ON collected.user_id=user_account.id
        AND collected.currency=activity.currency
      LEFT JOIN overdue ON overdue.user_id=user_account.id
        AND overdue.currency=activity.currency
      WHERE membership.tenant_id=$1 AND membership.is_active=true
        AND ($6::uuid IS NULL OR user_account.id=$6)
        AND ($12::text='' OR user_account.name ILIKE $12)
    ) SELECT *,COUNT(*) OVER()::int AS _total,
      ROUND(SUM(collected::numeric) OVER(),2)::text AS "_amountTotal",
      ROUND(SUM(overdue::numeric) OVER(),2)::text AS "_overdueTotal",
      (collected::numeric)::numeric AS "_amount", (overdue::numeric)::numeric AS "_overdue",
      currency AS "_currency",
      MIN(currency) OVER() AS "_currencyMin", MAX(currency) OVER() AS "_currencyMax"
      FROM combined ORDER BY collected::numeric DESC NULLS LAST,"collectorName",currency
      LIMIT $13 OFFSET $14`;
}

function movementDetailQuery(): string {
  return `WITH movements AS (
      SELECT payment.operational_date AS operational_date,'PAYMENT'::text AS movement_type,
        payment.id AS resource_id,'payment'::text AS resource_type,
        payment.receipt_number AS reference,payment.amount,payment.currency,
        loan.id AS loan_id,loan.loan_number,client.id AS client_id,
        ${clientNameSql('client')} AS client_name
      FROM payments payment JOIN loans loan ON loan.tenant_id=payment.tenant_id AND loan.id=payment.loan_id
      JOIN clients client ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id
      WHERE ${detailedLoanScope('loan')} AND payment.status='CONFIRMED'
        AND payment.operational_date BETWEEN $2::date AND $3::date
        AND ($8::uuid IS NULL OR payment.collection_branch_id=$8)
      UNION ALL
      SELECT disbursement.operational_date,'DISBURSEMENT',disbursement.id,'loan',
        loan.loan_number,loan.principal,loan.currency,loan.id,loan.loan_number,client.id,
        ${clientNameSql('client')}
      FROM loan_disbursements disbursement JOIN loans loan
        ON loan.tenant_id=disbursement.tenant_id AND loan.id=disbursement.loan_id
      JOIN clients client ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id
      WHERE ${detailedLoanScope('loan')} AND disbursement.status='CONFIRMED'
        AND disbursement.origin='REAL_DISBURSEMENT'
        AND disbursement.operational_date BETWEEN $2::date AND $3::date
    ) SELECT operational_date::text AS "operationalDate",
      movement_type AS "movementType",resource_id AS "resourceId",
      resource_type AS "resourceType",reference,amount::text,currency,
      loan_id AS "loanId",loan_number AS "loanNumber",client_id AS "clientId",
      client_name AS "clientName",COUNT(*) OVER()::int AS _total,
      ROUND(SUM(CASE WHEN movement_type='PAYMENT' THEN amount ELSE -amount END) OVER(),2)::text AS "_amountTotal",
      (CASE WHEN movement_type='PAYMENT' THEN amount ELSE -amount END)::numeric AS "_amount", currency AS "_currency",
      MIN(currency) OVER() AS "_currencyMin", MAX(currency) OVER() AS "_currencyMax"
    FROM movements WHERE ($12::text='' OR reference ILIKE $12 OR loan_number ILIKE $12
      OR client_name ILIKE $12) ORDER BY operational_date DESC,reference
    LIMIT $13 OFFSET $14`;
}

function operationalSummaryQuery(): string {
  return `WITH scoped AS (SELECT loan.* FROM loans loan WHERE ${detailedLoanScope('loan')}),
    paid AS (${schedulePaidByLoanSql({
      tenantParam: '$1',
      extraJoin: 'JOIN scoped loan ON loan.id=pago.loan_id',
      extraWhere: 'AND pago.operational_date<=$11::date'
    })}),
    overdue AS (SELECT loan.currency,
        SUM(GREATEST(installment.total_amount-installment.paid_amount,0)) AS amount
      FROM installments installment JOIN scoped loan ON loan.id=installment.loan_id
      WHERE installment.tenant_id=$1 AND installment.is_active=true
      AND installment.due_date<$11::date AND installment.total_amount>installment.paid_amount
      AND ${liveLoan('loan')}
      GROUP BY loan.currency),
    metrics AS (
      SELECT 'Cartera activa' AS metric,loan.currency,
        SUM(GREATEST(loan.total_payable-COALESCE(paid.amount,0),0)) AS amount FROM scoped loan
        LEFT JOIN paid ON paid.loan_id=loan.id WHERE loan.status::text IN ('DISBURSED','ACTIVE','DEFAULTED') GROUP BY loan.currency
      UNION ALL SELECT 'Cobrado en el período',payment.currency,SUM(payment.amount)
        FROM payments payment JOIN scoped loan ON loan.id=payment.loan_id
        WHERE payment.tenant_id=$1 AND payment.status='CONFIRMED'
          AND payment.operational_date BETWEEN $2::date AND $3::date
          AND ($8::uuid IS NULL OR payment.collection_branch_id=$8) GROUP BY payment.currency
      UNION ALL SELECT 'Cartera vencida',COALESCE(overdue.currency,organization.currency),
        COALESCE(overdue.amount,0)
        FROM financial_organizations_177 organization LEFT JOIN overdue ON true
        WHERE organization.id=$1
    ) SELECT metric,currency,ROUND(amount,2)::text AS amount,
      COUNT(*) OVER()::int AS _total FROM metrics ORDER BY metric,currency LIMIT $13 OFFSET $14`;
}

function generalBalanceDetailQuery(): string {
  return `WITH balances AS (
      SELECT account.code AS account_code,account.name AS account_name,
        account.account_type,account.normal_balance,entry.currency,
        SUM(CASE WHEN line.direction='DEBIT' THEN line.amount ELSE 0 END) AS debits,
        SUM(CASE WHEN line.direction='CREDIT' THEN line.amount ELSE 0 END) AS credits
      FROM accounting_journal_lines line
      JOIN accounting_journal_entries entry ON entry.tenant_id=line.tenant_id
        AND entry.id=line.entry_id
      JOIN accounting_chart_of_accounts account ON account.tenant_id=line.tenant_id
        AND account.id=line.account_id
      WHERE line.tenant_id=$1
        AND entry.entry_kind='POSTING'
        AND entry.operational_date BETWEEN $2::date AND $3::date
        AND ($8::uuid IS NULL OR line.branch_id=$8)
        AND ($12::text='' OR account.code ILIKE $12 OR account.name ILIKE $12)
      GROUP BY account.code,account.name,account.account_type,
        account.normal_balance,entry.currency
    ) SELECT account_code AS "accountCode",account_name AS "accountName",
      account_type AS "accountType",currency,
      ROUND(debits,2)::text AS debits,ROUND(credits,2)::text AS credits,
      ROUND(CASE WHEN normal_balance='DEBIT' THEN debits-credits
        ELSE credits-debits END,2)::text AS balance,
      COUNT(*) OVER()::int AS _total,
      ROUND(SUM(debits) OVER(),2)::text AS "_debitTotal",
      ROUND(SUM(credits) OVER(),2)::text AS "_creditTotal",
      debits AS "_debit", credits AS "_credit", currency AS "_currency",
      MIN(currency) OVER() AS "_currencyMin", MAX(currency) OVER() AS "_currencyMax"
    FROM balances ORDER BY account_code,currency LIMIT $13 OFFSET $14`;
}

function cashRegistersDetailQuery(): string {
  return `WITH register_totals AS (
      SELECT register.id,register.code,register.name,register.status,
        register.currency,branch.name AS branch_name,
        (SELECT COUNT(*)::int FROM cash_sessions counted_session
          WHERE counted_session.tenant_id=register.tenant_id
            AND counted_session.cash_register_id=register.id
            AND counted_session.operational_date BETWEEN $2::date AND $3::date) AS sessions,
        COALESCE((SELECT SUM(opening_session.opening_amount)
          FROM cash_sessions opening_session
          WHERE opening_session.tenant_id=register.tenant_id
            AND opening_session.cash_register_id=register.id
            AND opening_session.operational_date BETWEEN $2::date AND $3::date),0) AS openings,
        COALESCE((SELECT SUM(payment.amount) FROM payments payment
          JOIN cash_sessions payment_session ON payment_session.tenant_id=payment.tenant_id
            AND payment_session.id=payment.cash_session_id
          WHERE payment.tenant_id=$1 AND payment.status='CONFIRMED'
            AND payment_session.cash_register_id=register.id
            AND payment.operational_date BETWEEN $2::date AND $3::date),0)
        + COALESCE((SELECT SUM(movement.amount) FROM cash_movements movement
          JOIN cash_sessions movement_session ON movement_session.tenant_id=movement.tenant_id
            AND movement_session.id=movement.cash_session_id
          WHERE movement.tenant_id=$1 AND movement.status='POSTED'
            AND movement.direction='INFLOW'
            AND movement_session.cash_register_id=register.id
            AND movement.operational_date BETWEEN $2::date AND $3::date),0) AS inflows,
        COALESCE((SELECT SUM(movement.amount) FROM cash_movements movement
          JOIN cash_sessions movement_session ON movement_session.tenant_id=movement.tenant_id
            AND movement_session.id=movement.cash_session_id
          WHERE movement.tenant_id=$1 AND movement.status='POSTED'
            AND movement.direction='OUTFLOW'
            AND movement_session.cash_register_id=register.id
            AND movement.operational_date BETWEEN $2::date AND $3::date),0) AS outflows
      FROM cash_registers register
      JOIN branches branch ON branch.tenant_id=register.tenant_id
        AND branch.id=register.branch_id
      WHERE register.tenant_id=$1 AND ($8::uuid IS NULL OR register.branch_id=$8)
        AND ($5::text='' OR register.status=$5)
        AND ($12::text='' OR register.code ILIKE $12 OR register.name ILIKE $12
          OR branch.name ILIKE $12)
    ) SELECT id AS "cashRegisterId",code,name AS "registerName",
      branch_name AS "branchName",status,currency,sessions,
      ROUND(openings,2)::text AS openings,ROUND(inflows,2)::text AS inflows,
      ROUND(outflows,2)::text AS outflows,
      ROUND(openings+inflows-outflows,2)::text AS balance,
      COUNT(*) OVER()::int AS _total,
      ROUND(SUM(openings+inflows-outflows) OVER(),2)::text AS "_amountTotal",
      (openings+inflows-outflows)::numeric AS "_amount", currency AS "_currency",
      MIN(currency) OVER() AS "_currencyMin", MAX(currency) OVER() AS "_currencyMax"
    FROM register_totals ORDER BY "branchName","registerName"
    LIMIT $13 OFFSET $14`;
}

/*
 * REP-06: libro histórico de eventos de Caja.
 *
 * Un hecho original conserva su efecto en su fecha aunque después se revierta;
 * el reverso entra como evento compensatorio en la fecha en que Caja lo
 * registró. Caja no escribe una fila compensatoria para el reverso genérico ni
 * para la anulación de un cobro: deja el original REVERSED/VOIDED. El evento
 * se deriva de esos mismos hechos, sin otra fuente:
 *   - movimiento REVERSED: el reverso solo se admite con la jornada abierta,
 *     así que ocurre en la fecha operativa de su jornada (la misma con la que
 *     se reversa su asiento);
 *   - cobro VOIDED con la jornada cerrada: el ajuste PAYMENT_REVERSAL que Caja
 *     registra con la fecha operativa de la anulación;
 *   - cobro VOIDED con la jornada abierta (sin ajuste): la jornada lo deja de
 *     esperar, así que el evento queda en la fecha de esa jornada.
 * Los reversos con fila propia (el de un desembolso en efectivo) ya son un
 * movimiento POSTED y no se derivan de nuevo. Caja no revierte parcialmente:
 * el evento compensa el importe completo.
 */
function cashMovementsDetailQuery(): string {
  const sessionScope = `JOIN cash_sessions session ON session.tenant_id=%T.tenant_id
        AND session.id=%T.cash_session_id
      JOIN cash_registers register ON register.tenant_id=session.tenant_id
        AND register.id=session.cash_register_id
      JOIN branches branch ON branch.tenant_id=register.tenant_id
        AND branch.id=register.branch_id`;
  const paymentScope = `${sessionScope.replaceAll('%T', 'payment')}
      JOIN loans loan ON loan.tenant_id=payment.tenant_id AND loan.id=payment.loan_id
      JOIN clients client ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id`;
  const movementScope = sessionScope.replaceAll('%T', 'movement');
  const paymentReversalDate = 'COALESCE(adjustment.operational_date,session.operational_date)';
  return `WITH cash_activity AS (
      SELECT payment.operational_date,payment.created_at,
        register.id AS register_id,register.name AS register_name,
        branch.name AS branch_name,'PAYMENT'::text AS movement_type,
        'ORIGINAL'::text AS event,
        'INFLOW'::text AS direction,payment.status::text AS status,
        payment.amount,payment.currency,payment.reference,
        NULL::uuid AS movement_id,
        payment.id AS payment_id,loan.id AS loan_id,loan.loan_number,
        client.id AS client_id,
        ${clientNameSql('client')} AS client_name,
        payment.received_by AS user_id
      FROM payments payment
      ${paymentScope}
      WHERE payment.tenant_id=$1 AND payment.status IN ('CONFIRMED','VOIDED')
        AND payment.operational_date BETWEEN $2::date AND $3::date
        AND ($8::uuid IS NULL OR payment.collection_branch_id=$8)
      UNION ALL
      SELECT ${paymentReversalDate},COALESCE(adjustment.created_at,payment.voided_at),
        register.id,register.name,branch.name,'PAYMENT','REVERSAL',
        COALESCE(adjustment.effect_direction,'OUTFLOW'),payment.status::text,
        COALESCE(adjustment.amount,payment.amount),payment.currency,
        COALESCE(adjustment.reason,payment.void_reason),NULL,
        payment.id,loan.id,loan.loan_number,client.id,
        ${clientNameSql('client')},payment.voided_by
      FROM payments payment
      ${paymentScope}
      LEFT JOIN cash_post_closure_adjustments adjustment
        ON adjustment.tenant_id=payment.tenant_id AND adjustment.payment_id=payment.id
        AND adjustment.adjustment_type='PAYMENT_REVERSAL'
      WHERE payment.tenant_id=$1 AND payment.status='VOIDED'
        AND ${paymentReversalDate} BETWEEN $2::date AND $3::date
        AND ($8::uuid IS NULL OR payment.collection_branch_id=$8)
      UNION ALL
      SELECT movement.operational_date,movement.created_at,
        register.id,register.name,branch.name,movement.movement_type,'ORIGINAL',
        movement.direction,movement.status,movement.amount,movement.currency,
        movement.reason,movement.id,NULL,NULL,NULL,NULL,NULL,movement.created_by
      FROM cash_movements movement
      ${movementScope}
      WHERE movement.tenant_id=$1
        AND movement.operational_date BETWEEN $2::date AND $3::date
        AND ($8::uuid IS NULL OR movement.branch_id=$8)
      UNION ALL
      SELECT session.operational_date,movement.reversed_at,
        register.id,register.name,branch.name,movement.movement_type,'REVERSAL',
        CASE WHEN movement.direction='INFLOW' THEN 'OUTFLOW' ELSE 'INFLOW' END,
        movement.status,movement.amount,movement.currency,
        movement.reversal_reason,movement.id,NULL,NULL,NULL,NULL,NULL,movement.reversed_by
      FROM cash_movements movement
      ${movementScope}
      WHERE movement.tenant_id=$1 AND movement.status='REVERSED'
        AND session.operational_date BETWEEN $2::date AND $3::date
        AND ($8::uuid IS NULL OR movement.branch_id=$8)
    ) SELECT operational_date::text AS "operationalDate",
      register_id AS "cashRegisterId",register_name AS "registerName",
      branch_name AS "branchName",movement_type AS "movementType",
      event,CASE event WHEN 'REVERSAL' THEN 'Reverso' ELSE 'Original' END AS "eventLabel",
      direction,status,
      amount::text,currency,reference,movement_id AS "movementId",payment_id AS "paymentId",
      loan_id AS "loanId",loan_number AS "loanNumber",client_id AS "clientId",
      client_name AS "clientName",COUNT(*) OVER()::int AS _total,
      ROUND(SUM(CASE WHEN direction='INFLOW' THEN amount ELSE -amount END) OVER(),2)::text AS "_amountTotal",
      (CASE WHEN direction='INFLOW' THEN amount ELSE -amount END)::numeric AS "_amount", currency AS "_currency",
      MIN(currency) OVER() AS "_currencyMin", MAX(currency) OVER() AS "_currencyMax"
    FROM cash_activity WHERE ($5::text='' OR status=$5)
      AND ($6::uuid IS NULL OR user_id=$6)
      AND ($12::text='' OR register_name ILIKE $12 OR branch_name ILIKE $12
        OR reference ILIKE $12 OR loan_number ILIKE $12 OR client_name ILIKE $12)
    ORDER BY operational_date DESC,created_at DESC LIMIT $13 OFFSET $14`;
}


/*
 * Reportes de personal y nómina.
 *
 * Se agrupan en un mapa en lugar de alargar la cadena de ternarios de abajo,
 * que ya era difícil de leer con veinticinco entradas. Cada consulta recibe
 * los mismos parámetros que las demás para que el paginador y los filtros
 * comunes sigan funcionando sin casos especiales.
 */
function employeeReportQuery(code: ReportCode): string {
  const contractsOnly = code === 'EMPLOYEE_CONTRACTS_EXPIRING';
  const salaries = code === 'EMPLOYEE_SALARIES';
  return `
    WITH scoped AS (
      SELECT employee.id,
             employee.employee_code AS "employeeCode",
             btrim(employee.first_name || ' ' || employee.last_name)
               AS "employeeName",
             employee.position, employee.department,
             COALESCE(branch.name, 'Sin sucursal') AS "branchName",
             employee.hired_on AS "hiredOn",
             employee.status,
             employee.contract_ends_on AS "contractEndsOn",
             (employee.contract_ends_on - CURRENT_DATE)::int AS "daysRemaining",
             employee.base_salary AS "baseSalary",
             employee.pay_frequency AS "payFrequency"
        FROM employees AS employee
        LEFT JOIN branches AS branch
          ON branch.id = employee.branch_id AND branch.tenant_id = employee.tenant_id
       WHERE employee.tenant_id = $1
         AND ($8::uuid IS NULL OR employee.branch_id = $8::uuid)
         AND ($12 = '' OR concat_ws(' ',
               employee.first_name, employee.last_name,
               employee.employee_code, employee.position
             ) ILIKE $12)
         ${contractsOnly ? `
         AND employee.status = 'ACTIVE'
         AND employee.contract_ends_on IS NOT NULL
         AND employee.contract_ends_on <= CURRENT_DATE + 90` : ''}
         ${salaries ? `AND employee.status = 'ACTIVE'` : ''}
    )
    SELECT *, COUNT(*) OVER()::int AS "totalCount"
      FROM scoped
     ORDER BY ${contractsOnly ? '"daysRemaining"' : '"employeeName"'}
     LIMIT $13 OFFSET $14`;
}

function employeeAdvancesQuery(): string {
  return `
    WITH scoped AS (
      SELECT advance.id,
             employee.employee_code AS "employeeCode",
             btrim(employee.first_name || ' ' || employee.last_name)
               AS "employeeName",
             advance.granted_on AS "grantedOn",
             advance.amount, advance.installments,
             advance.outstanding, advance.status
        FROM employee_advances AS advance
        JOIN employees AS employee
          ON employee.id = advance.employee_id
         AND employee.tenant_id = advance.tenant_id
       WHERE advance.tenant_id = $1
         AND ($2::date IS NULL OR advance.granted_on >= $2::date)
         AND ($3::date IS NULL OR advance.granted_on <= $3::date)
         AND ($12 = '' OR concat_ws(' ',
               employee.first_name, employee.last_name, employee.employee_code
             ) ILIKE $12)
    )
    SELECT *, COUNT(*) OVER()::int AS "totalCount"
      FROM scoped ORDER BY "grantedOn" DESC
     LIMIT $13 OFFSET $14`;
}

/**
 * Renglones de nómina.
 *
 * Sale de `employee_snapshot`, la copia guardada al calcular, no de la ficha
 * actual: un reporte de febrero tiene que decir el cargo y el sueldo que la
 * persona tenía en febrero.
 *
 * Las nóminas anuladas quedan fuera: no se pagaron.
 */
function payrollItemsQuery(byEmployee: boolean): string {
  return `
    WITH scoped AS (
      SELECT period.name AS "periodName", period.pay_date AS "payDate",
             item.employee_snapshot->>'employeeCode' AS "employeeCode",
             item.employee_snapshot->>'fullName' AS "employeeName",
             item.employee_snapshot->>'position' AS "position",
             item.gross_amount AS "grossAmount",
             item.deductions_amount AS "deductionsAmount",
             item.net_amount AS "netAmount"
        FROM payroll_items AS item
        JOIN payroll_periods AS period
          ON period.id = item.period_id AND period.tenant_id = item.tenant_id
       WHERE item.tenant_id = $1
         AND period.status <> 'CANCELED'
         AND ($2::date IS NULL OR period.pay_date >= $2::date)
         AND ($3::date IS NULL OR period.pay_date <= $3::date)
         AND ($8::uuid IS NULL OR period.branch_id = $8::uuid)
         AND ($12 = '' OR concat_ws(' ',
               item.employee_snapshot->>'fullName',
               item.employee_snapshot->>'employeeCode'
             ) ILIKE $12)
    )
    SELECT *, COUNT(*) OVER()::int AS "totalCount"
      FROM scoped
     ORDER BY ${byEmployee
       ? '"employeeName", "payDate" DESC'
       : '"payDate" DESC, "employeeName"'}
     LIMIT $13 OFFSET $14`;
}

/** Masa salarial agrupada: cuánto cuesta cada sucursal y departamento. */
function payrollCostQuery(): string {
  return `
    WITH scoped AS (
      SELECT COALESCE(item.employee_snapshot->>'branchName', 'Sin sucursal')
               AS "branchName",
             COALESCE(NULLIF(item.employee_snapshot->>'department', ''), 'Sin área')
               AS department,
             COUNT(DISTINCT item.employee_id)::int AS "employeeCount",
             SUM(item.gross_amount) AS "grossAmount",
             SUM(item.deductions_amount) AS "deductionsAmount",
             SUM(item.net_amount) AS "netAmount"
        FROM payroll_items AS item
        JOIN payroll_periods AS period
          ON period.id = item.period_id AND period.tenant_id = item.tenant_id
       WHERE item.tenant_id = $1
         AND period.status <> 'CANCELED'
         AND ($2::date IS NULL OR period.pay_date >= $2::date)
         AND ($3::date IS NULL OR period.pay_date <= $3::date)
         AND ($8::uuid IS NULL OR period.branch_id = $8::uuid)
       GROUP BY 1, 2
    )
    SELECT *, COUNT(*) OVER()::int AS "totalCount"
      FROM scoped ORDER BY "netAmount" DESC
     LIMIT $13 OFFSET $14`;
}

/** Cuánto se pagó por cada concepto y a cuánta gente le tocó. */
function payrollConceptTotalsQuery(): string {
  return `
    WITH scoped AS (
      SELECT period.name AS "periodName",
             CASE line.kind WHEN 'EARNING' THEN 'Ingreso' ELSE 'Deducción' END
               AS kind,
             line.label,
             COUNT(DISTINCT item.employee_id)::int AS "employeeCount",
             SUM(line.amount) AS amount
        FROM payroll_item_lines AS line
        JOIN payroll_items AS item
          ON item.id = line.item_id AND item.tenant_id = line.tenant_id
        JOIN payroll_periods AS period
          ON period.id = item.period_id AND period.tenant_id = item.tenant_id
       WHERE line.tenant_id = $1
         AND period.status <> 'CANCELED'
         AND ($2::date IS NULL OR period.pay_date >= $2::date)
         AND ($3::date IS NULL OR period.pay_date <= $3::date)
         AND ($8::uuid IS NULL OR period.branch_id = $8::uuid)
       GROUP BY 1, 2, 3
    )
    SELECT *, COUNT(*) OVER()::int AS "totalCount"
      FROM scoped ORDER BY "periodName" DESC, kind, amount DESC
     LIMIT $13 OFFSET $14`;
}

const PAYROLL_REPORT_QUERIES: Partial<Record<ReportCode, () => string>> = {
  EMPLOYEES: () => employeeReportQuery('EMPLOYEES'),
  EMPLOYEE_CONTRACTS_EXPIRING: () =>
    employeeReportQuery('EMPLOYEE_CONTRACTS_EXPIRING'),
  EMPLOYEE_SALARIES: () => employeeReportQuery('EMPLOYEE_SALARIES'),
  EMPLOYEE_ADVANCES: employeeAdvancesQuery,
  PAYROLL_BY_PERIOD: () => payrollItemsQuery(false),
  EMPLOYEE_PAYROLL_HISTORY: () => payrollItemsQuery(true),
  PAYROLL_COST: payrollCostQuery,
  PAYROLL_EARNINGS_DEDUCTIONS: payrollConceptTotalsQuery
};

/* Lee los componentes del hecho original. El reverso formal conserva su asiento
 * y referencia al original, sin volver a haberse generado los componentes. */
function creditAccountingReport(provisions: boolean): string {
  const components = provisions ? "('PROVISION_ALLOWANCE')"
    : "('CHARGE_OFF_ALLOWANCE','CHARGE_OFF_LOSS','CHARGE_OFF_PRINCIPAL','CHARGE_OFF_INTEREST'," +
      "'CHARGE_OFF_LATE_FEE','CHARGE_OFF_FEE','CHARGE_OFF_DEFERRED_FEE','CHARGE_OFF_CAPITALIZATION','RECOVERY')";
  const recordedPolicy = provisions ? `adjustment.detail->>'policyVersion' AS "policyVersion",
      adjustment.detail->>'exposureBase' AS "exposureBase",` : '';
  const adjustmentSource = provisions ? `JOIN accounting_events origin
      ON origin.tenant_id=event.tenant_id AND origin.id=component.event_id
    LEFT JOIN loan_accounting_adjustments adjustment
      ON adjustment.tenant_id=origin.tenant_id AND adjustment.loan_id=component.loan_id
      AND origin.source_type='loan_accounting_adjustment' AND origin.source_id=adjustment.id` : '';
  return `SELECT entry.operational_date::text AS "operationalDate", loan.id AS "loanId",
      loan.loan_number AS "loanNumber", component.component, entry.currency, ${recordedPolicy}
      component.amount::text AS amount,
      CASE WHEN event.reversal_of_event_id IS NULL THEN component.direction
        WHEN component.direction='DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END AS direction,
      CASE WHEN event.reversal_of_event_id IS NULL THEN 'Original' ELSE 'Reverso' END AS "entryClass",
      COUNT(*) OVER()::int AS _total
    FROM accounting_events event
    JOIN accounting_journal_entries entry ON entry.tenant_id=event.tenant_id AND entry.id=event.journal_entry_id
    JOIN accounting_event_components component ON component.tenant_id=event.tenant_id
      AND component.event_id=COALESCE(event.reversal_of_event_id,event.id)
    JOIN loans loan ON loan.tenant_id=component.tenant_id AND loan.id=component.loan_id
    ${adjustmentSource}
    WHERE event.tenant_id=$1 AND entry.entry_kind='POSTING' AND component.component IN ${components}
      AND entry.operational_date BETWEEN $2::date AND $3::date
      AND ($4::uuid IS NULL OR loan.product_id=$4)
      AND ($8::uuid IS NULL OR component.branch_id=$8)
      AND ($9::boolean=false OR loan.assigned_to=$10)
      AND ($12::text='' OR loan.loan_number ILIKE $12)
    ORDER BY entry.operational_date DESC, entry.id, component.id LIMIT $13 OFFSET $14`;
}

export async function detailedReportData(
  client: PoolClient,
  tenantId: string,
  filters: DetailedReportFilters,
  code: ReportCode,
  page: number,
  pageSize: number | null
): Promise<DetailedReportData> {
  const params = detailedParameters(tenantId, filters, page, pageSize);
  if (code === 'CLIENTS') params.push(filters.partyType ?? '');
  if (code === 'LOAN_LOSS_PROVISIONS' || code === 'LOAN_CHARGE_OFF_RECOVERIES') {
    return runDetailedQuery(client, creditAccountingReport(code === 'LOAN_LOSS_PROVISIONS'), params);
  }
  const expressions = reportSortExpressions(code);
  const sortPrefix = filters.sortBy && Object.hasOwn(expressions, filters.sortBy)
    ? `${expressions[filters.sortBy]} ${filters.sortDirection === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, `
    : '';
  const payrollQuery = PAYROLL_REPORT_QUERIES[code];
  if (payrollQuery) {
    return runDetailedQuery(client, payrollQuery(), params);
  }
  const query = code === 'INSTALLMENTS' || code === 'COLLECTION_PROJECTION'
    ? installmentDetailQuery(code === 'COLLECTION_PROJECTION', sortPrefix)
    : code === 'AGING_BALANCE'
      ? agingDetailQuery()
      : code === 'COLLECTIONS_PERIOD' || code === 'PAYMENTS_RECEIVED'
        ? paymentDetailQuery()
        : code === 'PRINCIPAL_PREPAYMENTS'
          ? principalPrepaymentDetailQuery()
        : code === 'COLLECTIONS_MONTHLY'
          ? paymentDetailQuery(true)
          : code === 'PAYMENT_PROMISES'
            ? promiseDetailQuery()
            : code === 'CLIENTS' || code === 'ACTIVE_CLIENTS' || code === 'DELINQUENT_CLIENTS'
              ? clientDetailQuery(code)
            : code === 'DISBURSEMENTS'
              ? disbursementDetailQuery()
              : code === 'LOAN_WORKOUTS'
                ? workoutDetailQuery()
                : code === 'DAILY_CASH_FLOW'
                  ? cashFlowDetailQuery()
                  : code === 'PORTFOLIO_BY_COLLECTOR'
                    ? collectorDetailQuery()
                    : code === 'MOVEMENTS'
                      ? movementDetailQuery()
                      : code === 'GENERAL_BALANCE'
                        ? generalBalanceDetailQuery()
                        : code === 'CASH_REGISTERS'
                          ? cashRegistersDetailQuery()
                          : code === 'CASH_MOVEMENTS'
                            ? cashMovementsDetailQuery()
                      : code === 'OPERATIONAL_SUMMARY'
                        ? operationalSummaryQuery()
                        : loanDetailQuery(code, sortPrefix);
  return runDetailedQuery(client, query, params);
}

export async function detailedReportOptions(
  client: PoolClient,
  tenantId: string,
  include: {
    products?: boolean;
    users?: boolean;
    clients?: boolean;
    clientId?: string;
    branches?: boolean;
  } = {},
  clientScope: ClientOptionScope = { readArchivedClients: false, assignedOnly: false, userId: null }
) {
  const products = include.products === false
    ? `'[]'::jsonb`
    : `COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name)
        FROM loan_products WHERE tenant_id=$1 AND is_active=true),'[]'::jsonb)`;
  const users = include.users === false
    ? `'[]'::jsonb`
    : `COALESCE((SELECT jsonb_agg(jsonb_build_object('id',user_account.id,'name',user_account.name) ORDER BY user_account.name)
        FROM memberships membership JOIN users user_account ON user_account.id=membership.user_id
        WHERE membership.tenant_id=$1 AND membership.is_active=true),'[]'::jsonb)`;
  const includeClients = include.clients !== false && include.clientId !== '';
  if (include.products === false && include.users === false && !includeClients && include.branches === false) {
    return { products: [], users: [], clients: [], branches: [] };
  }
  const selectedOnly = include.clientId !== undefined;
  const clients = includeClients ? clientOptionsSql(selectedOnly) : `'[]'::jsonb`;
  const branches = include.branches === false
    ? `'[]'::jsonb`
    : `COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY is_main DESC,name)
        FROM branches WHERE tenant_id=$1 AND status='ACTIVE'),'[]'::jsonb)`;
  const result = await client.query(
    `SELECT jsonb_build_object(
      'products',${products},
      'users',${users},
      'clients',${clients},
      'branches',${branches}
    ) AS value`,
    includeClients
      ? [tenantId, ...clientOptionParameters(clientScope), ...(selectedOnly ? [include.clientId] : [])]
      : [tenantId]
  );
  return result.rows[0]?.value ?? { products: [], users: [], clients: [], branches: [] };
}
