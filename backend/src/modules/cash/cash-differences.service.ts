import type { Request } from 'express';
import type { PoolClient } from 'pg';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { audit } from '../../shared/utils.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import * as repository from './cash-differences.repository.js';
import type { CashCustodyKind, CashDifferenceOrigin } from './cash-differences.repository.js';
import * as cashRepository from './cash.repository.js';
import * as vaultRepository from './cash-vault.repository.js';
import * as cashiersRepository from './cash-cashiers.repository.js';
import * as denominationRepository from './cash-denomination.repository.js';
import { assertBusinessDayOpen, assertCashModuleEnabled } from './cash-guards.js';
import { listPage } from './cash-list-page.js';
import { recordAccountingEvent } from '../accounting/accounting-ledger.service.js';
import {
  assertVaultHasDenominations,
  assertVaultLinesMatchAmount
} from './cash-vault-denominations.service.js';
import {
  cashDifferenceClosureSchema,
  cashDifferenceDecisionSchema,
  cashDifferenceExplanationSchema,
  cashDifferenceListSchema,
  cashDifferenceReportSchema,
  cashDifferenceTolerancePolicySchema
} from './cash.schemas.js';

function controlled(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>
) {
  return { status, code, message, ...(details ? { details } : {}) };
}

function isOwner(req: Request): boolean {
  return authOf(req).isTenantOwner === true;
}

function can(req: Request, permission: string): boolean {
  return isOwner(req) || hasPermission(authOf(req), permission);
}

/**
 * Abre el expediente de una diferencia desde cualquiera de sus orígenes.
 * Resuelve tolerancia, aprobación adicional por monto, cuenta contable y
 * reincidencias del responsable, todo dentro de la transacción que la crea.
 *
 * Se usa desde el cierre del cajero, el cierre del oficial, el cierre de
 * bóveda, el arqueo sorpresa, la transferencia y el conteo de denominaciones.
 */
const CUSTODY_KIND_BY_ORIGIN: Record<CashDifferenceOrigin, CashCustodyKind> = {
  CASHIER_CLOSURE: 'CASHIER',
  OFFICER_CLOSURE: 'OFFICER',
  VAULT_CLOSURE: 'VAULT',
  DENOMINATION_COUNT: 'VAULT',
  SURPRISE_AUDIT: 'VAULT',
  CASH_TRANSFER: 'TRANSIT',
  FUND_DELIVERY: 'HANDOFF'
};

export function custodyKindForOrigin(origin: CashDifferenceOrigin): CashCustodyKind {
  return CUSTODY_KIND_BY_ORIGIN[origin];
}

export async function openDifference(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    origin: CashDifferenceOrigin;
    vaultId?: string | null;
    cashRegisterId?: string | null;
    cashSessionId?: string | null;
    closureId?: string | null;
    closureLineId?: string | null;
    auditId?: string | null;
    transferId?: string | null;
    deliveryId?: string | null;
    /** 124: la custodia del oficial cuyo cuadre abrió el expediente. */
    custodyId?: string | null;
    /** Quién tenía el dinero; si no se indica, lo dice el origen. */
    custodyKind?: CashCustodyKind;
    currency: string;
    method?: string;
    expectedAmount: string;
    declaredAmount: string;
    operationalDate: string;
    explanation: string;
    evidenceUrls?: string[];
    responsibleUserId: string;
    denominationLines?: Array<{
      denominationId: string;
      expectedQuantity: number;
      declaredQuantity: number;
    }>;
    actorId: string;
  }
) {
  const expectedMinor = moneyToMinor(input.expectedAmount);
  const declaredMinor = moneyToMinor(input.declaredAmount);
  const differenceMinor = declaredMinor - expectedMinor;
  if (differenceMinor === 0n) return null;

  const amountMinor = differenceMinor < 0n ? -differenceMinor : differenceMinor;
  const differenceType = differenceMinor < 0n ? 'SHORTAGE' : 'OVERAGE';

  const policy = await repository.tolerancePolicy(client, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    currency: input.currency,
    origin: input.origin
  });
  const withinTolerance = policy
    ? amountMinor <= moneyToMinor(policy.toleranceAmount)
    : false;
  const requiresAdditionalApproval = policy?.additionalApprovalAmount
    ? amountMinor > moneyToMinor(policy.additionalApprovalAmount)
    : false;
  const accountingAccountCode = differenceType === 'SHORTAGE'
    ? policy?.shortageAccountCode ?? null
    : policy?.overageAccountCode ?? null;

  const created = await repository.openDifference(client, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    origin: input.origin,
    vaultId: input.vaultId ?? null,
    cashRegisterId: input.cashRegisterId ?? null,
    cashSessionId: input.cashSessionId ?? null,
    closureId: input.closureId ?? null,
    closureLineId: input.closureLineId ?? null,
    auditId: input.auditId ?? null,
    transferId: input.transferId ?? null,
    deliveryId: input.deliveryId ?? null,
    custodyId: input.custodyId ?? null,
    custodyKind: input.custodyKind ?? custodyKindForOrigin(input.origin),
    currency: input.currency,
    method: input.method ?? 'CASH',
    differenceType,
    amount: minorToMoneyText(amountMinor),
    expectedAmount: minorToMoneyText(expectedMinor),
    declaredAmount: minorToMoneyText(declaredMinor),
    operationalDate: input.operationalDate,
    explanation: input.explanation,
    evidenceUrls: input.evidenceUrls ?? [],
    responsibleUserId: input.responsibleUserId,
    withinTolerance,
    tolerancePolicyId: policy?.policyId ?? null,
    requiresAdditionalApproval,
    accountingAccountCode
  });

  if (input.denominationLines?.length) {
    await repository.insertLines(client, {
      tenantId: input.tenantId,
      differenceId: created.id,
      currency: input.currency,
      lines: input.denominationLines
    });
  }

  await repository.recordEvent(client, {
    tenantId: input.tenantId,
    differenceId: created.id,
    eventType: 'OPENED',
    previousStatus: null,
    nextStatus: 'PENDING_EXPLANATION',
    notes: input.explanation,
    actorId: input.actorId
  });

  // Reincidencia del responsable dentro de la ventana configurada. La alerta
  // se registra en el propio expediente y queda auditada.
  const windowDays = policy?.recurrenceWindowDays ?? 30;
  const threshold = policy?.recurrenceAlertThreshold ?? 3;
  const recurrence = await repository.recurrenceCount(client, {
    tenantId: input.tenantId,
    responsibleUserId: input.responsibleUserId,
    windowDays,
    referenceDate: input.operationalDate
  });
  if (recurrence >= threshold) {
    await repository.recordEvent(client, {
      tenantId: input.tenantId,
      differenceId: created.id,
      eventType: 'ALERT_RAISED',
      previousStatus: null,
      nextStatus: null,
      notes: `Reincidencia: ${recurrence} diferencias en los últimos `
        + `${windowDays} días para este responsable.`,
      actorId: input.actorId
    });
    await audit(
      client, input.tenantId, input.actorId, 'CASH_DIFFERENCE_RECURRENCE_ALERT',
      'cash-difference', created.id,
      {
        branchId: input.branchId,
        responsibleUserId: input.responsibleUserId,
        recurrence,
        windowDays,
        threshold
      }
    );
  }

  await audit(
    client, input.tenantId, input.actorId, 'CASH_DIFFERENCE_OPENED',
    'cash-difference', created.id,
    {
      branchId: input.branchId,
      origin: input.origin,
      differenceType,
      amount: created.amount,
      currency: input.currency,
      withinTolerance,
      requiresAdditionalApproval,
      recurrence
    }
  );

  return { ...created, recurrence, withinTolerance };
}

export async function listDifferences(req: Request) {
  const auth = authOf(req);
  const data = cashDifferenceListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  // Quien no revisa diferencias solo ve aquellas de las que es responsable.
  const onlyMine = !can(req, 'cash.differences.review');
  return repository.cashDifferencesRepository.withTenant(
    auth.tenantId,
    (client) => listPage(data, (window) => repository.differences(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? context.branchId ?? null,
      status: data.status,
      origin: data.origin,
      responsibleUserId: onlyMine ? auth.userId : data.responsibleUserId,
      differenceType: data.differenceType,
      from: data.from,
      to: data.to,
      ...window
    }))
  );
}

export async function getDifference(req: Request) {
  const auth = authOf(req);
  const differenceId = uuid.parse(req.params.differenceId);
  return repository.cashDifferencesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const row = await repository.differenceDetail(client, auth.tenantId, differenceId);
      if (!row) {
        throw controlled(404, 'CASH_DIFFERENCE_NOT_FOUND', 'Diferencia no encontrada.');
      }
      assertAuthorizedBranch(req, row.branchId);
      // Igual que el listado: sin permiso de revisión solo las propias. Quien
      // aprueba o cierra expedientes también los consulta para decidir.
      if (
        !can(req, 'cash.differences.review') && !can(req, 'cash.differences.approve')
        && !can(req, 'cash.differences.close') && row.responsibleUserId !== auth.userId
      ) {
        throw controlled(404, 'CASH_DIFFERENCE_NOT_FOUND', 'Diferencia no encontrada.');
      }
      return {
        ...row,
        lines: await repository.lines(client, auth.tenantId, differenceId),
        events: await repository.events(client, auth.tenantId, differenceId)
      };
    }
  );
}

/** El responsable explica y clasifica; el expediente pasa a revisión. */
export async function explainDifference(req: Request) {
  const auth = authOf(req);
  const differenceId = uuid.parse(req.params.differenceId);
  const data = cashDifferenceExplanationSchema.parse(req.body);
  return repository.cashDifferencesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const row = await repository.differenceById(
        client, auth.tenantId, differenceId, true
      );
      if (!row) {
        throw controlled(404, 'CASH_DIFFERENCE_NOT_FOUND', 'Diferencia no encontrada.');
      }
      assertAuthorizedBranch(req, row.branch_id);
      if (row.responsible_user_id !== auth.userId
        && !can(req, 'cash.differences.review')) {
        throw controlled(
          403,
          'CASH_DIFFERENCE_EXPLANATION_DENIED',
          'Solo el responsable de la diferencia puede explicarla.'
        );
      }
      const updated = await repository.explainDifference(client, {
        tenantId: auth.tenantId,
        differenceId,
        classification: data.classification,
        explanation: data.explanation,
        evidenceUrls: data.evidenceUrls
      });
      if (!updated) {
        throw controlled(
          409,
          'CASH_DIFFERENCE_NOT_PENDING',
          'Esta diferencia ya no está pendiente de explicación.'
        );
      }
      await repository.recordEvent(client, {
        tenantId: auth.tenantId,
        differenceId,
        eventType: 'EXPLAINED',
        previousStatus: row.status,
        nextStatus: 'UNDER_REVIEW',
        notes: data.explanation,
        actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_DIFFERENCE_EXPLAINED',
        'cash-difference', differenceId,
        {
          branchId: row.branch_id,
          classification: data.classification,
          explanation: data.explanation
        }
      );
      return updated;
    }
  );
}

/**
 * Decisión del revisor: justificada, aprobada, rechazada o escalada. Quien es
 * responsable de la diferencia nunca la decide.
 */
export async function decideDifference(req: Request) {
  const auth = authOf(req);
  const differenceId = uuid.parse(req.params.differenceId);
  const data = cashDifferenceDecisionSchema.parse(req.body);
  return repository.cashDifferencesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const row = await repository.differenceById(
        client, auth.tenantId, differenceId, true
      );
      if (!row) {
        throw controlled(404, 'CASH_DIFFERENCE_NOT_FOUND', 'Diferencia no encontrada.');
      }
      assertAuthorizedBranch(req, row.branch_id);
      if (row.responsible_user_id === auth.userId) {
        throw controlled(
          403,
          'CASH_DIFFERENCE_SELF_REVIEW_DENIED',
          'No puedes revisar ni decidir una diferencia de la que eres responsable.'
        );
      }

      if (data.decision === 'JUSTIFY') {
        const justified = await repository.justifyDifference(client, {
          tenantId: auth.tenantId,
          differenceId,
          reviewerId: auth.userId,
          notes: data.notes
        });
        if (!justified) {
          throw controlled(
            409,
            'CASH_DIFFERENCE_NOT_UNDER_REVIEW',
            'Solo una diferencia en revisión puede justificarse.'
          );
        }
        await repository.recordEvent(client, {
          tenantId: auth.tenantId,
          differenceId,
          eventType: 'JUSTIFIED',
          previousStatus: row.status,
          nextStatus: 'JUSTIFIED',
          notes: data.notes,
          actorId: auth.userId
        });
        await audit(
          client, auth.tenantId, auth.userId, 'CASH_DIFFERENCE_JUSTIFIED',
          'cash-difference', differenceId,
          { branchId: row.branch_id, notes: data.notes }
        );
        return justified;
      }

      const nextStatus = data.decision === 'APPROVED' ? 'APPROVED'
        : data.decision === 'REJECTED' ? 'REJECTED' : 'ESCALATED';
      const decided = await repository.decideDifference(client, {
        tenantId: auth.tenantId,
        differenceId,
        reviewerId: auth.userId,
        decision: data.decision as 'APPROVED' | 'REJECTED' | 'ESCALATED',
        status: nextStatus,
        notes: data.notes,
        escalatedTo: data.escalatedTo ?? null
      });
      if (!decided) {
        throw controlled(
          409,
          'CASH_DIFFERENCE_NOT_DECIDABLE',
          'Esta diferencia no admite una decisión en su estado actual.'
        );
      }
      await repository.recordEvent(client, {
        tenantId: auth.tenantId,
        differenceId,
        eventType: nextStatus,
        previousStatus: row.status,
        nextStatus,
        notes: data.notes,
        actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, `CASH_DIFFERENCE_${nextStatus}`,
        'cash-difference', differenceId,
        { branchId: row.branch_id, decision: data.decision, notes: data.notes }
      );
      return decided;
    }
  );
}

/** Aprobación adicional exigida por monto: un tercer par de ojos. */
export async function approveAdditionally(req: Request) {
  const auth = authOf(req);
  const differenceId = uuid.parse(req.params.differenceId);
  return repository.cashDifferencesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const row = await repository.differenceById(
        client, auth.tenantId, differenceId, true
      );
      if (!row) {
        throw controlled(404, 'CASH_DIFFERENCE_NOT_FOUND', 'Diferencia no encontrada.');
      }
      assertAuthorizedBranch(req, row.branch_id);
      if (row.responsible_user_id === auth.userId
        || row.reviewer_user_id === auth.userId) {
        throw controlled(
          403,
          'CASH_DIFFERENCE_ADDITIONAL_APPROVAL_DENIED',
          'La aprobación adicional debe darla alguien distinto del responsable y del revisor.'
        );
      }
      const approved = await repository.grantAdditionalApproval(client, {
        tenantId: auth.tenantId, differenceId, approverId: auth.userId
      });
      if (!approved) {
        throw controlled(
          409,
          'CASH_DIFFERENCE_ADDITIONAL_APPROVAL_NOT_REQUIRED',
          'Esta diferencia no requiere aprobación adicional o ya la tiene.'
        );
      }
      await repository.recordEvent(client, {
        tenantId: auth.tenantId,
        differenceId,
        eventType: 'APPROVED',
        previousStatus: row.status,
        nextStatus: row.status,
        notes: 'Aprobación adicional por monto.',
        actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_DIFFERENCE_ADDITIONAL_APPROVED',
        'cash-difference', differenceId,
        { branchId: row.branch_id, amount: String(row.amount) }
      );
      return approved;
    }
  );
}

/**
 * Cierra el expediente con su registro compensatorio. La diferencia no se
 * borra ni se corrige editando el movimiento original: se compensa con un
 * asiento nuevo en la bóveda, en sentido contrario, y queda referenciado.
 */
export async function closeDifference(req: Request) {
  const auth = authOf(req);
  const differenceId = uuid.parse(req.params.differenceId);
  const data = cashDifferenceClosureSchema.parse(req.body);
  return repository.cashDifferencesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const row = await repository.differenceById(
        client, auth.tenantId, differenceId, true
      );
      if (!row) {
        throw controlled(404, 'CASH_DIFFERENCE_NOT_FOUND', 'Diferencia no encontrada.');
      }
      assertAuthorizedBranch(req, row.branch_id);
      const ownerDirectClosure = isOwner(req)
        && row.responsible_user_id === auth.userId;
      if (row.responsible_user_id === auth.userId && !ownerDirectClosure) {
        throw controlled(
          403,
          'CASH_DIFFERENCE_SELF_REVIEW_DENIED',
          'No puedes cerrar una diferencia de la que eres responsable.'
        );
      }

      let effectiveStatus = row.status as string;
      let additionalApprovedBy = row.additional_approved_by as string | null;
      if (ownerDirectClosure) {
        const prepared = await repository.prepareOwnerDirectClosure(client, {
          tenantId: auth.tenantId,
          differenceId,
          ownerId: auth.userId,
          resolution: data.resolution
        });
        if (!prepared) {
          throw controlled(
            409,
            'CASH_DIFFERENCE_OWNER_DIRECT_CLOSURE_NOT_ALLOWED',
            'Primero debes explicar la diferencia antes de resolverla y cerrarla.'
          );
        }
        effectiveStatus = prepared.status as string;
        additionalApprovedBy = prepared.additionalApprovedByUserId as string | null;
        if (row.status !== effectiveStatus) {
          await repository.recordEvent(client, {
            tenantId: auth.tenantId,
            differenceId,
            eventType: 'APPROVED',
            previousStatus: row.status,
            nextStatus: effectiveStatus,
            notes: `Resolución directa del propietario: ${data.resolution}`,
            actorId: auth.userId
          });
        }
        await audit(
          client, auth.tenantId, auth.userId,
          'CASH_DIFFERENCE_OWNER_DIRECT_CLOSURE_PREPARED',
          'cash-difference', differenceId,
          {
            branchId: row.branch_id,
            previousStatus: row.status,
            effectiveStatus,
            assumedAdditionalApproval: Boolean(
              row.requires_additional_approval && !row.additional_approved_by
            ),
            resolution: data.resolution
          }
        );
      }

      if (row.requires_additional_approval && !additionalApprovedBy) {
        throw controlled(
          409,
          'CASH_DIFFERENCE_ADDITIONAL_APPROVAL_REQUIRED',
          'Por su monto, esta diferencia exige una aprobación adicional antes de cerrarse.'
        );
      }

      /*
     * Cerrar un expediente es dejar los tres libros de acuerdo: el físico, el
     * de dinero y el contable. Qué libro se ajusta lo dice en qué manos
     * ocurrió la diferencia (custody_kind), no un interruptor del cliente:
     *
     *   VAULT    compensatorio en el libro de bóveda, con billetes, y asiento
     *            de sobrante/faltante de bóveda.
     *   CASHIER  ajuste en la propia jornada, con billetes, y asiento contra
     *            la cuenta del cajero. Un faltante de gaveta nunca toca la
     *            bóveda: ningún billete salió de ella.
     *   OFFICER  solo asiento contra la cuenta del oficial; lo físico ya lo
     *            devolvió al cerrar su custodia.
     *   TRANSIT  el traspaso rechazado tiene que haber vuelto a su origen.
     *   HANDOFF  nada cambió de manos; el expediente es la constancia.
     *
     * Posponer la compensación no es cerrar: sin ella el expediente se queda
     * en el estado en que esté y el saldo fantasma sigue a la vista.
     */
    if (!data.registerCompensation) {
      throw controlled(
        409,
        'CASH_DIFFERENCE_COMPENSATION_REQUIRED',
        'Un expediente solo se cierra con su compensatorio registrado. Si '
          + 'todavía no procede, déjalo aprobado o justificado.'
      );
    }
    const custodyKind = row.custody_kind as CashCustodyKind;
    const direction = row.difference_type === 'SHORTAGE' ? 'OUTFLOW' : 'INFLOW';
    const signo = direction === 'OUTFLOW' ? -1 : 1;
    let compensationVaultMovementId: string | null = null;
    let compensationMovementId: string | null = null;
    const operationalDate = await cashRepository.operationalDate(
      client, auth.tenantId
    );

    /*
     * Composición del compensatorio (bóveda y cajero).
     *
     * El conteo que abrió la diferencia ya dice qué billetes sobraban o
     * faltaban, así que por defecto se deduce de ahí: los deltas que van en
     * el mismo sentido que el movimiento. Solo cuando ese desglose no suma
     * el importe hace falta que quien aprueba declare qué salió o entró.
     */
    const composicion = async () => {
      const deltas = await repository.differenceDenominationDeltas(
        client, auth.tenantId, differenceId
      );
      const deducidas = deltas
        .filter((line) => Math.sign(line.delta) === signo)
        .map((line) => ({
          denominationId: line.denominationId,
          quantity: Math.abs(line.delta)
        }));
      const lines = data.compensationLines.length ? data.compensationLines : deducidas;
      if (!lines.length) {
        throw controlled(
          422,
          'CASH_COMPENSATION_DENOMINATION_REQUIRED',
          'Indica con qué denominaciones se registra el compensatorio: el '
            + 'conteo de esta diferencia no permite deducirlo.'
        );
      }
      await assertVaultLinesMatchAmount(client, row.currency, String(row.amount), lines);
      return lines;
    };

    if (custodyKind === 'VAULT') {
      const vault = row.vault_id
        ? await vaultRepository.vaultById(client, auth.tenantId, row.vault_id, true)
        : await vaultRepository.ensureVault(client, {
          tenantId: auth.tenantId,
          branchId: row.branch_id,
          currency: row.currency,
          actorId: auth.userId
        });
      const lines = await composicion();
      if (direction === 'OUTFLOW') {
        await assertVaultHasDenominations(client, auth.tenantId, vault.id, lines);
      }
      const movement = await vaultRepository.createVaultMovement(client, {
        tenantId: auth.tenantId,
        branchId: row.branch_id,
        vaultId: vault.id,
        currency: row.currency,
        movementType: 'FORMAL_ADJUSTMENT',
        direction,
        amount: String(row.amount),
        operationalDate,
        reason: `Registro compensatorio de la diferencia ${differenceId}: `
          + data.resolution,
        sourceType: 'DIFFERENCE_COMPENSATION',
        sourceId: differenceId,
        lines,
        actorId: auth.userId,
        idempotencyKey: differenceId
      });
      compensationVaultMovementId = movement.id;
      await recordAccountingEvent(client, {
        tenantId: auth.tenantId,
        operationType: row.difference_type === 'SHORTAGE' ? 'SHORTAGE' : 'OVERAGE',
        sourceType: 'cash_reconciliation_difference',
        sourceId: differenceId,
        branchId: row.branch_id,
        currency: row.currency,
        amount: String(row.amount),
        operationalDate,
        description: `Cierre de la diferencia (${row.origin}): ${data.resolution}`,
        actorId: auth.userId
      });
    } else if (custodyKind === 'CASHIER') {
      const session = row.cash_session_id
        ? await cashRepository.sessionById(client, auth.tenantId, row.cash_session_id, true)
        : null;
      if (!session) {
        throw controlled(
          409,
          'CASH_DIFFERENCE_SESSION_MISSING',
          'La diferencia no está atada a una jornada: no se puede compensar.'
        );
      }
      // El ajuste cae en la fecha de la jornada, que tiene que seguir viva.
      await assertBusinessDayOpen(client, {
        tenantId: auth.tenantId,
        branchId: session.branch_id,
        currency: session.currency,
        operationalDate: String(session.operational_date).slice(0, 10)
      });
      const conCajero = await cashiersRepository.assignedCashierForRegister(
        client, auth.tenantId, session.cash_register_id,
        String(session.operational_date).slice(0, 10)
      );
      const lines = conCajero ? await composicion() : data.compensationLines;
      if (conCajero && direction === 'OUTFLOW') {
        for (const line of lines) {
          const expected = await denominationRepository.expectedQuantityForDenomination(
            client, auth.tenantId, session.id, line.denominationId
          );
          if (line.quantity > expected) {
            throw controlled(
              422,
              'CASH_DENOMINATION_INSUFFICIENT_INVENTORY',
              'El inventario de la caja no tiene esas unidades para descontar.'
            );
          }
        }
      }
      const movement = await cashRepository.createMovement(client, {
        tenantId: auth.tenantId,
        branchId: session.branch_id,
        sessionId: session.id,
        movementType: 'FORMAL_ADJUSTMENT',
        direction,
        category: row.difference_type === 'SHORTAGE' ? 'Faltante de caja' : 'Sobrante de caja',
        amount: Number(row.amount),
        currency: session.currency,
        operationalDate: String(session.operational_date).slice(0, 10),
        reason: `Compensatorio de la diferencia ${differenceId}: ${data.resolution}`,
        evidenceUrls: [],
        actorId: auth.userId,
        idempotencyKey: differenceId,
        sequenceCode: null,
        sourceType: 'cash_reconciliation_difference',
        sourceId: differenceId
      });
      compensationMovementId = movement.id;
      if (lines.length) {
        await denominationRepository.recordDenominationMovements(client, {
          tenantId: auth.tenantId,
          branchId: session.branch_id,
          cashRegisterId: session.cash_register_id,
          cashSessionId: session.id,
          cashierUserId: session.responsible_user_id,
          currency: session.currency,
          direction: direction === 'INFLOW' ? 'IN' : 'OUT',
          sourceType: 'DIFFERENCE_COMPENSATION',
          sourceId: differenceId,
          operationalDate: String(session.operational_date).slice(0, 10),
          actorId: auth.userId,
          lines
        });
      }
      await recordAccountingEvent(client, {
        tenantId: auth.tenantId,
        operationType: row.difference_type === 'SHORTAGE' ? 'CASHIER_SHORTAGE' : 'CASHIER_OVERAGE',
        sourceType: 'cash_reconciliation_difference',
        sourceId: differenceId,
        branchId: row.branch_id,
        currency: row.currency,
        amount: String(row.amount),
        operationalDate: String(session.operational_date).slice(0, 10),
        description: `Cierre de la diferencia (${row.origin}): ${data.resolution}`,
        actorId: auth.userId
      });
    } else if (custodyKind === 'OFFICER') {
      /*
       * 124 (H3): el oficial devolvió a la bóveda lo que DECLARÓ, pero su
       * libro de billetes decía lo ESPERADO; sin compensatorio quedaba un
       * residuo en el libro (negativo con sobrante, positivo con faltante) y
       * la conciliación del oficial nunca cuadraba. El compensatorio lleva al
       * libro exactamente la diferencia contada por denominación: no se
       * inventa ningún billete, se registra el que sobró o faltó.
       */
      const custodyId = row.custody_id ?? await repository.custodyForDifference(client, {
        tenantId: auth.tenantId, vaultId: row.vault_id, officerUserId: row.responsible_user_id,
        operationalDate: String(row.operational_date).slice(0, 10)
      });
      if (!custodyId) {
        throw controlled(
          409,
          'CASH_DIFFERENCE_CUSTODY_UNKNOWN',
          'No se puede identificar la custodia de esta diferencia: el libro del oficial no puede compensarse.'
        );
      }
      const deltas = await repository.differenceLines(client, auth.tenantId, differenceId);
      const sobrantes = deltas.filter((line) => line.differenceQuantity > 0)
        .map((line) => ({ denominationId: line.denominationId, quantity: line.differenceQuantity }));
      const faltantes = deltas.filter((line) => line.differenceQuantity < 0)
        .map((line) => ({ denominationId: line.denominationId, quantity: -line.differenceQuantity }));
      const base = {
        tenantId: auth.tenantId, branchId: row.branch_id, custodyId,
        officerUserId: row.responsible_user_id, currency: row.currency,
        sourceType: 'DIFFERENCE_COMPENSATION' as const, sourceId: differenceId,
        operationalDate, actorId: auth.userId
      };
      if (sobrantes.length) {
        await denominationRepository.recordOfficerDenominationMovements(client, { ...base, direction: 'IN', lines: sobrantes });
      }
      if (faltantes.length) {
        await denominationRepository.recordOfficerDenominationMovements(client, { ...base, direction: 'OUT', lines: faltantes });
      }
      await recordAccountingEvent(client, {
        tenantId: auth.tenantId,
        operationType: row.difference_type === 'SHORTAGE' ? 'OFFICER_SHORTAGE' : 'OFFICER_OVERAGE',
        sourceType: 'cash_reconciliation_difference',
        sourceId: differenceId,
        branchId: row.branch_id,
        currency: row.currency,
        amount: String(row.amount),
        operationalDate,
        description: `Cierre de la diferencia (${row.origin}): ${data.resolution}`,
        actorId: auth.userId
      });
    } else if (custodyKind === 'TRANSIT') {
      const transfer = row.transfer_id
        ? (await client.query(
          `SELECT status, reversed_at FROM cash_transfers WHERE tenant_id = $1 AND id = $2`,
          [auth.tenantId, row.transfer_id]
        )).rows[0]
        : null;
      const devuelto = transfer && (
        ['REVERSED', 'RECONCILED', 'CANCELLED'].includes(transfer.status)
        || (transfer.status === 'REJECTED' && transfer.reversed_at)
      );
      if (!devuelto) {
        throw controlled(
          409,
          'CASH_DIFFERENCE_TRANSFER_PENDING',
          'El traspaso rechazado tiene que volver a su origen (reverso) antes '
            + 'de cerrar la diferencia.'
        );
      }
    }
    // HANDOFF: la entrega rechazada no movió dinero; queda la constancia.
    if (compensationVaultMovementId || compensationMovementId) {
      await repository.recordEvent(client, {
        tenantId: auth.tenantId,
        differenceId,
        eventType: 'COMPENSATED',
        previousStatus: effectiveStatus,
        nextStatus: effectiveStatus,
        notes: `Movimiento compensatorio ${compensationVaultMovementId ?? compensationMovementId}.`,
        actorId: auth.userId
      });
    }

      const closed = await repository.closeDifference(client, {
        tenantId: auth.tenantId,
        differenceId,
        actorId: auth.userId,
        resolution: data.resolution,
        compensationMovementId,
        compensationVaultMovementId
      });
      if (!closed) {
        throw controlled(
          409,
          'CASH_DIFFERENCE_NOT_CLOSABLE',
          'Esta diferencia debe estar justificada, aprobada o rechazada antes de cerrarse.'
        );
      }
      await repository.recordEvent(client, {
        tenantId: auth.tenantId,
        differenceId,
        eventType: 'CLOSED',
        previousStatus: effectiveStatus,
        nextStatus: 'CLOSED',
        notes: data.resolution,
        actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_DIFFERENCE_CLOSED',
        'cash-difference', differenceId,
        {
          branchId: row.branch_id,
          resolution: data.resolution,
          custodyKind,
          compensationVaultMovementId,
          compensationMovementId,
          accountingAccountCode: row.accounting_account_code,
          ownerDirectClosure
        }
      );
      return closed;
    }
  );
}

export async function listTolerancePolicies(req: Request) {
  const auth = authOf(req);
  const context = branchContextOf(req);
  return repository.cashDifferencesRepository.withTenant(
    auth.tenantId,
    (client) => repository.tolerancePolicies(
      client, auth.tenantId, context.branchId ?? null
    )
  );
}

/**
 * Guardar una política retira la vigente del mismo alcance y crea la nueva:
 * el historial de tolerancias se conserva.
 */
export async function saveTolerancePolicy(req: Request) {
  const auth = authOf(req);
  const data = cashDifferenceTolerancePolicySchema.parse(req.body);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  return repository.cashDifferencesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const created = await repository.savePolicy(client, {
        tenantId: auth.tenantId,
        branchId: data.branchId ?? null,
        currency: data.currency,
        origin: data.origin ?? null,
        toleranceAmount: data.toleranceAmount,
        additionalApprovalAmount: data.additionalApprovalAmount ?? null,
        recurrenceWindowDays: data.recurrenceWindowDays,
        recurrenceAlertThreshold: data.recurrenceAlertThreshold,
        shortageAccountCode: data.shortageAccountCode ?? null,
        overageAccountCode: data.overageAccountCode ?? null,
        changeReason: data.changeReason,
        actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_DIFFERENCE_TOLERANCE_SAVED',
        'cash-difference-tolerance', created.id,
        {
          branchId: data.branchId ?? null,
          currency: data.currency,
          origin: data.origin ?? null,
          toleranceAmount: data.toleranceAmount,
          reason: data.changeReason
        }
      );
      return created;
    }
  );
}

/** Reporte por sucursal, usuario, origen o tipo dentro de un período. */
export async function differenceReport(req: Request) {
  const auth = authOf(req);
  const data = cashDifferenceReportSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  return repository.cashDifferencesRepository.withTenant(
    auth.tenantId,
    async (client) => ({
      from: data.from,
      to: data.to,
      groupBy: data.groupBy,
      rows: await repository.report(client, {
        tenantId: auth.tenantId,
        branchId: data.branchId ?? context.branchId ?? null,
        from: data.from,
        to: data.to,
        groupBy: data.groupBy
      })
    })
  );
}
