import type { RequestHandler } from 'express';
import {
  assignedPortfolioOnly,
  authOf,
  uuid
} from '../../shared/http/request-helpers.js';
import { audit, referenceNumber } from '../../shared/utils.js';
import { refreshLoanReadiness } from '../loans/loan-readiness.service.js';
import * as cashRepository from '../cash/cash.repository.js';
import { disbursementOperationType, reverseAccountingEvent } from '../accounting/accounting-ledger.service.js';
import { reverseCashDisbursement } from '../cash/cash-disbursement.service.js';
import { isChargedOff, syncLoanAccounting } from '../accounting/loan-accounting.service.js';
import {
  financialOperationsRepository as repository
} from './financial-operations.repository.js';
import { reversalSchema } from './financial-operations.schemas.js';

export const postDisbursementReversal: RequestHandler = async (
  req,
  res,
  next
) => {
  try {
    const auth = authOf(req);
    const disbursementId = uuid.parse(req.params.id);
    const { reason } = reversalSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT disbursement.id, disbursement.loan_id AS "loanId",
                disbursement.status, disbursement.operational_date::text
                  AS "operationalDate",
                disbursement.disbursed_at AS "disbursedAt",
                disbursement.disbursed_by AS "disbursedBy",
                disbursement.metadata,
                disbursement.method,
                disbursement.origin,
                disbursement.amount::text AS amount,
                disbursement.currency,
                disbursement.branch_id AS "branchId",
                disbursement.cash_session_id AS "cashSessionId",
                loan.status::text AS "loanStatus",
                loan.loan_number AS "loanNumber"
         FROM loan_disbursements disbursement
         JOIN loans loan
           ON loan.tenant_id=disbursement.tenant_id
          AND loan.id=disbursement.loan_id
         WHERE disbursement.tenant_id=$1 AND disbursement.id=$2
           AND ($3::boolean=false OR loan.assigned_to=$4)
         FOR UPDATE OF disbursement, loan`,
        [
          auth.tenantId, disbursementId,
          assignedPortfolioOnly(req), auth.userId
        ]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      const operation = current.rows[0];
      if (operation.status === 'REVERSED') {
        return { error: 'ALREADY_REVERSED' } as const;
      }
      /*
       * El desembolso interno de una reestructuración no entregó dinero y no
       * tiene reverso: deshacerlo devolvería el préstamo resultante a
       * "pendiente de desembolso" con el original ya cancelado. Un workout
       * equivocado se corrige con otro workout.
       */
      if (operation.origin === 'WORKOUT_RESTRUCTURE_INTERNAL') {
        return { error: 'WORKOUT_INTERNAL' } as const;
      }
      const payments = await client.query(
        `SELECT COUNT(*)::int AS count
         FROM payments
         WHERE tenant_id=$1 AND loan_id=$2 AND status='CONFIRMED'`,
        [auth.tenantId, operation.loanId]
      );
      if (Number(payments.rows[0].count) > 0) {
        return { error: 'DEPENDENCIES' } as const;
      }
      // 140: un préstamo castigado salió del mayor; su desembolso ya no se revierte.
      if (await isChargedOff(client, auth.tenantId, operation.loanId)) {
        return { error: 'CHARGED_OFF' } as const;
      }
      const installments = await client.query(
        `SELECT COALESCE(jsonb_agg(
           jsonb_build_object(
             'id', id, 'installmentNumber', installment_number,
             'dueDate', due_date, 'principalAmount', principal_amount,
             'interestAmount', interest_amount, 'totalAmount', total_amount,
             'balanceAfter', balance_after, 'status', status
           ) ORDER BY installment_number
         ), '[]'::jsonb) AS snapshot
         FROM installments
         WHERE tenant_id=$1 AND loan_id=$2 AND is_active=true`,
        [auth.tenantId, operation.loanId]
      );
      await client.query(
        `UPDATE installments
         SET is_active=false, deactivated_at=CURRENT_TIMESTAMP,
             deactivation_reason=$3
         WHERE tenant_id=$1 AND loan_id=$2 AND is_active=true`,
        [auth.tenantId, operation.loanId, reason]
      );
      await client.query(
        `UPDATE loan_disbursements
         SET status='REVERSED', reversed_at=CURRENT_TIMESTAMP,
             reversed_by=$3, reversal_reason=$4
         WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, disbursementId, auth.userId, reason]
      );
      const reversalOperationalDate = await cashRepository.operationalDate(
        client, auth.tenantId
      );
      /*
       * Un desembolso en efectivo se revierte devolviendo el dinero a la caja.
       *
       * No se edita la salida original ni se borra: entra una compensatoria
       * con su propio origen, de modo que el libro conserva que salió, que
       * volvió y por qué. Si la jornada de la que salió ya cerró, el reverso
       * se rechaza: meter efectivo en una caja cuadrada y cerrada convertiría
       * ese cuadre en mentira.
       */
      if (operation.method === 'CASH' && operation.cashSessionId) {
        await reverseCashDisbursement(client, {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          disbursementId,
          branchId: operation.branchId,
          cashSessionId: operation.cashSessionId,
          currency: operation.currency,
          amount: operation.amount,
          operationalDate: reversalOperationalDate,
          reason: `Reverso del desembolso ${operation.loanNumber}: ${reason}`
        });
      }
      await reverseAccountingEvent(client, {
        tenantId: auth.tenantId,
        operationType: disbursementOperationType(String(operation.method)),
        legacyOperationTypes: ['LOAN_DISBURSEMENT'],
        sourceType: 'loan_disbursement',
        sourceId: disbursementId,
        operationalDate: reversalOperationalDate,
        reason,
        actorId: auth.userId
      });
      await client.query(
        `UPDATE loans
         SET status='APPROVED_PENDING_DOCUMENTS',
             disbursement_date=NULL, first_payment_date=NULL,
             disbursed_at=NULL, disbursed_by=NULL,
             status_reason='Desembolso revertido; requiere nueva confirmación.',
             updated_at=CURRENT_TIMESTAMP
         WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, operation.loanId]
      );
      // 140: sin desembolso no hay nada reconocido: se deshace lo devengado.
      await syncLoanAccounting(client, {
        tenantId: auth.tenantId,
        loanId: operation.loanId,
        actorId: auth.userId,
        trigger: 'DISBURSEMENT_REVERSAL',
        runKey: `disbursement-reversal:${disbursementId}`,
        operationalDate: reversalOperationalDate
      });
      const compensatingReference = referenceNumber('REV');
      await client.query(
        `INSERT INTO financial_reversals (
           tenant_id, operation_type, operation_id, compensating_reference,
           reason, previous_snapshot, resulting_snapshot, reversed_by
         ) VALUES ($1,'DISBURSEMENT',$2,$3,$4,$5::jsonb,$6::jsonb,$7)`,
        [
          auth.tenantId, disbursementId, compensatingReference, reason,
          JSON.stringify({
            disbursement: operation,
            installments: installments.rows[0].snapshot
          }),
          JSON.stringify({
            loanId: operation.loanId,
            status: 'APPROVED_PENDING_DOCUMENTS',
            activeInstallments: 0
          }),
          auth.userId
        ]
      );
      const readiness = await refreshLoanReadiness(
        client, auth.tenantId, operation.loanId, auth.userId
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_DISBURSEMENT_REVERSED', 'loan', operation.loanId,
        {
          disbursementId,
          compensatingReference,
          reason,
          previousStatus: operation.loanStatus,
          newStatus: readiness?.ready
            ? 'READY_FOR_DISBURSEMENT'
            : 'APPROVED_PENDING_DOCUMENTS',
          previous: operation,
          installments: installments.rows[0].snapshot
        }
      );
      return {
        id: disbursementId,
        loanId: operation.loanId,
        status: 'REVERSED',
        compensatingReference,
        loanStatus: readiness?.ready
          ? 'READY_FOR_DISBURSEMENT'
          : 'APPROVED_PENDING_DOCUMENTS'
      };
    });
    if ('error' in result) {
      const messages = {
        NOT_FOUND: 'Desembolso no encontrado o fuera de tu cartera.',
        ALREADY_REVERSED: 'Este desembolso ya fue revertido.',
        DEPENDENCIES: 'No puedes revertir un desembolso con pagos confirmados.',
        WORKOUT_INTERNAL:
          'Este desembolso es interno de una reestructuración y no entregó dinero: no se revierte.',
        CHARGED_OFF: 'El préstamo está castigado: su desembolso ya no se revierte.'
      };
      res.status(result.error === 'NOT_FOUND' ? 404 : 409).json({
        message: messages[result.error as keyof typeof messages]
      });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};
