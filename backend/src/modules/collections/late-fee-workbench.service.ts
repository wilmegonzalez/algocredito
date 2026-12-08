import type { RequestHandler } from 'express';
import {
  assignedPortfolioOnly,
  authOf,
  policyFor
} from '../../shared/http/request-helpers.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import { minorToMoneyNumber } from '../../shared/money.js';
import { daysBetween } from '../loans/late-fee.js';
import { annotatedInstallmentsByLoan } from '../loans/late-fee.repository.js';
import { collectionsRepository as repository } from './collections.repository.js';
import { lateFeeQuerySchema, lateFeeWaiverListSchema } from './collections.schemas.js';
import { clientNameSql } from '../../shared/client-display-name.js';

/**
 * Mora pendiente de condonar, por cuota.
 *
 * Condonar estaba disponible únicamente dentro de la tabla de amortización de
 * cada préstamo: para perdonar la mora de tres clientes había que abrir tres
 * fichas y bajar hasta el cuadro. Esta lectura reúne en un sitio lo que se
 * puede condonar, que es como se toma esa decisión en la práctica.
 *
 * La mora no se recalcula aquí: la produce `annotateLateFees`, el mismo motor
 * que la cobra al registrar un pago y el que ya alimenta la ficha y la cartera
 * vencida. Una pantalla más con su propia fórmula sería una cuarta cifra que
 * no cuadra con las otras tres.
 */
export const getLateFeeWorkbench: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const query = lateFeeQuerySchema.parse(req.query);
    const assignedOnly = assignedPortfolioOnly(req);
    const payload = await repository.withTenant(auth.tenantId, async (client) => {
      const policy = await policyFor(client, auth.tenantId);
      const operationalDate = dateInTimeZone(new Date(), policy.timezone);

      /*
       * Solo préstamos vivos y con algo vencido. Una cuota al día no devenga
       * mora, y traerla obligaría a filtrarla después en memoria.
       */
      const prestamos = await client.query(
        `SELECT loan.id, loan.loan_number AS "loanNumber", loan.currency,
                loan.product_snapshot AS "productSnapshot",
                loan.interest_rate_day_count AS "interestRateDayCount",
                client.id AS "clientId",
                ${clientNameSql('client')} AS "clientName",
                CASE WHEN (SELECT current_setting('app.client_read_personal', true) IS DISTINCT FROM 'false')
                     THEN client.document_number END AS "clientDocument"
           FROM loans AS loan
           JOIN clients AS client
             ON client.tenant_id = loan.tenant_id AND client.id = loan.client_id
          WHERE loan.tenant_id = $1
            AND loan.status::text IN ('DISBURSED', 'ACTIVE')
            AND ($2::boolean = false OR loan.assigned_to = $3)
            AND ($4::uuid IS NULL OR loan.id = $4)
            AND EXISTS (
              SELECT 1 FROM installments AS cuota
               WHERE cuota.tenant_id = loan.tenant_id
                 AND cuota.loan_id = loan.id
                 AND cuota.is_active = true
                 AND cuota.status <> 'PAID'
                 AND cuota.due_date < $5::date
            )
          ORDER BY loan.loan_number`,
        [auth.tenantId, assignedOnly, auth.userId, query.loanId ?? null, operationalDate]
      );

      const items = [];
      let totalLateFeeMinor = 0n;
      let totalDailyAccrualMinor = 0n;
      // Una sola lectura para todos los préstamos: el motor anota las cuotas
      // en memoria. Antes eran dos consultas por préstamo.
      const cuotasPorPrestamo = await annotatedInstallmentsByLoan(
        client, auth.tenantId, prestamos.rows.map((prestamo) => prestamo.id as string), operationalDate
      );
      for (const prestamo of prestamos.rows) {
        const conMora = cuotasPorPrestamo.get(prestamo.id as string) ?? [];
        const conDeuda = conMora
          .filter((cuota) => cuota.lateFeeDueMinor > 0n);
        // Los totales se suman en centavos: sumar pesos en coma flotante
        // arrastra restos (19.63 + 9.06 = 28.689999…).
        const lateFeeTotalMinor = conDeuda.reduce(
          (suma, cuota) => suma + cuota.lateFeeDueMinor, 0n
        );
        const lateFeeDailyTotalMinor = conDeuda.reduce(
          (suma, cuota) => suma + cuota.lateFeeDailyMinor, 0n
        );
        const cuotasConDeuda = conDeuda
          .map((cuota) => ({
            id: cuota.id,
            installmentNumber: cuota.installmentNumber,
            dueDate: cuota.dueDate,
            outstandingAmount: Math.max(
              0, Number(cuota.totalAmount) - Number(cuota.paidAmount)
            ),
            lateFeeOutstanding: minorToMoneyNumber(cuota.lateFeeDueMinor),
            /*
             * Lo que sumará mañana si la cuota sigue vencida. Es el dato que
             * explica por qué una mora condonada por completo vuelve a
             * aparecer al día siguiente: la cuota sigue sin pagarse.
             */
            lateFeeDaily: minorToMoneyNumber(cuota.lateFeeDailyMinor),
            // Los mismos días que devengan la mora: una sola cuenta.
            daysOverdue: Math.max(0, daysBetween(cuota.dueDate.slice(0, 10), operationalDate))
          }));
        if (!conDeuda.length) continue;
        totalLateFeeMinor += lateFeeTotalMinor;
        totalDailyAccrualMinor += lateFeeDailyTotalMinor;
        items.push({
          loanId: prestamo.id,
          loanNumber: prestamo.loanNumber,
          currency: prestamo.currency,
          clientId: prestamo.clientId,
          clientName: prestamo.clientName,
          clientDocument: prestamo.clientDocument,
          lateFeeTotal: minorToMoneyNumber(lateFeeTotalMinor),
          lateFeeDailyTotal: minorToMoneyNumber(lateFeeDailyTotalMinor),
          installments: cuotasConDeuda
        });
      }
      items.sort((a, b) => b.lateFeeTotal - a.lateFeeTotal);
      return {
        operationalDate,
        totalLateFee: minorToMoneyNumber(totalLateFeeMinor),
        totalDailyAccrual: minorToMoneyNumber(totalDailyAccrualMinor),
        items
      };
    });
    res.json(payload);
  } catch (error) {
    next(error);
  }
};

/**
 * Condonaciones ya concedidas.
 *
 * Una condonación no se puede deshacer ni editar, así que este historial es
 * la única forma de revisarlas. Se guarda `accrued_at_waiver` —la mora que
 * había en ese momento— porque la de hoy ya no es la de entonces: sin ese
 * dato no se puede juzgar si la condonación fue total o parcial.
 */
export const getLateFeeWaivers: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const query = lateFeeWaiverListSchema.parse(req.query);
    const assignedOnly = assignedPortfolioOnly(req);
    const offset = (query.page - 1) * query.limit;
    const payload = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT COUNT(*) OVER()::int AS total,
                item.id, item.amount::float AS amount,
                item.accrued_at_waiver::float AS "accruedAtWaiver",
                item.reason, item.operational_date::text AS "operationalDate",
                item.waived_at AS "waivedAt",
                actor.name AS "waivedBy",
                loan.id AS "loanId", loan.loan_number AS "loanNumber",
                loan.currency,
                cuota.installment_number AS "installmentNumber",
                cuota.due_date::text AS "dueDate",
                ${clientNameSql('client')} AS "clientName"
           FROM loan_late_fee_waivers AS item
           JOIN loans AS loan
             ON loan.tenant_id = item.tenant_id AND loan.id = item.loan_id
           JOIN clients AS client
             ON client.tenant_id = loan.tenant_id AND client.id = loan.client_id
           LEFT JOIN installments AS cuota
             ON cuota.tenant_id = item.tenant_id AND cuota.id = item.installment_id
           LEFT JOIN users AS actor ON actor.id = item.waived_by
          WHERE item.tenant_id = $1
            AND ($2::boolean = false OR loan.assigned_to = $3)
            AND ($4::uuid IS NULL OR loan.id = $4)
          ORDER BY item.waived_at DESC
          LIMIT $5 OFFSET $6`,
        [auth.tenantId, assignedOnly, auth.userId, query.loanId ?? null,
         query.limit, offset]
      );
      const total = Number(result.rows[0]?.total ?? 0);
      return {
        items: result.rows.map(({ total: _t, ...fila }) => fila),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit))
        }
      };
    });
    res.json(payload);
  } catch (error) {
    next(error);
  }
};
