import type { PoolClient } from 'pg';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import * as cashRepository from './cash.repository.js';
import * as denominationRepository from './cash-denomination.repository.js';
import * as limitsService from './cash-limits.service.js';
import * as auditsService from './cash-audits.service.js';
import { assertBusinessDayOpen, assertCashModuleEnabled } from './cash-guards.js';
import { lockedOwnSession } from './cash-account-session.js';

/**
 * La entrada de efectivo de un depósito a una cuenta de cliente (163).
 *
 * Vive en Caja por la misma razón que el desembolso: las reglas que decide son
 * de caja (qué jornada, quién recibe, con qué billetes y qué cambio se
 * entrega). Cuentas declara el hecho —«este titular deposita este importe en
 * esta cuenta»— y recibe el movimiento ya creado. Se llama siempre dentro de
 * la transacción del depósito: si algo de aquí falla, no hay depósito. La base
 * comprueba al COMMIT que el movimiento tenga su depósito, y viceversa.
 *
 * Sin excepción de OWNER: recibe el dinero quien responde por la gaveta; nadie
 * deposita en la caja de otro. El tipo DEPOSIT de Caja (remesa a banco) no se
 * reutiliza: el origen es CUSTOMER_ACCOUNT_DEPOSIT.
 */

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

export interface DenominationLine { denominationId: string; quantity: number }

export interface CashAccountDepositInput {
  tenantId: string;
  actorId: string;
  /** Identificador del depósito: origen del movimiento y clave de Caja. */
  depositId: string;
  accountNumber: string;
  currency: string;
  amount: string;
  /** Jornada elegida; si falta, la abierta del propio actor en esa moneda. */
  cashSessionId: string | null;
  /** Internal compensation command, never taken from the cash API payload. */
  reversal?: { evidence: string };
  savingsInterestReturn?: boolean;
  receivedLines: ReadonlyArray<DenominationLine>;
  changeLines: ReadonlyArray<DenominationLine>;
}

export interface CashAccountDepositResult {
  cashSessionId: string;
  cashRegisterId: string;
  custodianUserId: string;
  branchId: string;
  operationalDate: string;
  cashMovementId: string;
  sequenceCode: string;
  receivedAmount: string;
  changeAmount: string;
}

/** Suma exacta de un desglose en la moneda de la caja; el cambio exige existencias. */
async function totalOf(client: PoolClient, input: CashAccountDepositInput, sessionId: string,
  lines: ReadonlyArray<DenominationLine>, change: boolean): Promise<bigint> {
  const seen = new Set<string>();
  const denominations = await denominationRepository.denominationsByIds(client, lines.map(line => line.denominationId));
  let total = 0n;
  for (const line of lines) {
    if (seen.has(line.denominationId)) {
      throw controlled(422, 'CASH_DENOMINATION_DUPLICATED', 'Una denominación aparece dos veces en el desglose.');
    }
    seen.add(line.denominationId);
    const denomination = denominations.find(row => row.id === line.denominationId);
    if (!denomination || denomination.currency !== input.currency || !Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw controlled(422, 'CASH_DENOMINATION_INVALID', 'Una denominación indicada no corresponde a la moneda de la cuenta.');
    }
    if (change) {
      const available = await denominationRepository.expectedQuantityForDenomination(
        client, input.tenantId, sessionId, line.denominationId);
      if (line.quantity > available) {
        throw controlled(422, 'CASH_DENOMINATION_INSUFFICIENT_INVENTORY',
          'No hay suficientes unidades de una denominación en caja para entregar el cambio.');
      }
    }
    total += BigInt(line.quantity) * moneyToMinor(denomination.faceValue);
  }
  return total;
}

export async function receiveAccountDeposit(
  client: PoolClient,
  input: CashAccountDepositInput
): Promise<CashAccountDepositResult> {
  if (!input.receivedLines.length) {
    throw controlled(422, 'CASH_DENOMINATION_REQUIRED', 'Indica las denominaciones recibidas del depósito.');
  }
  await assertCashModuleEnabled(client, input.tenantId);
  const session = await lockedOwnSession(client, input, 'DEPOSIT');
  const operationalDate = String(session.operational_date).slice(0, 10);
  await assertBusinessDayOpen(client, {
    tenantId: input.tenantId, branchId: session.branch_id, currency: input.currency, operationalDate
  });
  // Un arqueo en curso congela la caja: no entra dinero mientras se cuenta.
  await auditsService.assertNoOpenAudit(client, {
    tenantId: input.tenantId,
    cashRegisterId: session.cash_register_id,
    custodianUserId: session.responsible_user_id
  });

  // Recibido − cambio = importe, con billetes reales; el cambio sale de la gaveta.
  const received = await totalOf(client, input, session.id, input.receivedLines, false);
  const change = await totalOf(client, input, session.id, input.changeLines, true);
  if (received - change !== moneyToMinor(input.amount)) {
    throw controlled(422, 'CASH_DENOMINATION_SUM_MISMATCH',
      'Lo recibido menos el cambio entregado no coincide con el importe del depósito.');
  }

  const { approvedExceptionId } = await limitsService.assertWithinLimits(client, {
    tenantId: input.tenantId,
    branchId: session.branch_id,
    vaultId: null,
    subjectUserId: session.responsible_user_id,
    currency: input.currency,
    operationType: 'CASH_INFLOW',
    amount: input.amount,
    operationalDate,
    exceptionRequestId: null
  });

  // Toda entrada de efectivo consume la serie global de ingresos (CJ).
  const sequenceCode = await denominationRepository.nextCashOperationCode(client, {
    tenantId: input.tenantId, kind: 'INCOME', operationalDate
  });
  const movement = await cashRepository.createMovement(client, {
    tenantId: input.tenantId,
    branchId: session.branch_id,
    sessionId: session.id,
    movementType: input.savingsInterestReturn ? 'SAVINGS_INTEREST_RETURN'
      : input.reversal ? 'ACCOUNT_WITHDRAWAL_REVERSAL' : 'CUSTOMER_ACCOUNT_DEPOSIT',
    direction: 'INFLOW',
    category: input.savingsInterestReturn ? 'Restitución de intereses de ahorro' : 'Depósito a cuenta de cliente',
    amount: input.savingsInterestReturn ? input.amount : Number(input.amount),
    currency: input.currency,
    operationalDate,
    reason: input.savingsInterestReturn ? 'Restitución de intereses de ahorro pagados en efectivo.'
      : `Depósito en efectivo a la cuenta ${input.accountNumber}.`,
    evidenceUrls: [],
    actorId: input.actorId,
    idempotencyKey: input.depositId,
    sequenceCode,
    sourceType: input.savingsInterestReturn ? 'savings_interest_return'
      : input.reversal ? 'account_cash_reversal' : 'customer_account_deposit',
    sourceId: input.depositId
  });
  if (!movement.inserted) {
    // El depósito es nuevo: una fila previa con su clave sería otro hecho.
    throw controlled(409, 'IDEMPOTENCY_CONFLICT', 'La operación de caja ya existe para otro depósito.');
  }
  await limitsService.consumeException(client, {
    tenantId: input.tenantId,
    exceptionRequestId: approvedExceptionId,
    operationType: 'CASH_INFLOW',
    operationId: movement.id,
    actorId: input.actorId,
    branchId: session.branch_id
  });
  const book = {
    tenantId: input.tenantId,
    branchId: session.branch_id,
    cashRegisterId: session.cash_register_id,
    cashSessionId: session.id,
    cashierUserId: session.responsible_user_id,
    currency: input.currency,
    sourceId: input.depositId,
    operationalDate,
    actorId: input.actorId
  };
  await denominationRepository.recordDenominationMovements(client, {
    ...book, direction: 'IN', lines: [...input.receivedLines],
    sourceType: input.savingsInterestReturn ? 'SAVINGS_INTEREST_RETURN'
      : input.reversal ? 'ACCOUNT_CASH_REVERSAL' : 'CUSTOMER_ACCOUNT_DEPOSIT'
  });
  if (input.changeLines.length) {
    await denominationRepository.recordDenominationMovements(client, {
      ...book, direction: 'OUT', sourceType: 'CUSTOMER_DEPOSIT_CHANGE', lines: [...input.changeLines]
    });
  }
  await cashRepository.touchSession(client, input.tenantId, session.id);
  return {
    cashSessionId: session.id,
    cashRegisterId: session.cash_register_id,
    custodianUserId: session.responsible_user_id,
    branchId: session.branch_id,
    operationalDate,
    cashMovementId: movement.id,
    sequenceCode,
    receivedAmount: minorToMoneyText(received),
    changeAmount: minorToMoneyText(change)
  };
}
