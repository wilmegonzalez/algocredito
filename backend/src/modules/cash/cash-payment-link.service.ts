import type { PoolClient } from 'pg';
import { grantsPermission } from '../../core/security/permissions.js';
import * as repository from './cash.repository.js';
import { assertCashModuleEnabled } from './cash-guards.js';

const CHANNEL_BY_METHOD: Record<string, string> = {
  CASH: 'IN_PERSON',
  TRANSFER: 'BANK',
  BANK_DEPOSIT: 'BANK',
  CARD: 'CARD_NETWORK',
  CHECK: 'CHECK',
  DIRECT_DEBIT: 'BANK',
  DIGITAL: 'DIGITAL',
  OTHER: 'OTHER'
};

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

export interface PaymentCashInput {
  tenantId: string;
  actorUserId: string;
  isTenantOwner?: boolean;
  permissions: string[];
  collectionBranchId: string;
  currency: string;
  method: string;
  reference?: string | null;
  evidenceIds: string[];
  cashSessionId?: string | null;
  requestedChannel?: string;
}

export interface PaymentCashContext {
  cashSessionId: string | null;
  cashRegisterId: string | null;
  custodianUserId: string | null;
  paymentChannel: string;
  cashLinkStatus:
    | 'SESSION_LINKED'
    | 'DIRECT_OWNER'
    | 'DIRECT_BYPASS'
    | 'LATE_ADJUSTMENT';
  isLate: boolean;
}

export async function resolvePaymentCashContext(
  client: PoolClient,
  input: PaymentCashInput
): Promise<PaymentCashContext> {
  const method = await repository.paymentMethod(
    client, input.tenantId, input.method
  );
  if (!method?.isActive) {
    throw controlled(
      422,
      'PAYMENT_METHOD_NOT_AVAILABLE',
      'El método de pago seleccionado no está disponible.'
    );
  }
  if (method.requiresReference && !input.reference?.trim()) {
    throw controlled(
      400,
      'PAYMENT_REFERENCE_REQUIRED',
      'Este método de pago requiere una referencia.'
    );
  }
  if (method.requiresEvidence && input.evidenceIds.length === 0) {
    throw controlled(
      400,
      'PAYMENT_EVIDENCE_REQUIRED',
      'Este método de pago requiere una evidencia.'
    );
  }
  const paymentChannel = CHANNEL_BY_METHOD[input.method] ?? 'OTHER';
  if (
    input.requestedChannel
    && input.requestedChannel !== paymentChannel
  ) {
    throw controlled(
      422,
      'PAYMENT_CHANNEL_MISMATCH',
      'El canal indicado no corresponde al método de pago seleccionado.'
    );
  }

  if (input.cashSessionId) {
    await assertCashModuleEnabled(client, input.tenantId);
    const session = await repository.sessionById(
      client, input.tenantId, input.cashSessionId, true
    );
    if (!session) {
      throw controlled(
        404,
        'CASH_SESSION_NOT_FOUND',
        'La jornada seleccionada no existe o no está disponible.'
      );
    }
    if (session.branch_id !== input.collectionBranchId) {
      throw controlled(
        422,
        'CASH_SESSION_BRANCH_MISMATCH',
        'La jornada seleccionada pertenece a otra sucursal.'
      );
    }
    if (session.currency !== input.currency) {
      throw controlled(
        422,
        'CASH_SESSION_CURRENCY_MISMATCH',
        'La moneda del pago no coincide con la jornada seleccionada.'
      );
    }
    // El efectivo queda bajo la custodia del responsable, que responde por él en
    // su arqueo: nadie lo registra por él, tampoco OWNER ni un revisor (D-6).
    const privileged = input.method !== 'CASH' && (
      input.isTenantOwner === true
      || grantsPermission(input.permissions, 'cash.reconciliation.bypass')
      || grantsPermission(input.permissions, 'cash.sessions.review')
    );
    if (
      !privileged
      && session.responsible_user_id !== input.actorUserId
    ) {
      throw controlled(
        403,
        'CASH_SESSION_RESPONSIBLE_MISMATCH',
        'No puedes registrar cobros en la jornada de otra persona.'
      );
    }
    if (['OPEN', 'REOPENED'].includes(session.status)) {
      return {
        cashSessionId: session.id,
        cashRegisterId: session.cash_register_id,
        custodianUserId: session.responsible_user_id,
        paymentChannel,
        cashLinkStatus: 'SESSION_LINKED',
        isLate: false
      };
    }
    const settings = await repository.settings(client, input.tenantId);
    if (settings.latePaymentPolicy !== 'POST_CLOSURE_ADJUSTMENT') {
      throw controlled(
        409,
        'CASH_SESSION_CLOSED',
        'La jornada ya fue enviada o cerrada. El cobro requiere revisión.'
      );
    }
    return {
      cashSessionId: session.id,
      cashRegisterId: session.cash_register_id,
      custodianUserId: session.responsible_user_id,
      paymentChannel,
      cashLinkStatus: 'LATE_ADJUSTMENT',
      isLate: true
    };
  }

  /*
   * Un cobro en efectivo sin jornada no tiene dónde estar físicamente: no hay
   * movimiento de caja, ni billetes, ni custodia, y contabilidad subiría la
   * cuenta de caja con dinero que ningún libro físico ve. Mientras la empresa
   * tenga el módulo de Caja activo, el efectivo entra siempre por una jornada
   * abierta, también para el propietario y para quien tenga el bypass. Con el
   * módulo apagado no existe libro físico con el que divergir y el cobro
   * manual sigue siendo el camino normal.
   */
  const settings = await repository.settings(client, input.tenantId);
  if (input.method === 'CASH' && settings?.cashModuleEnabled) {
    throw controlled(
      422,
      'CASH_SESSION_REQUIRED',
      'Un cobro en efectivo entra por una jornada de caja abierta: ábrela o selecciónala antes de cobrar.'
    );
  }
  if (input.isTenantOwner === true) {
    return {
      cashSessionId: null,
      cashRegisterId: null,
      custodianUserId: null,
      paymentChannel,
      cashLinkStatus: 'DIRECT_OWNER',
      isLate: false
    };
  }
  if (grantsPermission(input.permissions, 'cash.reconciliation.bypass')) {
    return {
      cashSessionId: null,
      cashRegisterId: null,
      custodianUserId: null,
      paymentChannel,
      cashLinkStatus: 'DIRECT_BYPASS',
      isLate: false
    };
  }
  if (settings?.requireSessionForNonPrivileged) {
    throw controlled(
      422,
      'CASH_SESSION_REQUIRED',
      input.method === 'CASH'
        ? 'Debes abrir una jornada antes de registrar cobros en efectivo.'
        : 'Debes abrir una jornada antes de registrar este cobro.'
    );
  }
  return {
    cashSessionId: null,
    cashRegisterId: null,
    custodianUserId: null,
    paymentChannel,
    cashLinkStatus: 'DIRECT_BYPASS',
    isLate: false
  };
}
