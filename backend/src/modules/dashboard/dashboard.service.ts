import { schedulePaidByLoanSql } from '../loans/loan-balance.sql.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import type { RequestHandler } from 'express';
import {
  assignedPortfolioOnly,
  authOf
} from '../../shared/http/request-helpers.js';
import { operationalContext } from '../reports/reports.repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { canReadArchivedClients } from '../customers/client-lifecycle.rules.js';
import { dashboardRepository as repository } from './dashboard.repository.js';
import { loanSnapshot, type LoanAccountingSnapshot } from '../accounting/loan-accounting.repository.js';
import { minorToMoneyText } from '../../shared/money.js';
import { clientNameSql } from '../../shared/client-display-name.js';

/** Presentation ratio only: principal amounts come from the existing financial authority. */
export function capitalRepaymentProgress(
  snapshot: Pick<LoanAccountingSnapshot, 'principalMinor' | 'principalPaidMinor'> | undefined,
  disbursedAt: unknown
) {
  const original = snapshot?.principalMinor;
  const amortized = snapshot?.principalPaidMinor;
  const amounts = {
    originalPrincipal: original === undefined ? null : minorToMoneyText(original),
    amortizedPrincipal: amortized === undefined ? null : minorToMoneyText(amortized)
  };
  if (original === undefined || amortized === undefined || original <= 0n) {
    return { ...amounts, percentage: null, state: 'INVALID_BASE' as const };
  }
  if (!disbursedAt) return { ...amounts, percentage: null, state: 'UNDISBURSED' as const };
  // Four decimal places, truncated: a partially repaid loan cannot round to 100%.
  // Money remains integer cents; Number is used only at the JSON presentation edge.
  const percentage = Number(amortized * 1_000_000n / original) / 10_000;
  const state = amortized < 0n || amortized > original ? 'INCONSISTENT' as const : 'AVAILABLE' as const;
  return { ...amounts, percentage, state };
}

export const getDashboard: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const assignedOnly = assignedPortfolioOnly(req);
    // Inicio permite agregados; nunca concede por sí solo fichas identificables.
    const clientsVisible = hasPermission(auth, 'clients.view');
    const readArchived = canReadArchivedClients(auth.permissions);
    const dueVisible = clientsVisible && (hasPermission(auth, 'collections.view') || hasPermission(auth, 'loans.view'));
    const loansVisible = clientsVisible && hasPermission(auth, 'loans.view');
    // El gráfico mensual lo usa el Dashboard Web. Mobile no lo renderiza y
    // lo desactiva explícitamente para evitar trabajo/bytes inútiles, sin
    // alterar la fuente de verdad de las métricas ni el contrato Web.
    const includeMonthly = req.query.includeMonthly !== 'false';
    const data = await repository.withTenant(auth.tenantId, async (client) => {
      const policy = await operationalContext(client, auth.tenantId);
      // Una sola fecha operativa, calculada por backend con la zona horaria
      // del tenant. La respuesta la expone para que Web y Mobile clasifiquen
      // vencidos con el mismo corte, sin depender del reloj del dispositivo.
      const today = policy.operationalDate as string;
      /*
       * Los cortes de mes se calculan aquí y viajan como parámetros.
       *
       * Escritos dentro del SQL —como `date_trunc(payment_date AT TIME ZONE
       * ...)` o como un `WITH months AS (...)`— el filtro acaba aplicándose
       * después de leer la tabla entera:
       *
       *   Bitmap Heap Scan on payments (rows=120000)
       *   Rows Removed by Join Filter: 89084
       *
       * Leía 120 000 pagos para quedarse con 30 916: la función cae sobre la
       * columna, y detrás de un CTE el planificador tampoco ve los límites,
       * así que en ninguno de los dos casos puede recortar por índice. Con
       * las fechas a la vista entra por `idx_payments_tenant_date_id_135` y solo lee lo que
       * cae dentro.
       *
       * Viajan como fecha suelta, no como instante: el SQL las convierte con
       * `::timestamp AT TIME ZONE (SELECT timezone ...)`, de modo que el corte
       * es la medianoche de la empresa. Enviarlas ya resueltas en UTC perdía
       * las últimas cuatro horas del mes en Santo Domingo. Sigue siendo una
       * expresión constante, así que el índice se usa igual.
       *
       * `today` sale de `operationalDate`, que ya aplica esa zona horaria.
       */
      const asDay = (date: Date) => date.toISOString().slice(0, 10);
      const monthStart = new Date(`${today}T00:00:00Z`);
      monthStart.setUTCDate(1);
      const nextMonth = new Date(monthStart);
      nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
      const windowStart = new Date(monthStart);
      windowStart.setUTCMonth(windowStart.getUTCMonth() - 5);
      const metrics = await client.query(
        `SELECT
             (SELECT COUNT(*)::int FROM loans
              WHERE tenant_id = $1
                AND status IN ('DISBURSED', 'ACTIVE')
                AND ($2::boolean = false OR assigned_to = $3)) AS "activeLoans",
             (SELECT COUNT(*)::int FROM clients
              WHERE tenant_id = $1 AND status = 'ACTIVE'
                AND ($2::boolean = false OR assigned_to = $3)) AS "activeClients"`,
        [auth.tenantId, assignedOnly, auth.userId]
      );
      const currencyAmounts = await client.query(
        `WITH paid AS (
           ${schedulePaidByLoanSql({ tenantParam: '$1' })}
         ),
         portfolio AS (
           SELECT 'portfolio'::text AS metric, l.currency,
                  SUM(GREATEST(l.total_payable - COALESCE(paid.amount, 0), 0))::float AS amount
           FROM loans l
           LEFT JOIN paid ON paid.loan_id = l.id
           WHERE l.tenant_id = $1
             AND l.status IN ('DISBURSED', 'ACTIVE')
             AND ($2::boolean = false OR l.assigned_to = $3)
           GROUP BY l.currency
         ),
         overdue AS (
           SELECT 'overdue'::text AS metric, l.currency,
                  SUM(GREATEST(i.total_amount - i.paid_amount, 0))::float AS amount
           FROM installments i
           JOIN loans l ON l.id = i.loan_id AND l.tenant_id = i.tenant_id
           WHERE i.tenant_id = $1
             AND i.is_active = true
             AND i.status <> 'PAID'
             AND i.total_amount > i.paid_amount
             AND i.due_date < $6::date
             -- Solo deuda viva: el origen de una reestructuración conserva
             -- cuotas activas, pero su deuda vive en el préstamo resultante.
             AND l.status IN (${LIVE_LOAN_STATUSES_SQL})
             AND ($2::boolean = false OR l.assigned_to = $3)
           GROUP BY l.currency
         ),
         collected AS (
           SELECT 'collected'::text AS metric, p.currency, SUM(p.amount)::float AS amount
           FROM payments p
           WHERE p.tenant_id = $1
             AND p.status = 'CONFIRMED'
             -- Rango, no función sobre la columna: así el índice recorta.
             AND p.payment_date >= $4::date::timestamp
                 AT TIME ZONE (SELECT timezone FROM organizations WHERE id = $1)
             AND p.payment_date < $5::date::timestamp
                 AT TIME ZONE (SELECT timezone FROM organizations WHERE id = $1)
             AND (
               $2::boolean = false
               OR EXISTS (
                 SELECT 1 FROM loans AS scoped_loan
                  WHERE scoped_loan.tenant_id = p.tenant_id
                    AND scoped_loan.id = p.loan_id
                    AND scoped_loan.assigned_to = $3
               )
             )
           GROUP BY p.currency
         )
         SELECT metric, currency, amount FROM portfolio
         UNION ALL SELECT metric, currency, amount FROM overdue
         UNION ALL SELECT metric, currency, amount FROM collected
         ORDER BY metric, currency`,
        [
          auth.tenantId, assignedOnly, auth.userId,
          asDay(monthStart), asDay(nextMonth), today
        ]
      );
      const amountsFor = (metric: string) =>
        currencyAmounts.rows
          .filter((row) => row.metric === metric)
          .map((row) => ({
            currency: row.currency,
            amount: Number(row.amount)
          }));
      const currentAmount = (
        items: Array<{ currency: string; amount: number }>
      ) => items.find((item) => item.currency === policy.currency)?.amount ?? 0;
      const portfolioByCurrency = amountsFor('portfolio');
      const overdueByCurrency = amountsFor('overdue');
      const collectedThisMonthByCurrency = amountsFor('collected');
      const dueToday = dueVisible ? await client.query(
        `SELECT i.id, i.loan_id AS "loanId", i.due_date::text AS "dueDate",
                  (i.total_amount - i.paid_amount)::float AS amount,
                  ${clientNameSql('c')} AS "clientName", c.phone,
                  l.loan_number AS "loanNumber", l.currency
           FROM installments i
           JOIN loans l ON l.id = i.loan_id AND l.tenant_id = i.tenant_id
           JOIN clients c ON c.id = l.client_id AND c.tenant_id = l.tenant_id
           WHERE i.tenant_id = $1
             AND i.is_active = true
             AND i.status <> 'PAID'
             AND i.total_amount > i.paid_amount
             AND i.due_date <= $4::date + 3
             AND l.status IN (${LIVE_LOAN_STATUSES_SQL})
             AND ($2::boolean = false OR l.assigned_to = $3)
             AND ($5::boolean OR (c.is_archived = false AND c.is_anonymized = false))
           -- El id desempata: hay muchas cuotas con la misma fecha y sin
           -- él las seis que se muestran cambian entre recargas.
           ORDER BY i.due_date ASC, i.id ASC LIMIT 6`,
        [auth.tenantId, assignedOnly, auth.userId, today, readArchived]
      ) : { rows: [] };
      /*
       * Los cinco préstamos primero, sus pagos después.
       *
       * Escrito como un `LEFT JOIN payments` con `GROUP BY`, el recorte a
       * cinco filas es lo último que ocurre: había que agrupar los pagos de
       * los 30 000 préstamos de la empresa para tirar 29 995 grupos. Medido:
       * 151,7 ms para pintar cinco tarjetas.
       *
       * Con el recorte en su propio paso, el índice de la lista devuelve
       * cinco filas y el LATERAL suma los pagos de esas cinco. El resultado
       * es el mismo; lo que cambia es el orden en que se hacen las cosas.
       *
       * El `id` en el ORDER BY no es adorno. La siembra crea préstamos con
       * el mismo `created_at` y, sin desempate, «los cinco más recientes»
       * dependía del plan: dos ejecuciones seguidas devolvían préstamos
       * distintos. Ya pasaba antes de este cambio; aquí queda cerrado, y de
       * paso es el orden exacto de `idx_loans_tenant_created_080`.
       */
      const recentLoans = loansVisible ? await client.query(
        `WITH recent AS (
           SELECT l.id, l.tenant_id, l.client_id, l.loan_number, l.principal,
                  l.total_payable, l.status, l.created_at, l.currency, l.disbursed_at
             FROM loans l
            WHERE l.tenant_id = $1
              AND ($2::boolean = false OR l.assigned_to = $3)
              AND EXISTS (
                SELECT 1 FROM clients visible_client
                 WHERE visible_client.tenant_id = l.tenant_id AND visible_client.id = l.client_id
                   AND ($4::boolean OR (visible_client.is_archived = false AND visible_client.is_anonymized = false))
              )
            ORDER BY l.created_at DESC, l.id DESC
            LIMIT 5
         )
         SELECT recent.id, recent.loan_number AS "loanNumber", recent.principal::float,
                recent.total_payable::float AS "totalPayable", recent.status,
                recent.created_at AS "createdAt", recent.currency, recent.disbursed_at AS "disbursedAt",
                ${clientNameSql('c')} AS "clientName",
                COALESCE(paid.amount, 0)::float AS "amountPaid"
           FROM recent
           JOIN clients c ON c.id = recent.client_id AND c.tenant_id = recent.tenant_id
           LEFT JOIN LATERAL (
             SELECT SUM(p.amount) AS amount
               FROM payments p
              WHERE p.tenant_id = recent.tenant_id
                AND p.loan_id = recent.id
                AND p.status = 'CONFIRMED'
           ) AS paid ON true
          ORDER BY recent.created_at DESC, recent.id DESC`,
        [auth.tenantId, assignedOnly, auth.userId, readArchived]
      ) : { rows: [] };
      // Reuse the canonical confirmed principal snapshot without locks/writes.
      // Scope is resolved above before consulting it; at most five loans.
      for (const loan of recentLoans.rows) {
        const snapshot = await loanSnapshot(client, auth.tenantId, loan.id, false);
        loan.capitalRepayment = capitalRepaymentProgress(snapshot, loan.disbursedAt);
        delete loan.disbursedAt;
      }
      const monthly = includeMonthly
        ? await client.query(
            `WITH months AS (
               SELECT generate_series(
                 $5::date, $6::date - interval '1 month', interval '1 month'
               ) AS month
             ),
             collected AS (
               SELECT date_trunc(
                        'month',
                        payment.payment_date AT TIME ZONE organization.timezone
                      ) AS month,
                      SUM(payment.amount) AS amount
                 FROM payments AS payment
                 JOIN organizations AS organization ON organization.id = payment.tenant_id
                WHERE payment.tenant_id = $1
                  AND payment.status = 'CONFIRMED'
                  AND payment.currency = $2
                  -- Los límites llegan como parámetros: es lo que permite
                  -- entrar por el índice en lugar de filtrar al final. Se
                  -- convierten con la zona horaria de la empresa, igual que
                  -- el date_trunc de arriba, para que ambos corten el mes en
                  -- el mismo instante.
                  --
                  -- La zona horaria sale de una subconsulta, no de la
                  -- columna organization.timezone. Con la columna de la tabla
                  -- unida el límite deja de ser constante y el planificador
                  -- vuelve al recorrido secuencial: medido, 52 ms leyendo los
                  -- 120 000 pagos. Con la subconsulta se evalúa una sola vez
                  -- y entra por el índice idx_payments_tenant_date_id_135: 40 ms.
                  AND payment.payment_date >= $5::date::timestamp
                      AT TIME ZONE (SELECT timezone FROM organizations WHERE id = $1)
                  AND payment.payment_date < $6::date::timestamp
                      AT TIME ZONE (SELECT timezone FROM organizations WHERE id = $1)
                  AND (
                    $3::boolean = false
                    OR EXISTS (
                      SELECT 1 FROM loans AS scoped_loan
                       WHERE scoped_loan.tenant_id = payment.tenant_id
                         AND scoped_loan.id = payment.loan_id
                         AND scoped_loan.assigned_to = $4
                    )
                  )
                GROUP BY 1
             )
             SELECT to_char(months.month, 'Mon') AS label,
                    COALESCE(collected.amount, 0)::float AS amount
               FROM months
               LEFT JOIN collected ON collected.month = months.month
              ORDER BY months.month`,
            [
              auth.tenantId, policy.currency, assignedOnly, auth.userId,
              asDay(windowStart), asDay(nextMonth)
            ]
          )
        : { rows: [] };
      return {
        operationalDate: today,
        metrics: {
          ...metrics.rows[0],
          portfolioBalance: currentAmount(portfolioByCurrency),
          overdueAmount: currentAmount(overdueByCurrency),
          collectedThisMonth: currentAmount(collectedThisMonthByCurrency),
          portfolioByCurrency,
          overdueByCurrency,
          collectedThisMonthByCurrency
        },
        dueToday: dueToday.rows,
        recentLoans: recentLoans.rows,
        monthlyCollections: monthly.rows,
        monthlyCollectionsCurrency: policy.currency
      };
    }, { readOnlySnapshot: true });
    res.json(data);
  } catch (error) {
    next(error);
  }
};
