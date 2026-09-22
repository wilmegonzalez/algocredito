import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import * as cashRepository from './cash.repository.js';
import * as cashiersRepository from './cash-cashiers.repository.js';
import * as denominationRepository from './cash-denomination.repository.js';
import * as limitsService from './cash-limits.service.js';
import * as auditsService from './cash-audits.service.js';
import { assertCashModuleEnabled } from './cash-guards.js';

/**
 * La salida de efectivo de un desembolso de préstamo.
 *
 * Vive en Caja, no en Préstamos, porque las reglas que decide son de caja:
 * qué jornada, quién puede entregar, si hay efectivo suficiente y con qué
 * billetes se paga. Préstamos declara el hecho —«este préstamo se desembolsa
 * en efectivo por este importe»— y recibe el movimiento ya creado.
 *
 * Se llama siempre dentro de la transacción que confirma el desembolso: si
 * algo de aquí falla, el préstamo no queda DISBURSED. Esa es la mitad del
 * contrato. La otra mitad la defiende PostgreSQL con un disparador diferido:
 * un desembolso en efectivo que llegue al COMMIT sin su movimiento de caja
 * aborta la transacción entera.
 */

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

export interface CashDisbursementInput {
  tenantId: string;
  actorId: string;
  /** Cierto cuando quien confirma es propietario del tenant. */
  actorIsOwner: boolean;
  loanId: string;
  disbursementId: string;
  branchId: string;
  currency: string;
  amount: string;
  operationalDate: string;
  /** Jornada elegida; si falta, se usa la abierta del propio actor. */
  cashSessionId: string | null;
  denominationLines: ReadonlyArray<{ denominationId: string; quantity: number }>;
}

export interface CashDisbursementResult {
  cashSessionId: string;
  cashRegisterId: string;
  cashMovementId: string;
}

/**
 * Resuelve y valida la jornada desde la que sale el dinero.
 *
 * La bloquea con `FOR UPDATE`: dos desembolsos simultáneos sobre la misma caja
 * se serializan, de modo que el segundo ve el efectivo que ya se llevó el
 * primero en vez de leer el mismo saldo y vaciarla dos veces.
 */
async function lockedSession(
  client: PoolClient,
  input: CashDisbursementInput
) {
  let sessionId = input.cashSessionId;
  if (!sessionId) {
    const own = await client.query(
      `SELECT id FROM cash_sessions
        WHERE tenant_id = $1 AND responsible_user_id = $2
          AND branch_id = $3 AND currency = $4
          AND status IN ('OPEN', 'REOPENED')
        ORDER BY opened_at DESC LIMIT 1`,
      [input.tenantId, input.actorId, input.branchId, input.currency]
    );
    sessionId = own.rows[0]?.id ?? null;
  }
  if (!sessionId) {
    throw controlled(
      409,
      'CASH_DISBURSEMENT_SESSION_REQUIRED',
      'Un desembolso en efectivo sale de una caja abierta. Abre tu jornada o '
        + 'indica de qué caja se entrega el dinero.'
    );
  }

  const session = await cashRepository.sessionById(
    client, input.tenantId, sessionId, true
  );
  if (!session) {
    throw controlled(404, 'CASH_SESSION_NOT_FOUND', 'Jornada de caja no encontrada.');
  }
  if (!['OPEN', 'REOPENED'].includes(session.status)) {
    throw controlled(
      409,
      'CASH_SESSION_NOT_OPERABLE',
      'Esa jornada de caja ya no admite operaciones.'
    );
  }
  if (session.branch_id !== input.branchId) {
    throw controlled(
      422,
      'CASH_DISBURSEMENT_BRANCH_MISMATCH',
      'La caja indicada pertenece a otra sucursal que la del préstamo.'
    );
  }
  if (session.currency !== input.currency) {
    throw controlled(
      422,
      'CASH_DISBURSEMENT_CURRENCY_MISMATCH',
      'La caja indicada opera en otra moneda que la del préstamo.'
    );
  }
  // Entrega quien responde por esa gaveta. El propietario puede hacerlo en su
  // propia caja; nadie paga desde la caja de otro.
  if (session.responsible_user_id !== input.actorId && !input.actorIsOwner) {
    throw controlled(
      403,
      'CASH_DISBURSEMENT_NOT_RESPONSIBLE',
      'Solo quien responde por esa caja puede entregar el efectivo.'
    );
  }
  return session;
}

/**
 * Comprueba que la caja tenga el efectivo y lo tenga en esos billetes.
 *
 * El importe se contrasta contra el esperado que calcula el servidor —fondo
 * inicial, movimientos, traspasos de custodia y cobros—, nunca contra una
 * cifra enviada. Para una caja con cajero habilitado se comprueba además el
 * inventario: entregar diez billetes de 2000 exige tener diez.
 */
async function assertFundsAvailable(
  client: PoolClient,
  input: CashDisbursementInput,
  session: { id: string; cash_register_id: string; operational_date: unknown }
) {
  const summary = await cashRepository.sessionSummary(
    client, input.tenantId, session.id
  );
  const cashLine = summary.find((line: { code: string }) => line.code === 'CASH');
  const available = moneyToMinor(String(cashLine?.expectedAmount ?? '0'));
  const requested = moneyToMinor(input.amount);
  if (available < requested) {
    throw controlled(
      422,
      'CASH_DISBURSEMENT_INSUFFICIENT_FUNDS',
      `La caja tiene ${minorToMoneyText(available)} disponibles y el desembolso `
        + `pide ${minorToMoneyText(requested)}.`
    );
  }

  const denominations = await denominationRepository.denominationsByIds(
    client, input.denominationLines.map((line) => line.denominationId)
  );
  let desglose = 0n;
  for (const line of input.denominationLines) {
    const denomination = denominations.find((row) => row.id === line.denominationId);
    if (!denomination || denomination.currency !== input.currency) {
      throw controlled(
        422,
        'CASH_DENOMINATION_INVALID',
        'Una denominación indicada no corresponde a la moneda del préstamo.'
      );
    }
    desglose += BigInt(line.quantity) * moneyToMinor(denomination.faceValue);
  }
  if (desglose !== requested) {
    throw controlled(
      422,
      'CASH_DENOMINATION_SUM_MISMATCH',
      'La suma de las denominaciones no coincide con el importe del desembolso.'
    );
  }

  const assignedCashierId = await cashiersRepository.assignedCashierForRegister(
    client, input.tenantId, session.cash_register_id,
    String(session.operational_date).slice(0, 10)
  );
  if (!assignedCashierId) return null;

  for (const line of input.denominationLines) {
    const existencias = await denominationRepository.expectedQuantityForDenomination(
      client, input.tenantId, session.id, line.denominationId
    );
    if (line.quantity > existencias) {
      throw controlled(
        422,
        'CASH_DENOMINATION_INSUFFICIENT_INVENTORY',
        'La caja no tiene suficientes unidades de una de las denominaciones '
          + 'con las que se quiere pagar.'
      );
    }
  }
  return assignedCashierId;
}

/**
 * Saca el efectivo de la caja para un desembolso ya registrado.
 *
 * Devuelve las referencias que el desembolso tiene que guardar para que las
 * dos filas se apunten entre sí; el disparador diferido comprueba al cerrar la
 * transacción que efectivamente lo hacen.
 */
export async function disburseCash(
  client: PoolClient,
  input: CashDisbursementInput
): Promise<CashDisbursementResult> {
  if (!input.denominationLines.length) {
    throw controlled(
      422,
      'CASH_DENOMINATION_REQUIRED',
      'Indica con qué denominaciones se entrega el efectivo del desembolso.'
    );
  }
  await assertCashModuleEnabled(client, input.tenantId);
  const session = await lockedSession(client, input);
  // Un arqueo en curso congela la caja: no sale dinero mientras se cuenta.
  await auditsService.assertNoOpenAudit(client, {
    tenantId: input.tenantId,
    cashRegisterId: session.cash_register_id,
    custodianUserId: session.responsible_user_id
  });
  const assignedCashierId = await assertFundsAvailable(client, input, session);

  // El tope de salida de efectivo se aplica igual que a cualquier otra: un
  // desembolso grande sin excepción autorizada aborta la operación completa.
  const { approvedExceptionId } = await limitsService.assertWithinLimits(client, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    vaultId: null,
    subjectUserId: session.responsible_user_id,
    currency: input.currency,
    operationType: 'CASH_OUTFLOW',
    amount: input.amount,
    operationalDate: input.operationalDate,
    exceptionRequestId: null
  });

  let sequenceCode: string | null = null;
  if (assignedCashierId) {
    const sequence = await denominationRepository.nextCashierSequence(client, {
      tenantId: input.tenantId,
      cashierUserId: assignedCashierId,
      actorId: input.actorId,
      kind: 'EGRESS'
    });
    sequenceCode =
      `${sequence.prefix}-${String(sequence.sequenceNumber).padStart(4, '0')}`;
  }

  const movement = await cashRepository.createMovement(client, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    sessionId: session.id,
    movementType: 'LOAN_DISBURSEMENT',
    direction: 'OUTFLOW',
    category: 'Desembolso de préstamo',
    amount: Number(input.amount),
    currency: input.currency,
    operationalDate: input.operationalDate,
    reason: `Desembolso en efectivo del préstamo ${input.loanId}.`,
    evidenceUrls: [],
    actorId: input.actorId,
    // La clave del desembolso: repetir la petición no puede producir una
    // segunda salida de caja por el mismo préstamo.
    idempotencyKey: input.disbursementId,
    sequenceCode,
    sourceType: 'loan_disbursement',
    sourceId: input.disbursementId
  });
  await limitsService.consumeException(client, {
    tenantId: input.tenantId,
    exceptionRequestId: approvedExceptionId,
    operationType: 'CASH_OUTFLOW',
    operationId: movement.id,
    actorId: input.actorId,
    branchId: input.branchId
  });

  if (assignedCashierId) {
    await denominationRepository.recordDenominationMovements(client, {
      tenantId: input.tenantId,
      branchId: input.branchId,
      cashRegisterId: session.cash_register_id,
      cashSessionId: session.id,
      cashierUserId: assignedCashierId,
      currency: input.currency,
      direction: 'OUT',
      sourceType: 'LOAN_DISBURSEMENT',
      sourceId: input.disbursementId,
      operationalDate: input.operationalDate,
      actorId: input.actorId,
      lines: input.denominationLines.map((line) => ({
        denominationId: line.denominationId,
        quantity: line.quantity
      }))
    });
  }

  return {
    cashSessionId: session.id,
    cashRegisterId: session.cash_register_id,
    cashMovementId: movement.id
  };
}

/**
 * Devuelve a la caja el efectivo de un desembolso reversado.
 *
 * Nunca edita ni borra la salida original: crea la entrada compensatoria que
 * la anula, con su propio origen, de modo que el libro conserva los dos hechos
 * y la razón por la que el segundo existe.
 */
export async function reverseCashDisbursement(
  client: PoolClient,
  input: {
    tenantId: string;
    actorId: string;
    disbursementId: string;
    branchId: string;
    cashSessionId: string;
    currency: string;
    amount: string;
    operationalDate: string;
    reason: string;
  }
): Promise<string> {
  const session = await cashRepository.sessionById(
    client, input.tenantId, input.cashSessionId, true
  );
  if (!session || !['OPEN', 'REOPENED'].includes(session.status)) {
    throw controlled(
      409,
      'CASH_DISBURSEMENT_REVERSAL_SESSION_CLOSED',
      'La jornada desde la que salió el efectivo ya está cerrada. El reverso '
        + 'del desembolso tiene que registrarse antes de cerrarla.'
    );
  }
  /*
   * Si ya se revirtió, se devuelve el mismo movimiento.
   *
   * La clave de idempotencia de la entrada no puede ser la del desembolso: esa
   * ya la gastó la salida, y reutilizarla haría que el ON CONFLICT devolviera
   * la salida original en vez de crear la entrada —el dinero se habría
   * «devuelto» sin que ninguna fila lo dijera—. La unicidad que protege el
   * reverso es la del origen: un desembolso produce como mucho un reverso.
   */
  const existente = await client.query(
    `SELECT id FROM cash_movements
      WHERE tenant_id = $1 AND source_type = 'loan_disbursement_reversal'
        AND source_id = $2`,
    [input.tenantId, input.disbursementId]
  );
  if (existente.rows[0]) return existente.rows[0].id as string;

  const movement = await cashRepository.createMovement(client, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    sessionId: session.id,
    movementType: 'LOAN_DISBURSEMENT',
    direction: 'INFLOW',
    category: 'Reverso de desembolso',
    amount: Number(input.amount),
    currency: input.currency,
    operationalDate: input.operationalDate,
    reason: input.reason,
    evidenceUrls: [],
    actorId: input.actorId,
    idempotencyKey: randomUUID(),
    sequenceCode: null,
    sourceType: 'loan_disbursement_reversal',
    sourceId: input.disbursementId
  });
  // Los billetes que salieron con el desembolso vuelven al inventario.
  const salieron = await client.query(
    `SELECT denomination_id AS "denominationId", quantity
       FROM cash_denomination_movements
      WHERE tenant_id = $1 AND source_type = 'LOAN_DISBURSEMENT' AND source_id = $2`,
    [input.tenantId, input.disbursementId]
  );
  if (salieron.rowCount) {
    await denominationRepository.recordDenominationMovements(client, {
      tenantId: input.tenantId,
      branchId: input.branchId,
      cashRegisterId: session.cash_register_id,
      cashSessionId: session.id,
      cashierUserId: session.responsible_user_id,
      currency: input.currency,
      direction: 'IN',
      sourceType: 'LOAN_DISBURSEMENT_REVERSAL',
      sourceId: input.disbursementId,
      operationalDate: input.operationalDate,
      actorId: input.actorId,
      lines: salieron.rows.map((line: any) => ({
        denominationId: line.denominationId, quantity: Number(line.quantity)
      }))
    });
  }
  return movement.id;
}
