import type { Request } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { minorToMoneyNumber, minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { audit, referenceNumber } from '../../shared/utils.js';
import * as repository from './cash-fund-delivery.repository.js';
import * as vaultRepository from './cash-vault.repository.js';
import * as denominationRepository from './cash-denomination.repository.js';
import * as cashRepository from './cash.repository.js';
import * as cashiersRepository from './cash-cashiers.repository.js';
import * as limitsService from './cash-limits.service.js';
import * as auditsService from './cash-audits.service.js';
import * as differencesService from './cash-differences.service.js';
import { assertCashModuleEnabled } from './cash-guards.js';
import { recordAccountingEvent } from '../accounting/accounting-ledger.service.js';
import {
  cancelDeliverySchema,
  confirmDeliverySchema,
  deliveryListSchema,
  registerDeliverySchema,
  registerReturnSchema
} from './cash.schemas.js';

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

function isOwner(req: Request): boolean {
  return authOf(req).role === 'OWNER';
}

function can(req: Request, permission: string): boolean {
  return isOwner(req) || hasPermission(authOf(req), permission);
}

function money(value: unknown): number {
  return minorToMoneyNumber(moneyToMinor(String(value ?? '0')));
}

async function resolveDenominationLines(
  client: any,
  currency: string,
  lines: Array<{ denominationId: string; quantity: number }>
) {
  const denominations = await denominationRepository.denominationsByIds(
    client, lines.map((line) => line.denominationId)
  );
  let totalMinor = 0n;
  const resolved = lines.map((line) => {
    const denomination = denominations.find((row) => row.id === line.denominationId);
    if (!denomination) {
      throw controlled(422, 'CASH_DENOMINATION_NOT_FOUND', 'Una denominación indicada no existe.');
    }
    if (denomination.currency !== currency) {
      throw controlled(422, 'CASH_DENOMINATION_CURRENCY_MISMATCH', 'Una denominación no corresponde a la moneda de la caja.');
    }
    const subtotalMinor = BigInt(line.quantity) * moneyToMinor(denomination.faceValue);
    totalMinor += subtotalMinor;
    return {
      denominationId: line.denominationId,
      currency: denomination.currency,
      quantity: line.quantity,
      subtotal: minorToMoneyText(subtotalMinor)
    };
  });
  return { lines: resolved, totalMinor };
}

function linesMatch(
  registered: Array<{ denominationId: string; quantity: number }>,
  confirmed: Array<{ denominationId: string; quantity: number }>
): boolean {
  if (registered.length !== confirmed.length) return false;
  const map = new Map(registered.map((line) => [line.denominationId, line.quantity]));
  for (const line of confirmed) {
    if (map.get(line.denominationId) !== line.quantity) return false;
    map.delete(line.denominationId);
  }
  return map.size === 0;
}

export async function registerDelivery(req: Request) {
  const auth = authOf(req);
  const data = registerDeliverySchema.parse(req.body);
  return repository.cashFundDeliveryRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    // La caja es implícita: el oficial entrega el fondo a un cajero de una
    // sucursal, no a "Caja-1".
    let registerId = data.cashRegisterId;
    if (!registerId) {
      assertAuthorizedBranch(req, data.branchId!);
      registerId = await cashRepository.ensureDefaultRegister(client, {
        tenantId: auth.tenantId,
        branchId: data.branchId!,
        actorId: auth.userId
      });
    }
    const register = await cashRepository.registerById(client, auth.tenantId, registerId, true);
    if (!register) throw controlled(404, 'CASH_REGISTER_NOT_FOUND', 'Caja no encontrada.');
    assertAuthorizedBranch(req, register.branch_id);
    if (register.status !== 'ACTIVE') {
      throw controlled(422, 'CASH_REGISTER_NOT_ACTIVE', 'La caja no está activa.');
    }
    if (!isOwner(req) && !can(req, 'cash.sessions.fund')) {
      throw controlled(403, 'CASH_FUNDING_REQUIRES_OFFICER', 'No tienes permiso para entregar fondos.');
    }
    const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
    const assignedCashierId = await cashiersRepository.assignedCashierForRegister(
      client, auth.tenantId, register.id, operationalDate
    );
    if (!assignedCashierId || assignedCashierId !== data.cashierUserId) {
      throw controlled(422, 'CASH_CASHIER_NOT_ASSIGNED', 'El cajero indicado no está habilitado en esta caja.');
    }
    // La custodia se bloquea antes de leer su disponibilidad: dos entregas
    // simultáneas sobre el último efectivo pasan por aquí una tras otra, y la
    // segunda ya ve la primera.
    const custody = await vaultRepository.activeCustodyForOfficerForUpdate(
      client, auth.tenantId, auth.userId, register.currency
    );
    if (!custody) {
      throw controlled(409, 'CASH_CUSTODY_NOT_OPEN', 'Debes abrir tu custodia antes de entregar fondos.');
    }
    if (custody.branch_id !== register.branch_id) {
      throw controlled(422, 'CASH_CUSTODY_BRANCH_MISMATCH', 'Tu custodia pertenece a otra sucursal.');
    }
    // Reintento con la misma clave: la entrega ya existe y se devuelve.
    const previa = await repository.deliveryByIdempotencyKey(
      client, auth.tenantId, custody.id, data.idempotencyKey
    );
    if (previa) {
      return { ...previa, amount: money(previa.amount), idempotentReplay: true };
    }
    const available = await vaultRepository.custodyAvailableCash(client, auth.tenantId, custody.id);
    if (moneyToMinor(available.remainingCash) < moneyToMinor(String(data.amount))) {
      throw controlled(422, 'CASH_CUSTODY_INSUFFICIENT_FUNDS', 'No tienes suficiente efectivo disponible en tu custodia para esta entrega.');
    }
    const { lines, totalMinor } = await resolveDenominationLines(client, register.currency, data.lines);
    if (totalMinor !== moneyToMinor(String(data.amount))) {
      throw controlled(422, 'CASH_DENOMINATION_SUM_MISMATCH', 'La suma de las denominaciones no coincide con el monto de la entrega.');
    }
    // Y los billetes tienen que estar en su mano, no solo el importe.
    await denominationRepository.assertOfficerHasDenominations(
      client, auth.tenantId, custody.id, lines
    );

    const existingActive = await repository.activeSessionForRegister(
      client, auth.tenantId, register.id
    );
    let sessionId: string;
    if (data.deliveryType === 'OPENING') {
      if (existingActive && existingActive.status !== 'PENDING_FUNDING') {
        throw controlled(409, 'CASH_REGISTER_HAS_ACTIVE_SESSION', 'Esta caja ya tiene una jornada activa.');
      }
      if (existingActive) {
        sessionId = existingActive.id;
      } else {
        const created = await cashRepository.openSession(client, {
          tenantId: auth.tenantId,
          branchId: register.branch_id,
          registerId: register.id,
          actorId: auth.userId,
          responsibleUserId: data.cashierUserId,
          currency: register.currency,
          operationalDate,
          openingAmount: 0,
          idempotencyKey: data.idempotencyKey,
          sessionCode: referenceNumber('CAJ'),
          status: 'PENDING_FUNDING'
        });
        sessionId = created.id;
      }
    } else {
      if (!existingActive || existingActive.status === 'PENDING_FUNDING') {
        throw controlled(
          409,
          'CASH_SESSION_NOT_OPEN',
          'La caja debe tener una jornada abierta para recibir un fondo adicional.'
        );
      }
      if (existingActive.responsibleUserId !== data.cashierUserId) {
        throw controlled(
          422,
          'CASH_RESPONSIBLE_MUST_MATCH_ASSIGNMENT',
          'El cajero indicado no es el responsable de la jornada abierta.'
        );
      }
      sessionId = existingActive.id;
    }

    const pendingDelivery = await repository.pendingDeliveryForSession(client, auth.tenantId, sessionId);
    if (pendingDelivery) {
      throw controlled(409, 'CASH_DELIVERY_ALREADY_PENDING', 'Ya existe una entrega pendiente de confirmación para esta caja.');
    }
    await auditsService.assertNoOpenAudit(client, {
      tenantId: auth.tenantId,
      cashRegisterId: register.id,
      custodianUserId: data.cashierUserId
    });
    // El fondo entregado se contrasta contra el tope por entrega, el total
    // diario del oficial y el efectivo máximo que quedaría bajo custodia del
    // cajero receptor, todo dentro de esta misma transacción.
    const { approvedExceptionId } = await limitsService.assertWithinLimits(client, {
      tenantId: auth.tenantId,
      branchId: register.branch_id,
      vaultId: custody.vault_id,
      subjectUserId: auth.userId,
      currency: register.currency,
      operationType: 'FUND_DELIVERY',
      amount: String(data.amount),
      operationalDate,
      exceptionRequestId: data.limitExceptionId ?? null
    });
    const deliveryCode = referenceNumber('ENT');
    const delivery = await repository.createDelivery(client, {
      tenantId: auth.tenantId,
      branchId: register.branch_id,
      custodyId: custody.id,
      cashSessionId: sessionId,
      cashRegisterId: register.id,
      officerUserId: auth.userId,
      cashierUserId: data.cashierUserId,
      currency: register.currency,
      deliveryType: data.deliveryType,
      direction: 'OFFICER_TO_CASHIER',
      amount: data.amount,
      operationalDate,
      deliveryCode,
      reason: data.reason,
      registeredBy: auth.userId,
      idempotencyKey: data.idempotencyKey,
      lines
    });
    await limitsService.consumeException(client, {
      tenantId: auth.tenantId,
      exceptionRequestId: approvedExceptionId,
      operationType: 'FUND_DELIVERY',
      operationId: delivery.id,
      actorId: auth.userId,
      branchId: register.branch_id
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_FUND_DELIVERY_REGISTERED',
      'cash-fund-delivery', delivery.id,
      {
        branchId: register.branch_id, custodyId: custody.id, cashSessionId: sessionId,
        cashierUserId: data.cashierUserId, amount: data.amount, deliveryType: data.deliveryType
      }
    );
    return { ...delivery, amount: money(delivery.amount) };
  });
}

export async function registerReturn(req: Request) {
  const auth = authOf(req);
  const data = registerReturnSchema.parse(req.body);
  return repository.cashFundDeliveryRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const session = await cashRepository.sessionById(client, auth.tenantId, data.cashSessionId, true);
    if (!session) throw controlled(404, 'CASH_SESSION_NOT_FOUND', 'Jornada de caja no encontrada.');
    assertAuthorizedBranch(req, session.branch_id);
    if (session.responsible_user_id !== auth.userId && !isOwner(req)) {
      throw controlled(403, 'CASH_RETURN_DENIED', 'Solo el cajero responsable puede declarar una devolución.');
    }
    if (!can(req, 'cash.sessions.operate') && !isOwner(req)) {
      throw controlled(403, 'CASH_RETURN_PERMISSION_DENIED', 'No tienes permiso para declarar una devolución.');
    }
    if (['CLOSED', 'CANCELLED', 'PENDING_FUNDING'].includes(session.status)) {
      throw controlled(409, 'CASH_SESSION_NOT_OPERABLE', 'Esta jornada no admite devoluciones en su estado actual.');
    }
    const custody = await vaultRepository.activeCustodyForOfficer(
      client, auth.tenantId, session.opened_by, session.currency
    );
    const custodyForBranch = custody && custody.branch_id === session.branch_id
      ? await vaultRepository.custodyById(client, auth.tenantId, custody.id, true)
      : await (async () => {
          const result = await client.query(
            `SELECT * FROM cash_officer_custodies
             WHERE tenant_id = $1 AND branch_id = $2 AND currency = $3
               AND status IN ('OPEN', 'REOPENED')
             FOR UPDATE`,
            [auth.tenantId, session.branch_id, session.currency]
          );
          return result.rows[0];
        })();
    if (!custodyForBranch) {
      throw controlled(409, 'CASH_CUSTODY_NOT_OPEN', 'No hay una custodia de oficial activa en esta sucursal para recibir la devolución.');
    }
    const { lines, totalMinor } = await resolveDenominationLines(client, session.currency, data.lines);
    if (totalMinor !== moneyToMinor(String(data.amount))) {
      throw controlled(422, 'CASH_DENOMINATION_SUM_MISMATCH', 'La suma de las denominaciones no coincide con el monto de la devolución.');
    }
    for (const line of lines) {
      const expected = await denominationRepository.expectedQuantityForDenomination(
        client, auth.tenantId, session.id, line.denominationId
      );
      if (line.quantity > expected) {
        throw controlled(
          422,
          'CASH_DENOMINATION_INSUFFICIENT_INVENTORY',
          'No hay suficientes unidades de una denominación en el inventario de la caja para esta devolución.'
        );
      }
    }
    const pendingDelivery = await repository.pendingDeliveryForSession(client, auth.tenantId, session.id);
    if (pendingDelivery) {
      throw controlled(409, 'CASH_DELIVERY_ALREADY_PENDING', 'Ya existe una entrega pendiente de confirmación para esta caja.');
    }
    const operationalDate = session.operational_date;
    const { approvedExceptionId } = await limitsService.assertWithinLimits(client, {
      tenantId: auth.tenantId,
      branchId: session.branch_id,
      vaultId: custodyForBranch.vault_id,
      subjectUserId: session.responsible_user_id,
      currency: session.currency,
      operationType: 'FUND_RETURN',
      amount: String(data.amount),
      operationalDate: String(operationalDate).slice(0, 10),
      exceptionRequestId: data.limitExceptionId ?? null
    });
    const deliveryCode = referenceNumber('DEV');
    const delivery = await repository.createDelivery(client, {
      tenantId: auth.tenantId,
      branchId: session.branch_id,
      custodyId: custodyForBranch.id,
      cashSessionId: session.id,
      cashRegisterId: session.cash_register_id,
      officerUserId: custodyForBranch.officer_user_id,
      cashierUserId: session.responsible_user_id,
      currency: session.currency,
      deliveryType: 'RETURN',
      direction: 'CASHIER_TO_OFFICER',
      amount: data.amount,
      operationalDate,
      deliveryCode,
      reason: data.reason,
      registeredBy: auth.userId,
      idempotencyKey: data.idempotencyKey,
      lines
    });
    await limitsService.consumeException(client, {
      tenantId: auth.tenantId,
      exceptionRequestId: approvedExceptionId,
      operationType: 'FUND_RETURN',
      operationId: delivery.id,
      actorId: auth.userId,
      branchId: session.branch_id
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_FUND_RETURN_REGISTERED',
      'cash-fund-delivery', delivery.id,
      { branchId: session.branch_id, custodyId: custodyForBranch.id, cashSessionId: session.id, amount: data.amount }
    );
    return { ...delivery, amount: money(delivery.amount) };
  });
}

function assertDeliveryVisible(req: Request, delivery: any) {
  if (!delivery) throw controlled(404, 'CASH_DELIVERY_NOT_FOUND', 'Entrega no encontrada.');
  assertAuthorizedBranch(req, delivery.branch_id);
  const auth = authOf(req);
  if (
    !isOwner(req)
    && delivery.officer_user_id !== auth.userId
    && delivery.cashier_user_id !== auth.userId
    && !can(req, 'cash.custody.review')
  ) {
    throw controlled(403, 'CASH_DELIVERY_ACCESS_DENIED', 'No tienes permiso para consultar esta entrega.');
  }
}

export async function confirmDelivery(req: Request) {
  const auth = authOf(req);
  const deliveryId = uuid.parse(req.params.deliveryId);
  const data = confirmDeliverySchema.parse(req.body);
  return repository.cashFundDeliveryRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const delivery = await repository.deliveryById(client, auth.tenantId, deliveryId, true);
    assertDeliveryVisible(req, delivery);
    // La custodia queda bloqueada mientras se confirma: su disponibilidad y
    // su libro de billetes cambian aquí.
    await vaultRepository.custodyById(client, auth.tenantId, delivery.custody_id, true);
    if (delivery.status !== 'PENDING_CONFIRMATION') {
      throw controlled(409, 'CASH_DELIVERY_NOT_PENDING', 'Esta entrega ya fue confirmada, rechazada o cancelada.');
    }
    const isConfirmer = delivery.direction === 'OFFICER_TO_CASHIER'
      ? delivery.cashier_user_id === auth.userId
      : delivery.officer_user_id === auth.userId;
    if (!isOwner(req) && !isConfirmer) {
      throw controlled(403, 'CASH_DELIVERY_CONFIRM_DENIED', 'Solo la contraparte de la entrega puede confirmarla.');
    }
    const requiredPermission = delivery.direction === 'OFFICER_TO_CASHIER'
      ? 'cash.sessions.operate'
      : 'cash.sessions.fund';
    if (!isOwner(req) && !can(req, requiredPermission)) {
      throw controlled(403, 'CASH_DELIVERY_CONFIRM_PERMISSION_DENIED', 'No tienes permiso para confirmar esta entrega.');
    }
    const { lines, totalMinor } = await resolveDenominationLines(client, delivery.currency, data.lines);
    if (totalMinor !== moneyToMinor(String(data.confirmedAmount))) {
      throw controlled(422, 'CASH_DENOMINATION_SUM_MISMATCH', 'La suma de las denominaciones declaradas no coincide con el monto confirmado.');
    }
    await repository.insertConfirmationLines(client, {
      tenantId: auth.tenantId,
      branchId: delivery.branch_id,
      deliveryId,
      lines
    });
    const registeredLines = await repository.deliveryLines(client, auth.tenantId, deliveryId);
    const amountMatches = moneyToMinor(String(data.confirmedAmount)) === moneyToMinor(String(delivery.amount));
    const denominationsMatch = linesMatch(
      registeredLines.map((line: any) => ({ denominationId: line.denominationId, quantity: line.quantity })),
      data.lines
    );

    if (!amountMatches || !denominationsMatch) {
      const current = await repository.rejectDelivery(client, {
        tenantId: auth.tenantId,
        deliveryId,
        actorId: auth.userId,
        reason: data.reason?.trim()
          || 'El monto o las denominaciones confirmadas no coinciden exactamente con lo registrado.'
      });
      /*
       * Un descuadre al cambiar de manos es exactamente el momento en que
       * aparecen los faltantes, y hasta aquí se quedaba en un registro de
       * auditoría. Ahora abre expediente: nadie movió dinero (la entrega
       * queda rechazada y el efectivo sigue con quien lo tenía), pero la
       * contradicción entre los dos recuentos queda a la vista hasta que
       * alguien la explique. Responde quien contó primero.
       */
      const registeredById = new Map(
        registeredLines.map((line: any) => [line.denominationId, Number(line.quantity)])
      );
      const declaredById = new Map(lines.map((line) => [line.denominationId, line.quantity]));
      const ids = [...new Set([...registeredById.keys(), ...declaredById.keys()])];
      const difference = await differencesService.openDifference(client, {
        tenantId: auth.tenantId,
        branchId: delivery.branch_id,
        origin: 'FUND_DELIVERY',
        custodyKind: 'HANDOFF',
        deliveryId,
        vaultId: null,
        cashRegisterId: delivery.cash_register_id,
        cashSessionId: delivery.cash_session_id,
        currency: delivery.currency,
        expectedAmount: String(delivery.amount),
        declaredAmount: minorToMoneyText(totalMinor),
        operationalDate: String(delivery.operational_date).slice(0, 10),
        explanation: `Recuento distinto al confirmar la entrega ${delivery.delivery_code}. `
          + (data.reason?.trim() || 'Sin observaciones.'),
        responsibleUserId: delivery.registered_by,
        denominationLines: ids.map((denominationId) => ({
          denominationId,
          expectedQuantity: registeredById.get(denominationId) ?? 0,
          declaredQuantity: declaredById.get(denominationId) ?? 0
        })),
        actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_FUND_DELIVERY_REJECTED',
        'cash-fund-delivery', deliveryId,
        {
          branchId: delivery.branch_id, registeredAmount: delivery.amount,
          confirmedAmount: data.confirmedAmount, amountMatches, denominationsMatch,
          differenceId: difference?.id ?? null
        }
      );
      return { ...current, matched: false, differenceId: difference?.id ?? null };
    }

    const confirmed = await repository.confirmDelivery(client, {
      tenantId: auth.tenantId,
      deliveryId,
      actorId: auth.userId,
      amount: delivery.amount
    });

    // Oficial entrega al cajero contabiliza como entrega de fondos; la
    // devolución del cajero al oficial usa el operation type simétrico.
    await recordAccountingEvent(client, {
      tenantId: auth.tenantId,
      operationType: delivery.direction === 'OFFICER_TO_CASHIER'
        ? 'CASHIER_FUNDING' : 'CASHIER_FUND_RETURN',
      sourceType: 'cash_fund_delivery',
      sourceId: deliveryId,
      branchId: delivery.branch_id,
      currency: delivery.currency,
      amount: String(delivery.amount),
      operationalDate: String(delivery.operational_date).slice(0, 10),
      description: delivery.direction === 'OFFICER_TO_CASHIER'
        ? 'Entrega de fondos del oficial al cajero.'
        : 'Devolución de fondos del cajero al oficial.',
      actorId: auth.userId
    });

    const cashierLedgerDirection = delivery.direction === 'OFFICER_TO_CASHIER' ? 'IN' : 'OUT';
    // Los mismos billetes salen o entran del libro del oficial.
    await denominationRepository.recordOfficerDenominationMovements(client, {
      tenantId: auth.tenantId,
      branchId: delivery.branch_id,
      custodyId: delivery.custody_id,
      officerUserId: delivery.officer_user_id,
      currency: delivery.currency,
      direction: delivery.direction === 'OFFICER_TO_CASHIER' ? 'OUT' : 'IN',
      sourceType: delivery.direction === 'OFFICER_TO_CASHIER' ? 'FUND_DELIVERY' : 'FUND_RETURN',
      sourceId: deliveryId,
      operationalDate: String(delivery.operational_date).slice(0, 10),
      actorId: auth.userId,
      lines: registeredLines.map((line: any) => ({
        denominationId: line.denominationId, quantity: line.quantity
      }))
    });
    await denominationRepository.recordDenominationMovements(client, {
      tenantId: auth.tenantId,
      branchId: delivery.branch_id,
      cashRegisterId: delivery.cash_register_id,
      cashSessionId: delivery.cash_session_id,
      cashierUserId: delivery.cashier_user_id,
      currency: delivery.currency,
      direction: cashierLedgerDirection,
      sourceType: 'FUND_DELIVERY',
      sourceId: deliveryId,
      operationalDate: String(delivery.operational_date).slice(0, 10),
      actorId: auth.userId,
      lines: registeredLines.map((line: any) => ({
        denominationId: line.denominationId, quantity: line.quantity
      }))
    });

    // Ingreso (oficial entrega, cajero recibe) usa secuencia de ingresos;
    // egreso (devolución del cajero al oficial) usa secuencia de egresos.
    const sequenceKind = delivery.direction === 'OFFICER_TO_CASHIER' ? 'INCOME' : 'EGRESS';
    const deliverySequence = await denominationRepository.nextCashierSequence(client, {
      tenantId: auth.tenantId,
      cashierUserId: delivery.cashier_user_id,
      actorId: auth.userId,
      kind: sequenceKind
    });
    const deliverySequenceCode =
      `${deliverySequence.prefix}-${String(deliverySequence.sequenceNumber).padStart(4, '0')}`;
    await repository.setDeliverySequenceCode(client, {
      tenantId: auth.tenantId, deliveryId, sequenceCode: deliverySequenceCode
    });

    if (delivery.delivery_type === 'OPENING') {
      // Secuencia propia del cajero: incremental, bloqueada por fila para
      // evitar duplicados aunque dos entregas se confirmen a la vez. Abrir
      // jornada es recepción de fondo, así que usa la secuencia de ingresos.
      const sequence = await denominationRepository.nextCashierSequence(client, {
        tenantId: auth.tenantId,
        cashierUserId: delivery.cashier_user_id,
        actorId: auth.userId,
        kind: 'INCOME'
      });
      const sessionCode = `${sequence.prefix}-${String(sequence.sequenceNumber).padStart(4, '0')}`;
      await repository.activateSession(client, {
        tenantId: auth.tenantId,
        sessionId: delivery.cash_session_id,
        openingAmount: delivery.amount,
        sessionCode
      });
    } else {
      await cashRepository.touchSession(client, auth.tenantId, delivery.cash_session_id);
    }

    await audit(
      client, auth.tenantId, auth.userId, 'CASH_FUND_DELIVERY_CONFIRMED',
      'cash-fund-delivery', deliveryId,
      { branchId: delivery.branch_id, cashSessionId: delivery.cash_session_id, amount: delivery.amount, deliveryType: delivery.delivery_type }
    );
    return { ...confirmed, matched: true };
  });
}

export async function cancelDelivery(req: Request) {
  const auth = authOf(req);
  const deliveryId = uuid.parse(req.params.deliveryId);
  cancelDeliverySchema.parse(req.body);
  return repository.cashFundDeliveryRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const delivery = await repository.deliveryById(client, auth.tenantId, deliveryId, true);
    assertDeliveryVisible(req, delivery);
    if (delivery.registered_by !== auth.userId && !isOwner(req)) {
      throw controlled(403, 'CASH_DELIVERY_CANCEL_DENIED', 'Solo quien registró la entrega puede cancelarla.');
    }
    if (delivery.status !== 'PENDING_CONFIRMATION') {
      throw controlled(409, 'CASH_DELIVERY_NOT_PENDING', 'Esta entrega ya no está pendiente de confirmación.');
    }
    const current = await repository.cancelDelivery(client, {
      tenantId: auth.tenantId, deliveryId, actorId: auth.userId
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_FUND_DELIVERY_CANCELLED',
      'cash-fund-delivery', deliveryId, { branchId: delivery.branch_id }
    );
    return current;
  });
}

export async function listDeliveries(req: Request) {
  const auth = authOf(req);
  const context = branchContextOf(req);
  const data = deliveryListSchema.parse(req.query);
  const onlyMine = !can(req, 'cash.custody.review') && !can(req, 'cash.sessions.fund');
  return repository.cashFundDeliveryRepository.withTenant(auth.tenantId, async (client) => {
    const rows = await repository.listDeliveries(client, {
      tenantId: auth.tenantId,
      branchId: context.branchId,
      status: data.status,
      cashierUserId: onlyMine ? auth.userId : (data.cashierUserId ?? null),
      cashSessionId: data.cashSessionId
    });
    return rows.map((row: any) => ({ ...row, amount: money(row.amount) }));
  });
}

export async function deliveryDetail(req: Request) {
  const auth = authOf(req);
  const deliveryId = uuid.parse(req.params.deliveryId);
  return repository.cashFundDeliveryRepository.withTenant(auth.tenantId, async (client) => {
    const delivery = await repository.deliveryById(client, auth.tenantId, deliveryId);
    assertDeliveryVisible(req, delivery);
    const lines = await repository.deliveryLines(client, auth.tenantId, deliveryId);
    return {
      id: delivery.id,
      branchId: delivery.branch_id,
      custodyId: delivery.custody_id,
      cashSessionId: delivery.cash_session_id,
      cashRegisterId: delivery.cash_register_id,
      officerUserId: delivery.officer_user_id,
      officerName: delivery.officer_name,
      cashierUserId: delivery.cashier_user_id,
      cashierName: delivery.cashier_name,
      currency: delivery.currency,
      deliveryType: delivery.delivery_type,
      direction: delivery.direction,
      amount: money(delivery.amount),
      deliveryCode: delivery.delivery_code,
      reason: delivery.reason,
      status: delivery.status,
      registeredAt: delivery.registered_at,
      confirmedAt: delivery.confirmed_at,
      rejectionReason: delivery.rejection_reason,
      lines: lines.map((line: any) => ({ ...line, subtotal: money(line.subtotal) }))
    };
  });
}
