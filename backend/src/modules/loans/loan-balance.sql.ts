import type { PoolClient } from 'pg';
import { moneyToMinor } from '../../shared/money.js';

/**
 * Lo pagado al calendario de un préstamo, en SQL, en un solo sitio.
 *
 * Desde la 089 la mora se devenga **fuera** de la cuota: no forma parte de
 * `total_payable` ni de `paid_amount`. Pero `payments.amount` sí la incluye,
 * porque es lo que el cliente entregó. Restar los pagos confirmados del total
 * pagadero descontaba la mora cobrada como si fuera cuota, y el saldo del
 * préstamo salía más bajo que la suma de sus cuotas pendientes —RD$ 4.53
 * menos en la ficha, exactamente la mora cobrada— y, peor, un préstamo podía
 * marcarse como pagado con esa misma cifra todavía debida en su última cuota.
 *
 * «Pagado al calendario» es lo cobrado menos la mora que traía cada cobro.
 * Toda consulta que necesite el saldo de un préstamo lo obtiene de aquí; no
 * hay una segunda fórmula.
 */

/**
 * Subconsulta escalar: lo pagado al calendario del préstamo `loanAlias`.
 *
 * `extraWhere` acota los pagos —por ejemplo `AND pago.operational_date <=
 * $11::date` en los reportes a fecha—; el alias del pago es `pago`.
 */
export function schedulePaidSql(loanAlias: string, extraWhere = ''): string {
  return `(
    COALESCE((
      SELECT SUM(pago.amount)
        FROM payments pago
       WHERE pago.tenant_id = ${loanAlias}.tenant_id
         AND pago.loan_id = ${loanAlias}.id
         AND pago.status = 'CONFIRMED' ${extraWhere}
    ), 0)
    - COALESCE((
      SELECT SUM(asignacion.late_fee_amount)
        FROM payment_allocations asignacion
        JOIN payments pago
          ON pago.tenant_id = asignacion.tenant_id
         AND pago.id = asignacion.payment_id
       WHERE pago.tenant_id = ${loanAlias}.tenant_id
         AND pago.loan_id = ${loanAlias}.id
         AND pago.status = 'CONFIRMED'
         AND asignacion.late_fee_amount > 0 ${extraWhere}
    ), 0)
  )`;
}

/** Saldo del préstamo: total pagadero menos lo pagado al calendario, con suelo en cero. */
export function loanBalanceSql(loanAlias: string, extraWhere = ''): string {
  return `GREATEST(${loanAlias}.total_payable - ${schedulePaidSql(loanAlias, extraWhere)}, 0)`;
}

/**
 * La misma cifra agrupada por préstamo, para las consultas que la unen
 * mediante `LEFT JOIN … ON paid.loan_id = loan.id`.
 *
 * Devuelve `loan_id` y `amount`; `extraSelect` añade columnas (por ejemplo
 * `MAX(pago.operational_date) AS completed_date`) y `extraJoin` une el pago a
 * otras tablas antes del `WHERE`. El alias del pago es `pago`.
 */
export function schedulePaidByLoanSql(input: {
  tenantParam: string;
  extraWhere?: string;
  extraSelect?: string;
  extraJoin?: string;
}): string {
  /*
   * La mora cobrada se agrega por pago en un solo paso y solo sobre las
   * asignaciones que la llevan (`late_fee_amount > 0`, índice parcial): en
   * una cartera normal son una minoría. Una subconsulta lateral por pago
   * hacía 168.000 búsquedas para restar unos pocos cientos de filas.
   */
  return `SELECT pago.loan_id,
         SUM(pago.amount) - COALESCE(SUM(mora.amount), 0) AS amount
         ${input.extraSelect ? `, ${input.extraSelect}` : ''}
    FROM payments pago
    ${input.extraJoin ?? ''}
    LEFT JOIN (
      SELECT asignacion.payment_id, SUM(asignacion.late_fee_amount) AS amount
        FROM payment_allocations asignacion
       WHERE asignacion.tenant_id = ${input.tenantParam}
         AND asignacion.late_fee_amount > 0
       GROUP BY asignacion.payment_id
    ) mora ON mora.payment_id = pago.id
   WHERE pago.tenant_id = ${input.tenantParam}
     AND pago.status = 'CONFIRMED' ${input.extraWhere ?? ''}
   GROUP BY pago.loan_id`;
}

/**
 * Lo pagado al calendario de un préstamo, en centavos, para los caminos que
 * ya tienen el préstamo en la mano: el cobro, su previsualización y la
 * sugerencia de cuota exigible. Es la misma cifra que `schedulePaidSql`.
 */
export async function schedulePaidMinor(
  client: PoolClient,
  tenantId: string,
  loanId: string
): Promise<bigint> {
  const result = await client.query(
    `SELECT ${schedulePaidSql('loan')}::text AS amount
       FROM loans loan
      WHERE loan.tenant_id = $1 AND loan.id = $2`,
    [tenantId, loanId]
  );
  return moneyToMinor(String(result.rows[0]?.amount ?? '0'));
}
