import type { Request } from 'express';
import type { PoolClient } from 'pg';
import {
  assignedPortfolioOnly,
  authOf,
  policyFor,
  uuid
} from '../../shared/http/request-helpers.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import { minorToMoneyNumber, moneyToMinor } from '../../shared/money.js';
import { paymentsRepository as repository } from './payments.repository.js';
import { duePaymentSuggestion } from './payment-policy.service.js';
import { loanAutoDebitNotice } from '../accounts/account-autodebit-notice.js';
import { schedulePaidMinor } from '../loans/loan-balance.sql.js';
import {
  annotateLateFees,
  lateFeeTermsFromLoan,
  settledLateFeeByInstallment
} from '../loans/late-fee.repository.js';

export async function paymentDueContext(req: Request) {
  const auth = authOf(req);
  const loanId = uuid.parse(req.params.loanId);
  const assignedOnly = assignedPortfolioOnly(req);
  return repository.withTenant(auth.tenantId, async (client) => {
    const context = await computePaymentDueContext(client, { tenantId: auth.tenantId, loanId, assignedOnly, userId: auth.userId });
    // Cierre 2H (2H-02): la pantalla de cobro avisa si el préstamo tiene un débito automático vigente.
    return { ...context, autoDebit: await loanAutoDebitNotice(client, auth.tenantId, loanId, context.operationalDate) };
  });
}

/**
 * Importe exigible del préstamo, calculado con el mismo código que lo cobra.
 * Lo usa la pantalla de cobro y, dentro de su propia transacción (con el
 * préstamo ya bloqueado), el débito automático de cuotas (171): una sola
 * autoridad del importe, nunca una cifra guardada.
 */
export async function computePaymentDueContext(client: PoolClient, input: {
  tenantId: string; loanId: string; assignedOnly: boolean; userId: string;
}) {
  const auth = { tenantId: input.tenantId, userId: input.userId };
  const { loanId, assignedOnly } = input;
  {
    const loanResult = await client.query<{
      id: string;
      currency: string;
      status: string;
      totalPayable: string;
      productSnapshot: Record<string, unknown> | null;
      interestRateDayCount: string | null;
    }>(
      `SELECT loan.id, loan.currency, loan.status::text AS status,
              loan.total_payable::text AS "totalPayable",
              loan.product_snapshot AS "productSnapshot",
              loan.interest_rate_day_count AS "interestRateDayCount"
         FROM loans AS loan
        WHERE loan.tenant_id = $1 AND loan.id = $2
          AND ($3::boolean = false OR loan.assigned_to = $4)`,
      [auth.tenantId, loanId, assignedOnly, auth.userId]
    );
    if (!loanResult.rowCount) {
      throw {
        status: 404,
        code: 'LOAN_NOT_FOUND',
        message: 'No se encontró el préstamo.'
      };
    }
    const loan = loanResult.rows[0]!;
    const policy = await policyFor(client, auth.tenantId);
    const operationalDate = dateInTimeZone(new Date(), policy.timezone);
    const installments = await client.query<{
      id: string;
      installmentNumber: number;
      dueDate: string;
      totalAmount: string;
      paidAmount: string;
      interestAmount: string;
      principalAmount: string;
      status: string;
    }>(
      `SELECT installment.id,
              installment.installment_number AS "installmentNumber",
              installment.due_date::text AS "dueDate",
              installment.total_amount::text AS "totalAmount",
              installment.paid_amount::text AS "paidAmount",
              installment.interest_amount::text AS "interestAmount",
              installment.principal_amount::text AS "principalAmount",
              installment.status::text AS status
         FROM installments AS installment
        WHERE installment.tenant_id = $1
          AND installment.loan_id = $2
          AND installment.is_active = true
          AND installment.status <> 'PAID'
        ORDER BY installment.due_date, installment.installment_number`,
      [auth.tenantId, loanId]
    );
    // Lo pagado al calendario: la mora cobrada antes no reduce las cuotas.
    const balanceMinor = moneyToMinor(loan.totalPayable)
      - await schedulePaidMinor(client, auth.tenantId, loanId);
    /*
     * La mora la calcula el mismo código que la cobra al registrar el pago.
     * Recalcularla aquí con otra fórmula sería garantizar que la pantalla y
     * el cobro discrepen en algún caso raro.
     */
    const saldadas = await settledLateFeeByInstallment(
      client, auth.tenantId, loanId
    );
    const conMora = annotateLateFees(
      installments.rows.map((item) => ({
        ...item,
        totalAmount: Number(item.totalAmount),
        paidAmount: Number(item.paidAmount),
        interestAmount: Number(item.interestAmount),
        /*
         * Los cargos no son una columna: son lo que la cuota lleva por encima
         * de capital más interés. Se calculan con la MISMA fórmula que usa el
         * repartidor, no con otra parecida.
         */
        chargesAmount: Math.max(0, Number(
          (Number(item.totalAmount)
            - Number(item.principalAmount)
            - Number(item.interestAmount)).toFixed(2)
        ))
      })),
      {
        terms: lateFeeTermsFromLoan(loan),
        operationalDate,
        settled: saldadas
      }
    );
    const suggestion = duePaymentSuggestion(conMora, operationalDate);
    /*
     * Importe para completar las cuotas exigibles hasta cada una, en orden.
     * El repartidor aplica cuota por cuota —primero su mora, después su
     * saldo—, así que completar las N más antiguas cuesta la suma de sus
     * `settlementAmount`. Se suma aquí, en centavos, para que la pantalla no
     * haga aritmética de dinero; el cobro lo vuelve a calcular y la
     * previsualización lo confirma.
     */
    let acumuladoMinor = 0n;
    const cumulativeSettlement = suggestion.installments.map((item) => {
      acumuladoMinor += moneyToMinor(item.settlementAmount);
      return minorToMoneyNumber(acumuladoMinor);
    });
    return {
      loanId: loan.id,
      currency: loan.currency,
      loanStatus: loan.status,
      operationalDate,
      balance: minorToMoneyNumber(balanceMinor > 0n ? balanceMinor : 0n),
      kind: suggestion.kind,
      amount: suggestion.amount,
      breakdown: suggestion.breakdown,
      installments: suggestion.installments.map((item, index) => ({
        id: item.id,
        installmentNumber: item.installmentNumber,
        dueDate: item.dueDate,
        outstandingAmount: item.outstandingAmount,
        lateFeeAmount: item.lateFeeAmount,
        settlementAmount: item.settlementAmount,
        cumulativeSettlementAmount: cumulativeSettlement[index]!
      }))
    };
  }
}
