import type { Request } from 'express';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import * as branchesRepository from '../branches/branches.repository.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import * as cashRepository from './cash.repository.js';
import * as repository from './cash-cashiers.repository.js';
import { currentRequestContext } from '../../core/http/request-context.js';
import * as vaultRepository from './cash-vault.repository.js';
import * as operationalFunctions from '../users/operational-functions.repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { eligibleCashParticipants, participantKey } from './cash-operational-eligibility.js';
import {
  assignCashierSchema,
  transferCashierSchema,
  cashierAssignmentListSchema,
  cashierAssignmentStatusSchema,
  cashierCodeSchema
} from './cash.schemas.js';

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

function parseCashierAssignment(body: unknown) {
  const parsed = assignCashierSchema.safeParse(body);
  if (parsed.success) return parsed.data;
  const fields = parsed.error.flatten().fieldErrors;
  if (fields.branchId) throw controlled(422, 'OPERATIONAL_FUNCTION_BRANCH_REQUIRED', 'Indica sucursal de trabajo para Cajero.');
  if (fields.effectiveFrom) throw controlled(422, 'OPERATIONAL_FUNCTION_START_DATE_REQUIRED', 'Indica vigencia desde para Cajero.');
  if (fields.cashierUserId) throw controlled(422, 'CASHIER_ASSIGNMENT_USER_REQUIRED', 'Indica usuario a nombrar Cajero.');
  throw controlled(422, 'CASHIER_ASSIGNMENT_INVALID', 'Datos de asignación de Cajero inválidos.', { errors: fields });
}

function publicAssignment(row: any) {
  if (!row) return row;
  return {
    id: row.id,
    branchId: row.branchId,
    branchName: row.branchName,
    vaultId: row.vaultId,
    cashRegisterId: row.cashRegisterId,
    cashRegisterName: row.cashRegisterName,
    cashRegisterCode: row.cashRegisterCode,
    cashRegisterStatus: row.cashRegisterStatus,
    currency: row.currency,
    cashierUserId: row.cashierUserId,
    cashierName: row.cashierName,
    status: row.status,
    operationallyEligible: row.operationallyEligible,
    reason: row.reason,
    effectiveFrom: row.effectiveFrom,
    effectiveUntil: row.effectiveUntil,
    assignedByUserId: row.assignedByUserId,
    assignedBy: row.assignedBy,
    assignedAt: row.assignedAt,
    disabledByUserId: row.disabledByUserId,
    disabledBy: row.disabledBy,
    disabledAt: row.disabledAt,
    disabledReason: row.disabledReason,
    latestSession: row.latestSessionId ? {
      id: row.latestSessionId,
      status: row.latestSessionStatus,
      operationalDate: row.latestSessionOperationalDate,
      openedAt: row.latestSessionOpenedAt,
      lastActivityAt: row.latestSessionLastActivityAt
    } : null
  };
}

export async function listAssignments(req: Request) {
  const auth = authOf(req);
  const data = cashierAssignmentListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  const rows = await repository.cashCashiersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const rows = await repository.assignments(client, {
        tenantId: auth.tenantId,
        branchId: data.branchId ?? context.branchId ?? null,
        // El listado operativo nunca mezcla historia. El historial se pide
        // explícitamente con status=INACTIVE.
        status: data.status ?? 'ACTIVE',
        cashierUserId: data.cashierUserId
      });
      const date = await cashRepository.operationalDate(client, auth.tenantId);
      const eligible = await eligibleCashParticipants(client, auth.tenantId, date, 'CASHIER',
        rows.map(row => ({userId: row.cashierUserId, branchId: row.branchId})));
      return rows.map(row => ({...row, operationallyEligible:
        eligible.has(participantKey(row.cashierUserId, row.branchId))}));
    }
  );
  return rows.map(publicAssignment);
}

export async function assignCashier(req: Request) {
  const auth = authOf(req);
  const data = parseCashierAssignment(req.body);
  return repository.cashCashiersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const registerId = data.cashRegisterId;
      if (!registerId) {
        const branch = await client.query(
          `SELECT id FROM branches WHERE tenant_id = $1 AND id = $2 AND status = 'ACTIVE'`,
          [auth.tenantId, data.branchId]
        );
        if (!branch.rowCount) {
          throw controlled(422, 'OPERATIONAL_FUNCTION_BRANCH_INVALID', 'Sucursal no encontrada o inactiva.');
        }
        assertAuthorizedBranch(req, data.branchId);
        const cashier = await cashRepository.activeMember(client, auth.tenantId, data.cashierUserId);
        if (!cashier) throw controlled(422, 'CASHIER_ASSIGNMENT_INVALID', 'Usuario no está activo en esta empresa.');
        const assignedBranches = await branchesRepository.userAssignments(client, auth.tenantId, data.cashierUserId);
        if (!assignedBranches.some((assignment) => assignment.branchId === data.branchId)) {
          throw controlled(422, 'CASH_CASHIER_BRANCH_MISMATCH', 'Usuario no está asignado a sucursal de trabajo indicada.');
        }
        const transition = await operationalFunctions.transition(client, {
          tenantId: auth.tenantId, userId: data.cashierUserId, functionCode: 'CASHIER',
          branchId: data.branchId, effectiveFrom: data.effectiveFrom,
          effectiveUntil: data.effectiveUntil ?? null, reason: data.reason, actorId: auth.userId
        });
        const cashierCode = await operationalFunctions.identityCode(client, auth.tenantId, data.cashierUserId);
        await audit(client, auth.tenantId, auth.userId, 'CASHIER_NAMED', 'user', data.cashierUserId, {
          cashierUserId: data.cashierUserId, cashierCode, previousFunction: transition.previousFunction,
          branchId: data.branchId, effectiveFrom: data.effectiveFrom,
          effectiveUntil: data.effectiveUntil ?? null, reason: data.reason
        });
        return { ...transition.assignment, cashierCode, idempotent: transition.idempotent, cashRegisterAssignment: null };
      }
      const register = await cashRepository.registerById(
        client, auth.tenantId, registerId, true
      );
      if (!register) {
        throw controlled(404, 'CASH_REGISTER_NOT_FOUND', 'Caja no encontrada.');
      }
      assertAuthorizedBranch(req, register.branch_id);
      if (data.branchId && data.branchId !== register.branch_id) {
        throw controlled(
          422,
          'CASH_REGISTER_BRANCH_MISMATCH',
          'La caja indicada pertenece a otra sucursal.'
        );
      }
      if (register.status !== 'ACTIVE') {
        throw controlled(
          422,
          'CASH_REGISTER_NOT_ACTIVE',
          'La caja debe estar activa para asignar un cajero.'
        );
      }
      if (data.cashierUserId === auth.userId) {
        throw controlled(
          422,
          'CASH_CASHIER_SELF_ASSIGNMENT_DENIED',
          'No puedes asignarte la caja a ti mismo como cajero.'
        );
      }
      const cashier = await cashRepository.activeMember(
        client, auth.tenantId, data.cashierUserId
      );
      if (!cashier) {
        throw controlled(
          422,
          'CASH_CASHIER_INVALID',
          'El cajero seleccionado no está activo.'
        );
      }
      const cashierBranches = await branchesRepository.userAssignments(
        client, auth.tenantId, data.cashierUserId
      );
      if (!cashierBranches.some((assignment) => assignment.branchId === register.branch_id)) {
        throw controlled(
          422,
          'CASH_CASHIER_BRANCH_MISMATCH',
          'El cajero no está asignado a la sucursal de esta caja.'
        );
      }
      const existingForRegister = await repository.activeAssignmentForRegister(
        client, auth.tenantId, register.id, true
      );
      if (existingForRegister) {
        throw controlled(
          409,
          'CASH_REGISTER_ALREADY_ASSIGNED',
          'Esta caja ya tiene un cajero activo. Deshabilita la asignación actual antes de reasignar.'
        );
      }
      const existingForCashier = await repository.activeAssignmentForCashier(
        client, auth.tenantId, data.cashierUserId, true
      );
      if (existingForCashier) {
        throw controlled(
          409,
          'CASH_CASHIER_ALREADY_ASSIGNED',
          'Este cajero ya tiene una caja activa. Finaliza la asignación actual antes de reasignar.'
        );
      }
      const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
      if (data.effectiveFrom && data.effectiveFrom < operationalDate) {
        throw controlled(
          422,
          'CASH_CASHIER_EFFECTIVE_FROM_PAST',
          'La vigencia desde no puede ser anterior a la fecha operativa actual.'
        );
      }
      // La bóveda se resuelve (o crea vacía, igual que fondeo/custodia) por
      // sucursal+moneda: el perfil operativo del cajero queda ligado a ella
      // aunque la bóveda todavía no se haya fondeado nunca.
      const vault = await vaultRepository.ensureVault(client, {
        tenantId: auth.tenantId,
        branchId: register.branch_id,
        currency: register.currency,
        actorId: auth.userId
      });
      const created = await repository.createAssignment(client, {
        tenantId: auth.tenantId,
        branchId: register.branch_id,
        vaultId: vault.id,
        cashRegisterId: register.id,
        currency: register.currency,
        cashierUserId: data.cashierUserId,
        reason: data.reason,
        actorId: auth.userId,
        effectiveFrom: data.effectiveFrom ?? operationalDate,
        effectiveUntil: data.effectiveUntil ?? null,
        dualProfileException: false
      });
      await cashRepository.setMembershipOperationalType(client, {
        tenantId: auth.tenantId, userId: data.cashierUserId, operationalType: 'CASHIER'
      });
      await operationalFunctions.ensureCashOperationalAssignment(client, {
        tenantId: auth.tenantId, userId: data.cashierUserId, functionCode: 'CASHIER',
        branchId: register.branch_id, effectiveFrom: created.effectiveFrom,
        effectiveUntil: created.effectiveUntil, reason: data.reason, actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_CASHIER_ASSIGNED',
        'cash-register-assignment', created.id,
        {
          branchId: register.branch_id,
          vaultId: vault.id,
          cashRegisterId: register.id,
          cashierUserId: data.cashierUserId,
          reason: data.reason,
          effectiveFrom: created.effectiveFrom,
          effectiveUntil: created.effectiveUntil,
          dualProfileException: false
        }
      );
      return created;
    }
  );
}

/**
 * Bloquea desactivar, trasladar o cambiar la secuencia de un cajero mientras
 * tenga sesión abierta o pendiente de cuadre, entregas sin confirmar,
 * diferencias de cierre sin resolver, jornadas que nunca se cuadraron o
 * efectivo todavía en su poder.
 *
 * La regla de fondo: sacar de Caja a alguien que aún custodia efectivo
 * produciría un descuadre, porque ese dinero quedaría a nombre de quien ya no
 * es cajero. Solo se permite retirarlo con su saldo en cero y su operación
 * cuadrada.
 */
async function assertNoPendingOperationalState(
  client: any,
  tenantId: string,
  cashRegisterId: string,
  cashierUserId: string,
  options: { forWithdrawal?: boolean } = {}
) {
  const activeSessions = await cashRepository.activeRegisterSessions(
    client, tenantId, cashRegisterId
  );
  if (activeSessions > 0) {
    throw controlled(
      409,
      'CASH_CASHIER_ASSIGNMENT_HAS_ACTIVE_SESSION',
      'No puedes modificar al cajero mientras su jornada siga abierta o pendiente de cuadre.'
    );
  }
  const pendingDeliveries = await repository.pendingDeliveriesForCashier(
    client, tenantId, cashierUserId
  );
  if (pendingDeliveries > 0) {
    throw controlled(
      409,
      'CASH_CASHIER_ASSIGNMENT_HAS_PENDING_DELIVERY',
      'No puedes modificar al cajero mientras tenga entregas de fondo sin confirmar.'
    );
  }
  const unresolvedDifferences = await repository.unresolvedDifferencesForCashier(
    client, tenantId, cashierUserId
  );
  if (unresolvedDifferences > 0) {
    throw controlled(
      409,
      'CASH_CASHIER_ASSIGNMENT_HAS_UNRESOLVED_DIFFERENCE',
      'No puedes modificar al cajero mientras tenga diferencias de cuadre sin resolver.'
    );
  }
  // Cuadre previo y saldo en cero solo se exigen al sacarlo de Caja: cambiar
  // el prefijo de su secuencia no mueve dinero ni cambia responsables.
  if (!options.forWithdrawal) return;
  const withoutClosure = await repository.sessionsWithoutClosureForCashier(
    client, tenantId, cashierUserId
  );
  if (withoutClosure > 0) {
    throw controlled(
      409,
      'CASH_CASHIER_ASSIGNMENT_NOT_RECONCILED',
      'No puedes retirar al cajero mientras tenga jornadas sin cuadrar. '
      + 'Debe declararse y cerrarse su cuadre antes de sacarlo de Caja.'
    );
  }
  // Último control antes de retirarlo: su efectivo debe estar en cero. Si
  // todavía custodia dinero, sacarlo de Caja dejaría ese efectivo sin
  // responsable y descuadraría la bóveda.
  const outstanding = await repository.outstandingCashForCashier(
    client, tenantId, cashierUserId
  );
  if (outstanding.length > 0) {
    const detail = outstanding
      .map((row) => `${row.currency} ${minorToMoneyText(moneyToMinor(row.amount))}`)
      .join(', ');
    throw controlled(
      409,
      'CASH_CASHIER_ASSIGNMENT_HAS_CASH_ON_HAND',
      `No puedes retirar al cajero mientras conserve efectivo en su caja (${detail}). `
      + 'Debe entregar el fondo al oficial y quedar en cero antes de salir de Caja.',
      { outstanding }
    );
  }
}

export async function changeAssignmentStatus(req: Request) {
  const auth = authOf(req);
  const assignmentId = uuid.parse(req.params.assignmentId);
  const data = cashierAssignmentStatusSchema.parse(req.body);
  return repository.cashCashiersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.assignmentById(
        client, auth.tenantId, assignmentId, true
      );
      if (!previous) {
        throw controlled(
          404,
          'CASH_CASHIER_ASSIGNMENT_NOT_FOUND',
          'Asignación de cajero no encontrada.'
        );
      }
      assertAuthorizedBranch(req, previous.branch_id);
      if (previous.status !== 'ACTIVE') {
        throw controlled(
          409,
          'CASH_CASHIER_ASSIGNMENT_ALREADY_INACTIVE',
          'Esta asignación ya finalizó y no puede reactivarse. Crea una asignación nueva.'
        );
      }
      await assertNoPendingOperationalState(
        client, auth.tenantId, previous.cash_register_id, previous.cashier_user_id,
        { forWithdrawal: true }
      );
      const current = await repository.disableAssignment(client, {
        tenantId: auth.tenantId,
        assignmentId,
        actorId: auth.userId,
        reason: data.reason
      });
      await cashRepository.setMembershipOperationalType(client, {
        tenantId: auth.tenantId, userId: previous.cashier_user_id, operationalType: 'GENERAL'
      });
      await operationalFunctions.finish(client, {
        tenantId: auth.tenantId, userId: previous.cashier_user_id, functionCode: 'CASHIER',
        actorId: auth.userId, reason: data.reason
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_CASHIER_DISABLED',
        'cash-register-assignment', assignmentId,
        { branchId: previous.branch_id, previous, current, reason: data.reason }
      );
      return current;
    }
  );
}

/**
 * La condición de cajero es la asignación activa en cash_register_assignments,
 * nunca el rol. Un perfil mixto (por ejemplo Cobrador + cajero) conserva sus
 * demás permisos y aparece aquí solo si tiene una caja propia habilitada.
 */
/**
 * Cambia a un cajero de caja, dentro de su misma sucursal.
 *
 * Se hace en una sola transacción: la asignación vigente se deshabilita y
 * nace otra en la caja de destino. Encadenar las dos llamadas desde el
 * navegador dejaría al cajero fuera de Caja si la segunda fallara.
 *
 * Cambiar de sucursal es otra decisión y no se hace aquí: primero se
 * autoriza a la persona en la nueva sucursal desde Usuarios, y después el
 * oficial de caja de esa sucursal le asigna una caja.
 *
 * Antes de mover nada se exige lo mismo que para retirarlo: jornada cerrada,
 * cuadre hecho, entregas confirmadas, diferencias resueltas y efectivo en
 * cero. Mover a alguien que todavía custodia dinero dejaría ese efectivo a
 * nombre de una caja que ya no opera.
 */
export async function transferCashier(req: Request) {
  const auth = authOf(req);
  const assignmentId = uuid.parse(req.params.assignmentId);
  const data = transferCashierSchema.parse(req.body);
  return repository.cashCashiersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.assignmentById(
        client, auth.tenantId, assignmentId, true
      );
      if (!previous) {
        throw controlled(
          404,
          'CASH_CASHIER_ASSIGNMENT_NOT_FOUND',
          'Asignación de cajero no encontrada.'
        );
      }
      assertAuthorizedBranch(req, previous.branch_id);
      if (previous.status !== 'ACTIVE') {
        throw controlled(
          409,
          'CASH_CASHIER_ASSIGNMENT_ALREADY_INACTIVE',
          'Solo se traslada una asignación activa.'
        );
      }

      const targetRegisterId = data.cashRegisterId;
      if (targetRegisterId === previous.cash_register_id) {
        throw controlled(
          422,
          'CASH_CASHIER_TRANSFER_SAME_REGISTER',
          'El cajero ya está asignado a esa caja.'
        );
      }
      const target = await cashRepository.registerById(
        client, auth.tenantId, targetRegisterId, true
      );
      if (!target) {
        throw controlled(404, 'CASH_REGISTER_NOT_FOUND', 'Caja de destino no encontrada.');
      }
      assertAuthorizedBranch(req, target.branch_id);
      // Cambiar de caja no es cambiar de sucursal. Quien supervisa una
      // sucursal decide en qué ventanilla se sienta su cajero; a qué sucursal
      // pertenece una persona lo decide quien administra usuarios, desde
      // Usuarios. Sin esta línea, un oficial autorizado en dos sucursales
      // podría mover personal de una a otra sin que nadie lo aprobara.
      if (target.branch_id !== previous.branch_id) {
        throw controlled(
          422,
          'CASH_CASHIER_TRANSFER_CROSS_BRANCH',
          'Esta caja pertenece a otra sucursal. Para mover al cajero de '
          + 'sucursal, autorízalo primero en la nueva sucursal desde Usuarios; '
          + 'después podrá asignársele una caja allí.'
        );
      }
      if (target.status !== 'ACTIVE') {
        throw controlled(
          422,
          'CASH_REGISTER_NOT_ACTIVE',
          'La caja de destino debe estar activa.'
        );
      }
      const occupied = await repository.activeAssignmentForRegister(
        client, auth.tenantId, target.id, true
      );
      if (occupied) {
        throw controlled(
          409,
          'CASH_REGISTER_ALREADY_ASSIGNED',
          'La caja de destino ya tiene un cajero activo.'
        );
      }
      const cashierAlreadyAssigned = await repository.activeAssignmentForCashier(
        client, auth.tenantId, previous.cashier_user_id, true
      );
      if (cashierAlreadyAssigned && cashierAlreadyAssigned.id !== previous.id) {
        throw controlled(
          409,
          'CASH_CASHIER_ALREADY_ASSIGNED',
          'Este cajero ya tiene otra caja activa.'
        );
      }
      // La sucursal es la misma, así que su autorización sigue vigente; se
      // vuelve a comprobar por si se le retiró mientras tanto.
      const cashierBranches = await branchesRepository.userAssignments(
        client, auth.tenantId, previous.cashier_user_id
      );
      if (!cashierBranches.some((assignment) => assignment.branchId === target.branch_id)) {
        throw controlled(
          422,
          'CASH_CASHIER_BRANCH_MISMATCH',
          'El cajero ya no está autorizado en esta sucursal. '
          + 'Revísalo en Usuarios antes de asignarle una caja.'
        );
      }

      // Mismas exigencias que para sacarlo de Caja: sin dinero en su poder.
      await assertNoPendingOperationalState(
        client, auth.tenantId, previous.cash_register_id, previous.cashier_user_id,
        { forWithdrawal: true }
      );

      const disabled = await repository.disableAssignment(client, {
        tenantId: auth.tenantId,
        assignmentId,
        actorId: auth.userId,
        reason: data.reason
      });
      const vault = await vaultRepository.ensureVault(client, {
        tenantId: auth.tenantId,
        branchId: target.branch_id,
        currency: target.currency,
        actorId: auth.userId
      });
      const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
      const created = await repository.createAssignment(client, {
        tenantId: auth.tenantId,
        branchId: target.branch_id,
        vaultId: vault.id,
        cashRegisterId: target.id,
        currency: target.currency,
        cashierUserId: previous.cashier_user_id,
        reason: data.reason,
        actorId: auth.userId,
        effectiveFrom: operationalDate,
        effectiveUntil: null,
        dualProfileException: false
      });
      // Sigue siendo cajero: el traslado no lo saca de Caja.
      await cashRepository.setMembershipOperationalType(client, {
        tenantId: auth.tenantId,
        userId: previous.cashier_user_id,
        operationalType: 'CASHIER'
      });
      await operationalFunctions.finish(client, {
        tenantId: auth.tenantId, userId: previous.cashier_user_id,
        functionCode: 'CASHIER', actorId: auth.userId, reason: data.reason
      });
      await operationalFunctions.assign(client, {
        tenantId: auth.tenantId, userId: previous.cashier_user_id, functionCode: 'CASHIER',
        branchId: target.branch_id, effectiveFrom: operationalDate,
        effectiveUntil: null, reason: data.reason, actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_CASHIER_TRANSFERRED',
        'cash-register-assignment', created.id,
        {
          reason: data.reason,
          cashierUserId: previous.cashier_user_id,
          from: {
            assignmentId,
            branchId: previous.branch_id,
            cashRegisterId: previous.cash_register_id,
            currency: previous.currency
          },
          to: {
            assignmentId: created.id,
            branchId: target.branch_id,
            cashRegisterId: target.id,
            currency: target.currency
          },
          disabled
        }
      );
      return created;
    }
  );
}

export async function cashierProfile(req: Request) {
  const auth = authOf(req);
  const cashierUserId = uuid.parse(req.params.cashierUserId);
  if (cashierUserId !== auth.userId && !isOwner(req) && !can(req, 'cash.cashiers.manage')) {
    throw controlled(403, 'CASH_CASHIER_PROFILE_ACCESS_DENIED', 'No tienes permiso para consultar este perfil de cajero.');
  }
  return repository.cashCashiersRepository.withTenant(auth.tenantId, async (client) => {
    const assignments = await repository.assignments(client, {
      tenantId: auth.tenantId,
      branchId: null,
      cashierUserId
    });
    const cashierCode = await operationalFunctions.identityCode(client, auth.tenantId, cashierUserId);
    const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
    return {
      isCashier: assignments.some((row: any) =>
        row.status === 'ACTIVE'
        && row.effectiveFrom <= operationalDate
        && (!row.effectiveUntil || row.effectiveUntil >= operationalDate)),
      assignments: assignments.map(publicAssignment),
      // Quién es: código humano permanente del cajero. Las secuencias CJ/EG
      // ya no pertenecen al cajero sino a la empresa (158).
      cashierCode
    };
  });
}

/**
 * Las secuencias de ingresos y egresos por cajero se retiraron en la 158.
 *
 * La ruta se conserva para responder con claridad a un cliente antiguo, pero
 * no configura ni genera números: CJ y EG son series globales de la empresa
 * y se administran en Administración → Numeraciones y secuencias.
 */
export async function retiredCashierSequence(_req: Request): Promise<never> {
  throw controlled(
    410,
    'CASH_CASHIER_SEQUENCE_RETIRED',
    'Las secuencias de ingresos y egresos son de la empresa. Configúralas en Administración → Numeraciones y secuencias.'
  );
}

/**
 * Cambia el código humano de un cajero (CAJ0001, CAJEPRUEBA, CAJ-MARIA).
 *
 * Identifica a la persona: no depende de sucursal, caja, jornada ni series
 * CJ/EG, y no consume números. El UUID del usuario sigue siendo la identidad
 * de autenticación, permisos y auditoría, así que cambiar el código no altera
 * la autoría de operaciones anteriores; los recibos ya emitidos conservan el
 * código que tenían en su comprobante. Único por empresa sin distinguir
 * mayúsculas (se normaliza; la base exige la forma en mayúsculas).
 */
export async function updateCashierCode(req: Request) {
  const auth = authOf(req);
  const cashierUserId = uuid.parse(req.params.cashierUserId);
  const data = cashierCodeSchema.parse(req.body);
  if (!can(req, 'cash.cashiers.manage')) {
    throw controlled(403, 'CASH_CASHIER_CODE_DENIED', 'No tienes permiso para cambiar el código de este cajero.');
  }
  return repository.cashCashiersRepository.withTenant(auth.tenantId, async (client) => {
    // Un administrador de sucursal solo gestiona cajeros que hayan trabajado
    // en una sucursal que ve; fuera de su alcance el cajero no existe para él.
    const context = branchContextOf(req);
    if (!context.canViewAll) {
      const assignments = await repository.assignments(client, {
        tenantId: auth.tenantId,
        branchId: null,
        cashierUserId
      });
      if (!assignments.some((row: any) => context.allowedBranchIds.includes(row.branchId))) {
        throw controlled(404, 'CASH_CASHIER_IDENTITY_NOT_FOUND', 'El cajero no existe o no está en tu alcance.');
      }
    }
    const current = await client.query<{ cashierCode: string }>(
      `SELECT cashier_code AS "cashierCode"
         FROM cashier_identities_132
        WHERE tenant_id = $1 AND user_id = $2
        FOR UPDATE`,
      [auth.tenantId, cashierUserId]
    );
    const previousCode = current.rows[0]?.cashierCode;
    if (!previousCode) {
      throw controlled(404, 'CASH_CASHIER_IDENTITY_NOT_FOUND', 'El usuario no tiene identidad de cajero.');
    }
    if (previousCode === data.code) {
      return { cashierUserId, cashierCode: previousCode, previousCode, changed: false };
    }
    try {
      await client.query(
        `UPDATE cashier_identities_132 SET cashier_code = $3
          WHERE tenant_id = $1 AND user_id = $2`,
        [auth.tenantId, cashierUserId, data.code]
      );
    } catch (error: any) {
      if (error?.code === '23505') {
        throw controlled(409, 'CASH_CASHIER_CODE_TAKEN', 'Otro cajero de la empresa ya usa ese código.');
      }
      if (error?.code === '23514') {
        throw controlled(422, 'CASH_CASHIER_CODE_INVALID', 'El código no cumple el formato permitido.');
      }
      throw error;
    }
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_CASHIER_CODE_UPDATED',
      'cash-cashier-identity', cashierUserId,
      {
        cashierUserId,
        previousCode,
        newCode: data.code,
        reason: data.reason,
        correlationId: currentRequestContext()?.requestId ?? null
      }
    );
    return { cashierUserId, cashierCode: data.code, previousCode, changed: true };
  });
}

/**
 * Coherencia al mover a un usuario de sucursal. Mover a alguien de sucursal
 * nunca se bloquea por su rol ni por su tipo, pero su perfil operativo tiene
 * que ir acorde: no puede quedar como cajero de una caja en una sucursal a la
 * que ya no pertenece.
 *
 * Si la asignación se puede cerrar limpiamente (sin efectivo encima y con su
 * cuadre hecho), se retira aquí de forma auditada. Si no, se propaga el mismo
 * error que explica exactamente qué falta: sacarlo así causaría un descuadre.
 */
export async function withdrawCashierOutsideBranches(
  client: any,
  input: {
    tenantId: string;
    userId: string;
    branchIds: string[];
    actorId: string;
    reason: string;
  }
): Promise<string[]> {
  const assignments = await repository.assignments(client, {
    tenantId: input.tenantId,
    branchId: null,
    status: 'ACTIVE',
    cashierUserId: input.userId
  });
  const orphaned = assignments.filter(
    (assignment: any) => !input.branchIds.includes(assignment.branchId)
  );
  const withdrawn: string[] = [];
  for (const assignment of orphaned) {
    await assertNoPendingOperationalState(
      client, input.tenantId, assignment.cashRegisterId, input.userId,
      { forWithdrawal: true }
    );
    await repository.disableAssignment(client, {
      tenantId: input.tenantId,
      assignmentId: assignment.id,
      actorId: input.actorId,
      reason: `Traslado de sucursal: ${input.reason}`
    });
    await cashRepository.setMembershipOperationalType(client, {
      tenantId: input.tenantId, userId: input.userId, operationalType: 'GENERAL'
    });
    await operationalFunctions.finish(client, {
      tenantId: input.tenantId, userId: input.userId, functionCode: 'CASHIER',
      actorId: input.actorId, reason: input.reason
    });
    await audit(
      client, input.tenantId, input.actorId, 'CASH_CASHIER_DISABLED',
      'cash-register-assignment', assignment.id,
      {
        branchId: assignment.branchId,
        cause: 'BRANCH_SCOPE_CHANGED',
        reason: input.reason
      }
    );
    withdrawn.push(assignment.id);
  }
  return withdrawn;
}

/**
 * Traslada el perfil de Cajero junto con la sucursal principal. Se ejecuta
 * dentro de la misma transacción que cambia el alcance del usuario: nunca
 * deja la sucursal nueva guardada con la caja anterior todavía activa.
 */
export async function relocateCashierToPrimaryBranch(
  client: any,
  input: {
    tenantId: string;
    userId: string;
    primaryBranchId: string;
    actorId: string;
    reason: string;
  }
): Promise<{ previousAssignmentId: string; currentAssignmentId: string } | null> {
  const active = (await repository.assignments(client, {
    tenantId: input.tenantId,
    branchId: null,
    status: 'ACTIVE',
    cashierUserId: input.userId
  }))[0];
  if (!active || active.branchId === input.primaryBranchId) return null;

  await assertNoPendingOperationalState(
    client,
    input.tenantId,
    active.cashRegisterId,
    input.userId,
    { forWithdrawal: true }
  );
  const registerId = await cashRepository.ensureDefaultRegister(client, {
    tenantId: input.tenantId,
    branchId: input.primaryBranchId,
    actorId: input.actorId
  });
  const register = await cashRepository.registerById(
    client, input.tenantId, registerId, true
  );
  if (!register || register.status !== 'ACTIVE') {
    throw controlled(422, 'CASH_REGISTER_NOT_ACTIVE', 'La sucursal destino no tiene una caja activa.');
  }
  const occupied = await repository.activeAssignmentForRegister(
    client, input.tenantId, register.id, true
  );
  if (occupied && occupied.cashier_user_id !== input.userId) {
    throw controlled(
      409,
      'CASH_REGISTER_ALREADY_ASSIGNED',
      'La caja de la sucursal destino ya tiene un cajero activo.'
    );
  }
  const vault = await vaultRepository.ensureVault(client, {
    tenantId: input.tenantId,
    branchId: input.primaryBranchId,
    currency: register.currency,
    actorId: input.actorId
  });
  const operationalDate = await cashRepository.operationalDate(client, input.tenantId);
  await repository.disableAssignment(client, {
    tenantId: input.tenantId,
    assignmentId: active.id,
    actorId: input.actorId,
    reason: `Traslado de sucursal: ${input.reason}`
  });
  const current = await repository.createAssignment(client, {
    tenantId: input.tenantId,
    branchId: input.primaryBranchId,
    vaultId: vault.id,
    cashRegisterId: register.id,
    currency: register.currency,
    cashierUserId: input.userId,
    reason: input.reason,
    actorId: input.actorId,
    effectiveFrom: operationalDate,
    effectiveUntil: active.effectiveUntil ?? null,
    dualProfileException: false
  });
  await cashRepository.setMembershipOperationalType(client, {
    tenantId: input.tenantId, userId: input.userId, operationalType: 'CASHIER'
  });
  await operationalFunctions.finish(client, {
    tenantId: input.tenantId, userId: input.userId, functionCode: 'CASHIER',
    actorId: input.actorId, reason: input.reason
  });
  await operationalFunctions.assign(client, {
    tenantId: input.tenantId, userId: input.userId, functionCode: 'CASHIER',
    branchId: input.primaryBranchId, effectiveFrom: operationalDate,
    effectiveUntil: null, reason: input.reason, actorId: input.actorId
  });
  await audit(
    client, input.tenantId, input.actorId, 'CASH_CASHIER_TRANSFERRED',
    'cash-register-assignment', current.id,
    {
      previousAssignmentId: active.id,
      previousBranchId: active.branchId,
      branchId: input.primaryBranchId,
      cause: 'PRIMARY_BRANCH_CHANGED',
      reason: input.reason
    }
  );
  return { previousAssignmentId: active.id, currentAssignmentId: current.id };
}
