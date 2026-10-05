import type { RequestHandler } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf, policyFor, uuid } from '../../shared/http/request-helpers.js';
import { roundMoney, minorToMoneyNumber } from '../../shared/money.js';
import { pendingChargesMinor } from '../payments/payment-policy.service.js';
import { audit } from '../../shared/utils.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import { operationalDate as tenantOperationalDate } from '../cash/cash.repository.js';
import { generateSchedule } from './amortization.service.js';
import { planRateChange } from './interest-rate-change.logic.js';
import { resolveInterestRate, rateOutOfRangeMessage } from './interest-rate.service.js';
import { loansRepository as repository } from './loans.repository.js';
import { interestRateChangeSchema } from './loans.schemas.js';
import { syncLoanAccounting } from '../accounting/loan-accounting.service.js';

/**
 * Cambiar la tasa de un préstamo que ya está en la calle.
 *
 * Rige **hacia adelante**. Las cuotas anteriores a la fecha de vigencia se
 * quedan exactamente como estaban —cobradas, vencidas o pendientes— y solo se
 * regeneran las que vencen a partir de ella. La alternativa, recalcular el
 * préstamo entero desde el desembolso, obligaría a reconciliar diferencias
 * contra pagos ya confirmados: se estaría reescribiendo lo que el cliente ya
 * pagó bajo otras condiciones.
 *
 * El capital que sirve de base es el que aún quedaba por amortizar en el
 * calendario vigente a partir de esa fecha. No se toma del saldo total
 * pendiente porque ese incluye intereses ya devengados de cuotas anteriores,
 * que no se recalculan.
 *
 * Esto no reestructura el préstamo: no cambia el plazo, ni el capital, ni la
 * frecuencia. Para eso está el flujo de `loan_workouts`, que además exige
 * aprobación y documento firmado.
 */

type CambioFallido =
  | { error: 'LOAN_NOT_FOUND' }
  | { error: 'LOAN_NOT_LIVE'; status: string }
  | { error: 'RATE_NOT_ALLOWED'; detail: ReturnType<typeof resolveInterestRate> }
  | { error: 'EFFECTIVE_DATE_IN_PAST'; operationalDate: string }
  | { error: 'NOTHING_TO_RECALCULATE'; effectiveFrom: string }
  | { error: 'INSTALLMENT_ALREADY_PAID'; installmentNumber: number }
  | { error: 'SAME_RATE'; annualInterestRate: number };

export const postInterestRateChange: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.id);
    const data = interestRateChangeSchema.parse(req.body);

    const outcome = await repository.withTenant(auth.tenantId, async (client) => {
      const policy = await policyFor(client, auth.tenantId);
      const operationalDate = await tenantOperationalDate(client, auth.tenantId);

      /*
       * El préstamo se bloquea para la transacción. Sin `FOR UPDATE`, dos
       * cambios simultáneos leerían el mismo calendario y el segundo
       * desactivaría cuotas que el primero acababa de crear.
       */
      const loanResult = await client.query(
        `SELECT loan.id, loan.status::text AS status, loan.currency,
                loan.frequency, loan.calculation_method AS "calculationMethod",
                loan.annual_interest_rate::float AS "annualInterestRate",
                loan.product_id AS "productId",
                loan.loan_number AS "loanNumber",
                product.annual_interest_rate::float AS "productRate",
                product.minimum_interest_rate::float AS "minimumInterestRate",
                product.maximum_interest_rate::float AS "maximumInterestRate"
           FROM loans AS loan
           LEFT JOIN loan_products AS product
             ON product.tenant_id = loan.tenant_id AND product.id = loan.product_id
          WHERE loan.tenant_id = $1 AND loan.id = $2
            AND ($3::boolean = false OR loan.assigned_to = $4)
          FOR UPDATE OF loan`,
        [auth.tenantId, loanId, assignedPortfolioOnly(req), auth.userId]
      );
      if (!loanResult.rowCount) return { error: 'LOAN_NOT_FOUND' } as CambioFallido;
      const loan = loanResult.rows[0];

      // Un préstamo pagado, anulado o aún sin desembolsar no tiene calendario
      // vivo que recalcular. Los no desembolsados se editan por `PATCH /loans`.
      const vivos = LIVE_LOAN_STATUSES_SQL
        .split(',').map((valor) => valor.trim().replace(/'/g, ''));
      if (!vivos.includes(loan.status)) {
        return { error: 'LOAN_NOT_LIVE', status: loan.status } as CambioFallido;
      }

      const rateResolution = resolveInterestRate({
        product: {
          annualInterestRate: loan.productRate ?? loan.annualInterestRate,
          minimumInterestRate: loan.minimumInterestRate ?? null,
          maximumInterestRate: loan.maximumInterestRate ?? null
        },
        requested: data.annualInterestRate,
        canOverride: hasPermission(auth, 'loans.interest-rate.override')
      });
      if (!rateResolution.ok) {
        return { error: 'RATE_NOT_ALLOWED', detail: rateResolution } as CambioFallido;
      }
      const installments = await client.query(
        `SELECT id, installment_number AS "installmentNumber",
                due_date::text AS "dueDate",
                principal_amount::float AS "principalAmount",
                interest_amount::float AS "interestAmount",
                total_amount::float AS "totalAmount",
                paid_amount::float AS "paidAmount",
                balance_after::float AS "balanceAfter",
                status::text AS status
           FROM installments
          WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true
          ORDER BY installment_number`,
        [auth.tenantId, loanId]
      );
      // Qué se conserva y qué se rehace lo decide `planRateChange`, que se
      // prueba aparte sin base de datos.
      const plan = planRateChange({
        installments: installments.rows,
        effectiveFrom: data.effectiveFrom,
        operationalDate,
        currentRate: Number(loan.annualInterestRate),
        newRate: rateResolution.rate
      });
      if (!plan.ok) {
        return (plan.error === 'INSTALLMENT_ALREADY_PAID'
          ? { error: plan.error, installmentNumber: plan.installmentNumber }
          : plan.error === 'EFFECTIVE_DATE_IN_PAST'
            ? { error: plan.error, operationalDate }
            : plan.error === 'SAME_RATE'
              ? { error: plan.error, annualInterestRate: Number(loan.annualInterestRate) }
              : { error: plan.error, effectiveFrom: data.effectiveFrom }
        ) as CambioFallido;
      }
      const conservadas = plan.kept;
      const sustituidas = plan.replaced;
      const outstandingPrincipal = plan.outstandingPrincipal;

      const nuevoCalendario = generateSchedule({
        principal: outstandingPrincipal,
        annualRate: rateResolution.rate,
        installments: sustituidas.length,
        frequency: loan.frequency,
        firstPaymentDate: plan.firstDueDate,
        calculationMethod: loan.calculationMethod,
        // Trasladar los cargos de las cuotas sustituidas: no cobrar los ya
        // pagados ni perdonar los pendientes al cambiar únicamente la tasa.
        chargesAmount: minorToMoneyNumber(sustituidas.reduce(
          (sum, cuota) => sum + pendingChargesMinor(cuota), 0n
        ))
      });

      const primerNumero = plan.firstInstallmentNumber;
      await client.query(
        `UPDATE installments
            SET is_active = false,
                deactivated_at = CURRENT_TIMESTAMP,
                deactivation_reason = $3
          WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND is_active = true`,
        [
          auth.tenantId,
          sustituidas.map((cuota) => cuota.id),
          `Cambio de tasa a ${rateResolution.rate}% desde ${data.effectiveFrom}.`
        ]
      );
      for (const [posicion, cuota] of nuevoCalendario.entries()) {
        await client.query(
          `INSERT INTO installments (
             tenant_id, loan_id, installment_number, due_date,
             principal_amount, interest_amount, total_amount, balance_after
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            auth.tenantId, loanId,
            // Se conserva la numeración original del tramo sustituido: el
            // cliente ya conoce sus cuotas por número.
            primerNumero + posicion,
            cuota.dueDate,
            cuota.principalAmount, cuota.interestAmount, cuota.totalAmount,
            cuota.balanceAfter
          ]
        );
      }

      const interesConservado = conservadas.reduce(
        (suma, cuota) => suma + Number(cuota.interestAmount), 0
      );
      const interesNuevo = nuevoCalendario.reduce(
        (suma, cuota) => suma + cuota.interestAmount, 0
      );
      const totalConservado = conservadas.reduce(
        (suma, cuota) => suma + Number(cuota.totalAmount), 0
      );
      const totalNuevo = nuevoCalendario.reduce(
        (suma, cuota) => suma + cuota.totalAmount, 0
      );
      await client.query(
        `UPDATE loans
            SET annual_interest_rate = $3,
                total_interest = $4,
                total_payable = $5,
                interest_rate_effective_from = $6,
                updated_at = CURRENT_TIMESTAMP
          WHERE tenant_id = $1 AND id = $2`,
        [
          auth.tenantId, loanId, rateResolution.rate,
          roundMoney(interesConservado + interesNuevo),
          roundMoney(totalConservado + totalNuevo),
          data.effectiveFrom
        ]
      );

      /*
       * La misma clave no aplica dos veces. Si la petición se repite —red
       * inestable, doble clic— la segunda no vuelve a tocar el calendario.
       */
      const registro = await client.query(
        `INSERT INTO loan_interest_rate_changes (
           tenant_id, loan_id, previous_rate, new_rate, effective_from,
           reason, outstanding_principal, previous_schedule, new_schedule,
           replaced_installments, applied_by, idempotency_key, applied_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,clock_timestamp())
         ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
         RETURNING id, applied_at AS "appliedAt"`,
        [
          auth.tenantId, loanId, Number(loan.annualInterestRate),
          rateResolution.rate, data.effectiveFrom, data.reason,
          outstandingPrincipal,
          JSON.stringify(sustituidas), JSON.stringify(nuevoCalendario),
          sustituidas.length, auth.userId, data.idempotencyKey
        ]
      );
      if (!registro.rowCount) {
        // La clave ya se usó: se deshace todo y se devuelve lo aplicado antes.
        throw Object.assign(new Error('REPLAYED'), { replayed: true });
      }

      // 140: el calendario nuevo cambia lo devengado desde hoy.
      await syncLoanAccounting(client, {
        tenantId: auth.tenantId,
        loanId,
        actorId: auth.userId,
        trigger: 'RATE_CHANGE',
        runKey: `rate-change:${registro.rows[0].id}`,
        operationalDate
      });
      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_INTEREST_RATE_CHANGED', 'loan', loanId,
        {
          previousRate: Number(loan.annualInterestRate),
          newRate: rateResolution.rate,
          source: rateResolution.source,
          effectiveFrom: data.effectiveFrom,
          replacedInstallments: sustituidas.length,
          outstandingPrincipal,
          reason: data.reason
        }
      );

      return {
        ok: true as const,
        id: registro.rows[0].id,
        loanId,
        loanNumber: loan.loanNumber,
        currency: loan.currency ?? policy.currency,
        previousRate: Number(loan.annualInterestRate),
        newRate: rateResolution.rate,
        interestRateSource: rateResolution.source,
        effectiveFrom: data.effectiveFrom,
        outstandingPrincipal,
        replacedInstallments: sustituidas.length,
        keptInstallments: conservadas.length,
        totalInterest: roundMoney(interesConservado + interesNuevo),
        totalPayable: roundMoney(totalConservado + totalNuevo),
        schedule: nuevoCalendario
      };
    });

    if ('ok' in outcome) {
      res.status(201).json(outcome);
      return;
    }
    const mensajes: Record<string, string> = {
      LOAN_NOT_FOUND: 'Préstamo no encontrado.',
      LOAN_NOT_LIVE:
        'Solo se puede cambiar la tasa de un préstamo desembolsado y vigente.',
      RATE_NOT_ALLOWED: outcome.error === 'RATE_NOT_ALLOWED' && !outcome.detail.ok
        ? rateOutOfRangeMessage(outcome.detail)
        : 'La tasa no está permitida por el producto.',
      EFFECTIVE_DATE_IN_PAST:
        'La vigencia no puede ser anterior a la fecha operativa: las cuotas '
        + 'ya vencidas no se recalculan.',
      NOTHING_TO_RECALCULATE:
        'No queda ninguna cuota por vencer desde esa fecha.',
      INSTALLMENT_ALREADY_PAID:
        'Hay una cuota posterior a esa fecha con pagos aplicados. Anúlalos '
        + 'antes de cambiar la tasa.',
      SAME_RATE: 'El préstamo ya tiene esa tasa.'
    };
    res.status(outcome.error === 'LOAN_NOT_FOUND' ? 404 : 422)
      .json({ message: mensajes[outcome.error] });
  } catch (error) {
    if ((error as { replayed?: boolean }).replayed) {
      res.status(409).json({
        message: 'Este cambio de tasa ya se aplicó con la misma clave.'
      });
      return;
    }
    next(error);
  }
};

export const getInterestRateChanges: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.id);
    const result = await repository.withTenant(auth.tenantId, (client) =>
      client.query(
        `SELECT change.id, change.previous_rate::float AS "previousRate",
                change.new_rate::float AS "newRate",
                change.effective_from::text AS "effectiveFrom",
                change.reason,
                change.outstanding_principal::float AS "outstandingPrincipal",
                change.replaced_installments AS "replacedInstallments",
                change.applied_at AS "appliedAt",
                actor.name AS "appliedByName"
           FROM loan_interest_rate_changes AS change
           LEFT JOIN users AS actor ON actor.id = change.applied_by
           JOIN loans AS loan ON loan.tenant_id = change.tenant_id AND loan.id = change.loan_id
          WHERE change.tenant_id = $1 AND change.loan_id = $2
            AND ($3::boolean = false OR loan.assigned_to = $4)
          ORDER BY change.applied_at DESC
          LIMIT 50`,
        [auth.tenantId, loanId, assignedPortfolioOnly(req), auth.userId]
      )
    );
    res.json({ items: result.rows });
  } catch (error) {
    next(error);
  }
};
