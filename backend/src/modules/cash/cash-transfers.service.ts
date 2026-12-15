import type { Request } from 'express';
import type { PoolClient } from 'pg';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { audit, referenceNumber } from '../../shared/utils.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import * as repository from './cash-transfers.repository.js';
import type { CashTransferType } from './cash-transfers.repository.js';
import * as cashRepository from './cash.repository.js';
import * as vaultRepository from './cash-vault.repository.js';
import * as differencesService from './cash-differences.service.js';
import * as denominationRepository from './cash-denomination.repository.js';
import {
  cashHandoffRemaining, historicalCashRecovery, returnCustodyForSession, sessionHandoffState
} from './cash-handoff.js';
import * as cashiersRepository from './cash-cashiers.repository.js';
import * as officersRepository from './cash-officers.repository.js';
import * as auditsService from './cash-audits.service.js';
import * as accountingLedger from '../accounting/accounting-ledger.service.js';
import { assertVaultHasDenominations } from './cash-vault-denominations.service.js';
import type { AccountingOperationType } from '../accounting/accounting.repository.js';
import {
  cashTransferDecisionSchema,
  cashTransferDispatchSchema,
  cashTransferListSchema,
  cashTransferReceiveSchema,
  cashTransferRequestSchema,
  cashTransferReversalSchema
} from './cash.schemas.js';
import { assertBusinessDayOpen, assertCashModuleEnabled } from './cash-guards.js';
import { isEligibleCashParticipant } from './cash-operational-eligibility.js';
import { assertVaultDayOpen } from './cash-vault-day.service.js';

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
 * Los flujos entre bóveda y oficial, o entre bóvedas de distintas sucursales,
 * mueven fondos institucionales y exigen aprobación de un tercero antes de
 * despacharse. El circuito oficial↔cajero ya lleva doble confirmación en la
 * recepción, así que no repite el paso de aprobación.
 */
const APPROVAL_REQUIRED: CashTransferType[] = [
  'VAULT_TO_OFFICER', 'OFFICER_TO_VAULT', 'VAULT_TO_VAULT', 'EXTRAORDINARY'
];

type RecoveryTransfer = {
  id: string; transfer_type: string; is_extraordinary: boolean;
  cash_session_id: string | null;
  custody_id: string; receiver_user_id: string; destination_branch_id: string;
  currency: string; operational_date: string | Date;
};

async function recoveryForTransfer(client: PoolClient, tenantId: string, transfer: RecoveryTransfer) {
  if (transfer.transfer_type !== 'CASHIER_TO_OFFICER' || !transfer.cash_session_id || !transfer.is_extraordinary) return;
  const record = await historicalCashRecovery(client, tenantId, transfer.id);
  const session = await cashRepository.sessionById(client, tenantId, transfer.cash_session_id);
  const origin = session && await returnCustodyForSession(client, tenantId, session);
  if (record && origin && ['CLOSED', 'CANCELLED'].includes(origin.status)
    && record.sessionId === transfer.cash_session_id && record.originalCustodyId === origin.id
    && record.destinationCustodyId === transfer.custody_id && origin.id !== transfer.custody_id) return record;
  if (record || (origin && ['CLOSED', 'CANCELLED'].includes(origin.status))) {
    throw controlled(409, 'CASH_HISTORICAL_RECOVERY_EVIDENCE_REQUIRED',
      'No se encontró la constancia de origen y destino de esta recuperación.');
  }
}

async function assertRecoveryDestinationOpen(client: PoolClient, tenantId: string, transfer: RecoveryTransfer) {
  const currentDate = await cashRepository.operationalDate(client, tenantId);
  const originalDate = String(transfer.operational_date).slice(0, 10);
  const custody = await vaultRepository.custodyById(client, tenantId, transfer.custody_id, true);
  if (!custody || !['OPEN', 'REOPENED'].includes(custody.status) || custody.branch_id !== transfer.destination_branch_id
    || custody.currency !== transfer.currency || custody.officer_user_id !== transfer.receiver_user_id
    || String(custody.operational_date).slice(0, 10) !== originalDate) {
    throw controlled(409, 'CASH_CUSTODY_NOT_OPEN', 'La custodia de destino ya no admite esta recuperación.');
  }
  const assigned = await officersRepository.activeOfficerForVault(client, tenantId, custody.vault_id, currentDate);
  if (!assigned.includes(custody.officer_user_id) || !await isEligibleCashParticipant(client, tenantId, currentDate,
    'CASH_OFFICER', custody.officer_user_id, custody.branch_id)) {
    throw controlled(409, 'CASH_OFFICER_NOT_ASSIGNED', 'El oficial receptor ya no está autorizado en la bóveda.');
  }
  await assertBusinessDayOpen(client, { tenantId, branchId: custody.branch_id, currency: transfer.currency,
    operationalDate: originalDate });
  await assertVaultDayOpen(client, tenantId, custody.vault_id, originalDate);
}

async function resolveDenominationLines(
  client: PoolClient,
  currency: string,
  lines: Array<{ denominationId: string; quantity: number }>
) {
  const denominations = await denominationRepository.denominationsByIds(
    client, lines.map((line) => line.denominationId)
  );
  let totalMinor = 0n;
  for (const line of lines) {
    const denomination = denominations.find((row) => row.id === line.denominationId);
    if (!denomination || denomination.currency !== currency) {
      throw controlled(
        422,
        'CASH_DENOMINATION_INVALID',
        'Una denominación indicada no corresponde a la moneda de la transferencia.'
      );
    }
    totalMinor += BigInt(line.quantity) * moneyToMinor(denomination.faceValue);
  }
  return totalMinor;
}

function linesMatch(
  dispatched: Array<{ denominationId: string; quantity: number }>,
  confirmed: Array<{ denominationId: string; quantity: number }>
): boolean {
  if (dispatched.length !== confirmed.length) return false;
  const map = new Map(dispatched.map((line) => [line.denominationId, line.quantity]));
  for (const line of confirmed) {
    if (map.get(line.denominationId) !== line.quantity) return false;
    map.delete(line.denominationId);
  }
  return map.size === 0;
}

function publicTransfer(row: any) {
  if (!row) return row;
  return { ...row };
}

export async function listTransfers(req: Request) {
  const auth = authOf(req);
  const data = cashTransferListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  // Quien no administra transferencias solo ve aquellas en las que participa.
  const onlyMine = !can(req, 'cash.transfers.view-all');
  const rows = await repository.cashTransfersRepository.withTenant(
    auth.tenantId,
    (client) => repository.transfers(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? context.branchId ?? null,
      status: data.status,
      transferType: data.transferType,
      participantUserId: onlyMine ? auth.userId : data.participantUserId,
      operationalDate: data.operationalDate
    })
  );
  return rows.map(publicTransfer);
}

export async function getTransfer(req: Request) {
  const auth = authOf(req);
  const transferId = uuid.parse(req.params.transferId);
  return repository.cashTransfersRepository.withTenant(auth.tenantId, async (client) => {
    const transfer = await repository.transferDetail(client, auth.tenantId, transferId);
    if (!transfer) {
      throw controlled(404, 'CASH_TRANSFER_NOT_FOUND', 'Transferencia no encontrada.');
    }
    assertAuthorizedBranch(req, transfer.sourceBranchId);
    if (!can(req, 'cash.transfers.view-all')
      && transfer.senderUserId !== auth.userId && transfer.receiverUserId !== auth.userId) {
      throw controlled(404, 'CASH_TRANSFER_NOT_FOUND', 'Transferencia no encontrada.');
    }
    return {
      ...publicTransfer(transfer),
      dispatchedLines: await repository.lines(
        client, auth.tenantId, transferId, 'DISPATCHED'
      ),
      confirmedLines: await repository.lines(
        client, auth.tenantId, transferId, 'CONFIRMED'
      )
    };
  });
}

/**
 * Paso 1: solicitud o preparación. Resuelve los extremos según el flujo,
 * valida sucursal, moneda y participantes, y deja la transferencia pendiente.
 * Todavía no mueve un peso.
 */
export async function requestTransfer(req: Request) {
  const auth = authOf(req);
  const data = cashTransferRequestSchema.parse(req.body);
  assertAuthorizedBranch(req, data.sourceBranchId);
  assertAuthorizedBranch(req, data.destinationBranchId);
  if (data.isExtraordinary && !can(req, 'cash.transfers.extraordinary')) {
    throw controlled(
      403,
      'CASH_TRANSFER_EXTRAORDINARY_DENIED',
      'No tienes permiso para registrar una transferencia extraordinaria.'
    );
  }
  return repository.cashTransfersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      // Serialize the existing natural key before rechecking mutable custody.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`cash-transfer:${auth.tenantId}:${auth.userId}:${data.idempotencyKey}`]);
      const previous = await repository.transferByIdempotencyKey(client, auth.tenantId, auth.userId, data.idempotencyKey);
      if (previous) {
        const recovery = previous.isExtraordinary && previous.transferType === 'CASHIER_TO_OFFICER'
          ? await historicalCashRecovery(client, auth.tenantId, previous.id) : undefined;
        const registerType = ['OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER'].includes(data.transferType);
        if (previous.transferType !== data.transferType
          || previous.sourceBranchId !== data.sourceBranchId || previous.destinationBranchId !== data.destinationBranchId
          || moneyToMinor(previous.amount) !== moneyToMinor(data.amount)
          || previous.senderUserId !== (data.transferType === 'VAULT_TO_OFFICER' ? null : data.senderUserId ?? null)
          || previous.receiverUserId !== (data.receiverUserId ?? null)
          || previous.cashRegisterId !== (registerType ? data.cashRegisterId ?? null : null)
          || previous.reason !== data.reason || previous.isExtraordinary !== (data.isExtraordinary ?? false)
          || recovery?.sessionId !== data.recoverySessionId
          || previous.extraordinaryReason !== (data.extraordinaryReason ?? null)
          || JSON.stringify([...previous.evidenceUrls].sort()) !== JSON.stringify([...data.evidenceUrls].sort())) {
          throw controlled(409, 'IDEMPOTENCY_CONFLICT', 'La clave de transferencia ya pertenece a una operación distinta.');
        }
        return { id: previous.id, transferCode: previous.transferCode, status: previous.status,
          amount: previous.amount, idempotentReplay: true };
      }
      const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
      // La moneda la define la sucursal de origen; nadie la elige suelta.
      const branches = await client.query(
        `SELECT id, currency FROM branches
         WHERE tenant_id = $1 AND status = 'ACTIVE' AND id = ANY($2::uuid[])`,
        [auth.tenantId, [data.sourceBranchId, data.destinationBranchId]]
      );
      const sourceBranch = branches.rows.find((row: any) => row.id === data.sourceBranchId);
      const destinationBranch = branches.rows.find(
        (row: any) => row.id === data.destinationBranchId
      );
      if (!sourceBranch || !destinationBranch) {
        throw controlled(404, 'BRANCH_NOT_FOUND', 'Sucursal no encontrada.');
      }
      if (sourceBranch.currency !== destinationBranch.currency) {
        throw controlled(
          422,
          'CASH_TRANSFER_CURRENCY_MISMATCH',
          'Las sucursales de origen y destino operan en monedas distintas.'
        );
      }
      const currency = sourceBranch.currency as string;

      let sourceVaultId: string | null = null;
      let destinationVaultId: string | null = null;
      let senderUserId: string | null = data.senderUserId ?? null;
      const receiverUserId: string | null = data.receiverUserId ?? null;
      let cashRegisterId: string | null = null;
      let cashSessionId: string | null = null;
      let originalCustodyId: string | null = null;

      /*
       * Una extraordinaria sale y entra por bóveda igual que un traspaso entre
       * bóvedas: así la contabiliza el mayor desde la 128, y desde la 130 la
       * base exige el retiro de bóveda que respalda su despacho. Sin resolver
       * aquí la bóveda no habría de dónde salir el efectivo ni qué custodia
       * bajar.
       */
      if (['VAULT_TO_OFFICER', 'VAULT_TO_VAULT', 'EXTRAORDINARY'].includes(data.transferType)) {
        const vault = await vaultRepository.ensureVault(client, {
          tenantId: auth.tenantId,
          branchId: data.sourceBranchId,
          currency,
          actorId: auth.userId
        });
        sourceVaultId = vault.id;
      }
      if (['OFFICER_TO_VAULT', 'VAULT_TO_VAULT', 'EXTRAORDINARY'].includes(data.transferType)) {
        const vault = await vaultRepository.ensureVault(client, {
          tenantId: auth.tenantId,
          branchId: data.destinationBranchId,
          currency,
          actorId: auth.userId
        });
        destinationVaultId = vault.id;
      }
      if (['OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER'].includes(data.transferType)) {
        if (!data.cashRegisterId) {
          throw controlled(
            422,
            'CASH_TRANSFER_REGISTER_REQUIRED',
            'Indica la caja involucrada en la transferencia.'
          );
        }
        const register = await cashRepository.registerById(
          client, auth.tenantId, data.cashRegisterId, true
        );
        if (!register) {
          throw controlled(404, 'CASH_REGISTER_NOT_FOUND', 'Caja no encontrada.');
        }
        if (register.branch_id !== data.sourceBranchId || register.branch_id !== data.destinationBranchId
          || register.currency !== currency || register.status !== 'ACTIVE') {
          throw controlled(422, 'CASH_TRANSFER_REGISTER_SCOPE_MISMATCH',
            'Selecciona una caja activa de la sucursal y moneda de esta transferencia.');
        }
        cashRegisterId = register.id;
        // Solo un cajero con asignación activa y vigente participa.
        const assignedCashier = await cashiersRepository.assignedCashierForRegister(
          client, auth.tenantId, register.id, operationalDate
        );
        if (!assignedCashier) {
          throw controlled(
            422,
            'CASH_CASHIER_NOT_ASSIGNED',
            'Esta caja no tiene un cajero habilitado y vigente.'
          );
        }
        const expectedCashier = data.transferType === 'OFFICER_TO_CASHIER'
          ? receiverUserId
          : senderUserId;
        if (expectedCashier !== assignedCashier
          || !await isEligibleCashParticipant(client, auth.tenantId, operationalDate, 'CASHIER', assignedCashier, register.branch_id)) {
          throw controlled(
            422,
            'CASH_CASHIER_NOT_ASSIGNED',
            'El cajero indicado no es quien tiene habilitada esta caja.'
          );
        }
        /*
         * La devolución del efectivo contado ocurre después del cuadre.
         *
         * El orden correcto es contar a ciegas, declarar, y solo entonces
         * entregarle el dinero al oficial para que lo recuente: devolverlo
         * antes dejaría el conteo sin nada que contar y un faltante pasaría
         * inadvertido. Por eso una devolución del cajero al oficial admite
         * también la jornada ya enviada o aprobada, que es justo la ventana
         * en la que el dinero todavía está en la gaveta y ya está declarado.
         * Una entrega hacia el cajero, en cambio, sigue exigiendo jornada
         * abierta: nadie repone una caja que ya cuadró. Tampoco se fondea
         * una jornada atrasada. La devolución formal conserva el circuito
         * existente para resolver efectivo de una jornada pendiente de otra
         * fecha, con sus comprobaciones de despacho/recepción y de la base.
         */
        const devolucion = data.transferType === 'CASHIER_TO_OFFICER';
        const activeSession = await client.query(
          `SELECT id FROM cash_sessions
           WHERE tenant_id = $1 AND cash_register_id = $2
             AND responsible_user_id = $4 AND ($3::boolean OR operational_date = $5::date)
             AND ($6::uuid IS NULL OR id=$6::uuid)
             AND (
               status IN ('OPEN','REOPENED')
               OR (
                 $3::boolean
                 AND status IN ('SUBMITTED','UNDER_REVIEW','APPROVED')
               )
             )
           ORDER BY opened_at DESC LIMIT 1 FOR UPDATE`,
          [auth.tenantId, register.id, devolucion, assignedCashier, operationalDate, data.recoverySessionId ?? null]
        );
        cashSessionId = activeSession.rows[0]?.id ?? null;
        if (!cashSessionId) {
          throw controlled(409, 'CASH_TRANSFER_SESSION_REQUIRED',
            'La caja no tiene una jornada apta para esta transferencia. Para iniciar una jornada, entrega el fondo inicial desde la custodia.');
        }
        if (devolucion) {
          const session = await cashRepository.sessionById(client, auth.tenantId, cashSessionId);
          const original = await returnCustodyForSession(client, auth.tenantId, session, Boolean(data.recoverySessionId));
          const terminal = original && ['CLOSED', 'CANCELLED'].includes(original.status);
          if (terminal && !data.recoverySessionId) {
            throw controlled(409, 'CASH_HISTORICAL_RECOVERY_REQUIRED',
              'La custodia original terminó. Usa la recuperación desde el detalle de la jornada.');
          }
          if (data.recoverySessionId) {
            if (!terminal || session.status !== 'APPROVED' || senderUserId === receiverUserId) {
              throw controlled(409, 'CASH_HISTORICAL_RECOVERY_INELIGIBLE',
                'La recuperación exige una jornada aprobada, su custodia original terminada y un receptor distinto.');
            }
            const closure = await cashRepository.currentClosureForUpdate(client, auth.tenantId, cashSessionId);
            const summary = await cashRepository.sessionSummary(client, auth.tenantId, cashSessionId);
            const remaining = await cashHandoffRemaining(client, auth.tenantId,
              String(summary.find(line => line.code === 'CASH')?.expectedAmount ?? '0'), closure?.id);
            if (!closure || remaining <= 0n || remaining !== moneyToMinor(data.amount)) {
              throw controlled(409, 'CASH_HISTORICAL_RECOVERY_AMOUNT',
                'El importe debe coincidir con todo el efectivo pendiente del cuadre aprobado.');
            }
            originalCustodyId = original.id;
          }
        }
      }
      if (data.transferType === 'VAULT_TO_OFFICER') {
        senderUserId = null;
      }

      // Solo un oficial con asignación activa administra la bóveda implicada.
      const officerToCheck = data.transferType === 'VAULT_TO_OFFICER'
        ? receiverUserId
        : ['OFFICER_TO_VAULT', 'OFFICER_TO_CASHIER'].includes(data.transferType)
          ? senderUserId
          : data.transferType === 'CASHIER_TO_OFFICER'
            ? receiverUserId
            : null;
      if (officerToCheck) {
        const vaultId = sourceVaultId ?? destinationVaultId
          ?? (await vaultRepository.ensureVault(client, {
            tenantId: auth.tenantId,
            branchId: data.transferType === 'VAULT_TO_OFFICER'
              ? data.sourceBranchId
              : data.destinationBranchId,
            currency,
            actorId: auth.userId
          })).id;
        const eligible = await officersRepository.activeOfficerForVault(
          client, auth.tenantId, vaultId, operationalDate
        );
        if (!eligible.includes(officerToCheck) || !await isEligibleCashParticipant(client, auth.tenantId, operationalDate, 'CASH_OFFICER', officerToCheck, data.sourceBranchId)) {
          throw controlled(
            422,
            'CASH_OFFICER_NOT_ASSIGNED',
            'El oficial indicado no administra la bóveda de esta sucursal.'
          );
        }
      }

      const amountText = minorToMoneyText(moneyToMinor(String(data.amount)));
      const requiresApproval = APPROVAL_REQUIRED.includes(data.transferType)
        || data.isExtraordinary === true;

      /*
       * Una sola cadena de custodia.
       *
       * Lo que sale de un oficial sale de su custodia abierta y queda
       * reservado desde la solicitud; lo que le llega entra en ella. Sin
       * custodia abierta no hay de dónde sacarlo ni dónde ponerlo, y la
       * disponibilidad se lee con la custodia bloqueada para que dos
       * solicitudes sobre el mismo efectivo se vean entre sí.
       */
      let custodyId: string | null = null;
      let destinationCustodyVaultId: string | null = null;
      const officerSends = ['OFFICER_TO_CASHIER', 'OFFICER_TO_VAULT'].includes(data.transferType);
      const officerReceives = ['VAULT_TO_OFFICER', 'CASHIER_TO_OFFICER'].includes(data.transferType);
      if (officerSends && senderUserId) {
        const custody = await vaultRepository.activeCustodyForOfficerForUpdate(
          client, auth.tenantId, senderUserId, currency
        );
        if (!custody) {
          throw controlled(
            409,
            'CASH_CUSTODY_NOT_OPEN',
            'El oficial que envía no tiene una custodia abierta en esta moneda.'
          );
        }
        if (custody.branch_id !== data.sourceBranchId) {
          throw controlled(422, 'CASH_CUSTODY_BRANCH_MISMATCH', 'La custodia del oficial pertenece a otra sucursal.');
        }
        const available = await vaultRepository.custodyAvailableCash(
          client, auth.tenantId, custody.id
        );
        if (moneyToMinor(available.remainingCash) < moneyToMinor(amountText)) {
          throw controlled(
            422,
            'CASH_CUSTODY_INSUFFICIENT_FUNDS',
            'El oficial no tiene ese efectivo disponible en su custodia.'
          );
        }
        custodyId = custody.id;
      } else if (officerReceives && receiverUserId) {
        const custody = await vaultRepository.activeCustodyForOfficerForUpdate(
          client, auth.tenantId, receiverUserId, currency
        );
        if (!custody) {
          throw controlled(
            409,
            'CASH_CUSTODY_NOT_OPEN',
            'El oficial que recibe no tiene una custodia abierta donde entre el efectivo.'
          );
        }
        if (custody.branch_id !== data.destinationBranchId) {
          throw controlled(422, 'CASH_CUSTODY_BRANCH_MISMATCH', 'La custodia del oficial pertenece a otra sucursal.');
        }
        if (originalCustodyId && String(custody.operational_date).slice(0, 10) !== operationalDate) {
          throw controlled(409, 'CASH_CUSTODY_NOT_OPEN', 'Selecciona una custodia abierta en la fecha operativa de la recuperación.');
        }
        custodyId = custody.id;
        destinationCustodyVaultId = custody.vault_id;
      }

      if (originalCustodyId && destinationCustodyVaultId) {
        await assertBusinessDayOpen(client, { tenantId: auth.tenantId, branchId: data.destinationBranchId,
          currency, operationalDate });
        await assertVaultDayOpen(client, auth.tenantId, destinationCustodyVaultId, operationalDate);
      }

      if (cashSessionId) {
        const handoff = await sessionHandoffState(client, auth.tenantId, cashSessionId);
        if (handoff.pendingDelivery) {
          throw controlled(409, 'CASH_DELIVERY_ALREADY_PENDING', 'Completa la entrega de efectivo pendiente antes de solicitar otro traspaso.');
        }
        if (handoff.pendingTransfer) {
          throw controlled(409, 'CASH_SESSION_TRANSFER_PENDING', 'Completa el traspaso pendiente de esta caja antes de solicitar otro.');
        }
      }

      const created = await repository.createTransfer(client, {
        tenantId: auth.tenantId,
        transferCode: referenceNumber('TRF'),
        transferType: data.transferType,
        sourceBranchId: data.sourceBranchId,
        destinationBranchId: data.destinationBranchId,
        sourceVaultId,
        destinationVaultId,
        senderUserId,
        receiverUserId,
        cashRegisterId,
        cashSessionId,
        currency,
        amount: amountText,
        operationalDate,
        reason: data.reason,
        evidenceUrls: data.evidenceUrls,
        isExtraordinary: data.isExtraordinary ?? false,
        extraordinaryReason: data.extraordinaryReason ?? null,
        requiresApproval,
        actorId: auth.userId,
        idempotencyKey: data.idempotencyKey,
        custodyId
      });
      if (!created.inserted) {
        return { ...created, idempotentReplay: true };
      }
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_TRANSFER_REQUESTED',
        'cash-transfer', created.id,
        {
          branchId: data.sourceBranchId,
          destinationBranchId: data.destinationBranchId,
          transferType: data.transferType,
          amount: amountText,
          currency,
          requiresApproval,
          isExtraordinary: data.isExtraordinary ?? false,
          reason: data.reason
        }
      );
      if (originalCustodyId && data.recoverySessionId) {
        await audit(client, auth.tenantId, auth.userId, 'ACCOUNTING_CASH_HISTORICAL_RECOVERY_REQUESTED',
          'cash-transfer', created.id, {
            branchId: data.sourceBranchId, sessionId: data.recoverySessionId, originalCustodyId,
            destinationCustodyId: custodyId, senderUserId, receiverUserId, amount: amountText,
            currency, operationalDate, reason: data.extraordinaryReason
          });
      }
      return created;
    }
  );
}

/**
 * Paso 2: aprobación. La exige un usuario distinto de quien solicitó, y la
 * base de datos lo garantiza además de esta validación.
 */
export async function approveTransfer(req: Request) {
  const auth = authOf(req);
  const transferId = uuid.parse(req.params.transferId);
  const data = cashTransferDecisionSchema.parse(req.body);
  return repository.cashTransfersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const transfer = await repository.transferById(
        client, auth.tenantId, transferId, true
      );
      if (!transfer) {
        throw controlled(404, 'CASH_TRANSFER_NOT_FOUND', 'Transferencia no encontrada.');
      }
      assertAuthorizedBranch(req, transfer.source_branch_id);
      if (transfer.status !== 'REQUESTED') {
        throw controlled(
          409,
          'CASH_TRANSFER_NOT_PENDING',
          'Esta transferencia ya no está pendiente de aprobación.'
        );
      }
      if (transfer.requested_by === auth.userId) {
        throw controlled(
          403,
          'CASH_TRANSFER_SELF_APPROVAL_DENIED',
          'No puedes aprobar una transferencia que tú mismo solicitaste.'
        );
      }
      if (data.decision === 'REJECT') {
        const rejected = await repository.rejectTransfer(client, {
          tenantId: auth.tenantId, transferId, actorId: auth.userId,
          reason: data.reason
        });
        await audit(
          client, auth.tenantId, auth.userId, 'CASH_TRANSFER_REJECTED',
          'cash-transfer', transferId,
          { branchId: transfer.source_branch_id, reason: data.reason }
        );
        return rejected;
      }
      if (await recoveryForTransfer(client, auth.tenantId, transfer)) {
        if (!can(req, 'cash.transfers.approve') || auth.userId === transfer.sender_user_id || auth.userId === transfer.receiver_user_id) {
          throw controlled(403, 'CASH_HISTORICAL_RECOVERY_INDEPENDENT_REVIEW',
            'La recuperación debe aprobarla una persona autorizada, distinta de quien entrega y de quien recibe.');
        }
        await assertRecoveryDestinationOpen(client, auth.tenantId, transfer);
      }
      const approved = await repository.approveTransfer(client, {
        tenantId: auth.tenantId, transferId, actorId: auth.userId,
        reason: data.reason
      });
      if (!approved) {
        throw controlled(
          409,
          'CASH_TRANSFER_NOT_PENDING',
          'Esta transferencia ya no está pendiente de aprobación.'
        );
      }
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_TRANSFER_APPROVED',
        'cash-transfer', transferId,
        { branchId: transfer.source_branch_id, reason: data.reason }
      );
      return approved;
    }
  );
}

/**
 * Paso 3: despacho. Quien envía declara las denominaciones exactas que
 * entrega. El dinero sale de su disponibilidad pero todavía no entra en la de
 * quien recibe: queda en tránsito hasta la confirmación.
 */
/**
 * Los dos tramos de un traspaso (128).
 *
 * El efectivo sale de una custodia al despacharse y entra en otra al
 * recibirse; entre los dos momentos está en tránsito, que es una posición
 * contable propia. Esta tabla dice, para cada tipo de traspaso, qué custodia
 * entrega y cuál recibe. El efecto neto sobre las cuentas es el mismo que
 * antes de la 128 (débito a la custodia que recibe, crédito a la que
 * entrega); lo que cambia es que el tramo intermedio existe.
 */
const TRANSFER_CUSTODIES: Record<string, { from: 'VAULT' | 'CASHIER' | 'OFFICER'; to: 'VAULT' | 'CASHIER' | 'OFFICER' }> = {
  VAULT_TO_OFFICER: { from: 'VAULT', to: 'OFFICER' },
  OFFICER_TO_CASHIER: { from: 'OFFICER', to: 'CASHIER' },
  CASHIER_TO_OFFICER: { from: 'CASHIER', to: 'OFFICER' },
  OFFICER_TO_VAULT: { from: 'OFFICER', to: 'VAULT' },
  VAULT_TO_VAULT: { from: 'VAULT', to: 'VAULT' },
  EXTRAORDINARY: { from: 'VAULT', to: 'VAULT' }
};
const CUSTODY_OUT_COMPONENT = {
  VAULT: 'VAULT_CASH_OUT', CASHIER: 'CASHIER_CASH_OUT', OFFICER: 'OFFICER_CASH_OUT'
} as const;
const CUSTODY_IN_COMPONENT = {
  VAULT: 'VAULT_CASH_IN', CASHIER: 'CASHIER_CASH_IN', OFFICER: 'OFFICER_CASH_IN'
} as const;

/**
 * Tramo de despacho: el efectivo sale de la custodia de origen y queda en
 * tránsito, en la sucursal que lo despachó. Desde aquí el mayor de esa
 * custodia dice lo mismo que su conteo físico, que ya bajó.
 */
async function recordTransferDispatch(
  client: PoolClient,
  transfer: { id: string; transfer_type: string; source_branch_id: string; currency: string; amount: string | number; transfer_code: string; operational_date: unknown },
  input: { tenantId: string; actorId: string }
) {
  const custodies = TRANSFER_CUSTODIES[transfer.transfer_type];
  if (!custodies) return;
  const amount = String(transfer.amount);
  return accountingLedger.recordAllocatedAccountingEvent(client, {
    tenantId: input.tenantId,
    operationType: 'CASH_TRANSFER_DISPATCH',
    controlRole: null,
    sourceType: 'cash_transfer',
    sourceId: transfer.id,
    branchId: transfer.source_branch_id,
    currency: transfer.currency,
    amount,
    operationalDate: String(transfer.operational_date).slice(0, 10),
    description: `Despacho de la transferencia ${transfer.transfer_code} al tránsito.`,
    actorId: input.actorId,
    components: [
      { component: 'TRANSIT_CASH_IN', amount, branchId: transfer.source_branch_id },
      { component: CUSTODY_OUT_COMPONENT[custodies.from], amount, branchId: transfer.source_branch_id }
    ]
  });
}

export async function dispatchTransfer(req: Request) {
  const auth = authOf(req);
  const transferId = uuid.parse(req.params.transferId);
  const data = cashTransferDispatchSchema.parse(req.body);
  return repository.cashTransfersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const transfer = await repository.transferById(
        client, auth.tenantId, transferId, true
      );
      if (!transfer) {
        throw controlled(404, 'CASH_TRANSFER_NOT_FOUND', 'Transferencia no encontrada.');
      }
      assertAuthorizedBranch(req, transfer.source_branch_id);
      if (transfer.requires_approval && transfer.status !== 'APPROVED') {
        throw controlled(
          409,
          'CASH_TRANSFER_APPROVAL_REQUIRED',
          'Esta transferencia debe aprobarse antes de despacharse.'
        );
      }
      if (!['REQUESTED', 'APPROVED'].includes(transfer.status)) {
        throw controlled(
          409,
          'CASH_TRANSFER_NOT_DISPATCHABLE',
          'Esta transferencia no puede despacharse en su estado actual.'
        );
      }
      if (transfer.sender_user_id && transfer.sender_user_id !== auth.userId
        && !isOwner(req)) {
        throw controlled(
          403,
          'CASH_TRANSFER_DISPATCH_DENIED',
          'Solo quien entrega el efectivo puede despachar esta transferencia.'
        );
      }
      const recovery = await recoveryForTransfer(client, auth.tenantId, transfer);
      if (recovery) {
        const date = await cashRepository.operationalDate(client, auth.tenantId);
        if (transfer.sender_user_id !== auth.userId || !can(req, 'cash.sessions.operate')
          || !await isEligibleCashParticipant(client, auth.tenantId, date, 'CASHIER', auth.userId, transfer.source_branch_id)
          || await cashiersRepository.assignedCashierForRegister(client, auth.tenantId, transfer.cash_register_id, date) !== auth.userId) {
          throw controlled(403, 'CASH_TRANSFER_DISPATCH_DENIED', 'Solo el cajero responsable y habilitado puede despachar la recuperación.');
        }
        await assertRecoveryDestinationOpen(client, auth.tenantId, transfer);
      }
      await auditsService.assertNoOpenAudit(client, {
        tenantId: auth.tenantId,
        cashRegisterId: transfer.cash_register_id,
        vaultId: transfer.source_vault_id,
        custodianUserId: transfer.sender_user_id
      });
      const totalMinor = await resolveDenominationLines(
        client, transfer.currency, data.lines
      );
      if (totalMinor !== moneyToMinor(String(transfer.amount))) {
        throw controlled(
          422,
          'CASH_DENOMINATION_SUM_MISMATCH',
          'La suma de las denominaciones no coincide con el monto de la transferencia.'
        );
      }
      // Salida de bóveda: solo se descuenta si hay saldo suficiente, y solo
      // con el día de la bóveda abierto.
      if (transfer.source_vault_id) {
        await assertVaultDayOpen(client, auth.tenantId, transfer.source_vault_id);
        const balance = await vaultRepository.vaultBalance(
          client, auth.tenantId, transfer.source_vault_id
        );
        if (moneyToMinor(balance) < totalMinor) {
          throw controlled(
            422,
            'CASH_VAULT_INSUFFICIENT_BALANCE',
            'La bóveda de origen no tiene saldo suficiente para esta transferencia.'
          );
        }
        // Los billetes del manifiesto tienen que estar en la bóveda. La fila
        // ya está bloqueada por la comprobación de saldo de arriba.
        await assertVaultHasDenominations(
          client, auth.tenantId, transfer.source_vault_id, data.lines
        );
        await vaultRepository.createVaultMovement(client, {
          tenantId: auth.tenantId,
          branchId: transfer.source_branch_id,
          vaultId: transfer.source_vault_id,
          currency: transfer.currency,
          movementType: 'WITHDRAWAL',
          direction: 'OUTFLOW',
          amount: String(transfer.amount),
          operationalDate: String(transfer.operational_date).slice(0, 10),
          reason: `Despacho de la transferencia ${transfer.transfer_code}.`,
          sourceType: 'CASH_TRANSFER',
          sourceId: transfer.id,
          lines: data.lines,
          actorId: auth.userId,
          idempotencyKey: transfer.id
        });
      }
      // Salida de la custodia del oficial: los billetes tienen que estar en
      // su libro, y la custodia queda bloqueada mientras se descuentan.
      if (['OFFICER_TO_CASHIER', 'OFFICER_TO_VAULT'].includes(transfer.transfer_type)) {
        if (!transfer.custody_id) {
          throw controlled(
            409,
            'CASH_CUSTODY_NOT_OPEN',
            'Esta transferencia no está atada a la custodia del oficial que envía.'
          );
        }
        const custody = await vaultRepository.custodyById(
          client, auth.tenantId, transfer.custody_id, true
        );
        if (!custody || !['OPEN', 'REOPENED'].includes(custody.status)) {
          throw controlled(409, 'CASH_CUSTODY_NOT_OPEN', 'La custodia del oficial ya no está abierta.');
        }
        const available = await vaultRepository.custodyAvailableCash(
          client, auth.tenantId, custody.id
        );
        if (moneyToMinor(available.remainingCash) < 0n) {
          throw controlled(
            422,
            'CASH_CUSTODY_INSUFFICIENT_FUNDS',
            'El oficial no tiene ese efectivo disponible en su custodia.'
          );
        }
        await denominationRepository.assertOfficerHasDenominations(
          client, auth.tenantId, custody.id, data.lines
        );
        await denominationRepository.recordOfficerDenominationMovements(client, {
          tenantId: auth.tenantId,
          branchId: transfer.source_branch_id,
          custodyId: custody.id,
          officerUserId: custody.officer_user_id,
          currency: transfer.currency,
          direction: 'OUT',
          sourceType: 'CASH_TRANSFER',
          sourceId: transfer.id,
          operationalDate: String(transfer.operational_date).slice(0, 10),
          actorId: auth.userId,
          lines: data.lines
        });
      }
      // Salida de la caja del cajero: sale de su inventario al despachar.
      if (transfer.transfer_type === 'CASHIER_TO_OFFICER' && transfer.cash_session_id) {
        for (const line of data.lines) {
          const expected = await denominationRepository.expectedQuantityForDenomination(
            client, auth.tenantId, transfer.cash_session_id, line.denominationId
          );
          if (line.quantity > expected) {
            throw controlled(
              422,
              'CASH_DENOMINATION_INSUFFICIENT_INVENTORY',
              'No hay suficientes unidades de una denominación en la caja para esta transferencia.'
            );
          }
        }
        await denominationRepository.recordDenominationMovements(client, {
          tenantId: auth.tenantId,
          branchId: transfer.source_branch_id,
          cashRegisterId: transfer.cash_register_id,
          cashSessionId: transfer.cash_session_id,
          cashierUserId: transfer.sender_user_id,
          currency: transfer.currency,
          direction: 'OUT',
          sourceType: 'CASH_TRANSFER',
          sourceId: transfer.id,
          operationalDate: String(transfer.operational_date).slice(0, 10),
          actorId: auth.userId,
          lines: data.lines
        });
      }

      let sequenceCode: string | null = null;
      if (transfer.transfer_type === 'CASHIER_TO_OFFICER' && transfer.sender_user_id) {
        sequenceCode = await denominationRepository.nextCashOperationCode(client, {
          tenantId: auth.tenantId,
          kind: 'EGRESS',
          operationalDate: String(transfer.operational_date).slice(0, 10)
        });
      }

      await repository.insertLines(client, {
        tenantId: auth.tenantId,
        transferId,
        lineType: 'DISPATCHED',
        currency: transfer.currency,
        lines: data.lines
      });
      const dispatched = await repository.dispatchTransfer(client, {
        tenantId: auth.tenantId,
        transferId,
        actorId: auth.userId,
        sequenceCode,
        fromStatuses: ['REQUESTED', 'APPROVED']
      });
      if (!dispatched) {
        throw controlled(
          409,
          'CASH_TRANSFER_NOT_DISPATCHABLE',
          'Otra operación cambió el estado de esta transferencia.'
        );
      }
      // 128: el efectivo ya salió de su custodia; el mayor lo dice ahora, no
      // al recibirse. Hasta la recepción vive en la cuenta de tránsito.
      const accounting = await recordTransferDispatch(client, transfer, {
        tenantId: auth.tenantId, actorId: auth.userId
      });
      if (recovery && !accounting?.posted) {
        throw controlled(409, 'CASH_HISTORICAL_RECOVERY_ACCOUNTING_REQUIRED',
          'No se pudo contabilizar el despacho. Revisa el período y las cuentas de tránsito antes de entregar el efectivo.');
      }
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_TRANSFER_DISPATCHED',
        'cash-transfer', transferId,
        {
          branchId: transfer.source_branch_id,
          amount: String(transfer.amount),
          sequenceCode
        }
      );
      return dispatched;
    }
  );
}

/**
 * Paso 4: confirmación de recepción. Quien recibe cuenta físicamente y
 * declara su propio desglose. Solo si el monto y cada denominación coinciden
 * exactamente el dinero pasa a estar disponible; cualquier diferencia rechaza
 * la transferencia y deja el efectivo del lado de quien lo despachó.
 */
export async function receiveTransfer(req: Request) {
  const auth = authOf(req);
  const transferId = uuid.parse(req.params.transferId);
  const data = cashTransferReceiveSchema.parse(req.body);
  return repository.cashTransfersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const transfer = await repository.transferById(
        client, auth.tenantId, transferId, true
      );
      if (!transfer) {
        throw controlled(404, 'CASH_TRANSFER_NOT_FOUND', 'Transferencia no encontrada.');
      }
      assertAuthorizedBranch(req, transfer.destination_branch_id);
      if (transfer.status !== 'DISPATCHED') {
        throw controlled(
          409,
          'CASH_TRANSFER_NOT_IN_TRANSIT',
          'Esta transferencia no está despachada, así que no puede recibirse.'
        );
      }
      if (transfer.receiver_user_id && transfer.receiver_user_id !== auth.userId
        && !isOwner(req)) {
        throw controlled(
          403,
          'CASH_TRANSFER_RECEIPT_DENIED',
          'Solo quien recibe el efectivo puede confirmar esta transferencia.'
        );
      }
      const recovery = await recoveryForTransfer(client, auth.tenantId, transfer);
      if (recovery) {
        if (transfer.receiver_user_id !== auth.userId || !can(req, 'cash.custody.open')) {
          throw controlled(403, 'CASH_TRANSFER_RECEIPT_DENIED', 'Solo el oficial receptor puede confirmar el recuento.');
        }
        await assertRecoveryDestinationOpen(client, auth.tenantId, transfer);
      }
      const confirmedMinor = await resolveDenominationLines(
        client, transfer.currency, data.lines
      );
      const dispatchedLines = await repository.lines(
        client, auth.tenantId, transferId, 'DISPATCHED'
      );
      const exact = confirmedMinor === moneyToMinor(String(transfer.amount))
        && linesMatch(
          dispatchedLines.map((line: any) => ({
            denominationId: line.denominationId, quantity: line.quantity
          })),
          data.lines
        );
      if (recovery && !exact) {
        await audit(client, auth.tenantId, auth.userId, 'CASH_HISTORICAL_RECOVERY_COUNT_MISMATCH',
          'cash-transfer', transferId, {
            branchId: transfer.destination_branch_id, sessionId: recovery.sessionId,
            dispatchedAmount: String(transfer.amount), confirmedAmount: minorToMoneyText(confirmedMinor)
          });
        return { accepted: false, code: 'CASH_HISTORICAL_RECOVERY_COUNT_MISMATCH',
          message: 'El recuento no coincide. El efectivo permanece en tránsito hasta confirmar un recuento exacto.' };
      }
      await repository.insertLines(client, {
        tenantId: auth.tenantId, transferId, lineType: 'CONFIRMED', currency: transfer.currency, lines: data.lines
      });
      if (!exact) {
        // Sin coincidencia exacta no hay recepción: la transferencia queda
        // rechazada y el efectivo sigue siendo responsabilidad de quien la
        // despachó, que deberá registrar el reverso correspondiente.
        //
        // El rechazo se devuelve, no se lanza: lanzar revertiría la
        // transacción y con ella el propio rechazo y el expediente de la
        // diferencia, que es justo lo que debe quedar registrado.
        const rejected = await repository.rejectTransfer(client, {
          tenantId: auth.tenantId,
          transferId,
          actorId: auth.userId,
          reason: 'El monto o las denominaciones recibidas no coinciden con lo despachado.'
        });
        const difference = await differencesService.openDifference(client, {
          tenantId: auth.tenantId,
          branchId: transfer.destination_branch_id,
          origin: 'CASH_TRANSFER',
          vaultId: transfer.destination_vault_id ?? null,
          cashRegisterId: transfer.cash_register_id ?? null,
          cashSessionId: transfer.cash_session_id ?? null,
          transferId,
          currency: transfer.currency,
          expectedAmount: String(transfer.amount),
          declaredAmount: minorToMoneyText(confirmedMinor),
          operationalDate: String(transfer.operational_date).slice(0, 10),
          explanation: `Lo recibido no coincide con lo despachado en la `
            + `transferencia ${transfer.transfer_code}.`,
          responsibleUserId: auth.userId,
          denominationLines: data.lines.map((line) => ({
            denominationId: line.denominationId,
            expectedQuantity: dispatchedLines.find(
              (dispatched: any) => dispatched.denominationId === line.denominationId
            )?.quantity ?? 0,
            declaredQuantity: line.quantity
          })),
          actorId: auth.userId
        });
        await audit(
          client, auth.tenantId, auth.userId, 'CASH_TRANSFER_RECEIPT_REJECTED',
          'cash-transfer', transferId,
          {
            branchId: transfer.destination_branch_id,
            dispatchedAmount: String(transfer.amount),
            confirmedAmount: minorToMoneyText(confirmedMinor),
            differenceId: difference?.id ?? null
          }
        );
        return {
          accepted: false,
          code: 'CASH_TRANSFER_RECEIPT_MISMATCH',
          message: 'Lo recibido no coincide con lo despachado. La transferencia '
            + 'quedó rechazada y se abrió el expediente de la diferencia.',
          dispatchedAmount: String(transfer.amount),
          confirmedAmount: minorToMoneyText(confirmedMinor),
          difference,
          transfer: rejected
        };
      }

      const received = await repository.receiveTransfer(client, {
        tenantId: auth.tenantId,
        transferId,
        actorId: auth.userId,
        confirmedAmount: minorToMoneyText(confirmedMinor)
      });
      if (!received) {
        throw controlled(
          409,
          'CASH_TRANSFER_NOT_IN_TRANSIT',
          'Otra operación cambió el estado de esta transferencia.'
        );
      }

      // Recién aquí el dinero entra en la disponibilidad de quien recibe.
      if (transfer.destination_vault_id) {
        await assertVaultDayOpen(client, auth.tenantId, transfer.destination_vault_id);
        // Entra lo que el receptor contó, que a esta altura ya se comprobó
        // idéntico a lo despachado: un recuento distinto rechaza la
        // transferencia y abre expediente en vez de llegar hasta aquí.
        await vaultRepository.createVaultMovement(client, {
          tenantId: auth.tenantId,
          branchId: transfer.destination_branch_id,
          vaultId: transfer.destination_vault_id,
          currency: transfer.currency,
          movementType: 'FUND_IN',
          direction: 'INFLOW',
          amount: String(transfer.amount),
          operationalDate: String(transfer.operational_date).slice(0, 10),
          reason: `Recepción confirmada de la transferencia ${transfer.transfer_code}.`,
          sourceType: 'CASH_TRANSFER',
          sourceId: transfer.id,
          lines: data.lines,
          actorId: auth.userId,
          idempotencyKey: transfer.id
        });
      }
      if (transfer.transfer_type === 'OFFICER_TO_CASHIER' && transfer.cash_session_id) {
        await denominationRepository.recordDenominationMovements(client, {
          tenantId: auth.tenantId,
          branchId: transfer.destination_branch_id,
          cashRegisterId: transfer.cash_register_id,
          cashSessionId: transfer.cash_session_id,
          cashierUserId: transfer.receiver_user_id,
          currency: transfer.currency,
          direction: 'IN',
          sourceType: 'CASH_TRANSFER',
          sourceId: transfer.id,
          operationalDate: String(transfer.operational_date).slice(0, 10),
          actorId: auth.userId,
          lines: data.lines
        });
      }
      // Lo que recibe un oficial entra en su custodia y en su libro de billetes.
      if (['VAULT_TO_OFFICER', 'CASHIER_TO_OFFICER'].includes(transfer.transfer_type)) {
        const custody = transfer.custody_id
          ? await vaultRepository.custodyById(client, auth.tenantId, transfer.custody_id, true)
          : await vaultRepository.activeCustodyForOfficerForUpdate(
            client, auth.tenantId, transfer.receiver_user_id, transfer.currency
          );
        if (!custody || !['OPEN', 'REOPENED'].includes(custody.status)) {
          throw controlled(
            409,
            'CASH_CUSTODY_NOT_OPEN',
            'El oficial que recibe no tiene una custodia abierta donde entre el efectivo.'
          );
        }
        if (!transfer.custody_id) {
          await repository.setTransferCustody(client, {
            tenantId: auth.tenantId, transferId, custodyId: custody.id
          });
        }
        await denominationRepository.recordOfficerDenominationMovements(client, {
          tenantId: auth.tenantId,
          branchId: transfer.destination_branch_id,
          custodyId: custody.id,
          officerUserId: custody.officer_user_id,
          currency: transfer.currency,
          direction: 'IN',
          sourceType: 'CASH_TRANSFER',
          sourceId: transfer.id,
          operationalDate: String(transfer.operational_date).slice(0, 10),
          actorId: auth.userId,
          lines: data.lines
        });
      }
      /*
       * 128: el tramo de recepción. El efectivo sale del tránsito —donde lo
       * dejó el despacho— y entra en la custodia de destino. El crédito al
       * tránsito conserva la sucursal que despachó, así que la posición de
       * tránsito de esa sucursal vuelve a cero y la traza origen → tránsito →
       * destino queda completa sobre el mismo hecho de negocio.
       */
      const custodies = TRANSFER_CUSTODIES[transfer.transfer_type];
      if (!custodies) {
        throw controlled(
          409,
          'CASH_TRANSFER_TYPE_UNSUPPORTED',
          'Este tipo de transferencia no tiene definidas sus custodias de origen y destino.'
        );
      }
      const receivedAmount = String(transfer.amount);
      const accounting = await accountingLedger.recordAllocatedAccountingEvent(client, {
        tenantId: auth.tenantId,
        operationType: 'CASH_TRANSFER_RECEIPT',
        controlRole: null,
        sourceType: 'cash_transfer',
        sourceId: transfer.id,
        branchId: transfer.destination_branch_id,
        currency: transfer.currency,
        amount: receivedAmount,
        operationalDate: String(transfer.operational_date).slice(0, 10),
        description: `Transferencia ${transfer.transfer_code} confirmada.`,
        actorId: auth.userId,
        components: [
          { component: CUSTODY_IN_COMPONENT[custodies.to], amount: receivedAmount, branchId: transfer.destination_branch_id },
          { component: 'TRANSIT_CASH_OUT', amount: receivedAmount, branchId: transfer.source_branch_id }
        ]
      });
      if (recovery && !accounting.posted) {
        throw controlled(409, 'CASH_HISTORICAL_RECOVERY_ACCOUNTING_REQUIRED',
          'No se pudo contabilizar la recepción. El efectivo sigue en tránsito.');
      }
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_TRANSFER_RECEIVED',
        'cash-transfer', transferId,
        {
          branchId: transfer.destination_branch_id,
          confirmedAmount: minorToMoneyText(confirmedMinor)
        }
      );
      return { accepted: true, transfer: received };
    }
  );
}

/**
 * Paso 5: conciliación final. Cierra la transferencia una vez ambos extremos
 * la dan por buena; es el estado en el que deja de admitir cambios salvo un
 * reverso compensatorio.
 */
export async function reconcileTransfer(req: Request) {
  const auth = authOf(req);
  const transferId = uuid.parse(req.params.transferId);
  return repository.cashTransfersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const transfer = await repository.transferById(
        client, auth.tenantId, transferId, true
      );
      if (!transfer) {
        throw controlled(404, 'CASH_TRANSFER_NOT_FOUND', 'Transferencia no encontrada.');
      }
      assertAuthorizedBranch(req, transfer.source_branch_id);
      if (transfer.status !== 'RECEIVED') {
        throw controlled(
          409,
          'CASH_TRANSFER_NOT_RECEIVABLE',
          'Solo una transferencia recibida puede conciliarse.'
        );
      }
      const reconciled = await repository.reconcileTransfer(client, {
        tenantId: auth.tenantId, transferId, actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_TRANSFER_RECONCILED',
        'cash-transfer', transferId,
        { branchId: transfer.source_branch_id }
      );
      return reconciled;
    }
  );
}

export async function cancelTransfer(req: Request) {
  const auth = authOf(req);
  const transferId = uuid.parse(req.params.transferId);
  return repository.cashTransfersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const transfer = await repository.transferById(
        client, auth.tenantId, transferId, true
      );
      if (!transfer) {
        throw controlled(404, 'CASH_TRANSFER_NOT_FOUND', 'Transferencia no encontrada.');
      }
      assertAuthorizedBranch(req, transfer.source_branch_id);
      if (transfer.requested_by !== auth.userId && !isOwner(req)) {
        throw controlled(
          403,
          'CASH_TRANSFER_CANCEL_DENIED',
          'Solo quien solicitó la transferencia puede cancelarla.'
        );
      }
      const cancelled = await repository.cancelTransfer(client, {
        tenantId: auth.tenantId, transferId, actorId: auth.userId
      });
      if (!cancelled) {
        throw controlled(
          409,
          'CASH_TRANSFER_NOT_CANCELLABLE',
          'Una transferencia ya despachada no se cancela: debe reversarse.'
        );
      }
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_TRANSFER_CANCELLED',
        'cash-transfer', transferId, { branchId: transfer.source_branch_id }
      );
      return cancelled;
    }
  );
}

/**
 * Reverso compensatorio: la transferencia original nunca se edita ni se
 * borra. Se marca como reversada y se crea una fila nueva en sentido
 * contrario, que sigue el mismo circuito de doble control.
 */
export async function reverseTransfer(req: Request) {
  const auth = authOf(req);
  const transferId = uuid.parse(req.params.transferId);
  const data = cashTransferReversalSchema.parse(req.body);
  return repository.cashTransfersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const transfer = await repository.transferById(
        client, auth.tenantId, transferId, true
      );
      if (!transfer) {
        throw controlled(404, 'CASH_TRANSFER_NOT_FOUND', 'Transferencia no encontrada.');
      }
      assertAuthorizedBranch(req, transfer.source_branch_id);
      if (await recoveryForTransfer(client, auth.tenantId, transfer)) {
        throw controlled(409, 'CASH_HISTORICAL_RECOVERY_NOT_REVERSIBLE',
          'La recuperación histórica conserva sus hechos de origen y destino. Si el efectivo sigue en tránsito, completa su recuento.');
      }
      /*
       * Un traspaso rechazado al recibirse ya salió de su origen y nadie lo
       * recibió: el efectivo está en tránsito hacia ninguna parte. Aquí
       * vuelve a quien lo despachó —bóveda, caja o custodia del oficial— con
       * los mismos billetes que salieron. Desde la 128 el despacho sí tiene
       * asiento, así que devolver el efectivo cierra su tránsito: el tramo de
       * despacho se revierte y la custodia de origen recupera su saldo, igual
       * que lo recupera su conteo físico.
       */
      if (transfer.status === 'REJECTED' && transfer.dispatched_at && !transfer.reversed_at) {
        const returned = await repository.markReturnedToSender(client, {
          tenantId: auth.tenantId, transferId, actorId: auth.userId, reason: data.reason
        });
        if (!returned) {
          throw controlled(409, 'CASH_TRANSFER_NOT_REVERSIBLE', 'Otra operación ya devolvió este traspaso.');
        }
        const dispatchedLines = (await repository.lines(
          client, auth.tenantId, transferId, 'DISPATCHED'
        )).map((line: any) => ({ denominationId: line.denominationId, quantity: Number(line.quantity) }));
        const operationalDate = String(transfer.operational_date).slice(0, 10);
        if (transfer.source_vault_id) {
          await assertVaultDayOpen(client, auth.tenantId, transfer.source_vault_id);
          await vaultRepository.createVaultMovement(client, {
            tenantId: auth.tenantId,
            branchId: transfer.source_branch_id,
            vaultId: transfer.source_vault_id,
            currency: transfer.currency,
            movementType: 'FUND_IN',
            direction: 'INFLOW',
            amount: String(transfer.amount),
            operationalDate,
            reason: `Devolución del traspaso rechazado ${transfer.transfer_code}: ${data.reason}`,
            sourceType: 'CASH_TRANSFER',
            sourceId: transfer.id,
            lines: dispatchedLines,
            actorId: auth.userId,
            idempotencyKey: data.idempotencyKey
          });
        }
        if (transfer.transfer_type === 'CASHIER_TO_OFFICER' && transfer.cash_session_id) {
          const session = await cashRepository.sessionById(
            client, auth.tenantId, transfer.cash_session_id, true
          );
          if (!session || !['OPEN', 'REOPENED'].includes(session.status)) {
            throw controlled(409, 'CASH_SESSION_NOT_OPERABLE', 'La jornada de la que salió el efectivo ya no está abierta.');
          }
          await cashRepository.createMovement(client, {
            tenantId: auth.tenantId,
            branchId: transfer.source_branch_id,
            sessionId: session.id,
            movementType: 'FORMAL_ADJUSTMENT',
            direction: 'INFLOW',
            category: 'Devolución de traspaso rechazado',
            amount: Number(transfer.amount),
            currency: transfer.currency,
            operationalDate,
            reason: `Devolución del traspaso rechazado ${transfer.transfer_code}: ${data.reason}`,
            evidenceUrls: [],
            actorId: auth.userId,
            idempotencyKey: data.idempotencyKey,
            sequenceCode: null,
            sourceType: 'cash_transfer_return',
            sourceId: transfer.id
          });
          await denominationRepository.recordDenominationMovements(client, {
            tenantId: auth.tenantId,
            branchId: transfer.source_branch_id,
            cashRegisterId: transfer.cash_register_id,
            cashSessionId: session.id,
            cashierUserId: transfer.sender_user_id,
            currency: transfer.currency,
            direction: 'IN',
            sourceType: 'CASH_TRANSFER_RETURN',
            sourceId: transfer.id,
            operationalDate,
            actorId: auth.userId,
            lines: dispatchedLines
          });
        }
        if (['OFFICER_TO_CASHIER', 'OFFICER_TO_VAULT'].includes(transfer.transfer_type) && transfer.custody_id) {
          const custody = await vaultRepository.custodyById(client, auth.tenantId, transfer.custody_id, true);
          await denominationRepository.recordOfficerDenominationMovements(client, {
            tenantId: auth.tenantId,
            branchId: transfer.source_branch_id,
            custodyId: custody.id,
            officerUserId: custody.officer_user_id,
            currency: transfer.currency,
            direction: 'IN',
            sourceType: 'CASH_TRANSFER_RETURN',
            sourceId: transfer.id,
            operationalDate,
            actorId: auth.userId,
            lines: dispatchedLines
          });
        }
        await accountingLedger.reverseAccountingEvent(client, {
          tenantId: auth.tenantId,
          operationType: 'CASH_TRANSFER_DISPATCH',
          sourceType: 'cash_transfer',
          sourceId: transfer.id,
          operationalDate: await cashRepository.operationalDate(client, auth.tenantId),
          reason: data.reason,
          actorId: auth.userId
        });
        await audit(
          client, auth.tenantId, auth.userId, 'CASH_TRANSFER_RETURNED',
          'cash-transfer', transferId,
          { branchId: transfer.source_branch_id, reason: data.reason, amount: String(transfer.amount) }
        );
        return { ...returned, returnedToSender: true };
      }
      if (!['RECEIVED', 'RECONCILED'].includes(transfer.status)) {
        throw controlled(
          409,
          'CASH_TRANSFER_NOT_REVERSIBLE',
          'Solo una transferencia recibida o conciliada admite reverso.'
        );
      }
      const reversedOriginal = await repository.markReversed(client, {
        tenantId: auth.tenantId, transferId, actorId: auth.userId,
        reason: data.reason
      });
      if (!reversedOriginal) {
        throw controlled(
          409,
          'CASH_TRANSFER_NOT_REVERSIBLE',
          'Otra operación cambió el estado de esta transferencia.'
        );
      }
      const reversalOperationalDate = await cashRepository.operationalDate(
        client, auth.tenantId
      );
      const originalOperationType: Record<string, AccountingOperationType> = {
        VAULT_TO_OFFICER: 'OFFICER_FUNDING',
        OFFICER_TO_CASHIER: 'CASHIER_FUNDING',
        CASHIER_TO_OFFICER: 'CASHIER_FUND_RETURN',
        OFFICER_TO_VAULT: 'OFFICER_FUND_RETURN',
        VAULT_TO_VAULT: 'CASH_TRANSFER',
        EXTRAORDINARY: 'CASH_TRANSFER'
      };
      /*
       * Los asientos originales quedan REVERSED con su compensatorio; la nueva
       * transferencia inversa recorrerá su propio circuito de doble control y
       * se contabilizará de nuevo cuando ella misma se reciba.
       *
       * Un traspaso completo tiene dos tramos desde la 128 —despacho y
       * recepción— y deshacerlo es deshacer los dos: si solo se revirtiera la
       * recepción, el tránsito se quedaría con el importe para siempre. Los
       * traspasos anteriores a la 128 solo tienen el tramo de recepción, con
       * el tipo de operación de su época: por eso se busca también por él.
       */
      await accountingLedger.reverseAccountingEvent(client, {
        tenantId: auth.tenantId,
        operationType: 'CASH_TRANSFER_RECEIPT',
        legacyOperationTypes: [originalOperationType[transfer.transfer_type] as AccountingOperationType],
        sourceType: 'cash_transfer',
        sourceId: transfer.id,
        operationalDate: reversalOperationalDate,
        reason: data.reason,
        actorId: auth.userId
      });
      await accountingLedger.reverseAccountingEvent(client, {
        tenantId: auth.tenantId,
        operationType: 'CASH_TRANSFER_DISPATCH',
        sourceType: 'cash_transfer',
        sourceId: transfer.id,
        operationalDate: reversalOperationalDate,
        reason: data.reason,
        actorId: auth.userId
      });
      // El reverso invierte origen y destino conservando el resto del hecho.
      const inverseType: Record<string, string> = {
        VAULT_TO_OFFICER: 'OFFICER_TO_VAULT',
        OFFICER_TO_VAULT: 'VAULT_TO_OFFICER',
        OFFICER_TO_CASHIER: 'CASHIER_TO_OFFICER',
        CASHIER_TO_OFFICER: 'OFFICER_TO_CASHIER',
        VAULT_TO_VAULT: 'VAULT_TO_VAULT',
        EXTRAORDINARY: 'EXTRAORDINARY'
      };
      const reversal = await repository.createTransfer(client, {
        tenantId: auth.tenantId,
        transferCode: referenceNumber('REV'),
        transferType: inverseType[transfer.transfer_type] as CashTransferType,
        sourceBranchId: transfer.destination_branch_id,
        destinationBranchId: transfer.source_branch_id,
        sourceVaultId: transfer.destination_vault_id,
        destinationVaultId: transfer.source_vault_id,
        senderUserId: transfer.receiver_user_id,
        receiverUserId: transfer.sender_user_id,
        cashRegisterId: transfer.cash_register_id,
        cashSessionId: transfer.cash_session_id,
        currency: transfer.currency,
        amount: String(transfer.amount),
        operationalDate: reversalOperationalDate,
        reason: `Reverso de ${transfer.transfer_code}: ${data.reason}`,
        evidenceUrls: [],
        isExtraordinary: transfer.is_extraordinary === true,
        extraordinaryReason: transfer.extraordinary_reason,
        requiresApproval: transfer.requires_approval === true,
        actorId: auth.userId,
        idempotencyKey: data.idempotencyKey
      });
      await repository.linkReversal(client, {
        tenantId: auth.tenantId,
        reversalId: reversal.id,
        originalId: transferId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_TRANSFER_REVERSED',
        'cash-transfer', transferId,
        {
          branchId: transfer.source_branch_id,
          reversalTransferId: reversal.id,
          reason: data.reason
        }
      );
      return { original: reversedOriginal, reversal };
    }
  );
}
