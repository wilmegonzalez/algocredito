import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import type {
  AgingBucketInput,
  AgingLoanFilters
} from './portfolio-aging.schemas.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import { clientNameSql } from '../../shared/client-display-name.js';

export const portfolioAgingRepository = repository;

export async function organizationContext(
  client: PoolClient,
  tenantId: string
) {
  const result = await client.query(
    `SELECT name, timezone,
            (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text
              AS "operationalDate"
     FROM organizations
     WHERE id = $1`,
    [tenantId]
  );
  return result.rows[0];
}

export async function ensureDefaultBuckets(
  client: PoolClient,
  tenantId: string
): Promise<void> {
  // ------------------------------------------------------------------------
  // Sembrar los tramos por defecto es una carrera si no se serializa.
  //
  // La tabla tiene DOS restricciones únicas independientes —`(tenant_id,
  // code)` y `(tenant_id, sort_order)`— y `ON CONFLICT` solo puede nombrar
  // una. El `WHERE NOT EXISTS` de abajo se evalúa contra la instantánea del
  // inicio de la sentencia, así que dos transacciones concurrentes pueden
  // verla vacía las dos: si la que gana escribe tramos con códigos distintos
  // pero los mismos `sort_order` —lo que hace `replaceBuckets` al guardar una
  // configuración a medida— la segunda no choca por código, choca por orden,
  // y ese conflicto no lo cubre el `ON CONFLICT`. Salía como:
  //
  //   No se pudo crear el snapshot diario de cartera para <empresa>:
  //   duplicate key value violates unique constraint
  //   "portfolio_aging_buckets_tenant_id_sort_order_key"
  //
  // El cerrojo consultivo por empresa serializa solo esta siembra. Es de
  // ámbito de transacción: se suelta al confirmar o al deshacer, sin nada que
  // liberar a mano. Se prefiere prevenir el choque a atraparlo: tragarse un
  // 23505 escondería también un conflicto real de datos.
  //
  // `hashtext` es estable dentro de una misma versión de PostgreSQL, y aquí
  // solo hace falta que dos sesiones de la misma empresa coincidan en el
  // número; una colisión entre empresas distintas costaría una espera, nunca
  // corrección.
  // ------------------------------------------------------------------------
  // Lectura primero: en cuanto la empresa tiene tramos —que es siempre,
  // salvo la primera vez— no hay nada que sembrar ni que serializar. Tomar el
  // cerrojo en cada consulta del análisis ponía en fila a todas las
  // lecturas de la empresa: con dieciséis a la vez y 1,5 s cada una, las
  // últimas esperaban más que `lock_timeout` y fallaban.
  const existing = await client.query(
    'SELECT 1 FROM portfolio_aging_buckets WHERE tenant_id = $1 LIMIT 1',
    [tenantId]
  );
  if (existing.rowCount) return;
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('portfolio_aging_buckets:' || $1))",
    [tenantId]
  );
  await client.query(
    `INSERT INTO portfolio_aging_buckets (
       tenant_id, code, name, min_days, max_days, sort_order
     )
     SELECT $1, defaults.code, defaults.name, defaults.min_days,
            defaults.max_days, defaults.sort_order
     FROM (VALUES
       ('CURRENT', 'Al día', 0, 0, 1),
       ('DAYS_1_30', '1 a 30 días', 1, 30, 2),
       ('DAYS_31_60', '31 a 60 días', 31, 60, 3),
       ('DAYS_61_90', '61 a 90 días', 61, 90, 4),
       ('DAYS_91_120', '91 a 120 días', 91, 120, 5),
       ('DAYS_121_PLUS', 'Más de 120 días', 121, NULL::integer, 6)
     ) defaults(code, name, min_days, max_days, sort_order)
     WHERE NOT EXISTS (
       SELECT 1 FROM portfolio_aging_buckets WHERE tenant_id = $1
     )
     -- Se conserva pese al cerrojo: es la última red por si algún día se
     -- siembra desde un camino que no lo tome.
     ON CONFLICT (tenant_id, code) DO NOTHING`,
    [tenantId]
  );
}

export async function bucketRows(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT id, code, name, min_days AS "minDays",
            max_days AS "maxDays", sort_order AS "sortOrder",
            is_active AS "isActive", updated_at AS "updatedAt"
     FROM portfolio_aging_buckets
     WHERE tenant_id = $1 AND is_active = true
     ORDER BY min_days, sort_order`,
    [tenantId]
  );
  return result.rows;
}

/**
 * Lo pagado de cada cuota por componente, tal como lo escribió el cobro.
 *
 * Es la única forma correcta de saber cuánto capital, interés y cargos quedan
 * de una cuota: el reparto lo decidió `allocateInstallmentPayment` (mora →
 * interés → cargos → capital) y quedó en `payment_allocations`. Reconstruirlo
 * desde `paid_amount` con otra suposición —cargos al final— daba capital de
 * menos y cargos de más en cuanto la cuota llevaba cargos. Solo cuentan los
 * pagos confirmados: uno anulado devuelve lo suyo a la cuota. `extraWhere`
 * acota los pagos (alias `payment`), por ejemplo a una fecha operativa.
 */
export function allocationPaidSql(tenantParam: string, extraWhere = ''): string {
  return `SELECT allocation.installment_id,
           SUM(allocation.principal_amount) AS principal_paid,
           SUM(allocation.interest_amount) AS interest_paid,
           SUM(allocation.charges_amount) AS charges_paid,
           SUM(allocation.late_fee_amount) AS late_fee_paid
    FROM payment_allocations allocation
    JOIN payments payment
      ON payment.tenant_id = allocation.tenant_id
     AND payment.id = allocation.payment_id
     AND payment.status = 'CONFIRMED'
    WHERE allocation.tenant_id = ${tenantParam}
      AND allocation.installment_id IS NOT NULL ${extraWhere}
    GROUP BY allocation.installment_id`;
}

export const currentPortfolioCte = `
  WITH allocation_paid AS (
    ${allocationPaidSql('$1')}
  ),
  valid_loans AS (
    SELECT loan.id, loan.tenant_id, loan.loan_number, loan.client_id,
           loan.product_id, loan.assigned_to, loan.currency, loan.status,
           loan.origin_branch_id, loan.servicing_branch_id,
           loan.principal, loan.product_snapshot,
           /*
            * El divisor de dias de la mora diaria.
            *
            * Sin esta columna el CTE la escondia: late_fee_accrual la lee del
            * alias loan, que ahi es esta lista y no la tabla, y PostgreSQL
            * respondia «column loan.interest_rate_day_count does not exist».
            * El snapshot diario de cartera fallaba para todas las empresas
            * desde la 089, en cada arranque del backend y cada hora, sin que
            * nadie lo notara.
            */
           loan.interest_rate_day_count,
           ${clientNameSql('client')} AS client_name,
           client.document_number, client.phone, client.email, client.address,
           client.province, client.municipality, client.sector,
           product.name AS product_name,
           user_account.name AS collector_name,
           confirmed_disbursement.operational_date
             AS confirmed_disbursement_date
    FROM loans loan
    JOIN clients client
      ON client.tenant_id = loan.tenant_id AND client.id = loan.client_id
    LEFT JOIN loan_products product
      ON product.tenant_id = loan.tenant_id AND product.id = loan.product_id
    LEFT JOIN users user_account ON user_account.id = loan.assigned_to
    JOIN LATERAL (
      SELECT MIN(item.operational_date) AS operational_date
      FROM loan_disbursements item
      WHERE item.tenant_id = loan.tenant_id
        AND item.loan_id = loan.id
        AND item.status = 'CONFIRMED'
        AND item.operational_date <= $2::date
    ) confirmed_disbursement
      ON confirmed_disbursement.operational_date IS NOT NULL
    WHERE loan.tenant_id = $1
      AND loan.status::text IN (${LIVE_LOAN_STATUSES_SQL})
      AND ($3::boolean = false OR loan.assigned_to = $4::uuid)
  ),
  installment_balances AS (
    SELECT installment.tenant_id, installment.loan_id, installment.id,
           installment.due_date,
           GREATEST(
             installment.principal_amount - COALESCE(paid.principal_paid, 0), 0
           ) AS principal_remaining,
           GREATEST(
             installment.interest_amount - COALESCE(paid.interest_paid, 0), 0
           ) AS interest_remaining,
           GREATEST(
             installment.total_amount
             - installment.principal_amount
             - installment.interest_amount
             - COALESCE(paid.charges_paid, 0),
             0
           ) AS charges_remaining,
           GREATEST(
             installment.total_amount
             - COALESCE(paid.principal_paid, 0)
             - COALESCE(paid.interest_paid, 0)
             - COALESCE(paid.charges_paid, 0),
             0
           ) AS scheduled_remaining,
           /*
            * La base de la mora es el saldo de la cuota tal como lo lleva la
            * propia cuota: es la misma cifra que usa el cobro (late-fee.ts).
            */
           GREATEST(installment.total_amount - installment.paid_amount, 0)
             AS late_fee_base,
           COALESCE(paid.late_fee_paid, 0) AS late_fee_paid,
           /*
            * Condonaciones e historial de pagos solo se consultan donde
            * pueden cambiar la mora: cuotas vencidas con saldo, y —para el
            * historial— solo las parciales (una cuota sin pagos no tiene
            * asignaciones al calendario). Consultarlos para las 288.000
            * cuotas de una cartera costaba 1,3 s por análisis; para las que
            * importan, milisegundos.
            */
           CASE
             WHEN installment.due_date < $2::date AND installment.total_amount > installment.paid_amount
             THEN COALESCE((
               SELECT SUM(item.amount)
                 FROM loan_late_fee_waivers item
                WHERE item.tenant_id = installment.tenant_id
                  AND item.installment_id = installment.id
             ), 0)
             ELSE 0
           END AS late_fee_waived,
           GREATEST($2::date - installment.due_date, 0) AS days_overdue,
           /*
            * Los días que de verdad devengan, ya descontada la gracia del
            * producto. Antes no se descontaba y la mora corría desde el día
            * uno, contradiciendo lo que el propio producto declaraba.
            */
           GREATEST(
             ($2::date - installment.due_date)
             - COALESCE((loan.product_snapshot->>'gracePeriodDays')::int, 0),
             0
           ) AS chargeable_late_days,
           /*
            * Σ pago × días que devengan hasta el día en que entró: la mora de
            * cada día corre sobre el saldo de ese día, no sobre el de hoy.
            * Un pago entrado el día p sigue contando como saldo los días 1..p
            * y deja de contar desde p+1. Mismo término que balanceDaysNumerator.
            */
           CASE
             WHEN installment.status = 'PARTIAL' AND installment.due_date < $2::date
             THEN COALESCE((
               SELECT SUM(
                        (asignacion.amount - asignacion.late_fee_amount)
                        * GREATEST(
                            LEAST(
                              pago.operational_date - installment.due_date,
                              $2::date - installment.due_date
                            )
                            - COALESCE((loan.product_snapshot->>'gracePeriodDays')::int, 0),
                            0
                          )
                      )
                 FROM payment_allocations asignacion
                 JOIN payments pago
                   ON pago.tenant_id = asignacion.tenant_id
                  AND pago.id = asignacion.payment_id
                  AND pago.status = 'CONFIRMED'
                WHERE asignacion.tenant_id = installment.tenant_id
                  AND asignacion.installment_id = installment.id
                  AND asignacion.amount > asignacion.late_fee_amount
                  AND pago.operational_date > installment.due_date
             ), 0)
             ELSE 0
           END AS paid_balance_days
    FROM installments installment
    JOIN valid_loans loan ON loan.id = installment.loan_id
    LEFT JOIN allocation_paid paid ON paid.installment_id = installment.id
    WHERE installment.tenant_id = $1 AND installment.is_active = true
  ),
  /*
   * La mora pendiente de cada cuota, con la misma fórmula y el mismo redondeo
   * que aplica el cobro en late-fee.ts: se devenga por cuota, se redondea una
   * sola vez al centavo por cuota, se le resta lo cobrado y lo perdonado de
   * esa cuota y nunca baja de cero. El préstamo suma cuotas ya redondeadas:
   * redondear la suma daba un centavo distinto del que enseñan las demás
   * pantallas (19.6345 + 9.0621 = 28.6966 → 28.70 frente a 19.63 + 9.06).
   *
   * Todo en centavos enteros: div() trunca, así que (n + d/2) div d es el
   * redondeo al centavo más cercano, sin coma flotante ni escalas de numeric.
   *
   * La penalidad fija la carga solo la cuota vencida más antigua: es una
   * sanción por caer en mora, no por cada vencimiento posterior.
   */
  late_fee_accrual AS (
    SELECT balance.loan_id, balance.id AS installment_id,
           GREATEST(
             CASE
               WHEN balance.chargeable_late_days <= 0
                 OR balance.late_fee_base <= 0 THEN 0::numeric
               WHEN COALESCE(loan.product_snapshot->>'lateFeeMode', 'FLAT') = 'DAILY'
                 THEN div(
                   (
                     (balance.late_fee_base * balance.chargeable_late_days
                      + balance.paid_balance_days) * 100
                   )::bigint::numeric
                   * round(COALESCE((loan.product_snapshot->>'lateFeePercent')::numeric, 0) * 10000)
                   + (1000000::numeric
                      * CASE WHEN loan.interest_rate_day_count IN ('ACTUAL_360', 'THIRTY_360')
                          THEN 360 ELSE 365 END) / 2,
                   1000000::numeric
                   * CASE WHEN loan.interest_rate_day_count IN ('ACTUAL_360', 'THIRTY_360')
                       THEN 360 ELSE 365 END
                 ) / 100
               ELSE div(
                 (balance.late_fee_base * 100)::bigint::numeric
                 * round(COALESCE((loan.product_snapshot->>'lateFeePercent')::numeric, 0) * 10000)
                 + 500000,
                 1000000
               ) / 100
             END
             + CASE
                 WHEN balance.chargeable_late_days > 0
                   AND balance.late_fee_base > 0
                   AND balance.due_date = balance.oldest_overdue_due_date
                 THEN COALESCE((loan.product_snapshot->>'fixedPenalty')::numeric, 0)
                 ELSE 0
               END
             - balance.late_fee_paid
             - balance.late_fee_waived,
             0
           ) AS outstanding
      FROM (
        /*
         * La cuota vencida más antigua de cada préstamo se calcula con una
         * ventana, no con una subconsulta por fila: aquella recorría el CTE
         * entero por cada cuota vencida —cuadrático—, y con 360.000 cuotas
         * el análisis de cartera no terminaba en diez minutos.
         */
        SELECT balance.*,
               MIN(balance.due_date) FILTER (
                 WHERE balance.due_date < $2::date AND balance.late_fee_base > 0
               ) OVER (PARTITION BY balance.loan_id) AS oldest_overdue_due_date
          FROM installment_balances balance
      ) balance
      JOIN valid_loans loan ON loan.id = balance.loan_id
  ),
  late_fee_by_loan AS (
    SELECT loan_id, SUM(outstanding) AS outstanding
      FROM late_fee_accrual
     GROUP BY loan_id
  ),
  schedule AS (
    SELECT balance.loan_id,
           MIN(balance.due_date) FILTER (
             WHERE balance.scheduled_remaining > 0
           ) AS oldest_pending_due_date,
           MIN(balance.due_date) FILTER (WHERE balance.principal_remaining > 0) AS oldest_principal_due_date,
           MIN(balance.due_date) FILTER (
             WHERE balance.scheduled_remaining > 0
               AND balance.due_date >= $2::date
           ) AS next_due_date,
           COALESCE(SUM(balance.principal_remaining), 0) AS principal_balance,
           COALESCE(SUM(balance.scheduled_remaining), 0) AS schedule_outstanding,
           COALESCE(SUM(balance.scheduled_remaining) FILTER (
             WHERE balance.due_date < $2::date
           ), 0) AS overdue_amount,
           COALESCE(SUM(balance.interest_remaining) FILTER (
             WHERE balance.due_date < $2::date
           ), 0) AS overdue_interest,
           COALESCE(SUM(balance.charges_remaining) FILTER (
             WHERE balance.due_date < $2::date
           ), 0) AS overdue_charges,
           COALESCE(MAX(mora.outstanding), 0) AS late_fee_outstanding
    FROM installment_balances balance
    LEFT JOIN late_fee_by_loan mora ON mora.loan_id = balance.loan_id
    GROUP BY balance.loan_id
  ),
  promise_counts AS (
    SELECT promise.loan_id,
           COUNT(*) FILTER (
             WHERE promise.status = 'OPEN'
               AND promise.promised_date >= $2::date
           )::int AS active_promises,
           COUNT(*) FILTER (
             WHERE promise.status = 'BROKEN'
                OR (promise.status = 'OPEN' AND promise.promised_date < $2::date)
           )::int AS broken_promises
    FROM payment_promises promise
    WHERE promise.tenant_id = $1
    GROUP BY promise.loan_id
  ),
  management AS (
    SELECT action.loan_id, COUNT(*)::int AS action_count,
           MAX(action.occurred_at) AS last_management_at,
           MAX(action.next_follow_up_date) FILTER (
             WHERE action.next_follow_up_date IS NOT NULL
           ) AS next_follow_up_date
    FROM collection_actions action
    WHERE action.tenant_id = $1
    GROUP BY action.loan_id
  ),
  guarantees AS (
    SELECT loan.id AS loan_id,
           array_remove(array_agg(DISTINCT guarantee_type), NULL) AS types,
           COALESCE(SUM(estimated_value), 0) AS collateral_value
    FROM valid_loans loan
    LEFT JOIN LATERAL (
      SELECT 'PERSONAL_GUARANTOR'::text AS guarantee_type,
             0::numeric AS estimated_value
      FROM loan_guarantors link
      WHERE link.tenant_id = loan.tenant_id
        AND link.loan_id = loan.id AND link.is_active = true
      UNION ALL
      SELECT upper(asset.asset_type), asset.estimated_value
      FROM loan_collateral link
      JOIN collateral_assets asset
        ON asset.tenant_id = link.tenant_id
       AND asset.id = link.collateral_id
      WHERE link.tenant_id = loan.tenant_id
        AND link.loan_id = loan.id AND link.is_active = true
        AND asset.is_active = true
    ) guarantee ON true
    GROUP BY loan.id
  ),
  calculated AS (
    SELECT loan.id, loan.loan_number, loan.client_id, loan.client_name,
           loan.document_number, loan.phone, loan.email, loan.address,
           loan.province, loan.municipality, loan.sector,
           loan.product_id, loan.product_name, loan.assigned_to,
           loan.origin_branch_id, loan.servicing_branch_id,
           loan.collector_name, loan.currency, loan.status::text AS loan_status,
           loan.principal AS original_amount,
           loan.confirmed_disbursement_date AS disbursement_date,
           schedule.oldest_pending_due_date, schedule.oldest_principal_due_date, schedule.next_due_date,
           GREATEST(
             $2::date - schedule.oldest_pending_due_date,
             0
           )::int AS days_overdue,
           ROUND(COALESCE(schedule.principal_balance, 0), 2) AS principal_balance,
           ROUND(COALESCE(schedule.overdue_amount, 0), 2) AS overdue_amount,
           ROUND(COALESCE(schedule.overdue_interest, 0), 2) AS overdue_interest,
           ROUND(COALESCE(schedule.overdue_charges, 0), 2) AS overdue_charges,
           ROUND(COALESCE(schedule.late_fee_outstanding, 0), 2) AS late_fee_amount,
           ROUND(
             COALESCE(schedule.schedule_outstanding, 0)
             + COALESCE(schedule.late_fee_outstanding, 0),
             2
           ) AS total_outstanding,
           COALESCE(promises.active_promises, 0)::int AS active_promises,
           COALESCE(promises.broken_promises, 0)::int AS broken_promises,
           COALESCE(management.action_count, 0)::int AS action_count,
           management.last_management_at,
           management.next_follow_up_date,
           COALESCE(guarantees.types, ARRAY[]::text[]) AS guarantee_types,
           COALESCE(guarantees.collateral_value, 0) AS collateral_value,
           CASE
             WHEN COALESCE(guarantees.collateral_value, 0) > 0
             THEN ROUND(
               COALESCE(schedule.principal_balance, 0)
               / guarantees.collateral_value * 100,
               2
             )
             ELSE NULL
           END AS balance_to_collateral_ratio,
           CASE
             WHEN GREATEST($2::date - schedule.oldest_pending_due_date, 0) >= 91
               THEN 'CRITICAL'
             WHEN GREATEST($2::date - schedule.oldest_pending_due_date, 0) >= 61
               THEN 'HIGH'
             WHEN GREATEST($2::date - schedule.oldest_pending_due_date, 0) >= 31
               THEN 'MEDIUM'
             WHEN GREATEST($2::date - schedule.oldest_pending_due_date, 0) >= 1
               THEN 'LOW'
             ELSE 'CURRENT'
           END AS risk_level,
           CASE
             WHEN COALESCE(promises.broken_promises, 0) > 0 THEN 'PROMISE_BROKEN'
             WHEN COALESCE(promises.active_promises, 0) > 0 THEN 'PROMISE_ACTIVE'
             WHEN management.next_follow_up_date <= $2::date THEN 'FOLLOW_UP_DUE'
             WHEN COALESCE(management.action_count, 0) > 0 THEN 'MANAGED'
             ELSE 'NO_MANAGEMENT'
           END AS collection_status
    FROM valid_loans loan
    JOIN schedule ON schedule.loan_id = loan.id
    LEFT JOIN promise_counts promises ON promises.loan_id = loan.id
    LEFT JOIN management ON management.loan_id = loan.id
    LEFT JOIN guarantees ON guarantees.loan_id = loan.id
    WHERE COALESCE(schedule.schedule_outstanding, 0) > 0
  ),
  bucketed AS (
    SELECT calculated.*, bucket.code AS bucket_code,
           bucket.name AS bucket_name, bucket.min_days, bucket.max_days,
           bucket.sort_order
    FROM calculated
    JOIN portfolio_aging_buckets bucket
      ON bucket.tenant_id = $1 AND bucket.is_active = true
     AND calculated.days_overdue >= bucket.min_days
     AND (bucket.max_days IS NULL OR calculated.days_overdue <= bucket.max_days)
  )
`;

export async function currentSummary(
  client: PoolClient,
  tenantId: string,
  operationalDate: string,
  assignedOnly: boolean,
  userId: string
) {
  const result = await client.query(
    `${currentPortfolioCte},
     summarized AS (
       SELECT currency, bucket_code AS "bucketCode",
              bucket_name AS "bucketName", min_days AS "minDays",
              max_days AS "maxDays", sort_order AS "sortOrder",
              COUNT(*)::int AS "loanCount",
              COUNT(DISTINCT client_id)::int AS "clientCount",
              SUM(principal_balance) AS "principalBalance",
              SUM(overdue_amount) AS "overdueAmount",
              SUM(overdue_interest) AS "overdueInterest",
              SUM(late_fee_amount) AS "lateFeeAmount",
              SUM(total_outstanding) AS "totalOutstanding",
              ROUND(AVG(days_overdue), 2) AS "averageDaysOverdue",
              SUM(active_promises)::int AS "activePromises",
              SUM(broken_promises)::int AS "brokenPromises"
       FROM bucketed
       GROUP BY currency, bucket_code, bucket_name, min_days, max_days, sort_order
     )
     SELECT summarized.*,
            ROUND(
              summarized."totalOutstanding"
              / NULLIF(SUM(summarized."totalOutstanding") OVER (
                  PARTITION BY summarized.currency
                ), 0) * 100,
              2
            ) AS "portfolioPercentage"
     FROM summarized
     ORDER BY currency, "sortOrder"`,
    [tenantId, operationalDate, assignedOnly, userId]
  );
  return result.rows;
}

export async function currentLoans(
  client: PoolClient,
  tenantId: string,
  operationalDate: string,
  assignedOnly: boolean,
  userId: string,
  filters: AgingLoanFilters
) {
  const offset = (filters.page - 1) * filters.limit;
  const result = await client.query(
    `${currentPortfolioCte}
     SELECT id, loan_number AS "loanNumber", client_id AS "clientId",
            client_name AS "clientName", document_number AS "documentNumber",
            phone, email, address, product_id AS "productId",
            product_name AS "productName", assigned_to AS "collectorId",
            collector_name AS "collectorName", currency,
            origin_branch_id AS "originBranchId",
            servicing_branch_id AS "servicingBranchId",
            loan_status AS "loanStatus",
            oldest_pending_due_date::text AS "oldestPendingDueDate",
            days_overdue AS "daysOverdue",
            principal_balance::text AS "principalBalance",
            overdue_amount::text AS "overdueAmount",
            overdue_interest::text AS "overdueInterest",
            overdue_charges::text AS "overdueCharges",
            late_fee_amount::text AS "lateFeeAmount",
            total_outstanding::text AS "totalOutstanding",
            active_promises AS "activePromises",
            broken_promises AS "brokenPromises",
            collection_status AS "collectionStatus",
            guarantee_types AS "guaranteeTypes",
            bucket_code AS "bucketCode", bucket_name AS "bucketName",
            COUNT(*) OVER()::int AS total
     FROM bucketed
     WHERE ($5::text = '' OR bucket_code = $5::text)
       AND (
         $6::text = ''
         OR client_name ILIKE '%' || $6::text || '%'
         OR COALESCE(document_number, '') ILIKE '%' || $6::text || '%'
         OR loan_number ILIKE '%' || $6::text || '%'
       )
       AND ($7::uuid IS NULL OR product_id = $7::uuid)
       AND ($8::uuid IS NULL OR assigned_to = $8::uuid)
       AND ($9::text = '' OR COALESCE(address, '') ILIKE '%' || $9::text || '%')
       AND (
         $10::text = ''
         OR $10::text = ANY(guarantee_types)
       )
       AND ($11::text = '' OR currency = $11::text)
       AND ($12::numeric IS NULL OR total_outstanding >= $12::numeric)
       AND ($13::numeric IS NULL OR total_outstanding <= $13::numeric)
       AND ($14::text = '' OR collection_status = $14::text)
       AND (
         $15::date IS NULL OR oldest_pending_due_date >= $15::date
       )
       AND (
         $16::date IS NULL OR oldest_pending_due_date <= $16::date
       )
       AND (
         $17::text = ''
         OR ($17::text = 'NONE' AND active_promises = 0 AND broken_promises = 0)
         OR ($17::text = 'ACTIVE' AND active_promises > 0)
         OR ($17::text = 'BROKEN' AND broken_promises > 0)
       )
       AND ($18::uuid IS NULL OR servicing_branch_id = $18::uuid)
     ORDER BY days_overdue DESC, oldest_pending_due_date, loan_number
     LIMIT $19::int OFFSET $20::int`,
    [
      tenantId, operationalDate, assignedOnly, userId,
      filters.bucketCode, filters.search, filters.productId || null,
      filters.collectorId || null, filters.geography, filters.guaranteeType,
      filters.currency, filters.minimumBalance ?? null,
      filters.maximumBalance ?? null, filters.collectionStatus,
      filters.dueFrom || null, filters.dueTo || null, filters.promiseStatus,
      filters.branchId || null, filters.limit, offset
    ]
  );
  return result.rows;
}

export async function replaceBuckets(
  client: PoolClient,
  tenantId: string,
  userId: string,
  buckets: AgingBucketInput[]
) {
  await client.query(
    'DELETE FROM portfolio_aging_buckets WHERE tenant_id = $1',
    [tenantId]
  );
  for (const item of buckets) {
    await client.query(
      `INSERT INTO portfolio_aging_buckets (
         tenant_id, code, name, min_days, max_days, sort_order,
         created_by, updated_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
      [
        tenantId, item.code, item.name, item.minDays, item.maxDays,
        item.sortOrder, userId
      ]
    );
  }
}

export async function captureSnapshot(
  client: PoolClient,
  tenantId: string,
  operationalDate: string,
  timezone: string,
  generatedBy: string | null
) {
  const run = await client.query(
    `INSERT INTO portfolio_aging_snapshot_runs (
       tenant_id, snapshot_date, timezone, generated_by
     ) VALUES ($1, $2::date, $3, $4::uuid)
     ON CONFLICT (tenant_id, snapshot_date) DO NOTHING
     RETURNING id`,
    [tenantId, operationalDate, timezone, generatedBy]
  );
  if (!run.rowCount) {
    const existing = await client.query(
      `SELECT id, generated_at AS "generatedAt"
       FROM portfolio_aging_snapshot_runs
       WHERE tenant_id = $1 AND snapshot_date = $2::date`,
      [tenantId, operationalDate]
    );
    return { created: false, runId: existing.rows[0].id, loanCount: null };
  }
  const inserted = await client.query(
    `${currentPortfolioCte}
     INSERT INTO portfolio_aging_snapshot_loans (
       tenant_id, snapshot_run_id, snapshot_date, loan_id, client_id,
       currency, bucket_code, bucket_name, bucket_min_days, bucket_max_days,
       days_overdue, oldest_pending_due_date, principal_balance,
       overdue_amount, overdue_interest, late_fee_amount, total_outstanding,
       active_promises, broken_promises, assigned_to, product_id
     )
     SELECT $1, $5::uuid, $2::date, id, client_id, currency,
            bucket_code, bucket_name, min_days, max_days, days_overdue,
            oldest_pending_due_date, principal_balance, overdue_amount,
            overdue_interest, late_fee_amount, total_outstanding,
            active_promises, broken_promises, assigned_to, product_id
     FROM bucketed
     ON CONFLICT (tenant_id, snapshot_date, loan_id) DO NOTHING
     RETURNING id`,
    [tenantId, operationalDate, false, generatedBy, run.rows[0].id]
  );
  return {
    created: true,
    runId: run.rows[0].id,
    loanCount: inserted.rowCount ?? 0
  };
}

export async function agingHistory(
  client: PoolClient,
  tenantId: string,
  operationalDate: string,
  months: number,
  currency: string,
  scope: { assignedOnly: boolean; userId: string } | null = null
) {
  // Historical amounts remain the stored snapshots; access follows the
  // current loan assignment and current branch RLS, as in the live views.
  const snapshotScope = `AND EXISTS (
    SELECT 1 FROM loans visible_loan
    WHERE visible_loan.tenant_id=$1 AND visible_loan.id=snapshot.loan_id
      AND ($5::boolean=false OR visible_loan.assigned_to=$6::uuid)
  )`;
  const parameters = [tenantId, operationalDate, months, currency, scope?.assignedOnly ?? false, scope?.userId ?? null];
  const series = await client.query(
    `SELECT snapshot_date::text AS date, currency, bucket_code AS "bucketCode",
            bucket_name AS "bucketName",
            COUNT(*)::int AS "loanCount",
            COUNT(DISTINCT client_id)::int AS "clientCount",
            ROUND(SUM(principal_balance), 2)::text AS "principalBalance",
            ROUND(SUM(overdue_amount), 2)::text AS "overdueAmount",
            ROUND(SUM(total_outstanding), 2)::text AS "totalOutstanding"
     FROM portfolio_aging_snapshot_loans snapshot
     WHERE tenant_id = $1
       AND snapshot_date >= ($2::date - make_interval(months => $3::int))
       AND ($4::text = '' OR currency = $4::text)
       ${snapshotScope}
     GROUP BY snapshot_date, currency, bucket_code, bucket_name, bucket_min_days
     ORDER BY snapshot_date, currency, bucket_min_days`,
    parameters
  );
  const migrations = await client.query(
    `WITH ordered AS (
       SELECT snapshot_date, loan_id, currency, bucket_code, bucket_name,
              lag(bucket_code) OVER (
                PARTITION BY loan_id, currency ORDER BY snapshot_date
              ) AS previous_code,
              lag(bucket_name) OVER (
                PARTITION BY loan_id, currency ORDER BY snapshot_date
              ) AS previous_name
       FROM portfolio_aging_snapshot_loans snapshot
       WHERE tenant_id = $1
         AND snapshot_date >= ($2::date - make_interval(months => $3::int))
         AND ($4::text = '' OR currency = $4::text)
       ${snapshotScope}
     )
     SELECT snapshot_date::text AS date, currency,
            previous_code AS "fromBucketCode",
            previous_name AS "fromBucketName",
            bucket_code AS "toBucketCode", bucket_name AS "toBucketName",
            COUNT(*)::int AS "loanCount",
            COUNT(*) FILTER (
              WHERE bucket_code = 'CURRENT' AND previous_code <> 'CURRENT'
            )::int AS "regularizedLoans"
     FROM ordered
     WHERE previous_code IS NOT NULL AND previous_code <> bucket_code
     GROUP BY snapshot_date, currency, previous_code, previous_name,
              bucket_code, bucket_name
     ORDER BY snapshot_date, currency, previous_code, bucket_code`,
    parameters
  );
  const recovery = await client.query(
    `SELECT to_char(payment.operational_date, 'YYYY-MM') AS month,
            payment.currency,
            ROUND(SUM(allocation.principal_amount), 2)::text
              AS "recoveredPrincipal",
            ROUND(SUM(allocation.interest_amount), 2)::text
              AS "recoveredInterest",
            ROUND(SUM(allocation.late_fee_amount), 2)::text
              AS "recoveredLateFee",
            ROUND(SUM(allocation.charges_amount), 2)::text
              AS "recoveredCharges"
     FROM payments payment
     JOIN payment_allocations allocation
       ON allocation.tenant_id = payment.tenant_id
      AND allocation.payment_id = payment.id
     JOIN loans visible_loan ON visible_loan.tenant_id=payment.tenant_id AND visible_loan.id=payment.loan_id
     WHERE payment.tenant_id = $1
       AND ($5::boolean=false OR visible_loan.assigned_to=$6::uuid)
       AND payment.status = 'CONFIRMED'
       AND payment.operational_date >=
           ($2::date - make_interval(months => $3::int))
       AND ($4::text = '' OR payment.currency = $4::text)
     GROUP BY to_char(payment.operational_date, 'YYYY-MM'), payment.currency
     ORDER BY month, payment.currency`,
    parameters
  );
  return {
    series: series.rows,
    migrations: migrations.rows,
    recovery: recovery.rows
  };
}

/** Managerial projections of the existing active portfolio. This read does not seed buckets or write snapshots. */
export async function readCapitalRisk(
  client: PoolClient,
  input: { tenantId: string; date: string; assignedOnly: boolean; userId: string;
    branchId: string; productId: string; ownerId: string; byClient: boolean; readArchivedClients: boolean; page: number; limit: number }
) {
  const dimension = input.byClient
    ? `SELECT currency, client_id AS "clientId", max(client_name) AS "clientName", sum(principal_balance) AS "exposedCapital",
         round(sum(principal_balance)*100/nullif(sum(sum(principal_balance)) OVER (PARTITION BY currency),0),2) AS share
       FROM capital GROUP BY currency,client_id`
    : `SELECT currency, sum(principal_balance) AS "exposedCapital",
         coalesce(sum(principal_balance) FILTER (WHERE $2::date-oldest_principal_due_date>30),0) AS "capital30",
         coalesce(sum(principal_balance) FILTER (WHERE $2::date-oldest_principal_due_date>60),0) AS "capital60",
         coalesce(sum(principal_balance) FILTER (WHERE $2::date-oldest_principal_due_date>90),0) AS "capital90",
         round(coalesce(sum(principal_balance) FILTER (WHERE $2::date-oldest_principal_due_date>30),0)*100/nullif(sum(principal_balance),0),2) AS "par30",
         round(coalesce(sum(principal_balance) FILTER (WHERE $2::date-oldest_principal_due_date>60),0)*100/nullif(sum(principal_balance),0),2) AS "par60",
         round(coalesce(sum(principal_balance) FILTER (WHERE $2::date-oldest_principal_due_date>90),0)*100/nullif(sum(principal_balance),0),2) AS "par90"
       FROM capital GROUP BY currency`;
  const sql = `${currentPortfolioCte},
    capital AS (
      SELECT portfolio.* FROM calculated portfolio
      WHERE portfolio.principal_balance>0
        AND ($5::uuid IS NULL OR portfolio.servicing_branch_id=$5)
        AND ($6::uuid IS NULL OR portfolio.product_id=$6)
        AND ($7::uuid IS NULL OR portfolio.assigned_to=$7)
        AND NOT EXISTS (SELECT 1 FROM loan_charge_offs c
          WHERE c.tenant_id=$1 AND c.loan_id=portfolio.id AND c.status='APPLIED')
    ), ranked AS (${dimension}), report_rows AS (
      SELECT * FROM ranked ${input.byClient ? `WHERE EXISTS (SELECT 1 FROM clients c
        WHERE c.tenant_id=$1 AND c.id=ranked."clientId" AND c.anonymized_at IS NULL AND (${input.readArchivedClients ? 'true' : 'false'} OR NOT c.is_archived))` : ''}
    )`;
  const args = [input.tenantId, input.date, input.assignedOnly, input.userId,
    input.branchId || null, input.productId || null, input.ownerId || null];
  const order = input.byClient ? 'currency, "exposedCapital" DESC, "clientId"' : 'currency';
  const result = await client.query(`${sql} SELECT *,count(*) OVER()::int AS "__total" FROM report_rows
    ORDER BY ${order} LIMIT $8 OFFSET $9`, [...args, input.limit, (input.page - 1) * input.limit]);
  const total = result.rows[0]?.__total ?? (input.page > 1
    ? (await client.query(`${sql} SELECT count(*)::int AS total FROM report_rows`, args)).rows[0]?.total ?? 0 : 0);
  return { total, rows: result.rows.map(({ __total: _total, ...row }) => row) };
}
