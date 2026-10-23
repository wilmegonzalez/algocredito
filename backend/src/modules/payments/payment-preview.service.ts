import type { Request } from 'express';
import {
  assignedPortfolioOnly,
  authOf
} from '../../shared/http/request-helpers.js';
import {
  minorToMoneyNumber,
  moneyToMinor
} from '../../shared/money.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import { policyFor } from '../../shared/http/request-helpers.js';
import { paymentsRepository as repository } from './payments.repository.js';
import { schedulePaidMinor } from '../loans/loan-balance.sql.js';
import {
  annotateLateFees,
  lateFeeTermsFromLoan,
  settledLateFeeByInstallment
} from '../loans/late-fee.repository.js';
import {
  allocateInstallmentPayment,
  allocatePrincipalPrepayment
} from './payment-allocation.js';
import { paymentPreviewSchema } from './payments.schemas.js';
import { isLiveLoanStatus } from '../../shared/loan-status.js';
import { pendingChargesMinor } from './payment-policy.service.js';
import { paymentIntent } from './payment-intent.js';
import type { PoolClient } from 'pg';

/**
 * Previsualización de un cobro, antes de confirmarlo.
 *
 * Responde con la misma distribución que aplicará el registro, porque llama
 * a la misma función (`allocateInstallmentPayment`). No es una estimación
 * hecha aparte: si aquí dice que 750 van a interés, el cobro pondrá 750 en
 * interés.
 *
 * **No escribe nada.** Ni cuotas, ni asignaciones, ni recibo, ni número de
 * secuencia. Se puede llamar tantas veces como haga falta mientras la
 * persona teclea el monto, y no consume ninguna clave de idempotencia.
 *
 * Tampoco decide si el cobro se puede hacer: eso lo vuelve a comprobar el
 * registro con la fila del préstamo bloqueada. Aquí se avisa de lo que ya
 * se sabe para no hacer perder el viaje, pero la palabra definitiva es la
 * del registro.
 */

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

export async function previewPayment(req: Request) {
  const auth = authOf(req);
  const data = paymentPreviewSchema.parse(req.body);
  const assignedOnly = assignedPortfolioOnly(req);
  return repository.withTenant(auth.tenantId, (client) => computePaymentPreview(client, {
    tenantId: auth.tenantId, userId: auth.userId, assignedOnly, ...data
  }));
}

/**
 * La previsualización dentro de una transacción ya abierta. Cuentas la usa para
 * comprobar, con el préstamo bloqueado, que la intención confirmada de una
 * solicitud sigue vigente al solicitarla y al aprobarla (cierre 2H).
 */
export async function computePaymentPreview(client: PoolClient, input: {
  tenantId: string; userId: string; assignedOnly: boolean;
  loanId: string; amount: number; paymentType: 'INSTALLMENT' | 'PRINCIPAL';
}) {
  const auth = { tenantId: input.tenantId, userId: input.userId };
  const data = { loanId: input.loanId, amount: input.amount, paymentType: input.paymentType };
  const assignedOnly = input.assignedOnly;
  {
    // Sin `FOR UPDATE`: previsualizar no debe bloquear la fila del préstamo
    // ni competir con un cobro real que esté ocurriendo.
    const loanResult = await client.query(
      `SELECT loan.id, loan.currency, loan.status::text AS status,
              loan.total_payable::text AS "totalPayable",
              loan.loan_number AS "loanNumber",
              loan.product_snapshot AS "productSnapshot",
              loan.interest_rate_day_count AS "interestRateDayCount",
              client_account.first_name AS "firstName",
              client_account.last_name AS "lastName"
         FROM loans AS loan
         JOIN clients AS client_account
           ON client_account.id = loan.client_id
          AND client_account.tenant_id = loan.tenant_id
        WHERE loan.tenant_id = $1 AND loan.id = $2
          AND ($3::boolean = false OR loan.assigned_to = $4)`,
      [auth.tenantId, data.loanId, assignedOnly, auth.userId]
    );
    if (!loanResult.rowCount) {
      throw controlled(404, 'LOAN_NOT_FOUND', 'No se encontró el préstamo.');
    }
    const loan = loanResult.rows[0];

    // Lo pagado al calendario: la mora cobrada antes no reduce las cuotas.
    const paidMinor = await schedulePaidMinor(client, auth.tenantId, data.loanId);
    const totalPayableMinor = moneyToMinor(loan.totalPayable);
    const paymentMinor = moneyToMinor(data.amount);

    const policy = await policyFor(client, auth.tenantId);
    const operationalDate = dateInTimeZone(new Date(), policy.timezone);

    const installments = await client.query(
      `SELECT i.id, i.installment_number AS "installmentNumber",
              i.due_date::text AS "dueDate",
              i.principal_amount::text AS "principalAmount",
              i.interest_amount::text AS "interestAmount",
              i.total_amount::text AS "totalAmount",
              i.paid_amount::text AS "paidAmount",
              i.status::text AS status,
              (
                i.due_date < $3::date AND i.total_amount > i.paid_amount
              ) AS "isOverdue"
         FROM installments i
        WHERE i.tenant_id = $1 AND i.loan_id = $2 AND i.is_active = true
        ORDER BY i.installment_number`,
      [auth.tenantId, data.loanId, operationalDate]
    );
    /*
     * La mora se resuelve igual que en el cobro y con la misma función. Si
     * aquí saliera una cifra y allí otra, el resumen previo sería peor que no
     * tenerlo: el cliente firmaría un importe y pagaría otro.
     */
    const withLateFee = annotateLateFees(installments.rows, {
      terms: lateFeeTermsFromLoan({
        productSnapshot: loan.productSnapshot,
        interestRateDayCount: loan.interestRateDayCount
      }),
      operationalDate,
      settled: await settledLateFeeByInstallment(client, auth.tenantId, data.loanId)
    });
    const outstandingMinor = totalPayableMinor - paidMinor
      + withLateFee.reduce((total, cuota) => total + cuota.lateFeeDueMinor, 0n);
    // Una cuota saldada puede seguir debiendo mora.
    const pending = withLateFee.filter(
      (item) => item.status !== 'PAID' || item.lateFeeDueMinor > 0n
    );

    // Motivos por los que el registro rechazaría el cobro. Se adelantan
    // para no hacer teclear todo y fallar al confirmar.
    const blockers: string[] = [];
    if (!isLiveLoanStatus(loan.status)) {
      blockers.push('El préstamo no admite cobros en su estado actual.');
    }
    if (data.paymentType === 'PRINCIPAL' && !policy.allowPrincipalPrepayments) {
      blockers.push('La empresa no permite abonos a capital.');
    }
    const principalRemainingMinor = pending.reduce((sum, item) => sum
      + moneyToMinor(item.principalAmount), 0n);
    if (data.paymentType === 'PRINCIPAL' && paymentMinor === principalRemainingMinor
      && pending.some((item) => pendingChargesMinor(item) > 0n)) {
      blockers.push('Hay cargos pendientes. Liquida el saldo con un pago de cuotas antes de cerrar el préstamo.');
    }
    if (
      data.paymentType === 'INSTALLMENT'
      && paymentMinor > outstandingMinor
    ) {
      blockers.push(
        `El monto supera el saldo pendiente de `
        + `${loan.currency} ${minorToMoneyNumber(outstandingMinor).toFixed(2)}.`
      );
    }

    const totals = data.paymentType === 'PRINCIPAL'
      ? allocatePrincipalPrepayment(paymentMinor)
      : allocateInstallmentPayment(paymentMinor, pending).totals;

    const allocation = data.paymentType === 'PRINCIPAL'
      ? null
      : allocateInstallmentPayment(paymentMinor, pending);

    const balanceAfterMinor = outstandingMinor - paymentMinor;
    const overdueAfter = allocation
      ? pending.filter((item) => {
        const line = allocation.lines.find(
          (applied) => applied.installment.id === item.id
        );
        return item.isOverdue === true && line?.newStatus !== 'PAID';
      }).length
      : pending.filter((item) => item.isOverdue === true).length;

    const nextPending = allocation
      ? pending.find((item) => {
        const line = allocation.lines.find(
          (applied) => applied.installment.id === item.id
        );
        return line?.newStatus !== 'PAID';
      })
      : pending[0];

    /*
     * Cierre 2H (2H-01): la huella de lo que se está viendo. El registro la
     * recalcula con el préstamo bloqueado y solo cobra si coincide: un cobro
     * confirmado sobre esta cifra nunca termina aplicado a otra cuota.
     */
    const intent = paymentIntent({
      loanId: data.loanId, paymentType: data.paymentType, paymentMinor, operationalDate, outstandingMinor, pending
    });

    return {
      loanId: loan.id,
      loanNumber: loan.loanNumber,
      clientName: `${loan.firstName} ${loan.lastName}`.trim(),
      currency: loan.currency,
      operationalDate,
      amount: minorToMoneyNumber(paymentMinor),
      paymentType: data.paymentType,
      allocation: {
        capital: minorToMoneyNumber(totals.capitalMinor),
        interest: minorToMoneyNumber(totals.interestMinor),
        lateFee: minorToMoneyNumber(totals.lateFeeMinor),
        charges: minorToMoneyNumber(totals.chargesMinor),
        other: minorToMoneyNumber(totals.otherMinor)
      },
      balanceBefore: minorToMoneyNumber(outstandingMinor),
      balanceAfter: minorToMoneyNumber(
        balanceAfterMinor > 0n ? balanceAfterMinor : 0n
      ),
      // Un abono a capital cambia el interés futuro y el cronograma al
      // confirmar. Esa cifra no debe presentarse como saldo definitivo.
      balanceAfterFinal: data.paymentType === 'INSTALLMENT',
      /** Cuotas que quedarían cubiertas del todo con este pago. */
      installmentsSettled: allocation
        ? allocation.lines.filter((line) => line.newStatus === 'PAID').length
        : 0,
      installmentsTouched: allocation ? allocation.lines.length : 0,
      overdueInstallmentsAfter: overdueAfter,
      nextPaymentDate: nextPending?.dueDate ?? null,
      nextPaymentAmount: nextPending
        ? minorToMoneyNumber(
          moneyToMinor(nextPending.totalAmount)
            - moneyToMinor(nextPending.paidAmount)
        )
        : null,
      /**
       * Un abono a capital reprograma el préstamo; el detalle exacto de la
       * nueva tabla se calcula al confirmarlo, no aquí.
       */
      reschedules: data.paymentType === 'PRINCIPAL',
      blockers,
      /** Huella de esta intención: se devuelve tal cual al confirmar el cobro. */
      intentToken: intent.token,
      /** Cuotas que recibe el cobro y cómo quedan; vacío en un abono a capital. */
      intentTargets: intent.targets
    };
  }
}
