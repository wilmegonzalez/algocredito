import type { PoolClient } from 'pg';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import * as cashRepository from './cash.repository.js';
import * as denominationRepository from './cash-denomination.repository.js';
import * as limitsService from './cash-limits.service.js';
import * as auditsService from './cash-audits.service.js';
import { assertBusinessDayOpen, assertCashModuleEnabled } from './cash-guards.js';
import { lockedOwnSession } from './cash-account-session.js';

/**
 * La salida de efectivo de un retiro de una cuenta de cliente (164).
 *
 * Vive en Caja por la misma razón que el depósito y el desembolso: las reglas
 * que decide son de caja (qué jornada, quién entrega, con qué billetes, si la
 * gaveta los tiene, los topes de salida y el EG). Cuentas declara el hecho
 * —«este titular retira este importe de esta cuenta»— y recibe el movimiento
 * ya creado. Se llama siempre dentro de la transacción del retiro: si algo de
 * aquí falla, no hay retiro. La base comprueba al COMMIT que el movimiento
 * tenga su retiro ejecutado, y viceversa.
 *
 * Sin excepción de OWNER: entrega el dinero quien responde por la gaveta.
 * El tipo WITHDRAWAL de Caja (retiro de fondos de la caja) no se reutiliza:
 * el origen es CUSTOMER_ACCOUNT_WITHDRAWAL.
 */

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

export interface WithdrawalDenominationLine { denominationId: string; quantity: number }

export interface CashAccountWithdrawalInput {
  tenantId: string;
  actorId: string;
  /** Identificador del retiro: origen del movimiento y clave de Caja. */
  withdrawalId: string;
  accountNumber: string;
  currency: string;
  amount: string;
  /** Jornada elegida; si falta, la abierta del propio actor en esa moneda. */
  cashSessionId: string | null;
  /** Internal compensation command, never taken from the cash API payload. */
  reversal?: { evidence: string };
  savingsInterest?: boolean;
  deliveredLines: ReadonlyArray<WithdrawalDenominationLine>;
}

export interface CashAccountWithdrawalResult {
  cashSessionId: string;
  cashRegisterId: string;
  custodianUserId: string;
  branchId: string;
  operationalDate: string;
  cashMovementId: string;
  sequenceCode: string;
}

/** Suma exacta del desglose entregado; cada denominación debe estar en la gaveta. */
async function deliveredTotal(client: PoolClient, input: CashAccountWithdrawalInput, sessionId: string): Promise<bigint> {
  const seen = new Set<string>();
  const denominations = await denominationRepository.denominationsByIds(client, input.deliveredLines.map(line => line.denominationId));
  let total = 0n;
  for (const line of input.deliveredLines) {
    if (seen.has(line.denominationId)) {
      throw controlled(422, 'CASH_DENOMINATION_DUPLICATED', 'Una denominación aparece dos veces en el desglose.');
    }
    seen.add(line.denominationId);
    const denomination = denominations.find(row => row.id === line.denominationId);
    if (!denomination || denomination.currency !== input.currency || !Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw controlled(422, 'CASH_DENOMINATION_INVALID', 'Una denominación indicada no corresponde a la moneda de la cuenta.');
    }
    const available = await denominationRepository.expectedQuantityForDenomination(
      client, input.tenantId, sessionId, line.denominationId);
    if (line.quantity > available) {
      throw controlled(422, 'CASH_DENOMINATION_INSUFFICIENT_INVENTORY',
        'No hay suficientes unidades de una denominación en caja para entregar el retiro.');
    }
    total += BigInt(line.quantity) * moneyToMinor(denomination.faceValue);
  }
  return total;
}

export async function deliverAccountWithdrawal(
  client: PoolClient,
  input: CashAccountWithdrawalInput
): Promise<CashAccountWithdrawalResult> {
  if (!input.deliveredLines.length) {
    throw controlled(422, 'CASH_DENOMINATION_REQUIRED', 'Indica las denominaciones que entregas en el retiro.');
  }
  await assertCashModuleEnabled(client, input.tenantId);
  const session = await lockedOwnSession(client, input, 'WITHDRAWAL');
  const operationalDate = String(session.operational_date).slice(0, 10);
  await assertBusinessDayOpen(client, {
    tenantId: input.tenantId, branchId: session.branch_id, currency: input.currency, operationalDate
  });
  // Un arqueo en curso congela la caja: no sale dinero mientras se cuenta.
  await auditsService.assertNoOpenAudit(client, {
    tenantId: input.tenantId,
    cashRegisterId: session.cash_register_id,
    custodianUserId: session.responsible_user_id
  });

  // El efectivo esperado de la caja cubre el retiro y los billetes existen.
  const requested = moneyToMinor(input.amount);
  const summary = await cashRepository.sessionSummary(client, input.tenantId, session.id);
  const cashLine = summary.find((line: { code: string }) => line.code === 'CASH');
  const available = moneyToMinor(String(cashLine?.expectedAmount ?? '0'));
  if (available < requested) {
    throw controlled(422, 'CASH_WITHDRAWAL_INSUFFICIENT_CASH',
      `La caja tiene ${minorToMoneyText(available)} disponibles y el retiro pide ${minorToMoneyText(requested)}.`);
  }
  if (await deliveredTotal(client, input, session.id) !== requested) {
    throw controlled(422, 'CASH_DENOMINATION_SUM_MISMATCH',
      'La suma de las denominaciones entregadas no coincide con el importe del retiro.');
  }

  const { approvedExceptionId } = await limitsService.assertWithinLimits(client, {
    tenantId: input.tenantId,
    branchId: session.branch_id,
    vaultId: null,
    subjectUserId: session.responsible_user_id,
    currency: input.currency,
    operationType: 'CASH_OUTFLOW',
    amount: input.amount,
    operationalDate,
    exceptionRequestId: null
  });

  // Toda salida de efectivo consume la serie global de egresos (EG).
  const sequenceCode = await denominationRepository.nextCashOperationCode(client, {
    tenantId: input.tenantId, kind: 'EGRESS', operationalDate
  });
  const movement = await cashRepository.createMovement(client, {
    tenantId: input.tenantId,
    branchId: session.branch_id,
    sessionId: session.id,
    movementType: input.savingsInterest ? 'SAVINGS_INTEREST_CASH'
      : input.reversal ? 'ACCOUNT_DEPOSIT_REVERSAL' : 'CUSTOMER_ACCOUNT_WITHDRAWAL',
    direction: 'OUTFLOW',
    category: input.savingsInterest ? 'Pago de intereses de ahorro' : 'Retiro de cuenta de cliente',
    amount: input.savingsInterest ? input.amount : Number(input.amount),
    currency: input.currency,
    operationalDate,
    reason: input.savingsInterest ? 'Liquidación de intereses de ahorro en efectivo.'
      : `Retiro en efectivo de la cuenta ${input.accountNumber}.`,
    evidenceUrls: [],
    actorId: input.actorId,
    idempotencyKey: input.withdrawalId,
    sequenceCode,
    sourceType: input.savingsInterest ? 'savings_interest_cash'
      : input.reversal ? 'account_cash_reversal' : 'customer_account_withdrawal',
    sourceId: input.withdrawalId
  });
  if (!movement.inserted) {
    // La ejecución es nueva: una fila previa con su clave sería otro hecho.
    throw controlled(409, 'IDEMPOTENCY_CONFLICT', 'La operación de caja ya existe para otro retiro.');
  }
  await limitsService.consumeException(client, {
    tenantId: input.tenantId,
    exceptionRequestId: approvedExceptionId,
    operationType: 'CASH_OUTFLOW',
    operationId: movement.id,
    actorId: input.actorId,
    branchId: session.branch_id
  });
  await denominationRepository.recordDenominationMovements(client, {
    tenantId: input.tenantId,
    branchId: session.branch_id,
    cashRegisterId: session.cash_register_id,
    cashSessionId: session.id,
    cashierUserId: session.responsible_user_id,
    currency: input.currency,
    direction: 'OUT',
    sourceType: input.savingsInterest ? 'SAVINGS_INTEREST_CASH'
      : input.reversal ? 'ACCOUNT_CASH_REVERSAL' : 'CUSTOMER_ACCOUNT_WITHDRAWAL',
    sourceId: input.withdrawalId,
    operationalDate,
    actorId: input.actorId,
    lines: [...input.deliveredLines]
  });
  await cashRepository.touchSession(client, input.tenantId, session.id);
  return {
    cashSessionId: session.id,
    cashRegisterId: session.cash_register_id,
    custodianUserId: session.responsible_user_id,
    branchId: session.branch_id,
    operationalDate,
    cashMovementId: movement.id,
    sequenceCode
  };
}
