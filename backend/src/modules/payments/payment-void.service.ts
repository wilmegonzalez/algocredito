import { schedulePaidMinor } from '../loans/loan-balance.sql.js';
import type { RequestHandler } from 'express';
import {
  assignedPortfolioOnly,
  authOf,
  uuid
} from '../../shared/http/request-helpers.js';
import {
  minorToMoneyNumber,
  moneyToMinor
} from '../../shared/money.js';
import { audit, referenceNumber } from '../../shared/utils.js';
import { paymentsRepository as repository } from './payments.repository.js';
import { paymentVoidSchema } from './payments.schemas.js';
import {
  restoreFinancialSnapshot
} from './payment-financial-snapshot.service.js';
import * as cashRepository from '../cash/cash.repository.js';
import { paymentOperationType, reverseAccountingEvent } from '../accounting/accounting-ledger.service.js';
import * as denominationRepository from '../cash/cash-denomination.repository.js';
import { syncLoanAccounting } from '../accounting/loan-accounting.service.js';
import { reverseLoanPaymentFunding } from '../accounts/account-loan-payment.service.js';

export const postPaymentVoid: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const paymentId = uuid.parse(req.params.id);
    const data = paymentVoidSchema.parse(req.body);
    const assignedOnly = assignedPortfolioOnly(req);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const paymentResult = await client.query(
        `SELECT p.id, p.loan_id, p.status, p.amount::text, p.currency,
                p.method, p.cash_register_id,
                p.receipt_number, p.created_at::text AS created_at, p.cash_session_id,
                p.collection_branch_id, l.loan_number, l.status AS loan_status
         FROM payments p
         JOIN loans l
           ON l.tenant_id = p.tenant_id
          AND l.id = p.loan_id
         WHERE p.tenant_id = $1
           AND p.id = $2
           AND ($3::boolean = false OR l.assigned_to = $4)
         FOR UPDATE OF p, l`,
        [auth.tenantId, paymentId, assignedOnly, auth.userId]
      );
      if (!paymentResult.rowCount) return { error: 'NOT_FOUND' } as const;
      const payment = paymentResult.rows[0];
      if (payment.status === 'VOIDED') return { error: 'ALREADY_VOIDED' } as const;
      // Restaurar un snapshot previo no puede reabrir un préstamo sustituido.
      if (!['DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID'].includes(payment.loan_status)) {
        return { error: 'LATER_OPERATION' } as const;
      }
      const laterOperation = await client.query(
        `SELECT EXISTS (
           SELECT 1 FROM loan_interest_rate_changes
            WHERE tenant_id=$1 AND loan_id=$2 AND applied_at >= $3::timestamptz
         ) OR EXISTS (
           SELECT 1 FROM loan_charge_offs
            WHERE tenant_id=$1 AND loan_id=$2 AND status='APPLIED'
              AND decided_at >= $3::timestamptz
         ) AS found`,
        [auth.tenantId, payment.loan_id, payment.created_at]
      );
      if (laterOperation.rows[0].found) return { error: 'LATER_OPERATION' } as const;

      /*
       * `created_at` viaja como texto: convertido a Date pierde los
       * microsegundos y el propio pago quedaba «después» de sí mismo, así
       * que ninguna anulación pasaba de aquí.
       */
      const laterPayment = await client.query(
        `SELECT id
         FROM payments
         WHERE tenant_id = $1
           AND loan_id = $2
           AND status = 'CONFIRMED'
           AND id <> $4::uuid
           AND (created_at, id) > ($3::timestamptz, $4::uuid)
         ORDER BY created_at, id
         LIMIT 1`,
        [
          auth.tenantId,
          payment.loan_id,
          payment.created_at,
          payment.id
        ]
      );
      if (laterPayment.rowCount) return { error: 'NOT_LATEST' } as const;

      const loanState = await restoreFinancialSnapshot(
        client,
        auth.tenantId,
        paymentId,
        payment.loan_id
      );
      if (!loanState) return { error: 'SNAPSHOT_MISSING' } as const;

      const voided = await client.query(
        `UPDATE payments
         SET status = 'VOIDED',
             voided_at = CURRENT_TIMESTAMP,
             voided_by = $3,
             void_reason = $4
         WHERE tenant_id = $1
           AND id = $2
         RETURNING voided_at`,
        [auth.tenantId, paymentId, auth.userId, data.reason]
      );
      const voidedAt = voided.rows[0].voided_at;
      const operationalDate = await cashRepository.operationalDate(
        client, auth.tenantId
      );
      const accountingReversal = await reverseAccountingEvent(client, {
        tenantId: auth.tenantId,
        operationType: paymentOperationType(String(payment.method)),
        legacyOperationTypes: ['LOAN_PAYMENT'],
        sourceType: 'payment',
        sourceId: paymentId,
        operationalDate,
        reason: data.reason,
        actorId: auth.userId
      });
      /*
       * 170: un cobro desde cuenta se anula entero. El hecho inverso devuelve el
       * pasivo; con él se compensa el débito de la cuenta del titular en esta
       * misma transacción. Sin reverso contable no se anula nada.
       */
      if (payment.method === 'CUSTOMER_ACCOUNT') {
        if (!accountingReversal.reversed || !accountingReversal.reversalEventId) {
          throw { status: 409, code: 'ACCOUNT_LOAN_PAYMENT_REVERSAL_NOT_POSTED',
            message: 'La anulación del pago desde cuenta no se pudo contabilizar; no se anuló.' };
        }
        await reverseLoanPaymentFunding(client, {
          tenantId: auth.tenantId, actorId: auth.userId, paymentId, reversalEventId: accountingReversal.reversalEventId,
          reason: data.reason, operationalDate
        });
      }
      /*
       * 140: el reverso devuelve al préstamo lo que el cobro había liquidado;
       * el devengo de hoy completa lo que el calendario restaurado vuelve a
       * deber.
       */
      await syncLoanAccounting(client, {
        tenantId: auth.tenantId,
        loanId: payment.loan_id,
        actorId: auth.userId,
        trigger: 'PAYMENT_VOID',
        runKey: `payment-void:${paymentId}`,
        operationalDate
      });
      if (payment.cash_session_id) {
        const session = await cashRepository.sessionById(
          client, auth.tenantId, payment.cash_session_id, true
        );
        /*
         * Los billetes vuelven por donde entraron.
         *
         * El cobro anotó en el libro de billetes lo recibido y el cambio
         * entregado; anularlo tiene que anotar lo contrario, o el conteo por
         * denominación del cierre reclamaría billetes que ya se devolvieron.
         * Nunca se borra la anotación original: entra el reverso.
         */
        if (session) {
          const anotadas = await client.query(
            `SELECT denomination_id AS "denominationId", direction, quantity
               FROM cash_denomination_movements
              WHERE tenant_id = $1 AND source_type IN ('PAYMENT_RECEIVED', 'PAYMENT_CHANGE')
                AND source_id = $2`,
            [auth.tenantId, paymentId]
          );
          // Check the net compensating inventory under the existing session lock.
          // Change returned by the void offsets received notes of the same denomination.
          const returnedUnits = new Map<string, number>();
          for (const line of anotadas.rows) {
            const delta = Number(line.quantity) * (line.direction === 'IN' ? 1 : -1);
            returnedUnits.set(line.denominationId, (returnedUnits.get(line.denominationId) ?? 0) + delta);
          }
          for (const [denominationId, quantity] of returnedUnits) {
            const available = await denominationRepository.expectedQuantityForDenomination(
              client, auth.tenantId, session.id, denominationId
            );
            if (quantity > available) {
              throw { status: 422, code: 'CASH_DENOMINATION_INSUFFICIENT_INVENTORY',
                message: 'No hay suficientes unidades en caja para devolver las denominaciones del cobro.' };
            }
          }
          for (const direction of ['IN', 'OUT'] as const) {
            const lines = anotadas.rows
              .filter((line: any) => line.direction === direction)
              .map((line: any) => ({ denominationId: line.denominationId, quantity: Number(line.quantity) }));
            if (!lines.length) continue;
            await denominationRepository.recordDenominationMovements(client, {
              tenantId: auth.tenantId,
              branchId: payment.collection_branch_id,
              cashRegisterId: payment.cash_register_id,
              cashSessionId: session.id,
              cashierUserId: session.responsible_user_id,
              currency: payment.currency,
              direction: direction === 'IN' ? 'OUT' : 'IN',
              sourceType: 'PAYMENT_VOID',
              sourceId: paymentId,
              operationalDate,
              actorId: auth.userId,
              lines
            });
          }
        }
        if (session && !['OPEN', 'REOPENED'].includes(session.status)) {
          await cashRepository.createPostClosureAdjustment(client, {
            tenantId: auth.tenantId,
            branchId: payment.collection_branch_id,
            sessionId: payment.cash_session_id,
            paymentId,
            type: 'PAYMENT_REVERSAL',
            direction: 'OUTFLOW',
            amount: payment.amount,
            currency: payment.currency,
            operationalDate,
            reason: `Pago anulado después del cierre: ${data.reason}`
          });
        }
      }
      const actor = await client.query(
        `SELECT name FROM users WHERE id = $1`,
        [auth.userId]
      );
      const voidedByName = actor.rows[0]?.name ?? auth.email;

      await client.query(
        `UPDATE payment_receipts
         SET snapshot = snapshot || jsonb_build_object(
           'status', 'VOIDED',
           'voidedAt', $3::timestamptz,
           'voidedBy', $4::text,
           'voidReason', $5::text
         )
         WHERE tenant_id = $1
           AND payment_id = $2`,
        [auth.tenantId, paymentId, voidedAt, voidedByName, data.reason]
      );

      // Lo pagado al calendario: la mora cobrada no reduce las cuotas.
      const currentBalanceMinor = moneyToMinor(loanState.totalPayable)
        - await schedulePaidMinor(client, auth.tenantId, payment.loan_id);

      await client.query(
        `INSERT INTO financial_reversals (
           tenant_id, operation_type, operation_id, compensating_reference,
           reason, previous_snapshot, resulting_snapshot, reversed_by
         ) VALUES ($1,'PAYMENT',$2,$3,$4,$5::jsonb,$6::jsonb,$7)`,
        [
          auth.tenantId,
          paymentId,
          referenceNumber('REV'),
          data.reason,
          JSON.stringify({
            status: 'CONFIRMED',
            amount: payment.amount,
            receiptNumber: payment.receipt_number,
            loanState
          }),
          JSON.stringify({
            status: 'VOIDED',
            currentBalance: minorToMoneyNumber(currentBalanceMinor)
          }),
          auth.userId
        ]
      );

      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'PAYMENT_VOIDED',
        'payment',
        paymentId,
        {
          loanId: payment.loan_id,
          loanNumber: payment.loan_number,
          receiptNumber: payment.receipt_number,
          amount: payment.amount,
          // Moneda del cobro: sin ella la bitácora lee los importes en la de la empresa.
          currency: payment.currency,
          previousStatus: 'CONFIRMED',
          newStatus: 'VOIDED',
          reason: data.reason,
          restoredLoanState: loanState,
          currentBalance: minorToMoneyNumber(currentBalanceMinor)
        }
      );

      return {
        id: paymentId,
        loanId: payment.loan_id,
        status: 'VOIDED' as const,
        voidedAt,
        voidedBy: voidedByName,
        voidReason: data.reason,
        balance: minorToMoneyNumber(currentBalanceMinor)
      };
    });

    if ('error' in result) {
      const responses = {
        NOT_FOUND: {
          status: 404,
          code: 'PAYMENT_NOT_FOUND',
          message: 'Pago no encontrado o fuera de tu cartera autorizada.'
        },
        ALREADY_VOIDED: {
          status: 409,
          code: 'PAYMENT_ALREADY_VOIDED',
          message: 'Este pago ya está anulado.'
        },
        NOT_LATEST: {
          status: 409,
          code: 'PAYMENT_HAS_LATER_DEPENDENCIES',
          message: 'Existen pagos posteriores. Anúlalos primero, desde el más reciente.'
        },
        LATER_OPERATION: {
          status: 409,
          code: 'PAYMENT_HAS_LATER_DEPENDENCIES',
          message: 'Una operación posterior modificó el préstamo. No se puede restaurar el calendario previo con este reverso.'
        },
        SNAPSHOT_MISSING: {
          status: 409,
          code: 'PAYMENT_SNAPSHOT_UNAVAILABLE',
          message: 'Este pago histórico no tiene un snapshot suficiente para revertirlo con seguridad.'
        }
      } as const;
      const response = responses[result.error as keyof typeof responses];
      res.status(response.status).json({
        code: response.code,
        message: response.message
      });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};
