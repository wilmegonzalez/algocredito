import type { PoolClient } from 'pg';
import { minorToMoneyNumber, moneyToMinor } from '../../shared/money.js';
import { isLiveLoanStatus } from '../../shared/loan-status.js';
import {
  daysBetween,
  dailyLateFeeAccrualMinor,
  outstandingLateFeeMinor,
  type LateFeeDayCount,
  type LateFeeMode,
  type LateFeeTerms
} from './late-fee.js';

/**
 * La mora viva de cada cuota de un préstamo.
 *
 * Vive en un solo sitio porque la usan tres caminos que **tienen** que
 * coincidir: la previsualización del cobro, el cobro real y el cuadro de
 * amortización. Si la previsualización dijera una mora y el cobro aplicara
 * otra, el resumen previo sería peor que no tenerlo.
 *
 * No hay ningún saldo de mora almacenado: se deriva de los días de atraso
 * contra la fecha operativa, y de ahí se resta lo ya cobrado y lo perdonado.
 * Guardarlo obligaría a recorrer la cartera cada noche para irlo subiendo, y
 * una noche fallida dejaría cifras viejas cobrándose como si fueran de hoy.
 */

export interface LateFeeAwareInstallment {
  id: string;
  installmentNumber: number;
  dueDate: string;
  totalAmount: string;
  paidAmount: string;
  lateFeeDueMinor: bigint;
}

/** Las condiciones de mora que el préstamo congeló al originarse. */
export function lateFeeTermsFromLoan(loan: {
  productSnapshot?: Record<string, unknown> | null;
  interestRateDayCount?: string | null;
}): LateFeeTerms {
  const snapshot = loan.productSnapshot ?? {};
  return {
    percent: Number(snapshot['lateFeePercent'] ?? 0),
    fixedPenalty: Number(snapshot['fixedPenalty'] ?? 0),
    /*
     * Un préstamo originado antes de la 089 no lleva el modo en su
     * instantánea. Ausente significa FLAT, que es exactamente como se
     * comportaba entonces: el préstamo no cambia de reglas a mitad de vida.
     */
    mode: (snapshot['lateFeeMode'] as LateFeeMode | undefined) ?? 'FLAT',
    graceDays: Number(snapshot['gracePeriodDays'] ?? 0),
    dayCount: (loan.interestRateDayCount as LateFeeDayCount | null) ?? 'ACTUAL_365'
  };
}

/** Lo ya liquidado de la mora de una cuota, y el rastro que la devenga. */
export interface SettledLateFee {
  paidMinor: bigint;
  waivedMinor: bigint;
  /** Capital que los cobros confirmados asignaron a la cuota. */
  principalPaidMinor?: bigint;
  /**
   * Lo pagado al calendario de la cuota (sin la mora) por cada cobro
   * confirmado, con su fecha operativa. Es lo que permite devengar la mora
   * diaria sobre el saldo de cada día y no sobre el de hoy.
   */
  schedulePayments?: Array<{ operationalDate: string; amountMinor: bigint }>;
}

/** Los pagos al calendario tal como los devuelve la base, en JSON. */
function schedulePaymentsFromJson(value: unknown): SettledLateFee['schedulePayments'] {
  const filas = Array.isArray(value) ? value : [];
  return filas
    .map((fila) => ({
      operationalDate: String((fila as Record<string, unknown>)['operationalDate']).slice(0, 10),
      amountMinor: moneyToMinor(String((fila as Record<string, unknown>)['amount'] ?? '0'))
    }))
    .filter((pago) => pago.amountMinor > 0n);
}

/** SQL de los pagos al calendario de la cuota `alias`, agregados en JSON. */
function schedulePaymentsJsonSql(alias: string): string {
  return `COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'operationalDate', pago.operational_date::text,
             'amount', (asignacion.amount - asignacion.late_fee_amount)::text
           ) ORDER BY pago.operational_date, asignacion.created_at)
      FROM payment_allocations AS asignacion
      JOIN payments AS pago
        ON pago.tenant_id = asignacion.tenant_id
       AND pago.id = asignacion.payment_id
     WHERE asignacion.tenant_id = ${alias}.tenant_id
       AND asignacion.installment_id = ${alias}.id
       AND pago.status = 'CONFIRMED'
       AND asignacion.amount > asignacion.late_fee_amount
  ), '[]'::jsonb)`;
}

/**
 * Cuánta mora se ha cobrado y perdonado ya, por cuota, y qué pagos al
 * calendario recibió cada una.
 *
 * Solo cuentan los pagos confirmados: uno anulado devuelve la mora al saldo,
 * igual que devuelve el capital, y deja de contar como pago de la cuota.
 */
export async function settledLateFeeByInstallment(
  client: PoolClient,
  tenantId: string,
  loanId: string
): Promise<Map<string, SettledLateFee>> {
  const result = await client.query(
    `SELECT cuota.id,
            COALESCE((
              SELECT SUM(asignacion.late_fee_amount)
                FROM payment_allocations AS asignacion
                JOIN payments AS pago
                  ON pago.tenant_id = asignacion.tenant_id
                 AND pago.id = asignacion.payment_id
               WHERE asignacion.tenant_id = cuota.tenant_id
                 AND asignacion.installment_id = cuota.id
                 AND pago.status = 'CONFIRMED'
            ), 0)::text AS "paidLateFee",
            COALESCE((
              SELECT SUM(asignacion.principal_amount)
                FROM payment_allocations AS asignacion
                JOIN payments AS pago
                  ON pago.tenant_id = asignacion.tenant_id
                 AND pago.id = asignacion.payment_id
               WHERE asignacion.tenant_id = cuota.tenant_id
                 AND asignacion.installment_id = cuota.id
                 AND pago.status = 'CONFIRMED'
            ), 0)::text AS "paidPrincipal",
            COALESCE((
              SELECT SUM(perdon.amount)
                FROM loan_late_fee_waivers AS perdon
               WHERE perdon.tenant_id = cuota.tenant_id
                 AND perdon.installment_id = cuota.id
            ), 0)::text AS "waivedLateFee",
            ${schedulePaymentsJsonSql('cuota')} AS "schedulePayments"
       FROM installments AS cuota
      WHERE cuota.tenant_id = $1 AND cuota.loan_id = $2 AND cuota.is_active = true`,
    [tenantId, loanId]
  );
  return new Map(result.rows.map((fila) => [
    fila.id as string,
    {
      paidMinor: moneyToMinor(fila.paidLateFee),
      waivedMinor: moneyToMinor(fila.waivedLateFee),
      principalPaidMinor: moneyToMinor(fila.paidPrincipal),
      schedulePayments: schedulePaymentsFromJson(fila.schedulePayments)
    }
  ]));
}

/**
 * Añade a cada cuota la mora que le queda por cobrar.
 *
 * La penalidad fija la carga solo la cuota vencida más antigua: es una
 * sanción por caer en mora, no por cada cuota que se vence después.
 */
export function annotateLateFees<T extends {
  id: string;
  installmentNumber: number;
  dueDate: string;
  totalAmount: string | number;
  paidAmount: string | number;
}>(
  installments: readonly T[],
  input: {
    terms: LateFeeTerms;
    operationalDate: string;
    /** Un préstamo cerrado conserva historia, pero no genera mora exigible. */
    canAccrue?: boolean;
    settled: Map<string, SettledLateFee>;
  }
): Array<T & { lateFeeDueMinor: bigint; lateFeeDailyMinor: bigint }> {
  const vencidas = installments.filter((cuota) =>
    cuota.dueDate < input.operationalDate
    && moneyToMinor(cuota.totalAmount) > moneyToMinor(cuota.paidAmount)
  );
  const masAntigua = vencidas.length
    ? Math.min(...vencidas.map((cuota) => cuota.installmentNumber))
    : null;

  return installments.map((cuota) => {
    if (input.canAccrue === false) return { ...cuota, lateFeeDueMinor: 0n, lateFeeDailyMinor: 0n };
    const saldoMinor = moneyToMinor(cuota.totalAmount) - moneyToMinor(cuota.paidAmount);
    const diasAtraso = cuota.dueDate < input.operationalDate
      ? daysBetween(cuota.dueDate, input.operationalDate)
      : 0;
    const liquidado: SettledLateFee = input.settled.get(cuota.id)
      ?? { paidMinor: 0n, waivedMinor: 0n, schedulePayments: [] };
    const entrada = {
      terms: input.terms,
      overdueBalanceMinor: saldoMinor > 0n ? saldoMinor : 0n,
      daysOverdue: diasAtraso,
      isOldestOverdue: cuota.installmentNumber === masAntigua,
      paidMinor: liquidado.paidMinor,
      waivedMinor: liquidado.waivedMinor,
      // Cada pago, expresado en el día de atraso en que entró.
      schedulePayments: (liquidado.schedulePayments ?? []).map((pago) => ({
        daysAfterDue: daysBetween(cuota.dueDate, pago.operationalDate),
        amountMinor: pago.amountMinor
      }))
    };
    return {
      ...cuota,
      lateFeeDueMinor: outstandingLateFeeMinor(entrada),
      /*
       * Lo que sumará mañana. Cero mientras la cuota no esté vencida: una
       * cuota al día no devenga nada, y anunciar un crecimiento diario para
       * ella diría que ya empezó a correr.
       */
      lateFeeDailyMinor: diasAtraso > 0
        ? dailyLateFeeAccrualMinor(entrada)
        : 0n
    };
  });
}

/**
 * Deja la cuota lista para salir por la API.
 *
 * Las cifras internas de mora son `bigint` en centavos a propósito: la
 * aritmética exacta lo exige. Pero `JSON.stringify` no sabe serializar un
 * `bigint` y lanza, así que una cuota anotada nunca puede viajar tal cual en
 * una respuesta. Esta función quita los dos campos internos y deja pesos.
 *
 * Existe para que quitarlos no dependa de acordarse: un `bigint` nuevo en la
 * anotación se olvidaría en cada punto que hoy los desestructura a mano, y el
 * fallo aparece como error 500 al abrir el préstamo.
 */
export function withPublicLateFee<
  T extends { lateFeeDueMinor: bigint; lateFeeDailyMinor: bigint }
>(installment: T): Omit<T, 'lateFeeDueMinor' | 'lateFeeDailyMinor'> & {
  lateFeeOutstanding: number;
  lateFeeDaily: number;
} {
  const { lateFeeDueMinor, lateFeeDailyMinor, ...resto } = installment;
  return {
    ...resto,
    lateFeeOutstanding: minorToMoneyNumber(lateFeeDueMinor),
    lateFeeDaily: minorToMoneyNumber(lateFeeDailyMinor)
  };
}

/** Una cuota anotada tal como la devuelve la lectura por lotes. */
export type AnnotatedInstallment = {
  id: string;
  installmentNumber: number;
  dueDate: string;
  totalAmount: string;
  paidAmount: string;
  status: string;
  lateFeeDueMinor: bigint;
  lateFeeDailyMinor: bigint;
};

/**
 * Las cuotas de varios préstamos con su mora, en una sola lectura.
 *
 * Es la lectura por lotes del motor: una consulta trae las cuotas de todos
 * los préstamos pedidos con lo cobrado, lo perdonado y su historial de pagos,
 * y la mora se anota en memoria con `annotateLateFees`. Cobranza, el banco de
 * mora y cualquier pantalla que enseñe muchos préstamos deben pasar por aquí:
 * una consulta por préstamo convertía el banco de mora en decenas de miles de
 * idas a la base (14 s con 24.000 préstamos vencidos).
 */
export async function annotatedInstallmentsByLoan(
  client: PoolClient,
  tenantId: string,
  loanIds: readonly string[],
  operationalDate: string
): Promise<Map<string, AnnotatedInstallment[]>> {
  const grouped = new Map<string, AnnotatedInstallment[]>();
  if (loanIds.length === 0) return grouped;

  const result = await client.query(
    `WITH selected_installments AS (
       SELECT loan.id AS "loanId", loan.tenant_id,
              loan.status::text AS "loanStatus",
              loan.product_snapshot AS "productSnapshot",
              loan.interest_rate_day_count AS "interestRateDayCount",
              installment.id, installment.installment_number AS "installmentNumber",
              installment.due_date::text AS "dueDate",
              installment.total_amount::text AS "totalAmount",
              installment.paid_amount::text AS "paidAmount",
              installment.status::text AS status
         FROM loans AS loan
         JOIN installments AS installment
           ON installment.tenant_id = loan.tenant_id
          AND installment.loan_id = loan.id
          AND installment.is_active = true
        WHERE loan.tenant_id = $1
          AND loan.id = ANY($2::uuid[])
     ),
     settled AS (
       SELECT allocation.tenant_id, allocation.installment_id,
              SUM(allocation.late_fee_amount) AS paid_late_fee,
              COALESCE(
                jsonb_agg(jsonb_build_object(
                  'operationalDate', payment.operational_date::text,
                  'amount', (allocation.amount - allocation.late_fee_amount)::text
                ) ORDER BY payment.operational_date, allocation.created_at)
                  FILTER (WHERE allocation.amount > allocation.late_fee_amount),
                '[]'::jsonb
              ) AS schedule_payments
         FROM selected_installments installment
         JOIN payment_allocations allocation
           ON allocation.tenant_id = installment.tenant_id
          AND allocation.installment_id = installment.id
         JOIN payments payment
           ON payment.tenant_id = allocation.tenant_id
          AND payment.id = allocation.payment_id
          AND payment.status = 'CONFIRMED'
        GROUP BY allocation.tenant_id, allocation.installment_id
     ),
     waived AS (
       SELECT item.tenant_id, item.installment_id, SUM(item.amount) AS waived_late_fee
         FROM selected_installments installment
         JOIN loan_late_fee_waivers item
           ON item.tenant_id = installment.tenant_id
          AND item.installment_id = installment.id
        GROUP BY item.tenant_id, item.installment_id
     )
       SELECT installment."loanId", installment."loanStatus",
            installment."productSnapshot", installment."interestRateDayCount",
            installment.id, installment."installmentNumber",
            installment."dueDate", installment."totalAmount",
            installment."paidAmount", installment.status,
            COALESCE(settled.paid_late_fee, 0)::text AS "paidLateFee",
            COALESCE(waived.waived_late_fee, 0)::text AS "waivedLateFee",
            COALESCE(settled.schedule_payments, '[]'::jsonb) AS "schedulePayments"
       FROM selected_installments AS installment
       LEFT JOIN settled
         ON settled.tenant_id = installment.tenant_id
        AND settled.installment_id = installment.id
       LEFT JOIN waived
         ON waived.tenant_id = installment.tenant_id
        AND waived.installment_id = installment.id
      ORDER BY installment."loanId", installment."installmentNumber"`,
    [tenantId, loanIds]
  );

  const rowsByLoan = new Map<string, typeof result.rows>();
  for (const row of result.rows) {
    const rows = rowsByLoan.get(row.loanId as string) ?? [];
    rows.push(row);
    rowsByLoan.set(row.loanId as string, rows);
  }
  for (const [loanId, rows] of rowsByLoan) {
    const settled = new Map<string, SettledLateFee>(rows.map((row) => [
      row.id as string,
      {
        paidMinor: moneyToMinor(row.paidLateFee as string),
        waivedMinor: moneyToMinor(row.waivedLateFee as string),
        schedulePayments: schedulePaymentsFromJson(row.schedulePayments)
      }
    ]));
    const annotated = annotateLateFees(rows, {
      canAccrue: isLiveLoanStatus(rows[0].loanStatus as string),
      terms: lateFeeTermsFromLoan({
        productSnapshot: rows[0].productSnapshot as Record<string, unknown>,
        interestRateDayCount: rows[0].interestRateDayCount as string | null
      }),
      operationalDate,
      settled
    });
    grouped.set(loanId, annotated.map((cuota) => ({
      id: cuota.id as string,
      installmentNumber: cuota.installmentNumber as number,
      dueDate: cuota.dueDate as string,
      totalAmount: cuota.totalAmount as string,
      paidAmount: cuota.paidAmount as string,
      status: cuota.status as string,
      lateFeeDueMinor: cuota.lateFeeDueMinor,
      lateFeeDailyMinor: cuota.lateFeeDailyMinor
    })));
  }
  return grouped;
}

/**
 * Mora pendiente para varios préstamos en una sola lectura.
 *
 * Los modelos de cartera y cobranza deben usar el mismo motor que aplica un
 * pago. Esta función evita una consulta por préstamo y, sobre todo, evita que
 * una pantalla vuelva a implementar una fórmula financiera distinta.
 */
export async function outstandingLateFeesByLoan(
  client: PoolClient,
  tenantId: string,
  loanIds: readonly string[],
  operationalDate: string
): Promise<Map<string, number>> {
  const grouped = await annotatedInstallmentsByLoan(client, tenantId, loanIds, operationalDate);
  const totals = new Map<string, number>();
  for (const loanId of loanIds) {
    totals.set(loanId, minorToMoneyNumber(
      (grouped.get(loanId) ?? []).reduce((total, installment) => total + installment.lateFeeDueMinor, 0n)
    ));
  }
  return totals;
}
