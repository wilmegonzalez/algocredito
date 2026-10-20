import type { PoolClient } from 'pg';
import * as cashRepository from './cash.repository.js';

/**
 * La jornada en la que una operación de cuenta de cliente mueve efectivo
 * (163 depósito, 164 retiro). Siempre la del propio cajero: sin excepción de
 * OWNER, nadie recibe ni entrega efectivo en la caja de otro. Se bloquea la
 * jornada (FOR UPDATE) para que billetes y existencias se decidan bajo el
 * mismo candado que el resto de las operaciones de esa gaveta.
 */
export type AccountCashOperation = 'DEPOSIT' | 'WITHDRAWAL';

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

const TEXT: Record<AccountCashOperation, { ambiguous: string; required: string; responsible: string; register: string }> = {
  DEPOSIT: {
    ambiguous: 'Tienes más de una caja abierta en esta moneda: indica en cuál recibes el depósito.',
    required: 'Un depósito en efectivo entra en una caja abierta. Abre tu jornada para recibirlo.',
    responsible: 'Solo quien responde por esa caja puede recibir el efectivo.',
    register: 'La caja física no está habilitada para recibir efectivo.'
  },
  WITHDRAWAL: {
    ambiguous: 'Tienes más de una caja abierta en esta moneda: indica desde cuál entregas el retiro.',
    required: 'Un retiro en efectivo sale de una caja abierta. Abre tu jornada para entregarlo.',
    responsible: 'Solo quien responde por esa caja puede entregar el efectivo.',
    register: 'La caja física no está habilitada para entregar efectivo.'
  }
};

export async function lockedOwnSession(
  client: PoolClient,
  input: { tenantId: string; actorId: string; currency: string; cashSessionId: string | null },
  operation: AccountCashOperation
) {
  const text = TEXT[operation];
  let sessionId = input.cashSessionId;
  if (!sessionId) {
    const own = await client.query<{ id: string }>(
      `SELECT id FROM cash_sessions
        WHERE tenant_id = $1 AND responsible_user_id = $2 AND currency = $3
          AND status IN ('OPEN', 'REOPENED')
        ORDER BY opened_at DESC LIMIT 2`,
      [input.tenantId, input.actorId, input.currency]
    );
    if (own.rows.length > 1) {
      throw controlled(409, `CASH_${operation}_SESSION_AMBIGUOUS`,
        text.ambiguous);
    }
    sessionId = own.rows[0]?.id ?? null;
  }
  if (!sessionId) {
    throw controlled(409, `CASH_${operation}_SESSION_REQUIRED`,
      text.required);
  }
  const session = await cashRepository.sessionById(client, input.tenantId, sessionId, true);
  if (!session) throw controlled(404, 'CASH_SESSION_NOT_FOUND', 'Jornada de caja no encontrada.');
  if (!['OPEN', 'REOPENED'].includes(session.status)) {
    throw controlled(409, 'CASH_SESSION_NOT_OPERABLE', 'Esa jornada de caja ya no admite operaciones.');
  }
  if (session.currency !== input.currency) {
    throw controlled(422, `CASH_${operation}_CURRENCY_MISMATCH`, 'La caja opera en otra moneda que la cuenta.');
  }
  if (session.responsible_user_id !== input.actorId) {
    throw controlled(403, `CASH_${operation}_NOT_RESPONSIBLE`, text.responsible);
  }
  const register = await client.query<{ status: string; register_type: string }>(
    'SELECT status, register_type FROM cash_registers WHERE tenant_id=$1 AND id=$2',
    [input.tenantId, session.cash_register_id]);
  if (register.rows[0]?.status !== 'ACTIVE' || register.rows[0]?.register_type !== 'PHYSICAL') {
    throw controlled(409, 'CASH_REGISTER_NOT_OPERABLE', text.register);
  }
  return session;
}
