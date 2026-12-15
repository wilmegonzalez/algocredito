import type { Request } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { minorToMoneyNumber, minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { audit, referenceNumber } from '../../shared/utils.js';
import * as repository from './cash-vault.repository.js';
import * as denominationRepository from './cash-denomination.repository.js';
import * as differencesService from './cash-differences.service.js';
import * as cashRepository from './cash.repository.js';
import * as officersRepository from './cash-officers.repository.js';
import * as limitsService from './cash-limits.service.js';
import {
  assertVaultHasDenominations,
  assertVaultLinesMatchAmount,
  resolveVaultTotal
} from './cash-vault-denominations.service.js';
import * as vaultDays from './cash-vault-day.repository.js';
import { assertVaultDayOpen } from './cash-vault-day.service.js';
import * as auditsService from './cash-audits.service.js';
import {
  recordAccountingCheckpoint,
  recordAccountingEvent
} from '../accounting/accounting-ledger.service.js';
import {
  custodyCloseSchema,
  custodyDecisionSchema,
  custodyPolicySchema,
  custodyReopenSchema,
  custodyReviewSchema,
  cashVaultCountSchema,
  denominationLineSchema,
  openCustodySchema,
  vaultFundInSchema,
  vaultWithdrawalSchema
} from './cash.schemas.js';
import { z } from 'zod';
import { assertBusinessDayOpen, assertCashModuleEnabled } from './cash-guards.js';
import { assertEligibleVaultOperator, isEligibleCashParticipant } from './cash-operational-eligibility.js';

function controlled(status: number, code: string, message: string, details?: Record<string, unknown>) {
  return { status, code, message, ...(details ? { details } : {}) };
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

function applyPercent(amountText: string, percentText: string): string {
  const amountMinor = moneyToMinor(amountText);
  const percentCenti = BigInt(Math.round(Number(percentText) * 100));
  const allocatedMinor = (amountMinor * percentCenti) / 10000n;
  return minorToMoneyText(allocatedMinor);
}

const closureSubmitSchema = z.object({
  declaredTotal: z.coerce.number().min(0).max(999_999_999),
  denominationLines: z.array(denominationLineSchema).max(30).default([]),
  observations: z.string().trim().max(1000).optional().default('')
}).strict();

export async function getPolicy(req: Request) {
  const auth = authOf(req);
  return repository.cashVaultRepository.withTenant(auth.tenantId, (client) =>
    repository.currentCustodyPolicy(client, auth.tenantId)
  );
}

export async function getPolicyHistory(req: Request) {
  const auth = authOf(req);
  return repository.cashVaultRepository.withTenant(auth.tenantId, (client) =>
    repository.custodyPolicyHistory(client, auth.tenantId)
  );
}

export async function updatePolicy(req: Request) {
  const auth = authOf(req);
  const data = custodyPolicySchema.parse(req.body);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const previous = await repository.currentCustodyPolicy(client, auth.tenantId);
    const current = await repository.updateCustodyPolicy(client, {
      tenantId: auth.tenantId,
      officerAllocationPercent: data.officerAllocationPercent,
      reason: data.reason,
      actorId: auth.userId
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_CUSTODY_POLICY_UPDATED',
      'cash-custody-policy', current.id,
      { previous, current, reason: data.reason }
    );
    return current;
  });
}

export async function listVaults(req: Request) {
  const auth = authOf(req);
  const context = branchContextOf(req);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    const vaults = await repository.vaultsForBranch(client, auth.tenantId, context.branchId);
    const results = [];
    const date = await cashRepository.operationalDate(client, auth.tenantId);
    for (const vault of vaults) {
      const balance = await repository.vaultBalance(client, auth.tenantId, vault.id);
      const custody = await repository.activeCustodyForVault(client, auth.tenantId, vault.id);
      const openDay = await vaultDays.currentVaultDay(client, auth.tenantId, vault.id);
      const closedToday = !openDay && await vaultDays.vaultDayByDate(client, auth.tenantId, vault.id, date);
      const closingBlockers = openDay ? await vaultDays.closingBlockers(client, auth.tenantId, vault.branchId, vault.id) : null;
      const actorAssigned = isOwner(req) || ((await officersRepository.activeOfficerForVault(client, auth.tenantId, vault.id, date)).includes(auth.userId)
        && await isEligibleCashParticipant(client, auth.tenantId, date, 'CASH_OFFICER', auth.userId, vault.branchId));
      results.push({
        ...vault,
        canOpenCustodyForActor: actorAssigned,
        dayStatus: openDay ? 'OPEN' : closedToday ? 'CLOSED' : 'NOT_OPEN',
        dayDate: openDay?.businessDate ?? date,
        closingBlockers,
        balance: money(balance),
        activeCustodyId: custody?.id ?? null
      });
    }
    return results;
  });
}

export async function fundVault(req: Request) {
  const auth = authOf(req);
  const data = vaultFundInSchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const vault = await repository.ensureVault(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      currency: data.currency,
      actorId: auth.userId
    });
    await repository.vaultById(client, auth.tenantId, vault.id, true);
    const workDate = await cashRepository.operationalDate(client, auth.tenantId);
    await assertEligibleVaultOperator(client,{tenantId:auth.tenantId,userId:auth.userId,branchId:data.branchId,
      vaultId:vault.id,operationalDate:workDate,isTenantOwner:isOwner(req),hasManagePermission:can(req,'cash.vault.manage')});
    await assertVaultDayOpen(client, auth.tenantId, vault.id, workDate);
    await auditsService.assertNoOpenAudit(client, {
      tenantId: auth.tenantId, vaultId: vault.id
    });
    const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
    const { approvedExceptionId } = await limitsService.assertWithinLimits(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      vaultId: vault.id,
      subjectUserId: auth.userId,
      currency: data.currency,
      operationType: 'VAULT_FUND',
      amount: String(data.amount),
      operationalDate,
      exceptionRequestId: data.limitExceptionId ?? null
    });
    // Los billetes que entran son la prueba del importe: si no suman lo
    // declarado, no entra nada.
    await assertVaultLinesMatchAmount(
      client, data.currency, data.amount, data.lines
    );
    const movement = await repository.createVaultMovement(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      vaultId: vault.id,
      currency: data.currency,
      movementType: 'FUND_IN',
      direction: 'INFLOW',
      amount: data.amount,
      operationalDate,
      reason: data.reason,
      sourceType: 'VAULT_FUNDING',
      lines: data.lines,
      actorId: auth.userId,
      idempotencyKey: data.idempotencyKey
    });
    await limitsService.consumeException(client, {
      tenantId: auth.tenantId,
      exceptionRequestId: approvedExceptionId,
      operationType: 'VAULT_FUND',
      operationId: movement.id,
      actorId: auth.userId,
      branchId: data.branchId
    });
    await recordAccountingEvent(client, {
      tenantId: auth.tenantId,
      operationType: 'VAULT_FUNDING',
      sourceType: 'cash_vault_movement',
      sourceId: movement.id,
      branchId: data.branchId,
      currency: data.currency,
      amount: String(data.amount),
      operationalDate,
      description: `Fondeo de bóveda: ${data.reason}`,
      actorId: auth.userId
    });
    const balance = await repository.vaultBalance(client, auth.tenantId, vault.id);
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_VAULT_FUNDED',
      'cash-vault', vault.id,
      { branchId: data.branchId, currency: data.currency, amount: data.amount, balanceAfter: balance }
    );
    return { ...movement, amount: money(movement.amount), balance: money(balance) };
  });
}

export async function withdrawVault(req: Request) {
  const auth = authOf(req);
  const data = vaultWithdrawalSchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const vault = await repository.ensureVault(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      currency: data.currency,
      actorId: auth.userId
    });
    await repository.vaultById(client, auth.tenantId, vault.id, true);
    const workDate = await cashRepository.operationalDate(client, auth.tenantId);
    await assertEligibleVaultOperator(client,{tenantId:auth.tenantId,userId:auth.userId,branchId:data.branchId,
      vaultId:vault.id,operationalDate:workDate,isTenantOwner:isOwner(req),hasManagePermission:can(req,'cash.vault.manage')});
    await assertVaultDayOpen(client, auth.tenantId, vault.id, workDate);
    await auditsService.assertNoOpenAudit(client, {
      tenantId: auth.tenantId, vaultId: vault.id
    });
    const balance = await repository.vaultBalance(client, auth.tenantId, vault.id);
    if (moneyToMinor(balance) < moneyToMinor(String(data.amount))) {
      throw controlled(422, 'CASH_VAULT_INSUFFICIENT_BALANCE', 'La bóveda no tiene saldo suficiente para este retiro.');
    }
    const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
    const { approvedExceptionId } = await limitsService.assertWithinLimits(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      vaultId: vault.id,
      subjectUserId: auth.userId,
      currency: data.currency,
      operationType: 'VAULT_WITHDRAWAL',
      amount: String(data.amount),
      operationalDate,
      exceptionRequestId: data.limitExceptionId ?? null
    });
    // Salir exige dos cosas: que el desglose sume el importe y que esos
    // billetes estén de verdad dentro. La bóveda ya está bloqueada arriba, de
    // modo que dos retiros simultáneos no pueden llevarse las mismas unidades.
    await assertVaultLinesMatchAmount(
      client, data.currency, data.amount, data.lines
    );
    await assertVaultHasDenominations(
      client, auth.tenantId, vault.id, data.lines
    );
    const movement = await repository.createVaultMovement(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      vaultId: vault.id,
      currency: data.currency,
      movementType: 'WITHDRAWAL',
      direction: 'OUTFLOW',
      amount: data.amount,
      operationalDate,
      reason: data.reason,
      sourceType: 'VAULT_WITHDRAWAL',
      lines: data.lines,
      actorId: auth.userId,
      idempotencyKey: data.idempotencyKey
    });
    await limitsService.consumeException(client, {
      tenantId: auth.tenantId,
      exceptionRequestId: approvedExceptionId,
      operationType: 'VAULT_WITHDRAWAL',
      operationId: movement.id,
      actorId: auth.userId,
      branchId: data.branchId
    });
    await recordAccountingEvent(client, {
      tenantId: auth.tenantId,
      operationType: 'VAULT_WITHDRAWAL',
      sourceType: 'cash_vault_movement',
      sourceId: movement.id,
      branchId: data.branchId,
      currency: data.currency,
      amount: String(data.amount),
      operationalDate,
      description: `Retiro de bóveda: ${data.reason}`,
      actorId: auth.userId
    });
    const balanceAfter = await repository.vaultBalance(client, auth.tenantId, vault.id);
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_VAULT_WITHDRAWAL',
      'cash-vault', vault.id,
      { branchId: data.branchId, currency: data.currency, amount: data.amount, balanceAfter }
    );
    return { ...movement, amount: money(movement.amount), balance: money(balanceAfter) };
  });
}

export async function vaultDetail(req: Request) {
  const auth = authOf(req);
  const vaultId = uuid.parse(req.params.vaultId);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    const vault = await repository.vaultById(client, auth.tenantId, vaultId);
    if (!vault) throw controlled(404, 'CASH_VAULT_NOT_FOUND', 'Bóveda no encontrada.');
    assertAuthorizedBranch(req, vault.branch_id);
    const balance = await repository.vaultBalance(client, auth.tenantId, vaultId);
    const movements = await repository.vaultMovements(client, auth.tenantId, vaultId);
    const custody = await repository.activeCustodyForVault(client, auth.tenantId, vaultId);
    return {
      id: vault.id,
      branchId: vault.branch_id,
      branchName: vault.branch_name,
      currency: vault.currency,
      status: vault.status,
      balance: money(balance),
      activeCustodyId: custody?.id ?? null,
      movements: movements.map((movement: any) => ({
        ...movement,
        amount: money(movement.amount)
      }))
    };
  });
}

export async function openCustody(req: Request) {
  const auth = authOf(req);
  const data = openCustodySchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const vault = await repository.ensureVault(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      currency: data.currency,
      actorId: auth.userId
    });
    await repository.vaultById(client, auth.tenantId, vault.id, true);
    await assertVaultDayOpen(client, auth.tenantId, vault.id, await cashRepository.operationalDate(client, auth.tenantId));
    await auditsService.assertNoOpenAudit(client, {
      tenantId: auth.tenantId, vaultId: vault.id, custodianUserId: auth.userId
    });
    const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
    // La condición de Oficial de caja es la asignación operativa activa en
    // cash_officer_assignments, nunca el rol/permiso: solo un oficial con
    // asignación vigente en esta bóveda puede abrir custodia en ella.
    if (!isOwner(req)) {
      const eligibleOfficers = await officersRepository.activeOfficerForVault(
        client, auth.tenantId, vault.id, operationalDate
      );
      if (!eligibleOfficers.includes(auth.userId) || !await isEligibleCashParticipant(client, auth.tenantId, operationalDate, 'CASH_OFFICER', auth.userId, data.branchId)) {
        throw controlled(
          403,
          'CASH_OFFICER_VAULT_ASSIGNMENT_REQUIRED',
          'Solo un oficial de caja con asignación activa en esta bóveda puede abrir custodia.'
        );
      }
    }
    const existingForVault = await repository.activeCustodyForVault(client, auth.tenantId, vault.id);
    if (existingForVault) {
      throw controlled(409, 'CASH_CUSTODY_ALREADY_OPEN', 'Esta bóveda ya tiene una custodia activa.');
    }
    const existingForOfficer = await repository.activeCustodyForOfficer(
      client, auth.tenantId, auth.userId, data.currency
    );
    if (existingForOfficer) {
      throw controlled(409, 'CASH_CUSTODY_OFFICER_ALREADY_OPEN', 'Ya tienes una custodia activa en esta moneda.');
    }
    const unfinished = await client.query(
      `SELECT id FROM cash_officer_custodies
        WHERE tenant_id=$1 AND (vault_id=$2 OR (officer_user_id=$3 AND currency=$4))
          AND status NOT IN ('CLOSED','CANCELLED') LIMIT 1`,
      [auth.tenantId, vault.id, auth.userId, data.currency]);
    if (unfinished.rows.length) {
      throw controlled(409, 'CASH_CUSTODY_ALREADY_OPEN',
        'Existe una custodia pendiente de terminar. Revísala o reábrela antes de abrir otra.');
    }
    const policy = await repository.currentCustodyPolicy(client, auth.tenantId);
    if (!policy) {
      throw controlled(422, 'CASH_CUSTODY_POLICY_MISSING', 'No existe una política de custodia vigente.');
    }
    const balance = await repository.vaultBalance(client, auth.tenantId, vault.id);
    if (moneyToMinor(balance) <= 0n) {
      throw controlled(422, 'CASH_VAULT_EMPTY', 'La bóveda no tiene saldo disponible para abrir una custodia.');
    }
    /*
     * El porcentaje de la política es un tope, no una cifra exacta.
     *
     * El oficial declara qué billetes se lleva y esa suma es lo asignado,
     * siempre que no pase del máximo. Tenía que ser así desde que la bóveda
     * lleva inventario: el 60 % de una bóveda con RD$ 1,000,001 son
     * RD$ 600,000.60 y no hay forma física de llevarse sesenta centavos.
     */
    const maximo = applyPercent(balance, policy.officerAllocationPercent);
    const allocatedMinor = await resolveVaultTotal(
      client, data.currency, data.lines
    );
    if (allocatedMinor > moneyToMinor(maximo)) {
      throw controlled(
        422,
        'CASH_CUSTODY_ALLOCATION_ABOVE_POLICY',
        `La política de custodia permite hasta ${maximo} en esta bóveda y el `
          + 'desglose declarado supera ese tope.'
      );
    }
    await assertVaultHasDenominations(
      client, auth.tenantId, vault.id, data.lines
    );
    const allocated = minorToMoneyText(allocatedMinor);
    // La custodia se contrasta contra dos topes: el monto que se asigna en
    // este acto y el efectivo total que quedaría bajo custodia del oficial.
    const { approvedExceptionId } = await limitsService.assertWithinLimits(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      vaultId: vault.id,
      subjectUserId: auth.userId,
      currency: data.currency,
      operationType: 'CUSTODY_OPEN',
      amount: allocated,
      operationalDate,
      exceptionRequestId: data.limitExceptionId ?? null,
      custodyCashAfter: allocated
    });
    const custodyCode = referenceNumber('CUS');
    const custody = await repository.createCustody(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      vaultId: vault.id,
      officerUserId: auth.userId,
      currency: data.currency,
      operationalDate,
      custodyCode,
      policyVersionId: policy.id,
      vaultBalanceAtOpen: balance,
      allocationPercent: policy.officerAllocationPercent,
      allocatedAmount: allocated,
      openedBy: auth.userId,
      idempotencyKey: data.idempotencyKey
    });
    await limitsService.consumeException(client, {
      tenantId: auth.tenantId,
      exceptionRequestId: approvedExceptionId,
      operationType: 'CUSTODY_OPEN',
      operationId: custody.id,
      actorId: auth.userId,
      branchId: data.branchId
    });
    const allocationMovement = await repository.createVaultMovement(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      vaultId: vault.id,
      currency: data.currency,
      movementType: 'ALLOCATE_TO_OFFICER',
      direction: 'OUTFLOW',
      amount: allocated,
      operationalDate,
      reason: `Asignación de custodia ${custodyCode} (hasta ${policy.officerAllocationPercent}% de la bóveda).`,
      relatedCustodyId: custody.id,
      sourceType: 'OFFICER_ALLOCATION',
      sourceId: custody.id,
      lines: data.lines,
      actorId: auth.userId,
      idempotencyKey: data.idempotencyKey
    });
    // Los billetes que salen de la bóveda entran al libro del oficial.
    await denominationRepository.recordOfficerDenominationMovements(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      custodyId: custody.id,
      officerUserId: auth.userId,
      currency: data.currency,
      direction: 'IN',
      sourceType: 'OFFICER_ALLOCATION',
      sourceId: custody.id,
      operationalDate,
      actorId: auth.userId,
      lines: data.lines
    });
    await recordAccountingEvent(client, {
      tenantId: auth.tenantId,
      operationType: 'OFFICER_FUNDING',
      sourceType: 'cash_vault_movement',
      sourceId: allocationMovement.id,
      branchId: data.branchId,
      currency: data.currency,
      amount: allocated,
      operationalDate,
      description: `Entrega de fondos al oficial: custodia ${custodyCode}.`,
      actorId: auth.userId
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_CUSTODY_OPENED',
      'cash-officer-custody', custody.id,
      {
        branchId: data.branchId, vaultId: vault.id, currency: data.currency,
        vaultBalanceAtOpen: balance, allocationPercent: policy.officerAllocationPercent,
        allocatedAmount: allocated, policyVersionId: policy.id
      }
    );
    return {
      ...custody,
      vaultBalanceAtOpen: money(custody.vaultBalanceAtOpen),
      allocatedAmount: money(custody.allocatedAmount)
    };
  });
}

function publicCustody(row: any) {
  if (!row) return row;
  return {
    id: row.id,
    branchId: row.branch_id,
    branchName: row.branch_name,
    vaultId: row.vault_id,
    officerUserId: row.officer_user_id,
    officerName: row.officer_name,
    currency: row.currency,
    operationalDate: String(row.operational_date).slice(0, 10),
    custodyCode: row.custody_code,
    vaultBalanceAtOpen: minorToMoneyNumber(moneyToMinor(String(row.vault_balance_at_open))),
    allocationPercent: Number(row.allocation_percent),
    allocatedAmount: minorToMoneyNumber(moneyToMinor(String(row.allocated_amount))),
    status: row.status,
    openedAt: row.opened_at,
    submittedAt: row.submitted_at,
    reviewedAt: row.reviewed_at,
    closedAt: row.closed_at,
    closingReason: row.closing_reason,
    rejectionReason: row.rejection_reason,
    reopenedAt: row.reopened_at,
    reopenReason: row.reopen_reason
  };
}

export async function listCustodies(req: Request) {
  const auth = authOf(req);
  const context = branchContextOf(req);
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
  const onlyMine = !can(req, 'cash.custody.review');
  return repository.cashVaultRepository.withTenant(auth.tenantId, (client) =>
    repository.listCustodies(client, {
      tenantId: auth.tenantId,
      branchId: context.branchId,
      status,
      officerUserId: onlyMine ? auth.userId : null
    })
  );
}

function assertCustodyVisible(req: Request, custody: any) {
  if (!custody) throw controlled(404, 'CASH_CUSTODY_NOT_FOUND', 'Custodia no encontrada.');
  assertAuthorizedBranch(req, custody.branch_id);
  if (
    !isOwner(req)
    && !can(req, 'cash.custody.review')
    && custody.officer_user_id !== authOf(req).userId
  ) {
    throw controlled(403, 'CASH_CUSTODY_ACCESS_DENIED', 'No tienes permiso para consultar esta custodia.');
  }
}

async function custodyCloseBlockers(client: any, tenantId: string, custody: any) {
  const sessions = await client.query(
    `SELECT s.id, s.status, s.operational_date::text AS "operationalDate",
            r.name AS "registerName", u.name AS "cashierName"
       FROM cash_sessions s
       JOIN cash_registers r ON r.tenant_id=s.tenant_id AND r.id=s.cash_register_id
       JOIN users u ON u.id=s.responsible_user_id
      WHERE s.tenant_id=$1 AND r.branch_id=$2 AND s.currency=$3
        AND s.status NOT IN ('CLOSED','CANCELLED')
        AND (
          EXISTS (SELECT 1 FROM cash_fund_deliveries d
            WHERE d.tenant_id=s.tenant_id AND d.cash_session_id=s.id AND d.custody_id=$4)
          OR EXISTS (SELECT 1 FROM cash_register_assignments a
            WHERE a.tenant_id=s.tenant_id AND a.cash_register_id=s.cash_register_id
              AND a.cashier_user_id=s.responsible_user_id AND a.vault_id=$5
              AND a.effective_from<=s.operational_date
              AND (a.effective_until IS NULL OR a.effective_until>=s.operational_date))
        )
      ORDER BY s.operational_date, r.name`, [tenantId, custody.branch_id, custody.currency, custody.id, custody.vault_id]);
  const deliveries = await client.query(
    `SELECT count(*)::int AS count FROM cash_fund_deliveries
      WHERE tenant_id=$1 AND custody_id=$2 AND status='PENDING_CONFIRMATION'`, [tenantId, custody.id]);
  const transfers = await client.query(
    `SELECT count(*)::int AS count FROM cash_transfers WHERE tenant_id=$1 AND custody_id=$2
        AND (status IN ('REQUESTED','APPROVED','DISPATCHED')
          OR (status='REJECTED' AND dispatched_at IS NOT NULL AND reversed_at IS NULL))`, [tenantId, custody.id]);
  return { sessions: sessions.rows, openSessions: sessions.rows.length,
    pendingDeliveries: Number(deliveries.rows[0].count), pendingTransfers: Number(transfers.rows[0].count) };
}

function assertCustodyCloseReady(blockers: Awaited<ReturnType<typeof custodyCloseBlockers>>) {
  if (blockers.openSessions) throw controlled(409, 'CASH_CUSTODY_CASHIERS_PENDING',
    'Primero termina las jornadas de caja y confirma sus devoluciones. La custodia debe permanecer abierta.', blockers);
  if (blockers.pendingDeliveries) throw controlled(409, 'CASH_CUSTODY_DELIVERIES_PENDING',
    'Confirma o resuelve las entregas pendientes antes de declarar la custodia.', blockers);
  if (blockers.pendingTransfers) throw controlled(409, 'CASH_CUSTODY_TRANSFERS_PENDING',
    'Resuelve las transferencias pendientes antes de declarar la custodia.', blockers);
}

export async function custodyDetail(req: Request) {
  const auth = authOf(req);
  const custodyId = uuid.parse(req.params.custodyId);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    const custody = await repository.custodyById(client, auth.tenantId, custodyId);
    assertCustodyVisible(req, custody);
    const available = await repository.custodyAvailableCash(client, auth.tenantId, custodyId);
    const closures = await repository.custodyClosureDetail(client, auth.tenantId, custodyId);
    const blockers = await custodyCloseBlockers(client, auth.tenantId, custody);
    return {
      blockers,
      custody: publicCustody(custody),
      available: {
        allocatedAmount: money(available.allocatedAmount),
        deliveredOrPending: money(available.deliveredOrPending),
        pendingConfirmation: money(available.pendingConfirmation),
        returnedByCashiers: money(available.returnedByCashiers),
        remainingCash: money(available.remainingCash)
      },
      closures: closures.map((closure: any) => ({
        ...closure,
        expectedTotal: money(closure.expectedTotal),
        declaredTotal: money(closure.declaredTotal),
        differenceTotal: money(closure.differenceTotal)
      }))
    };
  });
}

export async function submitCustodyClosure(req: Request) {
  const auth = authOf(req);
  const custodyId = uuid.parse(req.params.custodyId);
  const data = closureSubmitSchema.parse(req.body);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const custody = await repository.custodyById(client, auth.tenantId, custodyId, true);
    assertCustodyVisible(req, custody);
    if (custody.officer_user_id !== auth.userId && !isOwner(req)) {
      throw controlled(403, 'CASH_CUSTODY_OPERATION_DENIED', 'Solo el oficial responsable puede enviar este cuadre.');
    }
    if (!['OPEN', 'REOPENED'].includes(custody.status)) {
      throw controlled(409, 'CASH_CUSTODY_NOT_OPERABLE', 'Esta custodia ya fue enviada o cerrada.');
    }
    await auditsService.assertNoAuditBlocksClosure(client, {
      tenantId: auth.tenantId, closure: 'CUSTODY', branchId: custody.branch_id,
      currency: custody.currency, vaultId: custody.vault_id, officerUserId: custody.officer_user_id
    });
    assertCustodyCloseReady(await custodyCloseBlockers(client, auth.tenantId, custody));
    const available = await repository.custodyAvailableCash(client, auth.tenantId, custodyId);
    const expectedTotal = available.remainingCash;
    const declaredTotal = minorToMoneyText(moneyToMinor(String(data.declaredTotal)));
    const differenceTotal = minorToMoneyText(moneyToMinor(declaredTotal) - moneyToMinor(expectedTotal));
    /*
     * Conteo a ciegas del oficial.
     *
     * Lo esperado por denominación sale de su libro de billetes —lo que la
     * bóveda le asignó, lo que entregó y le devolvieron, lo que traspasó—,
     * no de lo que declara ahora. Cada denominación con saldo en el libro
     * aparece aunque la omita, y el desglose declarado tiene que sumar el
     * total declarado.
     */
    if (!data.denominationLines.length && moneyToMinor(declaredTotal) !== 0n) {
      throw controlled(422, 'CASH_DENOMINATION_REQUIRED', 'Declara las denominaciones físicas del efectivo bajo tu custodia.');
    }
    const inventory = await denominationRepository.officerInventory(client, auth.tenantId, custodyId);
    const expectedById = new Map(inventory.map((row) => [row.denominationId, row.expectedQuantity]));
    const declaredById = new Map(data.denominationLines.map((line) => [line.denominationId, line.quantity]));
    const ids = [...new Set([...expectedById.keys(), ...declaredById.keys()])];
    const denominations = await denominationRepository.denominationsByIds(client, ids);
    let declaredMinor = 0n;
    const lines = ids.map((denominationId) => {
      const denomination = denominations.find((row) => row.id === denominationId);
      if (!denomination || denomination.currency !== custody.currency) {
        throw controlled(422, 'CASH_DENOMINATION_INVALID', 'Una denominación declarada no corresponde a la moneda de la custodia.');
      }
      const declaredQuantity = declaredById.get(denominationId) ?? 0;
      const expectedQuantity = expectedById.get(denominationId) ?? 0;
      declaredMinor += BigInt(declaredQuantity) * moneyToMinor(denomination.faceValue);
      return {
        denominationId,
        currency: denomination.currency,
        expectedQuantity,
        declaredQuantity,
        differenceQuantity: declaredQuantity - expectedQuantity
      };
    });
    if (declaredMinor !== moneyToMinor(declaredTotal)) {
      throw controlled(422, 'CASH_DENOMINATION_SUM_MISMATCH', 'La suma de las denominaciones no coincide con el total declarado.');
    }
    const closure = await repository.createCustodyClosure(client, {
      tenantId: auth.tenantId,
      branchId: custody.branch_id,
      custodyId,
      actorId: auth.userId,
      expectedTotal,
      declaredTotal,
      differenceTotal,
      snapshot: { available, observations: data.observations ?? null },
      lines
    });
    // Una custodia que no cuadra abre su expediente de sobrante o faltante.
    // Nunca se ajusta el movimiento original para hacerla coincidir.
    const difference = await differencesService.openDifference(client, {
      tenantId: auth.tenantId,
      branchId: custody.branch_id,
      origin: 'OFFICER_CLOSURE',
      // La referencia del origen es la bóveda bajo custodia: closure_id
      // apunta a los cierres de jornada del cajero, no a los de custodia.
      // 124: el expediente conoce su custodia para compensar el libro del
      // oficial al cerrarse.
      vaultId: custody.vault_id,
      custodyId,
      currency: custody.currency,
      expectedAmount: expectedTotal,
      declaredAmount: declaredTotal,
      operationalDate: String(custody.operational_date).slice(0, 10),
      explanation: data.observations ?? 'Diferencia detectada al enviar el cuadre de la custodia.',
      responsibleUserId: custody.officer_user_id,
      denominationLines: lines.map((line) => ({
        denominationId: line.denominationId,
        expectedQuantity: line.expectedQuantity,
        declaredQuantity: line.declaredQuantity
      })),
      actorId: auth.userId
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_CUSTODY_SUBMITTED',
      'cash-officer-custody', custodyId,
      {
        branchId: custody.branch_id,
        closureId: closure.id,
        expectedTotal,
        declaredTotal,
        differenceTotal,
        differenceId: difference?.id ?? null
      }
    );
    return { ...closure, expectedTotal: money(closure.expectedTotal), declaredTotal: money(closure.declaredTotal), differenceTotal: money(closure.differenceTotal) };
  });
}

export async function reviewCustody(req: Request) {
  const auth = authOf(req);
  const custodyId = uuid.parse(req.params.custodyId);
  const data = custodyReviewSchema.parse(req.body);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const custody = await repository.custodyById(client, auth.tenantId, custodyId, true);
    assertCustodyVisible(req, custody);
    if (isOwner(req) && custody.officer_user_id === auth.userId) {
      throw controlled(409, 'CASH_CUSTODY_OWNER_DIRECT_CLOSE_REQUIRED', 'El propietario cierra su propia custodia directamente.');
    }
    if (custody.status !== 'SUBMITTED') {
      throw controlled(409, 'CASH_CUSTODY_NOT_SUBMITTED', 'La custodia no está pendiente de revisión.');
    }
    if (!isOwner(req) && custody.officer_user_id === auth.userId) {
      throw controlled(403, 'CASH_CUSTODY_SELF_REVIEW_DENIED', 'No puedes revisar tu propio cuadre.');
    }
    const closure = await repository.currentCustodyClosureForUpdate(client, auth.tenantId, custodyId);
    const current = await repository.markCustodyUnderReview(client, {
      tenantId: auth.tenantId, custodyId, closureId: closure.id, actorId: auth.userId, reason: data.reason
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_CUSTODY_UNDER_REVIEW',
      'cash-officer-custody', custodyId, { branchId: custody.branch_id, closureId: closure.id, reason: data.reason }
    );
    return current;
  });
}

export async function decideCustody(req: Request) {
  const auth = authOf(req);
  const custodyId = uuid.parse(req.params.custodyId);
  const data = custodyDecisionSchema.parse(req.body);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const custody = await repository.custodyById(client, auth.tenantId, custodyId, true);
    assertCustodyVisible(req, custody);
    if (isOwner(req) && custody.officer_user_id === auth.userId) {
      throw controlled(409, 'CASH_CUSTODY_OWNER_DIRECT_CLOSE_REQUIRED', 'El propietario cierra su propia custodia directamente.');
    }
    if (!['SUBMITTED', 'UNDER_REVIEW'].includes(custody.status)) {
      throw controlled(409, 'CASH_CUSTODY_NOT_REVIEWABLE', 'La custodia no está disponible para decisión.');
    }
    if (custody.officer_user_id === auth.userId) {
      throw controlled(403, 'CASH_CUSTODY_SELF_APPROVAL_DENIED', 'No puedes aprobar tu propio cuadre.');
    }
    const closure = await repository.currentCustodyClosureForUpdate(client, auth.tenantId, custodyId);
    if (
      data.decision === 'APPROVE'
      && closure.difference_total !== '0.00'
      && Number(closure.difference_total) !== 0
      && !data.allowDifferenceException
    ) {
      throw controlled(409, 'CASH_CUSTODY_DIFFERENCE_PENDING', 'Existe una diferencia pendiente. Resuélvela o apruébala como excepción.');
    }
    if (data.allowDifferenceException && !can(req, 'cash.reconciliation.approve-exception')) {
      throw controlled(403, 'CASH_CUSTODY_EXCEPTION_DENIED', 'No tienes permiso para aprobar diferencias como excepción.');
    }
    const current = await repository.decideCustodyClosure(client, {
      tenantId: auth.tenantId, custodyId, closureId: closure.id, actorId: auth.userId,
      decision: data.decision, reason: data.reason
    });
    await audit(
      client, auth.tenantId, auth.userId,
      data.decision === 'APPROVE' ? 'CASH_CUSTODY_APPROVED' : 'CASH_CUSTODY_REJECTED',
      'cash-officer-custody', custodyId,
      { branchId: custody.branch_id, closureId: closure.id, reason: data.reason, differenceException: data.allowDifferenceException }
    );
    return current;
  });
}

export async function closeCustody(req: Request) {
  const auth = authOf(req);
  const custodyId = uuid.parse(req.params.custodyId);
  const data = custodyCloseSchema.parse(req.body);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const custody = await repository.custodyById(client, auth.tenantId, custodyId, true);
    assertCustodyVisible(req, custody);
    await auditsService.assertNoAuditBlocksClosure(client, {
      tenantId: auth.tenantId, closure: 'CUSTODY', branchId: custody.branch_id,
      currency: custody.currency, vaultId: custody.vault_id, officerUserId: custody.officer_user_id
    });

    assertCustodyCloseReady(await custodyCloseBlockers(client, auth.tenantId, custody));

    const directOwnerClose = isOwner(req)
      && custody.officer_user_id === auth.userId
      && ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED'].includes(custody.status);
    if (directOwnerClose) {
      const closure = await repository.currentCustodyClosureForUpdate(client, auth.tenantId, custodyId);
      if (!closure) {
        throw controlled(409, 'CASH_CUSTODY_CLOSURE_NOT_FOUND', 'La custodia no tiene una declaración de cierre.');
      }
      const current = await repository.closeCustodyDirect(client, {
        tenantId: auth.tenantId, custodyId, closureId: closure.id, reason: data.reason
      });
      await returnRemainderToVault(client, auth, custody, closure);
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_CUSTODY_OWNER_DIRECT_CLOSED',
        'cash-officer-custody', custodyId, { branchId: custody.branch_id, closureId: closure.id, workflow: 'DIRECT_OWNER_CLOSE', reason: data.reason }
      );
      return current;
    }
    if (custody.status !== 'APPROVED') {
      throw controlled(409, 'CASH_CUSTODY_NOT_APPROVED', 'La custodia debe estar aprobada antes del cierre definitivo.');
    }
    const closure = await repository.currentCustodyClosureForUpdate(client, auth.tenantId, custodyId);
    const current = await repository.closeCustody(client, { tenantId: auth.tenantId, custodyId, reason: data.reason });
    await returnRemainderToVault(client, auth, custody, closure);
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_CUSTODY_CLOSED',
      'cash-officer-custody', custodyId, { branchId: custody.branch_id, reason: data.reason }
    );
    return current;
  });
}

async function returnRemainderToVault(client: any, auth: { tenantId: string; userId: string }, custody: any, closure: any) {
  const declared = String(closure.declared_total ?? '0');
  const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
  if (moneyToMinor(declared) > 0n) {
    /*
     * Los billetes que vuelven son los que el oficial declaró al cerrar.
     *
     * No hay que pedirlos otra vez ni dejar que los reescriba: ya los contó al
     * enviar el cuadre, y ese conteo es la prueba. Si la suma del desglose no
     * coincidiera con el total declarado, el disparador diferido aborta el
     * cierre entero en vez de dejar la bóveda con un saldo que sus billetes no
     * respaldan.
     */
    const lines = await repository.custodyClosureLines(
      client, auth.tenantId, closure.id
    );
    await assertVaultLinesMatchAmount(
      client, custody.currency, declared, lines
    );
    await denominationRepository.recordOfficerDenominationMovements(client, {
      tenantId: auth.tenantId,
      branchId: custody.branch_id,
      custodyId: custody.id,
      officerUserId: custody.officer_user_id,
      currency: custody.currency,
      direction: 'OUT',
      sourceType: 'OFFICER_RETURN',
      sourceId: closure.id,
      operationalDate,
      actorId: auth.userId,
      lines
    });
    const movement = await repository.createVaultMovement(client, {
      tenantId: auth.tenantId,
      branchId: custody.branch_id,
      vaultId: custody.vault_id,
      currency: custody.currency,
      movementType: 'RETURN_FROM_OFFICER',
      direction: 'INFLOW',
      amount: declared,
      operationalDate,
      reason: `Devolución del efectivo declarado en el cierre de la custodia ${custody.custody_code}.`,
      relatedCustodyId: custody.id,
      sourceType: 'OFFICER_RETURN',
      sourceId: custody.id,
      lines,
      actorId: auth.userId,
      idempotencyKey: closure.id
    });
    await recordAccountingEvent(client, {
      tenantId: auth.tenantId,
      operationType: 'OFFICER_FUND_RETURN',
      sourceType: 'cash_vault_movement',
      sourceId: movement.id,
      branchId: custody.branch_id,
      currency: custody.currency,
      amount: declared,
      operationalDate,
      description: `Devolución del oficial a bóveda: custodia ${custody.custody_code}.`,
      actorId: auth.userId
    });
  }
  // El cierre de la custodia queda como constancia auditable, además y por
  // separado de la devolución de efectivo que acaba de contabilizarse.
  await recordAccountingCheckpoint(client, {
    tenantId: auth.tenantId,
    operationType: 'VAULT_CLOSURE',
    sourceType: 'cash_officer_custody',
    sourceId: custody.id,
    branchId: custody.branch_id,
    currency: custody.currency,
    amount: declared,
    operationalDate,
    description: `Cierre de la custodia ${custody.custody_code} del oficial.`,
    actorId: auth.userId
  });
}

export async function reopenCustody(req: Request) {
  const auth = authOf(req);
  const custodyId = uuid.parse(req.params.custodyId);
  const data = custodyReopenSchema.parse(req.body);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const custody = await repository.custodyById(client, auth.tenantId, custodyId, true);
    assertCustodyVisible(req, custody);
    /*
     * Se reabre lo que todavía tiene el dinero dentro.
     *
     * Una custodia CLOSED ya devolvió su remanente a la bóveda
     * (RETURN_FROM_OFFICER, salida del libro del oficial, asiento
     * OFFICER_FUND_RETURN). Reabrirla dejaría `allocated_amount` contando
     * como disponible un efectivo que ya está en la bóveda: el mismo billete
     * en dos custodias (ADR-007). La base lo repite en
     * `cash_officer_custody_status_guard_119`; aquí se responde con código.
     *
     * Y la fecha tiene que seguir viva en los dos cortes, igual que al
     * reabrir una jornada: reabrir sobre un día de bóveda cerrado o una fecha
     * operativa cerrada devolvería efectivo a una fecha que ya no existe.
     */
    if (['OPEN', 'REOPENED', 'CANCELLED', 'CLOSED'].includes(custody.status)) {
      throw controlled(409, 'CASH_CUSTODY_REOPEN_INVALID', 'Esta custodia no puede reabrirse en su estado actual.');
    }
    await assertVaultDayOpen(client, auth.tenantId, custody.vault_id);
    await assertBusinessDayOpen(client, {
      tenantId: auth.tenantId,
      branchId: custody.branch_id,
      currency: custody.currency,
      operationalDate: String(custody.operational_date).slice(0, 10)
    });
    // La recuperación no debe crear una segunda custodia operable sobre la
    // misma bóveda u oficial. El índice histórico sigue siendo la última guarda.
    await repository.vaultById(client, auth.tenantId, custody.vault_id, true);
    const otherForVault = await repository.activeCustodyForVault(client, auth.tenantId, custody.vault_id);
    const otherForOfficer = await repository.activeCustodyForOfficer(client, auth.tenantId, custody.officer_user_id, custody.currency);
    if (otherForVault || otherForOfficer) {
      throw controlled(409, 'CASH_CUSTODY_ALREADY_OPEN',
        'Ya existe otra custodia operable en esta bóveda o para este oficial. Revisa ambas custodias con el supervisor antes de reabrir.');
    }
    const current = await repository.reopenCustody(client, {
      tenantId: auth.tenantId, custodyId, actorId: auth.userId, reason: data.reason
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_CUSTODY_REOPENED',
      'cash-officer-custody', custodyId, { branchId: custody.branch_id, previousStatus: custody.status, reason: data.reason }
    );
    return current;
  });
}

/**
 * Conteo físico de una bóveda, el equivalente al cuadre para el efectivo que
 * no está en manos de un cajero ni de un oficial.
 *
 * Compara dos cosas distintas y abre un expediente por cada una:
 *   - El total declarado contra el saldo del libro de la bóveda: origen
 *     VAULT_CLOSURE.
 *   - El desglose declarado contra el inventario por denominación: origen
 *     DENOMINATION_COUNT. Importa aunque el total cuadre, porque un billete de
 *     más compensado por otro de menos sigue siendo un descuadre físico.
 *
 * Las dos cantidades esperadas las calcula el servidor. Antes la del desglose
 * llegaba en la propia petición —quien contaba enviaba las dos caras de la
 * comparación, así que el control cuadraba siempre— y se retiró por eso; ahora
 * existe el inventario de bóveda y el control vuelve, esta vez de verdad.
 *
 * El conteo nunca ajusta movimientos existentes: solo abre diferencias.
 */
export async function countVault(req: Request) {
  const auth = authOf(req);
  const vaultId = uuid.parse(req.params.vaultId);
  const data = cashVaultCountSchema.parse(req.body);
  return repository.cashVaultRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const vault = await repository.vaultById(client, auth.tenantId, vaultId, true);
    if (!vault) {
      throw controlled(404, 'CASH_VAULT_NOT_FOUND', 'Bóveda no encontrada.');
    }
    assertAuthorizedBranch(req, vault.branch_id);

    const expectedTotal = await repository.vaultBalance(client, auth.tenantId, vaultId);
    const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);

    const denominations = data.denominationLines.length
      ? await denominationRepository.denominationsByIds(
          client, data.denominationLines.map((line) => line.denominationId)
        )
      : [];
    let declaredByDenomination = 0n;
    for (const line of data.denominationLines) {
      const denomination = denominations.find((row) => row.id === line.denominationId);
      if (!denomination || denomination.currency !== vault.currency) {
        throw controlled(
          422,
          'CASH_DENOMINATION_INVALID',
          'Una denominación declarada no corresponde a la moneda de la bóveda.'
        );
      }
      declaredByDenomination +=
        moneyToMinor(String(denomination.faceValue)) * BigInt(line.declaredQuantity);
    }
    // El total declarado y el desglose declarado son el mismo conteo contado
    // dos veces. Si no coinciden, uno de los dos está mal escrito y el
    // expediente de la diferencia nacería midiendo contra un número que nadie
    // contó: se rechaza el conteo entero en vez de elegir a cuál creerle.
    if (
      data.denominationLines.length
      && declaredByDenomination !== moneyToMinor(String(data.declaredTotal))
    ) {
      throw controlled(
        422,
        'CASH_DENOMINATION_SUM_MISMATCH',
        'La suma de las denominaciones contadas no coincide con el total declarado.'
      );
    }

    // Inventario del servidor: lo que la bóveda debería tener, billete a
    // billete. Toda denominación con existencias entra en la comparación
    // aunque quien contó la haya omitido, para que un fajo olvidado salga como
    // faltante y no como ausencia.
    const inventory = await repository.vaultInventory(client, auth.tenantId, vaultId);
    const declaredMap = new Map(
      data.denominationLines.map((line) => [line.denominationId, line.declaredQuantity])
    );
    const comparableIds = [...new Set([
      ...inventory.map((row) => row.denominationId),
      ...data.denominationLines.map((line) => line.denominationId)
    ])];
    const expectedMap = new Map(inventory.map((row) => [row.denominationId, row.quantity]));
    const comparedLines = comparableIds.map((denominationId) => ({
      denominationId,
      expectedQuantity: expectedMap.get(denominationId) ?? 0,
      declaredQuantity: declaredMap.get(denominationId) ?? 0
    }));

    const totalDifference = await differencesService.openDifference(client, {
      tenantId: auth.tenantId,
      branchId: vault.branch_id,
      origin: 'VAULT_CLOSURE',
      vaultId,
      currency: vault.currency,
      expectedAmount: expectedTotal,
      declaredAmount: data.declaredTotal,
      operationalDate,
      explanation: data.observations,
      evidenceUrls: data.evidenceUrls,
      responsibleUserId: auth.userId,
      denominationLines: comparedLines,
      actorId: auth.userId
    });

    /*
     * Un desglose que no cuadra aunque el total sí.
     *
     * Dos billetes de 1000 de menos y uno de 2000 de más dan el mismo total y
     * no son la misma bóveda: alguien cambió efectivo, o el conteo está mal.
     * Se abre su propio expediente, con el valor de las denominaciones que
     * difieren a cada lado.
     */
    const mismatched = comparedLines.filter(
      (line) => line.declaredQuantity !== line.expectedQuantity
    );
    let denominationDifference = null;
    if (!totalDifference && mismatched.length) {
      const catalogo = await denominationRepository.denominationsByIds(
        client, mismatched.map((line) => line.denominationId)
      );
      const valor = (
        lines: typeof mismatched, campo: 'expectedQuantity' | 'declaredQuantity'
      ) => lines.reduce((total, line) => {
        const denomination = catalogo.find((row) => row.id === line.denominationId);
        return total
          + moneyToMinor(String(denomination?.faceValue ?? '0')) * BigInt(line[campo]);
      }, 0n);
      denominationDifference = await differencesService.openDifference(client, {
        tenantId: auth.tenantId,
        branchId: vault.branch_id,
        origin: 'DENOMINATION_COUNT',
        vaultId,
        currency: vault.currency,
        expectedAmount: minorToMoneyText(valor(mismatched, 'expectedQuantity')),
        declaredAmount: minorToMoneyText(valor(mismatched, 'declaredQuantity')),
        operationalDate,
        explanation: 'El total de la bóveda cuadra pero el desglose por '
          + `denominación no: ${data.observations}`,
        evidenceUrls: data.evidenceUrls,
        responsibleUserId: auth.userId,
        denominationLines: mismatched,
        actorId: auth.userId
      });
    }

    await audit(
      client, auth.tenantId, auth.userId, 'CASH_VAULT_COUNTED',
      'cash-branch-vault', vaultId,
      {
        branchId: vault.branch_id,
        currency: vault.currency,
        operationalDate,
        expectedTotal,
        declaredTotal: data.declaredTotal,
        totalDifferenceId: totalDifference?.id ?? null,
        denominationDifferenceId: denominationDifference?.id ?? null
      }
    );

    return {
      vaultId,
      branchId: vault.branch_id,
      currency: vault.currency,
      operationalDate,
      expectedTotal: money(expectedTotal),
      declaredTotal: money(data.declaredTotal),
      balanced: !totalDifference && !denominationDifference,
      totalDifference,
      denominationDifference
    };
  });
}
