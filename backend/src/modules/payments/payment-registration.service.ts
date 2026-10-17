import type { RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';
import { isLiveLoanStatus } from '../../shared/loan-status.js';
import type { PaymentFrequency } from '../../modules/loans/amortization.service.js';
import {
  generateSchedule,
  reducedTermInstallments
} from '../../modules/loans/amortization.service.js';
import {
  isSameIdempotentRequest,
  paymentIdempotencyLockKey,
  paymentRequestFingerprint
} from '../../modules/payments/payment-idempotency.service.js';
import {
  classifyPayment,
  pendingChargesMinor,
  principalPrepaymentBlockReason
} from '../../modules/payments/payment-policy.service.js';
import {
  captureFinancialSnapshot
} from '../../modules/payments/payment-financial-snapshot.service.js';
import { loanBalanceSql, schedulePaidMinor } from '../loans/loan-balance.sql.js';
import {
  annotateLateFees,
  lateFeeTermsFromLoan,
  settledLateFeeByInstallment
} from '../loans/late-fee.repository.js';
import {
  allocateInstallmentPayment
} from './payment-allocation.js';
import {
  type ReceiptSnapshot
} from '../../modules/receipts/receipt-pdf.service.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import {
  assignedPortfolioOnly,
  authOf,
  policyFor,
  uuid
} from '../../shared/http/request-helpers.js';
import {
  minorToMoneyNumber,
  minorToMoneyText,
  moneyToMinor
} from '../../shared/money.js';
import { audit } from '../../shared/utils.js';
import { withReceiptNumber } from './receipt-number.js';
import { paymentsRepository as repository } from './payments.repository.js';
import { paymentSchema } from './payments.schemas.js';
import { operationalBranchId } from '../branches/branch-access.service.js';
import {
  resolvePaymentCashContext
} from '../cash/cash-payment-link.service.js';
import * as cashRepository from '../cash/cash.repository.js';
import * as cashEvidenceRepository from '../cash/cash-evidence.repository.js';
import * as cashiersRepository from '../cash/cash-cashiers.repository.js';
import * as denominationRepository from '../cash/cash-denomination.repository.js';
import * as cashLimitsService from '../cash/cash-limits.service.js';
import {
  paymentControlRole, paymentOperationType, recordAllocatedAccountingEvent
} from '../accounting/accounting-ledger.service.js';
import {
  paymentAccountingComponents,
  syncLoanAccounting
} from '../accounting/loan-accounting.service.js';
import type { PoolClient } from 'pg';

/**
 * Valida y registra las denominaciones físicas de un cobro en efectivo (lo
 * recibido o el cambio entregado). El cambio no puede exceder el inventario
 * esperado de la caja en ese momento. Devuelve el total en centavos.
 */
async function recordCashPaymentDenominations(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    cashRegisterId: string;
    cashSessionId: string;
    cashierUserId: string;
    currency: string;
    operationalDate: string;
    actorId: string;
    paymentId: string;
    lineType: 'RECEIVED' | 'CHANGE';
    sourceType: 'PAYMENT_RECEIVED' | 'PAYMENT_CHANGE';
    lines: Array<{ denominationId: string; quantity: number }>;
  }
): Promise<bigint> {
  const denominations = await denominationRepository.denominationsByIds(
    client, input.lines.map((line) => line.denominationId)
  );
  let totalMinor = 0n;
  const resolvedLines: Array<{ denominationId: string; currency: string; quantity: number }> = [];
  for (const line of input.lines) {
    const denomination = denominations.find((row) => row.id === line.denominationId);
    if (!denomination || denomination.currency !== input.currency) {
      throw {
        status: 422,
        code: 'CASH_DENOMINATION_INVALID',
        message: 'Una denominación indicada no existe o no corresponde a la moneda del préstamo.'
      };
    }
    if (input.lineType === 'CHANGE') {
      const expected = await denominationRepository.expectedQuantityForDenomination(
        client, input.tenantId, input.cashSessionId, line.denominationId
      );
      if (line.quantity > expected) {
        throw {
          status: 422,
          code: 'CASH_DENOMINATION_INSUFFICIENT_INVENTORY',
          message: 'No hay suficientes unidades de una denominación en caja para entregar el cambio.'
        };
      }
    }
    totalMinor += BigInt(line.quantity) * moneyToMinor(denomination.faceValue);
    resolvedLines.push({
      denominationId: line.denominationId,
      currency: denomination.currency,
      quantity: line.quantity
    });
  }
  await denominationRepository.recordPaymentDenominationLines(client, {
    tenantId: input.tenantId,
    paymentId: input.paymentId,
    lineType: input.lineType,
    lines: resolvedLines
  });
  await denominationRepository.recordDenominationMovements(client, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    cashRegisterId: input.cashRegisterId,
    cashSessionId: input.cashSessionId,
    cashierUserId: input.cashierUserId,
    currency: input.currency,
    direction: input.lineType === 'RECEIVED' ? 'IN' : 'OUT',
    sourceType: input.sourceType,
    sourceId: input.paymentId,
    operationalDate: input.operationalDate,
    actorId: input.actorId,
    lines: resolvedLines
  });
  return totalMinor;
}

export const postPayments: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const collectionBranchId = operationalBranchId(req);
    const data = paymentSchema.parse(req.body);
    /*
     * La fecha y hora del cobro las pone el servidor.
     *
     * Antes venían en el cuerpo de la petición: quien registraba podía escribir
     * cualquier fecha —el año pasado, el mes que viene— y el recibo salía con
     * ella. Eso no es un dato del negocio, es el instante en que ocurrió el
     * cobro, y un instante que puede escribirse no prueba nada: rompe la
     * integridad del recibo, de la conciliación y de la auditoría.
     *
     * El cuerpo puede seguir trayendo `paymentDate` —la aplicación móvil
     * instalada lo envía— pero se ignora. La fecha operativa, que es la que
     * decide el período contable, ya se calculaba aquí desde siempre.
     */
    const assignedOnly = assignedPortfolioOnly(req);
    const headerIdempotencyKey = req.get('Idempotency-Key');
    const parsedHeaderIdempotencyKey = headerIdempotencyKey
      ? uuid.parse(headerIdempotencyKey)
      : undefined;
    if (
      data.idempotencyKey
      && parsedHeaderIdempotencyKey
      && data.idempotencyKey !== parsedHeaderIdempotencyKey
    ) {
      res.status(400).json({
        message: 'La clave idempotente del encabezado no coincide con la del cuerpo.'
      });
      return;
    }
    const idempotencyKey = data.idempotencyKey
      ?? parsedHeaderIdempotencyKey
      ?? randomUUID();
    const requestFingerprint = paymentRequestFingerprint({
      actorUserId: auth.userId,
      collectionBranchId,
      loanId: data.loanId,
      amount: data.amount,
      method: data.method,
      paymentType: data.paymentType,
      principalStrategy: data.principalStrategy,
      reference: data.reference,
      notes: data.notes,
      collectedByUserId: data.collectedByUserId,
      collectorIsRecorder: data.collectorIsRecorder,
      deviceId: data.deviceId,
      latitude: data.latitude,
      longitude: data.longitude,
      evidenceUrls: data.evidenceUrls,
      evidenceIds: data.evidenceIds,
      cashSessionId: data.cashSessionId,
      paymentChannel: data.paymentChannel
    });
    const payment = await repository.withTenant(auth.tenantId, async (client) => {
      await client.query(
        `SELECT pg_advisory_xact_lock(
           hashtextextended($1, 0)
         )`,
        [paymentIdempotencyLockKey(auth.tenantId, idempotencyKey)]
      );
      const existing = await client.query(
        `SELECT p.id, p.receipt_number AS "receiptNumber", p.amount::float, p.currency,
                p.payment_date AS "paymentDate", p.method,
                p.payment_type AS "paymentType",
                p.principal_strategy AS "principalStrategy",
                p.status, p.classification,
                (
                  p.operational_date = (
                    CURRENT_TIMESTAMP AT TIME ZONE o.timezone
                  )::date
                ) AS "isOperationalToday",
                p.operational_date::text AS "operationalDate",
                p.balance_before::float AS "balanceBefore",
                p.balance_after::float AS "balanceAfter",
                p.reference, p.notes,
                p.idempotency_key AS "idempotencyKey",
                p.request_fingerprint AS "requestFingerprint",
                p.device_id AS "deviceId",
                p.latitude::float, p.longitude::float,
                p.evidence_urls AS "evidenceUrls",
                l.id AS "loanId", l.loan_number AS "loanNumber",
                c.first_name || ' ' || c.last_name AS "clientName",
                recorder.name AS "receivedBy",
                recorder.name AS "recordedBy",
                collector.name AS "collectedBy",
                responsible.name AS "responsibleUser",
                branch.name AS "collectionBranchName",
                p.collection_branch_id AS "collectionBranchId",
                p.cash_session_id AS "cashSessionId",
                p.cash_register_id AS "cashRegisterId",
                p.payment_channel AS "paymentChannel",
                p.cash_link_status AS "cashLinkStatus",
                EXISTS (
                  SELECT 1 FROM payment_receipts receipt
                  WHERE receipt.tenant_id = p.tenant_id
                    AND receipt.payment_id = p.id
                ) AS "hasReceipt"
         FROM payments p
         JOIN loans l ON l.id = p.loan_id AND l.tenant_id = p.tenant_id
         JOIN clients c ON c.id = l.client_id AND c.tenant_id = l.tenant_id
         JOIN organizations o ON o.id = p.tenant_id
         JOIN users recorder ON recorder.id = p.recorded_by
         LEFT JOIN users collector ON collector.id = p.collected_by
         LEFT JOIN users responsible ON responsible.id = p.responsible_user_id
         LEFT JOIN branches branch
           ON branch.tenant_id = p.tenant_id
          AND branch.id = p.collection_branch_id
         WHERE p.tenant_id = $1 AND p.idempotency_key = $2
           AND ($3::boolean = false OR l.assigned_to = $4)`,
        [auth.tenantId, idempotencyKey, assignedOnly, auth.userId]
      );
      if (existing.rowCount) {
        const previous = existing.rows[0];
        if (!isSameIdempotentRequest(
          previous.requestFingerprint,
          requestFingerprint
        )) {
          return { error: 'IDEMPOTENCY_CONFLICT' } as const;
        }
        const { requestFingerprint: _fingerprint, ...publicPayment } = previous;
        return { ...publicPayment, idempotentReplay: true };
      }
      const loanResult = await client.query(
        `SELECT l.id, l.total_payable::text, l.currency,
                l.annual_interest_rate::float AS annual_interest_rate,
                l.frequency, l.status, l.loan_number,
                l.calculation_method AS "calculationMethod",
                c.first_name || ' ' || c.last_name AS client_name,
                c.document_number, l.assigned_to,
                l.product_snapshot AS "productSnapshot",
                l.interest_rate_day_count AS "interestRateDayCount",
                l.servicing_branch_id AS "servicingBranchId",
                receiver.name AS received_by_name
         FROM loans l
         JOIN clients c ON c.id = l.client_id AND c.tenant_id = l.tenant_id
         JOIN users receiver ON receiver.id = $4
         WHERE l.tenant_id = $1 AND l.id = $2
           AND ($3::boolean = false OR l.assigned_to = $4)
         -- Solo el préstamo. Sin «OF l», FOR UPDATE bloqueaba también la fila
         -- del cliente y la del usuario que cobra: todos los cobros de un
         -- mismo cajero —de cualquier préstamo— se ponían en fila detrás de
         -- su fila de users (medido: 72 ms de espera media por cobro con
         -- ocho cobros simultáneos sobre préstamos distintos).
         FOR UPDATE OF l`,
        [auth.tenantId, data.loanId, assignedOnly, auth.userId]
      );
      if (!loanResult.rowCount) return { error: 'LOAN_NOT_FOUND' } as const;
      const loan = loanResult.rows[0];
      if (!isLiveLoanStatus(loan.status)) {
        return { error: 'LOAN_NOT_ACTIVE', status: loan.status } as const;
      }
      const registeredAt = new Date().toISOString();
      /*
       * Lo pagado al calendario, no lo cobrado: la mora que trajeron los
       * cobros anteriores no reduce las cuotas. Contarla aquí marcaba el
       * préstamo como pagado con esa misma cifra aún debida en su última
       * cuota, y rechazaba por sobrepago al cliente que quería saldarlo.
       */
      const paidMinor = await schedulePaidMinor(client, auth.tenantId, data.loanId);
      const totalPayableMinor = moneyToMinor(loan.total_payable);
      const paymentMinor = moneyToMinor(data.amount);
      const policy = await policyFor(client, auth.tenantId);
      const operationalDate = dateInTimeZone(new Date(), policy.timezone);
      const collectedByUserId = data.collectorIsRecorder
        ? auth.userId
        : data.collectedByUserId ?? null;
      if (collectedByUserId) {
        const collector = await client.query(
          `SELECT user_account.id
           FROM memberships AS membership
           JOIN users AS user_account
             ON user_account.id = membership.user_id
            AND user_account.is_active = true
           WHERE membership.tenant_id = $1
             AND membership.user_id = $2
             AND membership.is_active = true`,
          [auth.tenantId, collectedByUserId]
        );
        if (!collector.rowCount) {
          return { error: 'INVALID_COLLECTOR' } as const;
        }
      }
      const historicalAssignment = await client.query(
        `SELECT assignment.responsible_user_id AS "responsibleUserId"
         FROM loan_portfolio_assignments AS assignment
         WHERE assignment.tenant_id = $1
           AND assignment.loan_id = $2
           AND assignment.status <> 'CANCELED'
           AND assignment.starts_on <= $3::date
           AND (
             assignment.ends_on IS NULL
             OR assignment.ends_on >= $3::date
           )
         ORDER BY assignment.assigned_at DESC, assignment.id DESC
         LIMIT 1`,
        [auth.tenantId, data.loanId, operationalDate]
      );
      const responsibleUserId =
        historicalAssignment.rows[0]?.responsibleUserId
        ?? (operationalDate === dateInTimeZone(new Date(), policy.timezone)
          ? loan.assigned_to
          : null);
      const attributionSource = data.collectorIsRecorder
        ? 'RECORDER_CONFIRMED'
        : collectedByUserId
          ? 'EXPLICIT_COLLECTOR'
          : responsibleUserId
            ? 'PORTFOLIO_HISTORY'
            : 'UNASSIGNED';
      const attributionReason = data.collectorIsRecorder
        ? 'La operación confirma que quien registró también recibió el pago.'
        : collectedByUserId
          ? 'Cobrador indicado explícitamente al registrar el pago.'
          : responsibleUserId
            ? 'Responsable de cartera vigente en la fecha operativa del pago.'
            : 'No existe evidencia histórica suficiente para atribuir el cobro.';
      if (data.paymentType === 'PRINCIPAL' && !policy.allowPrincipalPrepayments) {
        return { error: 'PRINCIPAL_DISABLED' } as const;
      }
      /*
       * La mora se calcula antes de comprobar el sobrepago: forma parte de lo
       * adeudado. Sin esto, un cliente que quiere ponerse al día pagando su
       * cuota más la penalidad vería su pago rechazado por exceso.
       */
      const lateFeeTerms = lateFeeTermsFromLoan({
        productSnapshot: loan.productSnapshot,
        interestRateDayCount: loan.interestRateDayCount
      });
      const settledLateFee = await settledLateFeeByInstallment(
        client, auth.tenantId, data.loanId
      );
      const installments = await client.query(
        `SELECT i.id, i.installment_number AS "installmentNumber",
                i.due_date::text AS "dueDate", i.principal_amount::text AS "principalAmount",
                i.interest_amount::text AS "interestAmount",
                i.total_amount::text AS "totalAmount",
                i.paid_amount::text AS "paidAmount", i.status,
                (
                  i.due_date < $3::date
                  AND i.total_amount > i.paid_amount
                ) AS "isOverdue"
         FROM installments i
         WHERE i.tenant_id = $1 AND i.loan_id = $2
           AND i.is_active = true
         ORDER BY i.installment_number
         FOR UPDATE`,
        [auth.tenantId, data.loanId, operationalDate]
      );

      const withLateFee = annotateLateFees(installments.rows, {
        terms: lateFeeTerms,
        operationalDate,
        settled: settledLateFee
      });
      const lateFeeDueMinor = withLateFee.reduce(
        (total, cuota) => total + cuota.lateFeeDueMinor, 0n
      );
      const outstandingMinor = totalPayableMinor - paidMinor + lateFeeDueMinor;

      /*
       * Una cuota saldada puede seguir debiendo mora, así que no basta con
       * filtrar por estado: se devengó mientras estuvo vencida y no
       * desaparece porque el principal se cubriera después.
       */
      const pendingInstallments = withLateFee.filter(
        (item) => item.status !== 'PAID' || item.lateFeeDueMinor > 0n
      );
      if (!pendingInstallments.length) {
        return { error: 'NO_PENDING_INSTALLMENTS' } as const;
      }

      // Ahora sí: lo adeudado ya incluye la mora viva.
      if (
        data.paymentType === 'INSTALLMENT'
        && paymentMinor > outstandingMinor
      ) {
        return {
          error: 'OVERPAYMENT',
          outstanding: minorToMoneyNumber(outstandingMinor)
        } as const;
      }

      /*
       * Capital pendiente: capital programado menos el capital que los cobros
       * confirmados asignaron a cada cuota (payment_allocations). No se
       * infiere de paid_amount: la cascada es mora → interés → cargos →
       * capital, y suponer «tras el interés, todo a capital» restaba los
       * cargos pagados del capital.
       */
      const principalRemainingMinor = pendingInstallments.reduce(
        (sum, item) => {
          const coveredPrincipal = settledLateFee.get(item.id)?.principalPaidMinor ?? 0n;
          const remaining = moneyToMinor(item.principalAmount) - coveredPrincipal;
          return sum + (remaining > 0n ? remaining : 0n);
        },
        0n
      );
      const unpaidChargesMinor = pendingInstallments.reduce(
        (sum, item) => sum + pendingChargesMinor(item), 0n
      );
      if (data.paymentType === 'PRINCIPAL') {
        const blockedInstallment = pendingInstallments
          .map((item) => ({
            item,
            reason: principalPrepaymentBlockReason(item, operationalDate)
          }))
          .find(({ reason }) => reason !== null);
        if (blockedInstallment) {
          return {
            error: 'PRINCIPAL_BLOCKED',
            installmentNumber: blockedInstallment.item.installmentNumber,
            reason: blockedInstallment.reason
          } as const;
        }
        if (paymentMinor > principalRemainingMinor) {
          return {
            error: 'PRINCIPAL_OVERPAYMENT',
            principalRemaining: minorToMoneyNumber(principalRemainingMinor)
          } as const;
        }
        if (paymentMinor === principalRemainingMinor && unpaidChargesMinor > 0n) {
          return { error: 'PRINCIPAL_CHARGES_PENDING' } as const;
        }
      }

      const classification = classifyPayment({
        paymentType: data.paymentType,
        amount: data.amount,
        loanOutstanding: minorToMoneyNumber(outstandingMinor),
        principalRemaining: minorToMoneyNumber(principalRemainingMinor),
        firstInstallment: pendingInstallments[0],
        operationalDate
      });
      const cashContext = await resolvePaymentCashContext(client, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        roleCode: auth.role,
        permissions: auth.permissions,
        collectionBranchId,
        currency: loan.currency,
        method: data.method,
        reference: data.reference,
        evidenceIds: data.evidenceIds,
        cashSessionId: data.cashSessionId,
        requestedChannel: data.paymentChannel
      });
      // Sin desglose real no hay un hecho físico que el libro pueda acreditar.
      // El responsable de la jornada custodia también cuando opera el owner.
      if (data.method === 'CASH' && cashContext.cashSessionId
        && !data.receivedDenominationLines.length) {
        throw { status: 422, code: 'CASH_DENOMINATION_REQUIRED',
          message: 'Indica las denominaciones recibidas para este cobro en efectivo.' };
      }
      // Los límites operativos de Caja aplican al cobro en efectivo y se
      // verifican en esta misma transacción, antes de insertar el pago.
      const limitSubjectUserId = collectedByUserId ?? auth.userId;
      const paymentLimitCheck = data.method === 'CASH'
        ? await cashLimitsService.assertWithinLimits(client, {
          tenantId: auth.tenantId,
          branchId: collectionBranchId,
          vaultId: null,
          subjectUserId: limitSubjectUserId,
          currency: loan.currency,
          operationType: 'PAYMENT',
          amount: String(data.amount),
          operationalDate,
          exceptionRequestId: data.limitExceptionId ?? null
        })
        : { approvedExceptionId: null };
      /*
       * 140: antes de aplicar el cobro, el mayor del préstamo se pone al día
       * (interés y mora devengados hasta hoy, cargos reconocidos). Así el
       * cobro liquida lo reconocido por cobrar en vez de llevar a ingreso lo
       * que ya estaba reconocido.
       */
      await syncLoanAccounting(client, {
        tenantId: auth.tenantId,
        loanId: data.loanId,
        actorId: auth.userId,
        trigger: 'PAYMENT',
        runKey: `payment:${idempotencyKey}:before`,
        operationalDate
      });
      const { receiptNumber, result } = await withReceiptNumber(
        client, auth.tenantId, new Date(registeredAt), policy.timezone, operationalDate,
        receiptNumber => client.query(
          `INSERT INTO payments
            (tenant_id, loan_id, receipt_number, currency, amount, payment_date, method,
             payment_type, principal_strategy, reference, notes, received_by,
             recorded_by, collected_by, responsible_user_id,
             collector_is_recorder, attribution_source, attribution_reason,
             idempotency_key, request_fingerprint, device_id, latitude, longitude,
             evidence_urls, classification, operational_date,
             balance_before, balance_after, collection_branch_id,
             collection_branch_source, cash_session_id, cash_register_id,
             payment_channel, cash_link_status, synchronized_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::payment_application,
                   $9::principal_strategy, $10, $11, $12,
                   $12, $13, $14, $15, $16,
                   $17, $18, $19, $20, $21,
                   $22, $23::text[], $24, $25::date, $26, $27,
                   $28::uuid, 'EXPLICIT', $29::uuid, $30::uuid,
                   $31, $32, CURRENT_TIMESTAMP,
                   GREATEST(clock_timestamp(), (
                     SELECT MAX(previous.created_at) + interval '1 microsecond'
                     FROM payments previous WHERE previous.tenant_id=$1 AND previous.loan_id=$2
                   )))
           RETURNING id, receipt_number AS "receiptNumber", currency,
                     amount::float, payment_date AS "paymentDate"`,
          [
            auth.tenantId, data.loanId, receiptNumber, loan.currency,
            data.amount, registeredAt, data.method, data.paymentType,
            data.principalStrategy ?? null,
            data.reference, data.notes, auth.userId,
            collectedByUserId, responsibleUserId, data.collectorIsRecorder,
            attributionSource, attributionReason,
            idempotencyKey, requestFingerprint, data.deviceId,
            data.latitude, data.longitude, data.evidenceIds,
            classification, operationalDate,
            minorToMoneyText(outstandingMinor),
            minorToMoneyText(
              outstandingMinor > paymentMinor
                ? outstandingMinor - paymentMinor
                : 0n
            ),
            collectionBranchId,
            cashContext.cashSessionId,
            cashContext.cashRegisterId,
            cashContext.paymentChannel,
            cashContext.cashLinkStatus
          ]
        )
      );
      const created = result.rows[0];
      await cashLimitsService.consumeException(client, {
        tenantId: auth.tenantId,
        exceptionRequestId: paymentLimitCheck.approvedExceptionId,
        operationType: 'PAYMENT',
        operationId: created.id,
        actorId: auth.userId,
        branchId: collectionBranchId
      });
      // El asiento se registra más abajo, cuando el reparto real ya está escrito.

      const attachedEvidence = await cashEvidenceRepository.attachPaymentEvidence(
        client,
        {
          tenantId: auth.tenantId,
          branchId: collectionBranchId,
          sessionId: cashContext.cashSessionId,
          paymentId: created.id,
          actorId: auth.userId,
          evidenceIds: data.evidenceIds
        }
      );
      if (attachedEvidence.length !== data.evidenceIds.length) {
        throw {
          status: 409,
          code: 'PAYMENT_EVIDENCE_INVALID',
          message: 'Una evidencia no existe, ya fue utilizada o pertenece a otra jornada.'
        };
      }
      // Operación de ingreso de caja (CJ) del cobro, si la hubo. El recibo la
      // guarda en su comprobante; un pago sin ingreso de caja no inventa una.
      let cashOperationCode: string | null = null;
      if (cashContext.cashSessionId) {
        // Toda gaveta registra lo recibido y el cambio para su responsable
        // persistido; OWNER no sustituye evidencia física ni crea un cajero.
        const assignedCashierId = cashContext.cashRegisterId
          ? await cashiersRepository.assignedCashierForRegister(
              client, auth.tenantId, cashContext.cashRegisterId, operationalDate
            )
          : null;
        if (
          data.method === 'CASH'
          && cashContext.custodianUserId
          && cashContext.cashRegisterId
        ) {
          if (!data.receivedDenominationLines.length) {
            throw {
              status: 422,
              code: 'CASH_DENOMINATION_REQUIRED',
              message: 'Indica las denominaciones recibidas para este cobro en efectivo.'
            };
          }
          const receivedTotal = await recordCashPaymentDenominations(client, {
            tenantId: auth.tenantId,
            branchId: collectionBranchId,
            cashRegisterId: cashContext.cashRegisterId,
            cashSessionId: cashContext.cashSessionId,
            cashierUserId: cashContext.custodianUserId,
            currency: loan.currency,
            operationalDate,
            actorId: auth.userId,
            paymentId: created.id,
            lineType: 'RECEIVED',
            sourceType: 'PAYMENT_RECEIVED',
            lines: data.receivedDenominationLines
          });
          let changeTotal = 0n;
          if (data.changeDenominationLines.length) {
            changeTotal = await recordCashPaymentDenominations(client, {
              tenantId: auth.tenantId,
              branchId: collectionBranchId,
              cashRegisterId: cashContext.cashRegisterId,
              cashSessionId: cashContext.cashSessionId,
              cashierUserId: cashContext.custodianUserId,
              currency: loan.currency,
              operationalDate,
              actorId: auth.userId,
              paymentId: created.id,
              lineType: 'CHANGE',
              sourceType: 'PAYMENT_CHANGE',
              lines: data.changeDenominationLines
            });
          }
          if (receivedTotal - changeTotal !== moneyToMinor(String(data.amount))) {
            throw {
              status: 422,
              code: 'CASH_DENOMINATION_SUM_MISMATCH',
              message: 'Lo recibido menos el cambio entregado no coincide con el monto del pago.'
            };
          }
          // Un cobro en efectivo es una recepción de fondo: consume la serie
          // global de ingresos (CJ) de la empresa, sellada aquí y nunca
          // calculada en Angular.
          if (assignedCashierId === cashContext.custodianUserId) {
            const paymentSequenceCode = await denominationRepository.nextCashOperationCode(client, {
              tenantId: auth.tenantId,
              kind: 'INCOME',
              operationalDate
            });
            await cashRepository.setPaymentCashSequenceCode(client, {
              tenantId: auth.tenantId, paymentId: created.id, sequenceCode: paymentSequenceCode
            });
            cashOperationCode = paymentSequenceCode;
          }
        }
        await cashRepository.touchSession(
          client, auth.tenantId, cashContext.cashSessionId
        );
      }
      if (cashContext.isLate && cashContext.cashSessionId) {
        await cashRepository.createPostClosureAdjustment(client, {
          tenantId: auth.tenantId,
          branchId: collectionBranchId,
          sessionId: cashContext.cashSessionId,
          paymentId: created.id,
          type: 'LATE_PAYMENT',
          direction: 'INFLOW',
          amount: data.amount,
          currency: loan.currency,
          operationalDate,
          reason: 'Cobro sincronizado después de enviar o cerrar la jornada.'
        });
      }
      await captureFinancialSnapshot(
        client,
        auth.tenantId,
        created.id,
        data.loanId
      );

      let scheduleChange: {
        previousRemainingInstallments: number;
        newRemainingInstallments: number;
        previousInstallmentAmount: number;
        newInstallmentAmount: number;
        interestSavings: number;
      } | undefined;
      const receiptAllocationMinor = {
        capital: 0n,
        interest: 0n,
        lateFee: 0n,
        charges: 0n,
        other: 0n
      };

      if (data.paymentType === 'INSTALLMENT') {
        // La distribución la decide `allocateInstallmentPayment`, la misma
        // función que usa la previsualización. Aquí solo se escribe lo que
        // esa función determinó: si el resumen previo y el cobro pudieran
        // discrepar, el resumen no serviría de nada.
        const allocation = allocateInstallmentPayment(
          paymentMinor, pendingInstallments
        );
        receiptAllocationMinor.capital = allocation.totals.capitalMinor;
        receiptAllocationMinor.interest = allocation.totals.interestMinor;
        receiptAllocationMinor.charges = allocation.totals.chargesMinor;
        receiptAllocationMinor.lateFee = allocation.totals.lateFeeMinor;
        receiptAllocationMinor.other = allocation.totals.otherMinor;

        for (const line of allocation.lines) {
          await client.query(
            `UPDATE installments
             SET paid_amount = $3,
                 status = $4::installment_status,
                 paid_at = CASE
                   WHEN $4::installment_status = 'PAID'::installment_status
                   THEN $5::timestamptz
                   ELSE NULL
                 END
             WHERE tenant_id = $1 AND id = $2`,
            [
              auth.tenantId,
              line.installment.id,
              minorToMoneyText(line.newPaidMinor),
              line.newStatus,
              registeredAt
            ]
          );
          await client.query(
            `INSERT INTO payment_allocations
              (tenant_id, payment_id, installment_id,
               installment_number_snapshot, amount,
               principal_amount, interest_amount, late_fee_amount,
               charges_amount, other_amount)
             VALUES (
               $1, $2, $3, $4, $5::numeric,
               $6::numeric, $7::numeric, $9::numeric, $8::numeric, 0
             )`,
            [
              auth.tenantId,
              created.id,
              line.installment.id,
              line.installment.installmentNumber,
              minorToMoneyText(line.amountMinor),
              minorToMoneyText(line.principalMinor),
              minorToMoneyText(line.interestMinor),
              minorToMoneyText(line.chargesMinor),
              minorToMoneyText(line.lateFeeMinor)
            ]
          );
        }

        if (allocation.unappliedMinor !== 0n) {
          throw Object.assign(new Error('El reparto no reconcilia con el importe cobrado.'),
            { status: 409, code: 'PAYMENT_ALLOCATION_MISMATCH' });
        }
        if (paymentMinor - allocation.totals.lateFeeMinor + paidMinor >= totalPayableMinor
          && allocation.totals.lateFeeMinor >= lateFeeDueMinor) {
          await client.query(
            `UPDATE loans SET status = 'PAID' WHERE tenant_id = $1 AND id = $2`,
            [auth.tenantId, data.loanId]
          );
        }
      } else {
        receiptAllocationMinor.capital = paymentMinor;
        const paidInstallments = installments.rows.filter((item) => item.status === 'PAID');
        const paidInterestMinor = paidInstallments.reduce(
          (sum, item) => sum + moneyToMinor(item.interestAmount),
          0n
        );
        const oldFutureInterestMinor = pendingInstallments.reduce(
          (sum, item) => sum + moneyToMinor(item.interestAmount),
          0n
        );
        const previousInstallmentAmount = minorToMoneyNumber(
          moneyToMinor(pendingInstallments[0].totalAmount)
        );
        const firstDueDate = String(pendingInstallments[0].dueDate).slice(0, 10);
        const newPrincipalMinor = principalRemainingMinor > paymentMinor
          ? principalRemainingMinor - paymentMinor
          : 0n;
        const newPrincipal = minorToMoneyNumber(newPrincipalMinor);
        const paidAfterPaymentMinor = paidMinor + paymentMinor;

        await client.query(
          `DELETE FROM installments
           WHERE tenant_id = $1 AND loan_id = $2
             AND is_active = true AND status = 'PENDING'`,
          [auth.tenantId, data.loanId]
        );

        if (newPrincipalMinor === 0n) {
          const payoffInstallment = await client.query(
            `INSERT INTO installments
              (tenant_id, loan_id, installment_number, due_date, principal_amount,
               interest_amount, total_amount, paid_amount, balance_after, status, paid_at)
             VALUES ($1, $2, $3, $4, $5, 0, $5, $5, 0, 'PAID', $6)
             RETURNING id`,
            [
              auth.tenantId, data.loanId, paidInstallments.length + 1,
              firstDueDate,
              minorToMoneyText(paymentMinor),
              registeredAt
            ]
          );
          await client.query(
            `INSERT INTO payment_allocations
              (tenant_id, payment_id, installment_id,
               installment_number_snapshot, amount,
               principal_amount, interest_amount, late_fee_amount,
               charges_amount, other_amount)
             VALUES (
               $1, $2, $3, $4, $5::numeric,
               $5::numeric, 0, 0, 0, 0
             )`,
            [
              auth.tenantId,
              created.id,
              payoffInstallment.rows[0].id,
              paidInstallments.length + 1,
              minorToMoneyText(paymentMinor)
            ]
          );
          await client.query(
            `UPDATE loans
             SET installment_count = $3, total_interest = $4,
                 total_payable = $5, status = 'PAID'
             WHERE tenant_id = $1 AND id = $2`,
            [
              auth.tenantId, data.loanId, paidInstallments.length + 1,
              minorToMoneyText(paidInterestMinor),
              minorToMoneyText(paidAfterPaymentMinor)
            ]
          );
          scheduleChange = {
            previousRemainingInstallments: pendingInstallments.length,
            newRemainingInstallments: 0,
            previousInstallmentAmount,
            newInstallmentAmount: 0,
            interestSavings: minorToMoneyNumber(oldFutureInterestMinor)
          };
        } else {
          // El abono reduce capital del préstamo, no una cuota del calendario
          // que se sustituye abajo. El modelo ya admite installment_id NULL:
          // conservar aquí el reparto evita un cobro sin allocations y que
          // la conciliación/provisión vuelvan a considerar ese capital vivo.
          await client.query(
            `INSERT INTO payment_allocations
              (tenant_id, payment_id, installment_id,
               installment_number_snapshot, amount, principal_amount,
               interest_amount, late_fee_amount, charges_amount, other_amount)
             VALUES ($1, $2, NULL, NULL, $3::numeric, $3::numeric, 0, 0, 0, 0)`,
            [auth.tenantId, created.id, minorToMoneyText(paymentMinor)]
          );
          const maximumInstallments = pendingInstallments.length;
          const newInstallmentCount = data.principalStrategy === 'REDUCE_TERM'
            ? reducedTermInstallments(
              newPrincipal,
              Number(loan.annual_interest_rate),
              loan.frequency as PaymentFrequency,
              previousInstallmentAmount,
              maximumInstallments,
              loan.calculationMethod
            )
            : maximumInstallments;
          const schedule = generateSchedule({
            principal: newPrincipal,
            annualRate: Number(loan.annual_interest_rate),
            installments: newInstallmentCount,
            frequency: loan.frequency as PaymentFrequency,
            firstPaymentDate: firstDueDate,
            calculationMethod: loan.calculationMethod,
            chargesAmount: minorToMoneyNumber(unpaidChargesMinor)
          });

          for (const item of schedule) {
            await client.query(
              `INSERT INTO installments
                (tenant_id, loan_id, installment_number, due_date, principal_amount,
                 interest_amount, total_amount, balance_after)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
              [
                auth.tenantId, data.loanId,
                paidInstallments.length + item.installmentNumber,
                item.dueDate, item.principalAmount, item.interestAmount,
                item.totalAmount, item.balanceAfter
              ]
            );
          }

          const newFutureInterestMinor = schedule.reduce(
            (sum, item) => sum + moneyToMinor(item.interestAmount),
            0n
          );
          const newFutureTotalMinor = schedule.reduce(
            (sum, item) => sum + moneyToMinor(item.totalAmount),
            0n
          );
          await client.query(
            `UPDATE loans
             SET installment_count = $3, total_interest = $4,
                 total_payable = $5, status = 'DISBURSED'
             WHERE tenant_id = $1 AND id = $2`,
            [
              auth.tenantId, data.loanId,
              paidInstallments.length + schedule.length,
              minorToMoneyText(paidInterestMinor + newFutureInterestMinor),
              minorToMoneyText(paidAfterPaymentMinor + newFutureTotalMinor)
            ]
          );
          scheduleChange = {
            previousRemainingInstallments: pendingInstallments.length,
            newRemainingInstallments: schedule.length,
            previousInstallmentAmount,
            newInstallmentAmount: schedule[0]?.totalAmount ?? 0,
            interestSavings: minorToMoneyNumber(
              oldFutureInterestMinor > newFutureInterestMinor
                ? oldFutureInterestMinor - newFutureInterestMinor
                : 0n
            )
          };
        }
      }

      const persistedAllocation = await client.query<{ amount: string; components: string }>(
        `SELECT coalesce(sum(amount), 0)::text AS amount,
                coalesce(sum(principal_amount + interest_amount + late_fee_amount
                  + charges_amount + other_amount), 0)::text AS components
           FROM payment_allocations WHERE tenant_id = $1 AND payment_id = $2`,
        [auth.tenantId, created.id]
      );
      const persistedTotals = persistedAllocation.rows[0];
      if (!persistedTotals || moneyToMinor(persistedTotals.amount) !== paymentMinor
        || moneyToMinor(persistedTotals.components) !== paymentMinor) {
        throw Object.assign(new Error('El reparto persistido no reconcilia con el importe cobrado.'),
          { status: 409, code: 'PAYMENT_ALLOCATION_MISMATCH' });
      }

      /*
       * Contabilidad recibe el reparto tal como quedó escrito: capital a
       * cartera, interés, mora y cargos a sus ingresos, y el total al medio
       * de cobro. Si falta la cuenta de cualquier rol, el hecho queda entero
       * sin contabilizar (nunca un asiento parcial) y el cobro sigue.
       *
       * Sucursales (122): el medio de cobro está donde se cobró
       * (`collectionBranchId`); la cartera y los ingresos viven donde vive el
       * préstamo (`servicingBranchId`). Cada línea lleva la suya.
       */
      const loanBranchId = String(loan.servicingBranchId);
      await recordAllocatedAccountingEvent(client, {
        tenantId: auth.tenantId,
        operationType: paymentOperationType(data.method),
        controlRole: paymentControlRole(data.method),
        sourceType: 'payment',
        sourceId: created.id,
        branchId: collectionBranchId,
        currency: loan.currency,
        amount: minorToMoneyText(paymentMinor),
        /*
         * 140: interés, mora y cargos liquidan primero lo reconocido por
         * cobrar del préstamo; lo no reconocido va a ingreso. El capital
         * siempre a cartera. Castigado: todo es recuperación.
         */
        components: await paymentAccountingComponents(client, {
          tenantId: auth.tenantId,
          loanId: data.loanId,
          loanBranchId,
          principal: minorToMoneyText(receiptAllocationMinor.capital),
          interest: minorToMoneyText(receiptAllocationMinor.interest),
          lateFee: minorToMoneyText(receiptAllocationMinor.lateFee),
          charges: minorToMoneyText(receiptAllocationMinor.charges),
          other: minorToMoneyText(receiptAllocationMinor.other)
        }),
        operationalDate,
        description: `Pago recibido, recibo ${receiptNumber}.`,
        actorId: auth.userId
      });
      // 140: y después, lo que el cobro cambió (un calendario reprogramado).
      await syncLoanAccounting(client, {
        tenantId: auth.tenantId,
        loanId: data.loanId,
        actorId: auth.userId,
        trigger: 'PAYMENT',
        runKey: `payment:${created.id}:after`,
        operationalDate
      });

      /*
       * Saldo después del pago, con la misma composición que el de antes:
       * lo que queda del calendario más la mora que siga viva. Así el recibo
       * cuadra —antes menos recibido es después— también cuando el cobro no
       * alcanzó a cubrir toda la mora.
       */
      const balanceResult = await client.query(
        `SELECT ${loanBalanceSql('l')}::text AS balance
         FROM loans l
         WHERE l.tenant_id = $1 AND l.id = $2`,
        [auth.tenantId, data.loanId]
      );
      const balanceAfterMinor = moneyToMinor(
        balanceResult.rows[0]?.balance ?? '0'
      ) + (lateFeeDueMinor - receiptAllocationMinor.lateFee);
      const balanceAfter = minorToMoneyNumber(balanceAfterMinor);
      await client.query(
        `UPDATE payments
         SET balance_after = $3
         WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, created.id, minorToMoneyText(balanceAfterMinor)]
      );

      const receiptState = await client.query(
        `SELECT
           (MIN(i.due_date) FILTER (
             WHERE i.status <> 'PAID'
           ))::text AS next_payment_date,
           COUNT(*) FILTER (
             WHERE i.status <> 'PAID'
               AND i.total_amount > i.paid_amount
               AND i.due_date < $3::date
           )::int AS overdue_installments
         FROM installments i
         WHERE i.tenant_id = $1 AND i.loan_id = $2
           AND i.is_active = true`,
        [auth.tenantId, data.loanId, operationalDate]
      );
      // Importe de la próxima cuota y sucursal de cobro: el recibo los
      // muestra, y como son datos del momento del pago se guardan en el
      // comprobante en vez de recalcularse al reimprimirlo.
      const receiptContext = await client.query<{
        nextPaymentAmount: string | null;
        branchName: string | null;
        taxIdType: string | null;
        registerName: string | null;
        registerCode: string | null;
        cashierName: string | null;
        cashierCode: string | null;
      }>(
        `SELECT
           (SELECT (i.total_amount - i.paid_amount)::text
              FROM installments i
             WHERE i.tenant_id = $1 AND i.loan_id = $2
               AND i.is_active = true AND i.status <> 'PAID'
             ORDER BY i.due_date
             LIMIT 1) AS "nextPaymentAmount",
           (SELECT b.name FROM branches b
             WHERE b.tenant_id = $1 AND b.id = $3) AS "branchName",
           (SELECT o.tax_id_type FROM organizations o
             WHERE o.id = $1) AS "taxIdType",
           (SELECT r.name FROM cash_registers r
             WHERE r.tenant_id = $1 AND r.id = $4) AS "registerName",
           (SELECT r.code FROM cash_registers r
             WHERE r.tenant_id = $1 AND r.id = $4) AS "registerCode",
           -- Quien atendió: el responsable de la jornada si la hubo; si no, quien registra.
           (SELECT u.name FROM users u
             WHERE u.id = COALESCE(
               (SELECT s.responsible_user_id FROM cash_sessions s WHERE s.tenant_id = $1 AND s.id = $5),
               $6)) AS "cashierName",
           (SELECT identity.cashier_code FROM cashier_identities_132 identity
             WHERE identity.tenant_id = $1
               AND identity.user_id = COALESCE(
                 (SELECT s.responsible_user_id FROM cash_sessions s WHERE s.tenant_id = $1 AND s.id = $5),
                 $6)) AS "cashierCode"`,
        [auth.tenantId, data.loanId, collectionBranchId, cashContext.cashRegisterId, cashContext.cashSessionId, auth.userId]
      );
      const receiptExtras = receiptContext.rows[0];
      const receiptSnapshot: ReceiptSnapshot = {
        receiptNumber,
        paymentDate: registeredAt,
        operationalDate,
        status: 'CONFIRMED',
        classification,
        company: {
          name: policy.name,
          legalName: policy.legalName,
          taxId: policy.taxId,
          taxIdType: receiptExtras?.taxIdType ?? null,
          phone: policy.contactPhone,
          address: policy.address
        },
        client: {
          name: loan.client_name,
          documentNumber: loan.document_number
        },
        loan: { id: data.loanId, number: loan.loan_number },
        branch: collectionBranchId
          ? { id: collectionBranchId, name: receiptExtras?.branchName ?? null }
          : null,
        register: cashContext.cashRegisterId
          ? { name: receiptExtras?.registerName ?? null, code: receiptExtras?.registerCode ?? null }
          : null,
        cashier: receiptExtras?.cashierName
          ? { name: receiptExtras.cashierName, code: receiptExtras.cashierCode ?? null }
          : null,
        currency: loan.currency,
        amount: data.amount,
        allocation: {
          capital: minorToMoneyNumber(receiptAllocationMinor.capital),
          interest: minorToMoneyNumber(receiptAllocationMinor.interest),
          lateFee: minorToMoneyNumber(receiptAllocationMinor.lateFee),
          charges: minorToMoneyNumber(receiptAllocationMinor.charges),
          other: minorToMoneyNumber(receiptAllocationMinor.other)
        },
        balanceBefore: minorToMoneyNumber(outstandingMinor),
        balanceAfter,
        nextPaymentDate: receiptState.rows[0]?.next_payment_date ?? null,
        nextPaymentAmount: receiptExtras?.nextPaymentAmount
          ? Number(receiptExtras.nextPaymentAmount)
          : null,
        overdueInstallmentsAfter: Number(
          receiptState.rows[0]?.overdue_installments ?? 0
        ),
        method: data.method,
        reference: data.reference,
        receivedBy: loan.received_by_name,
        notes: data.notes,
        // 158: un cobro que pasó por una jornada de caja separa quién, dónde y
        // qué operación; el CJ solo si generó ingreso de caja. Sin jornada se
        // conserva la presentación clásica («Atendido por»).
        ...(cashContext.cashSessionId ? { cashInfo: { incomeOperationCode: cashOperationCode } } : {}),
        legacyReconstructed: false
      };
      await client.query(
        `INSERT INTO payment_receipts
          (tenant_id, payment_id, receipt_number, snapshot)
         VALUES ($1, $2, $3, $4::jsonb)`,
        [auth.tenantId, created.id, receiptNumber, JSON.stringify(receiptSnapshot)]
      );

      await audit(
        client,
        auth.tenantId,
        auth.userId,
        data.paymentType === 'PRINCIPAL' ? 'PRINCIPAL_PREPAYMENT' : 'PAYMENT_RECEIVED',
        'payment',
        created.id,
        {
          amount: data.amount,
          currency: loan.currency,
          collectionBranchId,
          loanId: data.loanId,
          paymentType: data.paymentType,
          classification,
          operationalDate,
          collectedByUserId,
          recordedByUserId: auth.userId,
          responsibleUserId,
          attributionSource,
          attributionReason,
          principalStrategy: data.principalStrategy ?? null,
          scheduleChange: scheduleChange ?? null,
          idempotencyKey,
          deviceId: data.deviceId ?? null,
          location: data.latitude == null
            ? null
            : { latitude: data.latitude, longitude: data.longitude },
          evidenceCount: data.evidenceIds.length,
          cashSessionId: cashContext.cashSessionId,
          cashRegisterId: cashContext.cashRegisterId,
          paymentChannel: cashContext.paymentChannel,
          cashLinkStatus: cashContext.cashLinkStatus
        }
      );
      const complete = await client.query(
        `SELECT p.id, p.receipt_number AS "receiptNumber", p.amount::float, p.currency,
                p.payment_date AS "paymentDate", p.method,
                p.payment_type AS "paymentType",
                p.principal_strategy AS "principalStrategy",
                p.status, p.classification,
                true AS "isOperationalToday",
                p.operational_date::text AS "operationalDate",
                p.balance_before::float AS "balanceBefore",
                p.balance_after::float AS "balanceAfter",
                p.reference, p.notes,
                p.idempotency_key AS "idempotencyKey",
                p.device_id AS "deviceId",
                p.latitude::float, p.longitude::float,
                p.evidence_urls AS "evidenceUrls",
                l.id AS "loanId", l.loan_number AS "loanNumber",
                c.first_name || ' ' || c.last_name AS "clientName",
                recorder.name AS "receivedBy",
                recorder.name AS "recordedBy",
                collector.name AS "collectedBy",
                responsible.name AS "responsibleUser",
                branch.name AS "collectionBranchName",
                p.collection_branch_id AS "collectionBranchId",
                p.cash_session_id AS "cashSessionId",
                p.cash_register_id AS "cashRegisterId",
                p.payment_channel AS "paymentChannel",
                p.cash_link_status AS "cashLinkStatus",
                true AS "hasReceipt"
         FROM payments p
         JOIN loans l ON l.id = p.loan_id AND l.tenant_id = p.tenant_id
         JOIN clients c ON c.id = l.client_id AND c.tenant_id = l.tenant_id
         JOIN users recorder ON recorder.id = p.recorded_by
         LEFT JOIN users collector ON collector.id = p.collected_by
         LEFT JOIN users responsible ON responsible.id = p.responsible_user_id
         LEFT JOIN branches branch
           ON branch.tenant_id = p.tenant_id
          AND branch.id = p.collection_branch_id
        WHERE p.tenant_id = $1 AND p.id = $2`,
        [auth.tenantId, created.id]
      );
      return { ...complete.rows[0], scheduleChange, idempotentReplay: false };
    });
    if ('error' in payment) {
      switch (payment.error) {
        case 'PRINCIPAL_CHARGES_PENDING':
          res.status(409).json({
            code: 'PRINCIPAL_CHARGES_PENDING',
            message: 'Hay cargos pendientes. Liquida el saldo con un pago de cuotas antes de cerrar el préstamo.'
          });
          break;
        case 'INVALID_COLLECTOR':
          res.status(400).json({
            code: 'INVALID_COLLECTOR',
            message: 'La persona seleccionada para recibir el pago no está activa en esta empresa.'
          });
          break;
        case 'OVERPAYMENT':
          res.status(400).json({
            code: 'INVALID_AMOUNT',
            message: `El pago supera el saldo pendiente de ${payment.outstanding.toFixed(2)}.`
          });
          break;
        case 'PRINCIPAL_OVERPAYMENT':
          res.status(400).json({
            code: 'INVALID_AMOUNT',
            message: `El abono supera el capital pendiente de ${payment.principalRemaining.toFixed(2)}.`
          });
          break;
        case 'PRINCIPAL_BLOCKED':
          res.status(409).json({
            code: payment.reason === 'OVERDUE'
              ? 'OVERDUE_INSTALLMENT_MUST_BE_COMPLETED'
              : 'PARTIAL_INSTALLMENT_MUST_BE_COMPLETED',
            message: payment.reason === 'OVERDUE'
              ? `La cuota #${payment.installmentNumber} está vencida. Debes completarla antes de abonar a capital.`
              : `La cuota #${payment.installmentNumber} tiene un pago parcial. Completa su saldo desde “Pagar cuota pendiente” antes de abonar a capital.`
          });
          break;
        case 'PRINCIPAL_DISABLED':
          res.status(403).json({
            code: 'PRINCIPAL_PREPAYMENTS_DISABLED',
            message: 'La política de la empresa no permite abonos directos a capital.'
          });
          break;
        case 'NO_PENDING_INSTALLMENTS':
          res.status(409).json({
            code: 'NO_PENDING_INSTALLMENTS',
            message: 'Este préstamo no tiene cuotas pendientes que cobrar.'
          });
          break;
        case 'LOAN_NOT_ACTIVE':
          res.status(409).json({
            code: 'LOAN_NOT_ACTIVE',
            message: `El préstamo está ${payment.status === 'PAID' ? 'pagado' : 'cerrado'} y no admite nuevos pagos.`
          });
          break;
        case 'IDEMPOTENCY_CONFLICT':
          res.status(409).json({
            code: 'IDEMPOTENCY_KEY_REUSED',
            message: 'Esa clave de sincronización ya fue utilizada con un pago diferente.'
          });
          break;
        default:
          res.status(404).json({
            code: 'LOAN_NOT_FOUND',
            message: 'Préstamo no encontrado o fuera de tu cartera autorizada.'
          });
      }
      return;
    }
    res.status(payment.idempotentReplay ? 200 : 201).json(payment);
  } catch (error) {
    next(error);
  }
};
