import type { RequestHandler } from 'express';
import {
  assignedPortfolioOnly,
  authOf,
  policyFor,
  uuid
} from '../../shared/http/request-helpers.js';
import { minorToMoneyText, minorToMoneyNumber, moneyToMinor } from '../../shared/money.js';
import { audit } from '../../shared/utils.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import {
  annotateLateFees,
  lateFeeTermsFromLoan,
  settledLateFeeByInstallment
} from '../loans/late-fee.repository.js';
import { collectionsRepository as repository } from './collections.repository.js';
import { lateFeeWaiverSchema } from './collections.schemas.js';
import { syncLoanAccounting } from '../accounting/loan-accounting.service.js';
import { isLiveLoanStatus } from '../../shared/loan-status.js';

/**
 * Condonar mora de una cuota.
 *
 * Perdonar mora es una decisión comercial que mueve dinero, y como tal deja el
 * mismo rastro que cualquier otra: quién, cuánto, sobre qué cuota y por qué.
 *
 * Se guarda además cuánta mora había devengada en ese momento. Sin ese dato no
 * se puede juzgar después si la condonación fue total o parcial: la mora sigue
 * corriendo mientras la cuota siga vencida, y la cifra de hoy ya no es la de
 * entonces.
 *
 * No se puede deshacer ni editar. Una condonación equivocada se corrige con
 * otra en sentido contrario, no borrando el rastro.
 */
export const postLateFeeWaiver: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const data = lateFeeWaiverSchema.parse(req.body);

    const outcome = await repository.withTenant(auth.tenantId, async (client) => {
      const policy = await policyFor(client, auth.tenantId);
      const operationalDate = dateInTimeZone(new Date(), policy.timezone);

      const loanResult = await client.query(
        `SELECT loan.id, loan.currency, loan.loan_number AS "loanNumber", loan.status::text AS status,
                loan.product_snapshot AS "productSnapshot",
                loan.interest_rate_day_count AS "interestRateDayCount"
           FROM loans AS loan
          WHERE loan.tenant_id = $1 AND loan.id = $2
            AND ($3::boolean = false OR loan.assigned_to = $4)
          FOR UPDATE`,
        [auth.tenantId, loanId, assignedPortfolioOnly(req), auth.userId]
      );
      if (!loanResult.rowCount) return { error: 'LOAN_NOT_FOUND' } as const;
      const loan = loanResult.rows[0];
      /*
       * El reintento de una condonación ya registrada responde «ya se
       * registró», no «esa cuota no tiene mora»: tras la primera, la cuota
       * puede haber quedado en cero y el segundo intento —un reenvío por
       * tiempo agotado— debe reconocerse como el mismo, no como un error
       * distinto.
       */
      /*
       * La misma clave con otra cuota, otro importe u otro préstamo no es un
       * reenvío: es un conflicto. Se compara con el registro guardado, sin
       * devolver nada de él.
       */
      const sameWaiver = async () => {
        const stored = await client.query<{ loanId: string; installmentId: string; amount: string }>(
          `SELECT loan_id AS "loanId", installment_id AS "installmentId", amount::text
             FROM loan_late_fee_waivers
            WHERE tenant_id = $1 AND idempotency_key = $2`,
          [auth.tenantId, data.idempotencyKey]
        );
        const row = stored.rows[0];
        if (!row) return null;
        return row.loanId === loanId
          && row.installmentId === data.installmentId
          && moneyToMinor(row.amount) === moneyToMinor(data.amount);
      };
      const repetida = await sameWaiver();
      if (repetida !== null) {
        return { error: repetida ? 'REPLAYED' : 'IDEMPOTENCY_CONFLICT' } as const;
      }
      if (!isLiveLoanStatus(loan.status)) return { error: 'LOAN_NOT_LIVE' } as const;

      const installments = await client.query(
        `SELECT cuota.id, cuota.installment_number AS "installmentNumber",
                cuota.due_date::text AS "dueDate",
                cuota.total_amount::text AS "totalAmount",
                cuota.paid_amount::text AS "paidAmount"
           FROM installments AS cuota
          WHERE cuota.tenant_id = $1 AND cuota.loan_id = $2 AND cuota.is_active = true
          ORDER BY cuota.installment_number`,
        [auth.tenantId, loanId]
      );
      const conMora = annotateLateFees(installments.rows, {
        terms: lateFeeTermsFromLoan({
          productSnapshot: loan.productSnapshot,
          interestRateDayCount: loan.interestRateDayCount
        }),
        operationalDate,
        settled: await settledLateFeeByInstallment(client, auth.tenantId, loanId)
      });

      const objetivo = conMora.find((cuota) => cuota.id === data.installmentId);
      if (!objetivo) return { error: 'INSTALLMENT_NOT_FOUND' } as const;
      if (objetivo.lateFeeDueMinor <= 0n) {
        return { error: 'NO_LATE_FEE' } as const;
      }
      /*
       * No se puede perdonar más de lo que se debe. Sin este tope, la cuota
       * quedaría con mora negativa y el siguiente cobro la trataría como un
       * saldo a favor del cliente.
       */
      const solicitadoMinor = moneyToMinor(data.amount);
      if (solicitadoMinor > objetivo.lateFeeDueMinor) {
        return {
          error: 'AMOUNT_ABOVE_OUTSTANDING',
          outstanding: minorToMoneyNumber(objetivo.lateFeeDueMinor)
        } as const;
      }

      const insertado = await client.query(
        `INSERT INTO loan_late_fee_waivers (
           tenant_id, loan_id, installment_id, amount, reason,
           accrued_at_waiver, operational_date, waived_by, idempotency_key
         ) VALUES ($1,$2,$3,$4::numeric,$5,$6::numeric,$7,$8,$9)
         ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
         RETURNING id, waived_at AS "waivedAt"`,
        [
          auth.tenantId, loanId, data.installmentId,
          minorToMoneyText(solicitadoMinor), data.reason,
          minorToMoneyText(objetivo.lateFeeDueMinor), operationalDate,
          auth.userId, data.idempotencyKey
        ]
      );
      // La misma clave no condona dos veces (también si llegó a la vez).
      if (!insertado.rowCount) {
        return { error: (await sameWaiver()) === false ? 'IDEMPOTENCY_CONFLICT' : 'REPLAYED' } as const;
      }
      // 140: la mora condonada deja de estar reconocida por cobrar.
      await syncLoanAccounting(client, {
        tenantId: auth.tenantId,
        loanId,
        actorId: auth.userId,
        trigger: 'WAIVER',
        runKey: `waiver:${insertado.rows[0].id}`,
        operationalDate
      });

      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_LATE_FEE_WAIVED', 'loan', loanId,
        {
          installmentId: data.installmentId,
          installmentNumber: objetivo.installmentNumber,
          amount: minorToMoneyText(solicitadoMinor),
          currency: loan.currency,
          outstandingBefore: minorToMoneyText(objetivo.lateFeeDueMinor),
          reason: data.reason
        }
      );

      return {
        ok: true as const,
        id: insertado.rows[0].id,
        loanNumber: loan.loanNumber,
        currency: loan.currency,
        installmentNumber: objetivo.installmentNumber,
        waivedAmount: minorToMoneyNumber(solicitadoMinor),
        lateFeeBefore: minorToMoneyNumber(objetivo.lateFeeDueMinor),
        lateFeeAfter: minorToMoneyNumber(
          objetivo.lateFeeDueMinor - solicitadoMinor
        ),
        waivedAt: insertado.rows[0].waivedAt
      };
    });

    if ('ok' in outcome) {
      res.status(201).json(outcome);
      return;
    }
    const mensajes: Record<string, string> = {
      LOAN_NOT_FOUND: 'Préstamo no encontrado o no asignado.',
      LOAN_NOT_LIVE: 'El préstamo está cerrado y no admite nuevas condonaciones.',
      INSTALLMENT_NOT_FOUND: 'La cuota no pertenece a este préstamo.',
      NO_LATE_FEE: 'Esa cuota no tiene mora pendiente.',
      AMOUNT_ABOVE_OUTSTANDING:
        'No puedes condonar más mora de la que la cuota debe'
        + ('outstanding' in outcome ? `: ${outcome.outstanding}.` : '.'),
      REPLAYED: 'Esta condonación ya se registró con la misma clave.',
      IDEMPOTENCY_CONFLICT:
        'Esta solicitud utiliza una referencia de operación que ya fue empleada para otro registro.'
    };
    const estado = outcome.error === 'LOAN_NOT_FOUND'
      || outcome.error === 'INSTALLMENT_NOT_FOUND'
      ? 404
      : ['REPLAYED', 'IDEMPOTENCY_CONFLICT', 'LOAN_NOT_LIVE'].includes(outcome.error) ? 409 : 422;
    res.status(estado).json({ code: outcome.error, message: mensajes[outcome.error] });
  } catch (error) {
    next(error);
  }
};
