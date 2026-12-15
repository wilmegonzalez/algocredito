import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assertAuthorizedBranch } from '../branches/branch-access.service.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { minorToMoneyNumber, minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { audit } from '../../shared/utils.js';
import { recordAccountingCheckpoint } from '../accounting/accounting-ledger.service.js';
import * as repository from './cash-vault-day.repository.js';
import * as vaultRepository from './cash-vault.repository.js';
import * as cashRepository from './cash.repository.js';
import * as denominationRepository from './cash-denomination.repository.js';
import * as differencesService from './cash-differences.service.js';
import { vaultDayCountSchema } from './cash.schemas.js';
import { assertCashModuleEnabled } from './cash-guards.js';
import { assertEligibleVaultOperator } from './cash-operational-eligibility.js';
import * as auditsService from './cash-audits.service.js';

/**
 * El día de la bóveda: se abre contando, se cierra contando, y lo declarado al
 * cerrar es el arrastre de mañana.
 *
 * Sin este ciclo, «saldo esperado de apertura» no tenía origen: la bóveda
 * empezaba cada día con lo que dijera el libro y nadie declaraba haber visto
 * ese efectivo. Un descuadre podía cruzar de un día a otro sin que ninguna
 * fila lo dijera.
 *
 * El encadenamiento es la pieza que lo cierra: para abrir hay que haber
 * cerrado el día anterior, y lo que se declaró al cerrarlo tiene que coincidir
 * con el libro. Cuando no coincide es porque queda una diferencia sin
 * resolver, y entonces el día no abre. Resolverla publica su movimiento
 * compensatorio y vuelve a alinear las dos cifras; el cierre de ayer no se
 * toca nunca.
 */

function controlled(status: number, code: string, message: string, details?: unknown) {
  return { status, code, message, details };
}

function isOwner(req: Request): boolean {
  return authOf(req).isTenantOwner === true;
}

function can(req: Request, permission: string): boolean {
  return isOwner(req) || hasPermission(authOf(req), permission);
}

function money(value: unknown): number {
  return minorToMoneyNumber(moneyToMinor(String(value ?? '0')));
}

/**
 * Compone el conteo a ciegas: lo que el servidor espera frente a lo declarado.
 *
 * Quien cuenta solo aporta cantidades. Toda denominación con existencias entra
 * en la comparación aunque la haya omitido, para que un fajo olvidado salga
 * como faltante y no como ausencia.
 */
async function buildCount(
  client: PoolClient,
  input: {
    tenantId: string;
    vaultId: string;
    currency: string;
    declared: ReadonlyArray<{ denominationId: string; declaredQuantity: number }>;
  }
) {
  const inventory = await vaultRepository.vaultInventory(
    client, input.tenantId, input.vaultId
  );
  const declaredMap = new Map(
    input.declared.map((line) => [line.denominationId, line.declaredQuantity])
  );
  const expectedMap = new Map(inventory.map((row) => [row.denominationId, row.quantity]));
  const ids = [...new Set([...expectedMap.keys(), ...declaredMap.keys()])];
  const catalogo = ids.length
    ? await denominationRepository.denominationsByIds(client, ids)
    : [];

  let declaredMinor = 0n;
  const lines = ids.map((denominationId) => {
    const denomination = catalogo.find((row) => row.id === denominationId);
    if (!denomination || denomination.currency !== input.currency) {
      throw controlled(
        422,
        'CASH_DENOMINATION_INVALID',
        'Una denominación declarada no corresponde a la moneda de la bóveda.'
      );
    }
    const declaredQuantity = declaredMap.get(denominationId) ?? 0;
    declaredMinor += BigInt(declaredQuantity) * moneyToMinor(denomination.faceValue);
    return {
      denominationId,
      expectedQuantity: expectedMap.get(denominationId) ?? 0,
      declaredQuantity
    };
  });

  return { lines, declaredTotal: minorToMoneyText(declaredMinor) };
}

/** Resuelve la bóveda de la sucursal y moneda indicadas, ya bloqueada. */
async function lockedVault(
  client: PoolClient,
  req: Request,
  data: { branchId: string; currency: string }
) {
  const auth = authOf(req);
  const vault = await vaultRepository.ensureVault(client, {
    tenantId: auth.tenantId,
    branchId: data.branchId,
    currency: data.currency,
    actorId: auth.userId
  });
  await vaultRepository.vaultById(client, auth.tenantId, vault.id, true);
  return vault;
}

export async function openVaultDay(req: Request) {
  const auth = authOf(req);
  const data = vaultDayCountSchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  if (!can(req, 'cash.vault.manage')) {
    throw controlled(
      403,
      'CASH_VAULT_DAY_DENIED',
      'No tienes permiso para abrir el día de la bóveda.'
    );
  }
  return repository.cashVaultDayRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const vault = await lockedVault(client, req, data);
    const businessDate = await cashRepository.operationalDate(client, auth.tenantId);
    await assertEligibleVaultOperator(client,{tenantId:auth.tenantId,userId:auth.userId,branchId:data.branchId,
      vaultId:vault.id,operationalDate:businessDate,isTenantOwner:isOwner(req),hasManagePermission:can(req,'cash.vault.manage')});

    const abierto = await repository.currentVaultDay(client, auth.tenantId, vault.id, true);
    if (abierto) {
      throw controlled(
        409,
        'CASH_VAULT_DAY_ALREADY_OPEN',
        `La bóveda ya tiene abierto el día ${abierto.businessDate}. `
          + 'Ciérralo antes de abrir otro.'
      );
    }
    const mismoDia = await repository.vaultDayByDate(
      client, auth.tenantId, vault.id, businessDate
    );
    if (mismoDia) {
      throw controlled(
        409,
        'CASH_VAULT_DAY_ALREADY_CLOSED',
        `El día ${businessDate} de esta bóveda ya fue cerrado. Un día cerrado no se reabre.`
      );
    }

    const expectedTotal = await vaultRepository.vaultBalance(
      client, auth.tenantId, vault.id
    );
    const previous = await repository.lastClosedVaultDay(client, auth.tenantId, vault.id);
    /*
     * El arrastre: lo aceptado al cerrar ayer tiene que ser lo que el libro
     * dice hoy. Si no lo es, queda una diferencia sin compensar y abrir el día
     * escondería ese hueco dentro de un conteo nuevo.
     */
    if (previous && moneyToMinor(String(previous.closing_declared)) !== moneyToMinor(expectedTotal)) {
      throw controlled(
        409,
        'CASH_VAULT_CARRY_FORWARD_UNRESOLVED',
        'El cierre anterior declaró un efectivo distinto del que registra el '
          + 'libro. Resuelve la diferencia de ese cierre antes de abrir el día.',
        {
          previousBusinessDate: previous.businessDate,
          previousDeclared: money(previous.closing_declared),
          ledgerBalance: money(expectedTotal)
        }
      );
    }

    const count = await buildCount(client, {
      tenantId: auth.tenantId,
      vaultId: vault.id,
      currency: vault.currency,
      declared: data.lines
    });
    const differenceMinor = moneyToMinor(count.declaredTotal) - moneyToMinor(expectedTotal);

    const difference = await differencesService.openDifference(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      origin: 'VAULT_CLOSURE',
      vaultId: vault.id,
      currency: vault.currency,
      expectedAmount: expectedTotal,
      declaredAmount: count.declaredTotal,
      operationalDate: businessDate,
      explanation: `Conteo de apertura de la bóveda del ${businessDate}. `
        + (data.notes || 'Sin observaciones.'),
      responsibleUserId: auth.userId,
      denominationLines: count.lines,
      actorId: auth.userId
    });

    const day = await repository.createVaultDay(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      vaultId: vault.id,
      currency: vault.currency,
      businessDate,
      openingExpected: expectedTotal,
      openingDeclared: count.declaredTotal,
      openingDifference: minorToMoneyText(differenceMinor),
      openingDifferenceId: difference?.id ?? null,
      previousDayId: previous?.id ?? null,
      notes: data.notes || null,
      actorId: auth.userId,
      idempotencyKey: data.idempotencyKey
    });
    await repository.insertCountLines(client, {
      tenantId: auth.tenantId,
      vaultDayId: day.id,
      phase: 'OPENING',
      currency: vault.currency,
      lines: count.lines
    });

    await audit(
      client, auth.tenantId, auth.userId, 'CASH_VAULT_DAY_OPENED',
      'cash-vault-day', day.id,
      {
        branchId: data.branchId,
        vaultId: vault.id,
        businessDate,
        openingExpected: expectedTotal,
        openingDeclared: count.declaredTotal,
        differenceId: difference?.id ?? null,
        previousDayId: previous?.id ?? null
      }
    );

    return {
      ...day,
      openingExpected: money(day.openingExpected),
      openingDeclared: money(day.openingDeclared),
      openingDifference: money(day.openingDifference),
      balanced: !difference,
      difference
    };
  });
}

export async function closeVaultDay(req: Request) {
  const auth = authOf(req);
  const data = vaultDayCountSchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  if (!can(req, 'cash.vault.manage')) {
    throw controlled(
      403,
      'CASH_VAULT_DAY_DENIED',
      'No tienes permiso para cerrar el día de la bóveda.'
    );
  }
  return repository.cashVaultDayRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    // Antes de bloquear la bóveda, como el arqueo: así nunca se esperan en
    // orden inverso.
    await auditsService.assertNoAuditBlocksClosure(client, {
      tenantId: auth.tenantId, closure: 'VAULT_DAY',
      branchId: data.branchId, currency: data.currency
    });
    const vault = await lockedVault(client, req, data);
    const day = await repository.currentVaultDay(client, auth.tenantId, vault.id, true);
    if (!day) {
      throw controlled(
        409,
        'CASH_VAULT_DAY_NOT_OPEN',
        'Esta bóveda no tiene un día abierto que cerrar.'
      );
    }

    await assertEligibleVaultOperator(client,{tenantId:auth.tenantId,userId:auth.userId,branchId:data.branchId,
      vaultId:vault.id,operationalDate:day.businessDate,isTenantOwner:isOwner(req),hasManagePermission:can(req,'cash.vault.manage')});

    /*
     * No se cierra la bóveda mientras el efectivo todavía se pueda mover.
     *
     * Una caja abierta, un traspaso en camino, una entrega sin confirmar o una
     * diferencia sin resolver significan que el saldo final aún no es final.
     * Se dice cuál es el pendiente: «hay pendientes» obliga a buscarlos a mano.
     */
    const blockers = await repository.closingBlockers(
      client, auth.tenantId, day.branch_id, vault.id
    );
    const pendientes = [
      blockers.openSessions && `${blockers.openSessions} jornada(s) de caja sin cerrar`,
      blockers.openCustodies && `${blockers.openCustodies} custodia(s) de oficial sin cerrar`,
      blockers.pendingDeliveries && `${blockers.pendingDeliveries} entrega(s) sin confirmar`,
      blockers.pendingTransfers && `${blockers.pendingTransfers} transferencia(s) en curso`,
      blockers.openDifferences && `${blockers.openDifferences} diferencia(s) sin resolver`
    ].filter(Boolean) as string[];
    if (pendientes.length) {
      throw controlled(
        409,
        'CASH_VAULT_DAY_HAS_PENDING_WORK',
        `No se puede cerrar la bóveda: ${pendientes.join(', ')}.`,
        blockers
      );
    }

    const expectedTotal = await vaultRepository.vaultBalance(
      client, auth.tenantId, vault.id
    );
    const count = await buildCount(client, {
      tenantId: auth.tenantId,
      vaultId: vault.id,
      currency: vault.currency,
      declared: data.lines
    });
    const businessDate = day.businessDate as string;
    const differenceMinor = moneyToMinor(count.declaredTotal) - moneyToMinor(expectedTotal);

    const difference = await differencesService.openDifference(client, {
      tenantId: auth.tenantId,
      branchId: day.branch_id,
      origin: 'VAULT_CLOSURE',
      vaultId: vault.id,
      currency: vault.currency,
      expectedAmount: expectedTotal,
      declaredAmount: count.declaredTotal,
      operationalDate: businessDate,
      explanation: `Conteo de cierre de la bóveda del ${businessDate}. `
        + (data.notes || 'Sin observaciones.'),
      responsibleUserId: auth.userId,
      denominationLines: count.lines,
      actorId: auth.userId
    });

    const closed = await repository.closeVaultDay(client, {
      tenantId: auth.tenantId,
      vaultDayId: day.id,
      closingExpected: expectedTotal,
      closingDeclared: count.declaredTotal,
      closingDifference: minorToMoneyText(differenceMinor),
      closingDifferenceId: difference?.id ?? null,
      notes: data.notes || null,
      actorId: auth.userId
    });
    if (!closed) {
      throw controlled(
        409,
        'CASH_VAULT_DAY_NOT_OPEN',
        'Otra operación cerró este día mientras se contaba.'
      );
    }
    await repository.insertCountLines(client, {
      tenantId: auth.tenantId,
      vaultDayId: day.id,
      phase: 'CLOSING',
      currency: vault.currency,
      lines: count.lines
    });

    // Constancia contable del cierre, separada de cualquier movimiento: no
    // mueve dinero, deja fecha y cifra de lo que se dio por cerrado.
    await recordAccountingCheckpoint(client, {
      tenantId: auth.tenantId,
      operationType: 'VAULT_CLOSURE',
      sourceType: 'cash_vault_day',
      sourceId: day.id,
      branchId: day.branch_id,
      currency: vault.currency,
      amount: count.declaredTotal,
      operationalDate: businessDate,
      description: `Cierre de la bóveda del ${businessDate}.`,
      actorId: auth.userId
    });

    await audit(
      client, auth.tenantId, auth.userId, 'CASH_VAULT_DAY_CLOSED',
      'cash-vault-day', day.id,
      {
        branchId: day.branch_id,
        vaultId: vault.id,
        businessDate,
        closingExpected: expectedTotal,
        closingDeclared: count.declaredTotal,
        differenceId: difference?.id ?? null
      }
    );

    return {
      ...closed,
      closingExpected: money(closed.closingExpected),
      closingDeclared: money(closed.closingDeclared),
      closingDifference: money(closed.closingDifference),
      balanced: !difference,
      difference
    };
  });
}

export async function vaultDayDetail(req: Request) {
  const auth = authOf(req);
  const vaultId = String(req.params.vaultId);
  return repository.cashVaultDayRepository.withTenant(auth.tenantId, async (client) => {
    const vault = await vaultRepository.vaultById(client, auth.tenantId, vaultId);
    if (!vault) {
      throw controlled(404, 'CASH_VAULT_NOT_FOUND', 'Bóveda no encontrada.');
    }
    assertAuthorizedBranch(req, vault.branch_id);
    const current = await repository.currentVaultDay(client, auth.tenantId, vaultId);
    const previous = await repository.lastClosedVaultDay(client, auth.tenantId, vaultId);
    const inventory = await vaultRepository.vaultInventory(client, auth.tenantId, vaultId);
    const balance = await vaultRepository.vaultBalance(client, auth.tenantId, vaultId);
    return {
      vaultId,
      branchId: vault.branch_id,
      currency: vault.currency,
      balance: money(balance),
      /*
       * El inventario se devuelve para que la pantalla pueda listar las
       * denominaciones a contar, nunca sus cantidades esperadas: eso lo sabe
       * el servidor y decirlo convertiría el conteo a ciegas en un dictado.
       */
      denominations: inventory.map((row) => ({
        denominationId: row.denominationId,
        faceValue: money(row.faceValue),
        kind: row.kind
      })),
      currentDay: current
        ? {
            id: current.id,
            businessDate: current.businessDate,
            status: current.status,
            openingExpected: money(current.opening_expected),
            openingDeclared: money(current.opening_declared),
            openingDifference: money(current.opening_difference),
            openedAt: current.opened_at,
            lines: await repository.countLines(client, auth.tenantId, current.id)
          }
        : null,
      lastClosedDay: previous
        ? {
            id: previous.id,
            businessDate: previous.businessDate,
            closingDeclared: money(previous.closing_declared),
            closingDifference: money(previous.closing_difference),
            closedAt: previous.closed_at
          }
        : null
    };
  });
}

/**
 * Ninguna operación mueve efectivo de una bóveda cuyo día no está abierto.
 *
 * Es lo que hace que la apertura signifique algo: si se pudiera fondear,
 * retirar o traspasar sin haber contado, el saldo de apertura declarado sería
 * una foto de un momento que nadie eligió.
 */
export async function assertVaultDayOpen(
  client: PoolClient,
  tenantId: string,
  vaultId: string,
  expectedBusinessDate?: string
): Promise<void> {
  const day = await repository.currentVaultDay(client, tenantId, vaultId);
  if (!day) {
    throw controlled(
      409,
      'CASH_VAULT_DAY_NOT_OPEN',
      'La bóveda no tiene el día abierto. Cuenta el efectivo de apertura antes '
        + 'de mover dinero.'
    );
  }
  if (expectedBusinessDate && day.businessDate !== expectedBusinessDate) {
    throw controlled(409, 'CASH_VAULT_DAY_STALE',
      `La bóveda sigue en el día ${day.businessDate}. Termina ese día antes de iniciar operaciones del ${expectedBusinessDate}.`);
  }
}
