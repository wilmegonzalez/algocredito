import type { Request } from 'express';
import { assertAuthorizedBranch } from '../branches/branch-access.service.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { moneyToMinor, minorToMoneyText } from '../../shared/money.js';
import { audit } from '../../shared/utils.js';
import * as repository from './cash-legacy.repository.js';
import * as cashRepository from './cash.repository.js';
import { assertCashModuleEnabled } from './cash-guards.js';
import { recordAllocatedAccountingEvent } from '../accounting/accounting-ledger.service.js';
import type { AccountingComponent } from '../accounting/accounting.repository.js';
import { cashLegacyListSchema, cashLegacyRegularizationSchema } from './cash.schemas.js';

function controlled(status: number, code: string, message: string, details?: Record<string, unknown>) {
  return { status, code, message, ...(details ? { details } : {}) };
}

const CUSTODY_OUT_COMPONENT: Record<string, AccountingComponent> = {
  VAULT: 'VAULT_CASH_OUT',
  CASHIER: 'CASHIER_CASH_OUT',
  OFFICER: 'OFFICER_CASH_OUT'
};

/**
 * Lo que queda por reconocer del efectivo anterior al módulo de Caja
 * (128, M-legacy). Es la evidencia del trámite: cuánto dejaron esos cobros en
 * la cuenta de control, cuántos son y cuánto se ha reconocido ya.
 */
export async function getLegacyCashPending(req: Request) {
  const auth = authOf(req);
  const query = cashLegacyListSchema.parse(req.query ?? {});
  return repository.cashLegacyRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const rows = await repository.legacyCashPending(client, {
      tenantId: auth.tenantId, branchId: query.branchId ?? null, currency: query.currency ?? null
    });
    return {
      scopes: rows,
      regularizations: await repository.listRegularizations(client, {
        tenantId: auth.tenantId, branchId: query.branchId ?? null, currency: query.currency ?? null
      })
    };
  });
}

/**
 * Reconocimiento formal del saldo histórico (128, M-legacy).
 *
 * Los cobros en efectivo anteriores al módulo de Caja dejaron saldo en la
 * cuenta de control de una custodia sin jornada, movimiento ni billete que lo
 * respalde. Este trámite no inventa nada de eso: reconoce el importe —el que
 * los propios cobros explican, ni un peso más— como saldo histórico en su
 * cuenta, con actor, motivo y fecha. El asiento es
 * `Dr efectivo histórico / Cr control de la custodia`: no reconoce gasto ni
 * ingreso, no toca un solo cobro ni asiento original y deja la conciliación
 * de esa custodia cuadrada con su conteo físico, que era cero.
 *
 * Es idempotente por construcción: el importe a reconocer se recalcula contra
 * lo ya reconocido, así que repetirlo no duplica nada —la segunda vez no
 * queda nada pendiente—. Y no se ejecuta solo: sin este acto administrativo
 * el descuadre permanece y el período sigue sin poder cerrarse.
 */
export async function postLegacyCashRegularization(req: Request) {
  const auth = authOf(req);
  const data = cashLegacyRegularizationSchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  return repository.cashLegacyRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const scopes = await repository.legacyCashPending(client, {
      tenantId: auth.tenantId, branchId: data.branchId, currency: data.currency
    });
    const scope = scopes.find((row) => row.custody === data.custody);
    if (!scope) {
      throw controlled(
        409,
        'CASH_LEGACY_NOTHING_TO_REGULARIZE',
        'Esta sucursal y moneda no tienen efectivo histórico anterior al módulo de Caja.'
      );
    }
    const pendingMinor = moneyToMinor(scope.pending);
    if (pendingMinor === 0n) {
      throw controlled(
        409,
        'CASH_LEGACY_ALREADY_REGULARIZED',
        'El efectivo histórico de esta custodia ya fue reconocido.',
        { scope }
      );
    }
    if (pendingMinor < 0n) {
      throw controlled(
        409,
        'CASH_LEGACY_OVER_REGULARIZED',
        'Ya se reconoció más de lo que los cobros históricos explican: revísalo antes de continuar.',
        { scope }
      );
    }
    /*
     * El importe no lo elige quien firma: lo dicen los cobros. Si el cliente
     * manda uno, tiene que ser exactamente ese; así el trámite es explícito
     * pero no discrecional.
     */
    if (data.amount !== undefined && moneyToMinor(data.amount) !== pendingMinor) {
      throw controlled(
        422,
        'CASH_LEGACY_AMOUNT_MISMATCH',
        'El importe no coincide con el efectivo histórico pendiente de reconocer.',
        { pending: scope.pending }
      );
    }
    const amount = minorToMoneyText(pendingMinor);
    const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
    const regularization = await repository.insertRegularization(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      currency: data.currency,
      custody: data.custody,
      amount,
      reason: data.reason,
      operationalDate,
      evidence: {
        legacyBalance: scope.legacyBalance,
        previouslyRegularized: scope.regularized,
        payments: scope.payments
      },
      actorId: auth.userId
    });
    const posted = await recordAllocatedAccountingEvent(client, {
      tenantId: auth.tenantId,
      operationType: 'LEGACY_CASH_REGULARIZATION',
      controlRole: null,
      sourceType: 'cash_legacy_regularization',
      sourceId: regularization.id,
      branchId: data.branchId,
      currency: data.currency,
      amount,
      operationalDate,
      description: `Reconocimiento del efectivo histórico de ${data.custody}: ${data.reason}`,
      actorId: auth.userId,
      components: [
        { component: 'LEGACY_CASH_IN', amount, branchId: data.branchId },
        { component: CUSTODY_OUT_COMPONENT[data.custody]!, amount, branchId: data.branchId }
      ]
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_LEGACY_CASH_REGULARIZED',
      'cash-legacy-regularization', regularization.id,
      {
        branchId: data.branchId, currency: data.currency, custody: data.custody,
        amount, payments: scope.payments, reason: data.reason
      }
    );
    return { ...regularization, accounting: posted };
  });
}
