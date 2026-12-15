import type { Request } from 'express';
import type { PoolClient } from 'pg';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { audit as writeAudit, referenceNumber } from '../../shared/utils.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { reauthenticateForSensitiveAction } from '../mfa/mfa.service.js';
import * as repository from './cash-audits.repository.js';
import type { CashAuditType } from './cash-audits.repository.js';
import * as cashRepository from './cash.repository.js';
import * as vaultRepository from './cash-vault.repository.js';
import * as denominationRepository from './cash-denomination.repository.js';
import * as cashiersRepository from './cash-cashiers.repository.js';
import * as differencesService from './cash-differences.service.js';
import {
  cashAuditDeclarationSchema,
  cashAuditListSchema,
  cashAuditRequestSchema,
  cashAuditResolutionSchema,
  cashAuditSignatureSchema
} from './cash.schemas.js';
import { assertCashModuleEnabled } from './cash-guards.js';
import { listPage } from './cash-list-page.js';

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
 * Bloqueo temporal del arqueo. Cualquier operación de Caja lo consulta antes
 * de mover efectivo: mientras el conteo esté en curso sobre esa caja, bóveda o
 * custodio, no se admiten operaciones nuevas.
 */
export async function assertNoOpenAudit(
  client: PoolClient,
  input: {
    tenantId: string;
    cashRegisterId?: string | null;
    vaultId?: string | null;
    custodianUserId?: string | null;
  }
): Promise<void> {
  const locked = await repository.lockActive(client, input);
  if (locked) {
    throw controlled(
      409,
      'CASH_AUDIT_IN_PROGRESS',
      'Hay un arqueo en curso sobre esta caja o bóveda. '
      + 'No se admiten operaciones nuevas hasta que el conteo termine.'
    );
  }
}

const CLOSURE_TARGET: Record<repository.CashClosureKind, string> = {
  SESSION: 'esta caja',
  CUSTODY: 'esta custodia',
  VAULT_DAY: 'esta bóveda'
};
const AUDIT_TYPE_LABEL: Record<string, string> = {
  CASHIER: 'de caja', OFFICER: 'de custodia', VAULT: 'de bóveda'
};

/**
 * Ningún cierre de Caja termina con un arqueo activo en su alcance: el conteo
 * compara contra un esperado que el cierre todavía podría mover. Se nombra el
 * arqueo por su código —lo único que se expone de él— para que la persona
 * sepa qué debe finalizarse o cancelarse. No cambia saldos ni diferencias.
 */
export async function assertNoAuditBlocksClosure(
  client: PoolClient,
  input: Parameters<typeof repository.closureBlocker>[1]
): Promise<void> {
  const blocker = await repository.closureBlocker(client, input);
  if (!blocker) return;
  const kind = AUDIT_TYPE_LABEL[blocker.auditType] ?? '';
  const stage = blocker.status === 'DECLARED'
    ? 'con el conteo declarado y pendiente de resolución'
    : 'en conteo';
  throw controlled(
    409,
    'CASH_AUDIT_BLOCKS_CLOSURE',
    `No se puede cerrar ${CLOSURE_TARGET[input.closure]}: el arqueo ${blocker.auditCode}`
      + `${kind ? ` (${kind})` : ''} está ${stage}. Debe resolverse o cancelarse antes del cierre.`,
    { auditCode: blocker.auditCode, auditType: blocker.auditType, auditStatus: blocker.status }
  );
}

/**
 * Efectivo esperado por denominación. Se deriva de los libros ya existentes
 * —el inventario de la caja o el saldo de la bóveda—, nunca de un valor que
 * el supervisor pueda escribir.
 */
async function expectedInventory(
  client: PoolClient,
  tenantId: string,
  auditRow: {
    audit_type: string;
    cash_session_id: string | null;
    vault_id: string | null;
    currency: string;
  }
): Promise<{ lines: Map<string, number>; amountMinor: bigint }> {
  const lines = new Map<string, number>();
  let amountMinor = 0n;

  if (auditRow.audit_type === 'CASHIER' && auditRow.cash_session_id) {
    const inventory = await denominationRepository.expectedInventoryBySession(
      client, tenantId, auditRow.cash_session_id
    );
    for (const row of inventory) {
      lines.set(row.denominationId, row.expectedQuantity);
      amountMinor += BigInt(row.expectedQuantity) * moneyToMinor(row.faceValue);
    }
    return { lines, amountMinor };
  }

  // Bóveda y custodia del oficial se cuentan por saldo: el libro no lleva el
  // desglose físico, así que el esperado por denominación queda en cero y la
  // comparación se hace por monto, que es el hecho que sí registra.
  if (auditRow.vault_id) {
    const balance = await vaultRepository.vaultBalance(
      client, tenantId, auditRow.vault_id
    );
    amountMinor = moneyToMinor(balance);
  }
  return { lines, amountMinor };
}

function publicAudit(row: any) {
  if (!row) return row;
  return { ...row };
}

export async function listAudits(req: Request) {
  const auth = authOf(req);
  const data = cashAuditListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  // Quien no supervisa arqueos solo ve aquellos en los que fue custodio, y
  // siempre después de iniciados: nadie los conoce por anticipado.
  const onlyMine = !can(req, 'cash.audits.request')
    && !can(req, 'cash.audits.resolve');
  return repository.cashAuditsRepository.withTenant(
    auth.tenantId,
    (client) => listPage(data, (window) => repository.audits(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? context.branchId ?? null,
      status: data.status,
      auditType: data.auditType,
      custodianUserId: onlyMine ? auth.userId : data.custodianUserId,
      operationalDate: data.operationalDate,
      from: data.from,
      to: data.to,
      ...window
    }), publicAudit)
  );
}

export async function getAudit(req: Request) {
  const auth = authOf(req);
  const auditId = uuid.parse(req.params.auditId);
  return repository.cashAuditsRepository.withTenant(auth.tenantId, async (client) => {
    const row = await repository.auditById(client, auth.tenantId, auditId);
    if (!row) {
      throw controlled(404, 'CASH_AUDIT_NOT_FOUND', 'Arqueo no encontrado.');
    }
    assertAuthorizedBranch(req, row.branch_id);
    const participants = await repository.participants(client, auth.tenantId, auditId);
    // El detalle sigue la regla del listado: quien no supervisa arqueos solo
    // ve aquellos en los que custodia o participa. Ajeno = no existe.
    if (
      !can(req, 'cash.audits.request') && !can(req, 'cash.audits.resolve')
      && row.custodian_user_id !== auth.userId
      && !participants.some((participant: { userId: string }) => participant.userId === auth.userId)
    ) {
      throw controlled(404, 'CASH_AUDIT_NOT_FOUND', 'Arqueo no encontrado.');
    }
    return {
      ...publicAudit(row),
      lines: await repository.lines(client, auth.tenantId, auditId),
      participants
    };
  });
}

/**
 * Paso 1: el supervisor solicita el arqueo. La hora la fija el backend y el
 * bloqueo temporal empieza en ese instante: el custodio se entera cuando ya
 * está en curso, nunca antes.
 *
 * Exige reautenticación porque abre un bloqueo operativo sobre una caja o
 * bóveda en producción.
 */
export async function requestAudit(req: Request) {
  const auth = authOf(req);
  const data = cashAuditRequestSchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  return repository.cashAuditsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      await reauthenticateForSensitiveAction(
        client, auth.tenantId, auth.userId, data.password, data.totpCode
      );
      const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
      const branch = await client.query(
        `SELECT currency FROM branches WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, data.branchId]
      );
      if (!branch.rowCount) {
        throw controlled(404, 'BRANCH_NOT_FOUND', 'Sucursal no encontrada.');
      }
      const currency = branch.rows[0].currency as string;
      // Antes de bloquear caja o bóveda: un cierre en curso de la sucursal
      // termina primero y la jornada que se lee abajo ya refleja su estado.
      await repository.lockScopeForAudit(client, auth.tenantId, data.branchId);

      let vaultId: string | null = null;
      let cashRegisterId: string | null = null;
      let cashSessionId: string | null = null;
      let custodianUserId: string | null = data.custodianUserId ?? null;

      if (data.auditType === 'CASHIER') {
        if (!data.cashRegisterId) {
          throw controlled(
            422, 'CASH_AUDIT_REGISTER_REQUIRED', 'Indica la caja que se arqueará.'
          );
        }
        const register = await cashRepository.registerById(
          client, auth.tenantId, data.cashRegisterId, true
        );
        if (!register) {
          throw controlled(404, 'CASH_REGISTER_NOT_FOUND', 'Caja no encontrada.');
        }
        cashRegisterId = register.id;
        // El custodio es el cajero habilitado y vigente de esa caja.
        const assigned = await cashiersRepository.assignedCashierForRegister(
          client, auth.tenantId, register.id, operationalDate
        );
        if (!assigned) {
          throw controlled(
            422,
            'CASH_CASHIER_NOT_ASSIGNED',
            'Esta caja no tiene un cajero habilitado y vigente para arquear.'
          );
        }
        custodianUserId = assigned;
        // El arqueo no cierra la jornada: solo la congela mientras se cuenta.
        const session = await client.query(
          `SELECT id FROM cash_sessions
           WHERE tenant_id = $1 AND cash_register_id = $2
             AND status IN ('OPEN','REOPENED')
           ORDER BY opened_at DESC LIMIT 1`,
          [auth.tenantId, register.id]
        );
        cashSessionId = session.rows[0]?.id ?? null;
      } else {
        const vault = await vaultRepository.ensureVault(client, {
          tenantId: auth.tenantId,
          branchId: data.branchId,
          currency,
          actorId: auth.userId
        });
        vaultId = vault.id;
        if (data.auditType === 'OFFICER' && !custodianUserId) {
          throw controlled(
            422,
            'CASH_AUDIT_CUSTODIAN_REQUIRED',
            'Indica el oficial de caja que se arqueará.'
          );
        }
      }

      if (custodianUserId === auth.userId) {
        throw controlled(
          403,
          'CASH_AUDIT_SELF_AUDIT_DENIED',
          'No puedes arquearte a ti mismo: el supervisor debe ser otra persona.'
        );
      }

      const created = await repository.createAudit(client, {
        tenantId: auth.tenantId,
        auditCode: referenceNumber('ARQ'),
        auditType: data.auditType as CashAuditType,
        branchId: data.branchId,
        vaultId,
        cashRegisterId,
        cashSessionId,
        custodianUserId,
        currency,
        operationalDate,
        actorId: auth.userId,
        idempotencyKey: data.idempotencyKey
      });

      await repository.addParticipant(client, {
        tenantId: auth.tenantId,
        auditId: created.id,
        userId: auth.userId,
        participantRole: 'SUPERVISOR'
      });
      if (custodianUserId) {
        await repository.addParticipant(client, {
          tenantId: auth.tenantId,
          auditId: created.id,
          userId: custodianUserId,
          participantRole: 'CUSTODIAN'
        });
      }
      for (const witnessId of data.witnessUserIds ?? []) {
        await repository.addParticipant(client, {
          tenantId: auth.tenantId,
          auditId: created.id,
          userId: witnessId,
          participantRole: 'WITNESS'
        });
      }

      await writeAudit(
        client, auth.tenantId, auth.userId, 'CASH_AUDIT_REQUESTED',
        'cash-audit', created.id,
        {
          branchId: data.branchId,
          auditType: data.auditType,
          cashRegisterId,
          vaultId,
          custodianUserId,
          startedAt: created.startedAt,
          operationsLocked: true
        }
      );
      return created;
    }
  );
}

/**
 * Paso 2: declaración física. El conteo lo declara quien participa; el
 * esperado lo calcula el backend desde los libros. La diferencia queda
 * registrada tal cual resulta, sin posibilidad de ajustarla.
 */
export async function declareAudit(req: Request) {
  const auth = authOf(req);
  const auditId = uuid.parse(req.params.auditId);
  const data = cashAuditDeclarationSchema.parse(req.body);
  return repository.cashAuditsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const row = await repository.auditById(client, auth.tenantId, auditId, true);
      if (!row) {
        throw controlled(404, 'CASH_AUDIT_NOT_FOUND', 'Arqueo no encontrado.');
      }
      assertAuthorizedBranch(req, row.branch_id);
      if (row.status !== 'OPEN') {
        throw controlled(
          409,
          'CASH_AUDIT_NOT_OPEN',
          'Este arqueo ya no admite una declaración de conteo.'
        );
      }

      const expected = await expectedInventory(client, auth.tenantId, row);
      const denominations = await denominationRepository.denominationsByIds(
        client, data.lines.map((line) => line.denominationId)
      );
      let declaredMinor = 0n;
      const lines: Array<{
        denominationId: string;
        expectedQuantity: number;
        declaredQuantity: number;
      }> = [];
      for (const line of data.lines) {
        const denomination = denominations.find((item) => item.id === line.denominationId);
        if (!denomination || denomination.currency !== row.currency) {
          throw controlled(
            422,
            'CASH_DENOMINATION_INVALID',
            'Una denominación indicada no corresponde a la moneda del arqueo.'
          );
        }
        declaredMinor += BigInt(line.quantity) * moneyToMinor(denomination.faceValue);
        lines.push({
          denominationId: line.denominationId,
          expectedQuantity: expected.lines.get(line.denominationId) ?? 0,
          declaredQuantity: line.quantity
        });
      }
      // Denominaciones que se esperaban y no se declararon: también son parte
      // del conteo, con cantidad declarada cero.
      for (const [denominationId, expectedQuantity] of expected.lines) {
        if (lines.some((line) => line.denominationId === denominationId)) continue;
        lines.push({ denominationId, expectedQuantity, declaredQuantity: 0 });
      }

      const differenceMinor = declaredMinor - expected.amountMinor;
      await repository.insertLines(client, {
        tenantId: auth.tenantId,
        auditId,
        currency: row.currency,
        lines
      });
      const declared = await repository.declareCount(client, {
        tenantId: auth.tenantId,
        auditId,
        actorId: auth.userId,
        expectedAmount: minorToMoneyText(expected.amountMinor),
        declaredAmount: minorToMoneyText(declaredMinor),
        differenceAmount: minorToMoneyText(differenceMinor),
        observations: data.observations ?? null,
        evidenceUrls: data.evidenceUrls
      });
      if (!declared) {
        throw controlled(
          409,
          'CASH_AUDIT_NOT_OPEN',
          'Otra operación cambió el estado de este arqueo.'
        );
      }
      await writeAudit(
        client, auth.tenantId, auth.userId, 'CASH_AUDIT_DECLARED',
        'cash-audit', auditId,
        {
          branchId: row.branch_id,
          expectedAmount: declared.expectedAmount,
          declaredAmount: declared.declaredAmount,
          differenceAmount: declared.differenceAmount
        }
      );
      return declared;
    }
  );
}

/** Firma o aceptación de un participante sobre el resultado del conteo. */
export async function signAudit(req: Request) {
  const auth = authOf(req);
  const auditId = uuid.parse(req.params.auditId);
  const data = cashAuditSignatureSchema.parse(req.body);
  return repository.cashAuditsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const row = await repository.auditById(client, auth.tenantId, auditId);
      if (!row) {
        throw controlled(404, 'CASH_AUDIT_NOT_FOUND', 'Arqueo no encontrado.');
      }
      assertAuthorizedBranch(req, row.branch_id);
      if (!['DECLARED', 'RESOLVED'].includes(row.status)) {
        throw controlled(
          409,
          'CASH_AUDIT_NOT_DECLARED',
          'Solo puede aceptarse un arqueo con el conteo ya declarado.'
        );
      }
      const accepted = await repository.acceptParticipation(client, {
        tenantId: auth.tenantId,
        auditId,
        userId: auth.userId,
        note: data.note ?? null
      });
      if (!accepted) {
        throw controlled(
          409,
          'CASH_AUDIT_ALREADY_SIGNED',
          'No participas en este arqueo o ya registraste tu aceptación.'
        );
      }
      await writeAudit(
        client, auth.tenantId, auth.userId, 'CASH_AUDIT_SIGNED',
        'cash-audit', auditId,
        { branchId: row.branch_id, note: data.note ?? null }
      );
      return accepted;
    }
  );
}

/**
 * Paso 3: resolución. Cualquier diferencia se envía al flujo de sobrantes y
 * faltantes; el supervisor no puede editar ni borrar movimientos confirmados
 * para hacerla desaparecer. Al resolver se libera el bloqueo operativo.
 */
export async function resolveAudit(req: Request) {
  const auth = authOf(req);
  const auditId = uuid.parse(req.params.auditId);
  const data = cashAuditResolutionSchema.parse(req.body);
  return repository.cashAuditsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const row = await repository.auditById(client, auth.tenantId, auditId, true);
      if (!row) {
        throw controlled(404, 'CASH_AUDIT_NOT_FOUND', 'Arqueo no encontrado.');
      }
      assertAuthorizedBranch(req, row.branch_id);
      if (row.status !== 'DECLARED') {
        throw controlled(
          409,
          'CASH_AUDIT_NOT_DECLARED',
          'Solo un arqueo con el conteo declarado puede resolverse.'
        );
      }
      if (row.custodian_user_id === auth.userId) {
        throw controlled(
          403,
          'CASH_AUDIT_SELF_RESOLUTION_DENIED',
          'El custodio arqueado no puede resolver su propio arqueo.'
        );
      }
      await reauthenticateForSensitiveAction(
        client, auth.tenantId, auth.userId, data.password, data.totpCode
      );

      const differenceMinor = moneyToMinor(String(row.difference_amount));
      let differenceId: string | null = row.difference_id ?? null;
      if (differenceMinor !== 0n && !differenceId) {
        // Un arqueo con diferencia no se cierra como aprobado: la propia base
        // de datos lo rechaza, y la diferencia viaja al flujo de sobrantes y
        // faltantes en vez de corregirse aquí.
        // El expediente completo lo abre el flujo de sobrantes y faltantes:
        // resuelve tolerancia, aprobación adicional, cuenta contable y
        // reincidencias, y conserva el desglose por denominación del arqueo.
        const difference = await differencesService.openDifference(client, {
          tenantId: auth.tenantId,
          branchId: row.branch_id,
          origin: 'SURPRISE_AUDIT',
          custodyKind: row.audit_type === 'CASHIER'
            ? 'CASHIER'
            : row.audit_type === 'OFFICER' ? 'OFFICER' : 'VAULT',
          vaultId: row.vault_id,
          cashRegisterId: row.cash_register_id,
          cashSessionId: row.cash_session_id,
          auditId,
          currency: row.currency,
          expectedAmount: String(row.expected_amount),
          declaredAmount: String(row.declared_amount),
          operationalDate: String(row.operational_date).slice(0, 10),
          explanation: `Diferencia detectada en el arqueo ${row.audit_code}: `
            + data.resolutionNotes,
          responsibleUserId: row.custodian_user_id ?? auth.userId,
          denominationLines: (
            await repository.lines(client, auth.tenantId, auditId)
          ).map((line: any) => ({
            denominationId: line.denominationId,
            expectedQuantity: line.expectedQuantity,
            declaredQuantity: line.declaredQuantity
          })),
          actorId: auth.userId
        });
        differenceId = difference?.id ?? null;
      }

      const resolvedResult = differenceMinor === 0n ? data.result : (
        data.result === 'APPROVED' ? 'OBSERVED' : data.result
      );
      const resolved = await repository.resolveAudit(client, {
        tenantId: auth.tenantId,
        auditId,
        actorId: auth.userId,
        result: resolvedResult,
        resolutionNotes: data.resolutionNotes,
        differenceId
      });
      if (!resolved) {
        throw controlled(
          409,
          'CASH_AUDIT_NOT_DECLARED',
          'Otra operación cambió el estado de este arqueo.'
        );
      }
      await writeAudit(
        client, auth.tenantId, auth.userId, 'CASH_AUDIT_RESOLVED',
        'cash-audit', auditId,
        {
          branchId: row.branch_id,
          result: resolvedResult,
          differenceAmount: String(row.difference_amount),
          differenceId,
          notes: data.resolutionNotes
        }
      );
      return resolved;
    }
  );
}

/** Cancelar solo antes de declarar el conteo; libera el bloqueo. */
export async function cancelAudit(req: Request) {
  const auth = authOf(req);
  const auditId = uuid.parse(req.params.auditId);
  return repository.cashAuditsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      await assertCashModuleEnabled(client, auth.tenantId);
      const row = await repository.auditById(client, auth.tenantId, auditId, true);
      if (!row) {
        throw controlled(404, 'CASH_AUDIT_NOT_FOUND', 'Arqueo no encontrado.');
      }
      assertAuthorizedBranch(req, row.branch_id);
      if (row.requested_by !== auth.userId && !isOwner(req)) {
        throw controlled(
          403,
          'CASH_AUDIT_CANCEL_DENIED',
          'Solo quien solicitó el arqueo puede cancelarlo.'
        );
      }
      const cancelled = await repository.cancelAudit(client, {
        tenantId: auth.tenantId, auditId, actorId: auth.userId
      });
      if (!cancelled) {
        throw controlled(
          409,
          'CASH_AUDIT_NOT_CANCELLABLE',
          'Un arqueo con el conteo ya declarado no se cancela: debe resolverse.'
        );
      }
      await writeAudit(
        client, auth.tenantId, auth.userId, 'CASH_AUDIT_CANCELLED',
        'cash-audit', auditId, { branchId: row.branch_id }
      );
      return cancelled;
    }
  );
}
