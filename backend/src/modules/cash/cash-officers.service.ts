import type { Request } from 'express';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import * as branchesRepository from '../branches/branches.repository.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import * as cashRepository from './cash.repository.js';
import * as repository from './cash-officers.repository.js';
import * as vaultRepository from './cash-vault.repository.js';
import * as operationalFunctions from '../users/operational-functions.repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { eligibleCashParticipants, participantKey } from './cash-operational-eligibility.js';
import {
  assignOfficerSchema,
  officerAssignmentListSchema,
  officerAssignmentStatusSchema
} from './cash.schemas.js';

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

function isOwner(req: Request): boolean {
  return authOf(req).isTenantOwner === true;
}

function can(req: Request, permission: string): boolean {
  return isOwner(req) || hasPermission(authOf(req), permission);
}

function publicAssignment(row: any) {
  if (!row) return row;
  return {
    id: row.id,
    branchId: row.branchId,
    branchName: row.branchName,
    vaultId: row.vaultId,
    currency: row.currency,
    custodyStatus: row.custodyStatus ?? null,
    officerUserId: row.officerUserId,
    officerName: row.officerName,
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
    disabledReason: row.disabledReason
  };
}

export async function listAssignments(req: Request) {
  const auth = authOf(req);
  const data = officerAssignmentListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  const rows = await repository.cashOfficersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const rows = await repository.assignments(client, {
        tenantId: auth.tenantId,
        branchId: data.branchId ?? context.branchId ?? null,
        status: data.status,
        officerUserId: data.officerUserId
      });
      const date = await cashRepository.operationalDate(client, auth.tenantId);
      const eligible = await eligibleCashParticipants(client, auth.tenantId, date, 'CASH_OFFICER',
        rows.map(row => ({userId: row.officerUserId, branchId: row.branchId})));
      return rows.map(row => ({...row, operationallyEligible:
        eligible.has(participantKey(row.officerUserId, row.branchId))}));
    }
  );
  return rows.map(publicAssignment);
}

/**
 * Bloquea desactivar o trasladar al oficial mientras tenga custodia sin
 * cerrar, entregas sin confirmar o diferencias de cuadre sin resolver.
 * Primero debe completarse su cierre operativo.
 */
async function assertNoPendingOperationalState(
  client: any,
  tenantId: string,
  officerUserId: string
) {
  const pendingCustody = await repository.pendingCustodyForOfficer(client, tenantId, officerUserId);
  if (pendingCustody > 0) {
    throw controlled(
      409,
      'CASH_OFFICER_ASSIGNMENT_HAS_PENDING_CUSTODY',
      'No puedes modificar al oficial mientras tenga una custodia sin cerrar.'
    );
  }
  const pendingDeliveries = await repository.pendingDeliveriesForOfficer(client, tenantId, officerUserId);
  if (pendingDeliveries > 0) {
    throw controlled(
      409,
      'CASH_OFFICER_ASSIGNMENT_HAS_PENDING_DELIVERY',
      'No puedes modificar al oficial mientras tenga entregas sin confirmar.'
    );
  }
  const unresolvedDifferences = await repository.unresolvedDifferencesForOfficer(client, tenantId, officerUserId);
  if (unresolvedDifferences > 0) {
    throw controlled(
      409,
      'CASH_OFFICER_ASSIGNMENT_HAS_UNRESOLVED_DIFFERENCE',
      'No puedes modificar al oficial mientras tenga diferencias de cuadre sin resolver.'
    );
  }
}

export async function assignOfficer(req: Request) {
  const auth = authOf(req);
  const data = assignOfficerSchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  return repository.cashOfficersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      if (data.officerUserId === auth.userId && !isOwner(req)) {
        throw controlled(
          422,
          'CASH_OFFICER_SELF_ASSIGNMENT_DENIED',
          'No puedes asignarte la bóveda a ti mismo como oficial.'
        );
      }
      const officer = await cashRepository.activeMember(client, auth.tenantId, data.officerUserId);
      if (!officer) {
        throw controlled(422, 'CASH_OFFICER_INVALID', 'El oficial seleccionado no está activo.');
      }
      const officerBranches = await branchesRepository.userAssignments(
        client, auth.tenantId, data.officerUserId
      );
      if (!officerBranches.some((assignment) => assignment.branchId === data.branchId)) {
        throw controlled(
          422,
          'CASH_OFFICER_BRANCH_MISMATCH',
          'El oficial no está asignado a esta sucursal.'
        );
      }
      // La moneda la define la sucursal, no quien administra al usuario: una
      // sucursal opera en una sola moneda y su bóveda la hereda.
      const branch = await client.query(
        `SELECT currency FROM branches WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, data.branchId]
      );
      if (!branch.rowCount) {
        throw controlled(404, 'BRANCH_NOT_FOUND', 'Sucursal no encontrada.');
      }
      const branchCurrency = branch.rows[0].currency as string;
      if (data.currency && data.currency !== branchCurrency) {
        throw controlled(
          422,
          'CASH_BRANCH_CURRENCY_MISMATCH',
          `Esta sucursal opera en ${branchCurrency}. La moneda no se elige por usuario.`
        );
      }
      const vault = await vaultRepository.ensureVault(client, {
        tenantId: auth.tenantId,
        branchId: data.branchId,
        currency: branchCurrency,
        actorId: auth.userId
      });
      const existingForVault = await repository.activeOfficerForVault(
        client, auth.tenantId, vault.id, await cashRepository.operationalDate(client, auth.tenantId)
      );
      if (existingForVault.length > 0 && !existingForVault.includes(data.officerUserId)) {
        throw controlled(
          409,
          'CASH_VAULT_ALREADY_HAS_OFFICER',
          'Esta bóveda ya tiene un oficial activo. Retíralo antes de asignar otro.'
        );
      }
      const existingForOfficer = await repository.activeAssignmentForOfficer(
        client, auth.tenantId, data.officerUserId, true
      );
      if (existingForOfficer) {
        throw controlled(
          409,
          'CASH_OFFICER_ALREADY_ASSIGNED',
          'Este oficial ya tiene una bóveda activa. Retíralo antes de reasignar.'
        );
      }
      const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
      if (data.effectiveFrom && data.effectiveFrom < operationalDate) {
        throw controlled(
          422,
          'CASH_OFFICER_EFFECTIVE_FROM_PAST',
          'La vigencia desde no puede ser anterior a la fecha operativa actual.'
        );
      }
      const created = await repository.createAssignment(client, {
        tenantId: auth.tenantId,
        branchId: data.branchId,
        vaultId: vault.id,
        officerUserId: data.officerUserId,
        reason: data.reason,
        actorId: auth.userId,
        effectiveFrom: data.effectiveFrom ?? operationalDate,
        effectiveUntil: data.effectiveUntil ?? null,
        dualProfileException: false
      });
      await cashRepository.setMembershipOperationalType(client, {
        tenantId: auth.tenantId, userId: data.officerUserId, operationalType: 'CASH_OFFICER'
      });
      await operationalFunctions.ensureCashOfficerAssignment(client, {
        tenantId: auth.tenantId, userId: data.officerUserId,
        branchId: data.branchId, effectiveFrom: created.effectiveFrom,
        effectiveUntil: created.effectiveUntil, reason: data.reason, actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_OFFICER_ASSIGNED',
        'cash-officer-assignment', created.id,
        {
          branchId: data.branchId,
          vaultId: vault.id,
          officerUserId: data.officerUserId,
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

export async function changeAssignmentStatus(req: Request) {
  const auth = authOf(req);
  const assignmentId = uuid.parse(req.params.assignmentId);
  const data = officerAssignmentStatusSchema.parse(req.body);
  return repository.cashOfficersRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.assignmentById(client, auth.tenantId, assignmentId, true);
      if (!previous) {
        throw controlled(404, 'CASH_OFFICER_ASSIGNMENT_NOT_FOUND', 'Asignación de oficial no encontrada.');
      }
      assertAuthorizedBranch(req, previous.branch_id);
      if (data.action === 'DISABLE') {
        if (previous.status !== 'ACTIVE') {
          throw controlled(409, 'CASH_OFFICER_ASSIGNMENT_ALREADY_INACTIVE', 'Esta asignación ya está inactiva.');
        }
        await assertNoPendingOperationalState(client, auth.tenantId, previous.officer_user_id);
        const current = await repository.disableAssignment(client, {
          tenantId: auth.tenantId,
          assignmentId,
          actorId: auth.userId,
          reason: data.reason
        });
        await cashRepository.setMembershipOperationalType(client, {
          tenantId: auth.tenantId, userId: previous.officer_user_id, operationalType: 'GENERAL'
        });
        await operationalFunctions.finish(client, {
          tenantId: auth.tenantId, userId: previous.officer_user_id,
          functionCode: 'CASH_OFFICER', actorId: auth.userId, reason: data.reason
        });
        await audit(
          client, auth.tenantId, auth.userId, 'CASH_OFFICER_DISABLED',
          'cash-officer-assignment', assignmentId,
          { branchId: previous.branch_id, previous, current, reason: data.reason }
        );
        return current;
      }
      if (previous.status === 'ACTIVE') {
        throw controlled(409, 'CASH_OFFICER_ASSIGNMENT_ALREADY_ACTIVE', 'Esta asignación ya está activa.');
      }
      const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
      const conflictingVault = await repository.activeOfficerForVault(
        client, auth.tenantId, previous.vault_id, operationalDate
      );
      if (conflictingVault.length > 0) {
        throw controlled(409, 'CASH_VAULT_ALREADY_HAS_OFFICER', 'Esta bóveda ya tiene otro oficial activo.');
      }
      const conflictingOfficer = await repository.activeAssignmentForOfficer(
        client, auth.tenantId, previous.officer_user_id, true
      );
      if (conflictingOfficer) {
        throw controlled(409, 'CASH_OFFICER_ALREADY_ASSIGNED', 'Este oficial ya tiene otra bóveda activa.');
      }
      const current = await repository.reenableAssignment(client, {
        tenantId: auth.tenantId,
        assignmentId,
        actorId: auth.userId,
        reason: data.reason
      });
      await cashRepository.setMembershipOperationalType(client, {
        tenantId: auth.tenantId, userId: previous.officer_user_id, operationalType: 'CASH_OFFICER'
      });
      await operationalFunctions.assign(client, {
        tenantId: auth.tenantId, userId: previous.officer_user_id, functionCode: 'CASH_OFFICER',
        branchId: previous.branch_id, effectiveFrom: current.effectiveFrom,
        effectiveUntil: current.effectiveUntil, reason: data.reason, actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_OFFICER_ENABLED',
        'cash-officer-assignment', assignmentId,
        { branchId: previous.branch_id, previous, current, reason: data.reason }
      );
      return current;
    }
  );
}

/**
 * La condición de oficial es la asignación activa en cash_officer_assignments,
 * nunca el rol ni el permiso. Un perfil mixto conserva sus demás permisos y
 * solo aparece aquí si tiene una bóveda propia habilitada.
 */
export async function officerProfile(req: Request) {
  const auth = authOf(req);
  const officerUserId = uuid.parse(req.params.officerUserId);
  if (officerUserId !== auth.userId && !isOwner(req) && !can(req, 'cash.officers.manage')) {
    throw controlled(403, 'CASH_OFFICER_PROFILE_ACCESS_DENIED', 'No tienes permiso para consultar este perfil de oficial.');
  }
  return repository.cashOfficersRepository.withTenant(auth.tenantId, async (client) => {
    const assignments = await repository.assignments(client, {
      tenantId: auth.tenantId,
      branchId: null,
      officerUserId
    });
    const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
    return {
      isOfficer: assignments.some((row: any) =>
        row.status === 'ACTIVE'
        && row.effectiveFrom <= operationalDate
        && (!row.effectiveUntil || row.effectiveUntil >= operationalDate)),
      assignments: assignments.map(publicAssignment)
    };
  });
}

/**
 * Equivalente para el oficial de caja: al salir de una sucursal no puede
 * seguir administrando su bóveda. Se retira de forma auditada cuando no tiene
 * custodia, entregas ni diferencias pendientes; si las tiene, el error explica
 * exactamente qué falta cerrar.
 */
export async function withdrawOfficerOutsideBranches(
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
    officerUserId: input.userId
  });
  const orphaned = assignments.filter(
    (assignment: any) => !input.branchIds.includes(assignment.branchId)
  );
  const withdrawn: string[] = [];
  for (const assignment of orphaned) {
    await assertNoPendingOperationalState(client, input.tenantId, input.userId);
    await repository.disableAssignment(client, {
      tenantId: input.tenantId,
      assignmentId: assignment.id,
      actorId: input.actorId,
      reason: `Traslado de sucursal: ${input.reason}`
    });
    await cashRepository.setMembershipOperationalType(client, {
      tenantId: input.tenantId, userId: input.userId, operationalType: 'GENERAL'
    });
    await audit(
      client, input.tenantId, input.actorId, 'CASH_OFFICER_DISABLED',
      'cash-officer-assignment', assignment.id,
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

/** Mueve la bóveda operativa del Oficial de caja con su sucursal principal. */
export async function relocateOfficerToPrimaryBranch(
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
    officerUserId: input.userId
  }))[0];
  if (!active || active.branchId === input.primaryBranchId) return null;

  await assertNoPendingOperationalState(client, input.tenantId, input.userId);
  const branchResult = await client.query(
    `SELECT currency FROM branches
     WHERE tenant_id = $1 AND id = $2 AND status = 'ACTIVE' AND archived_at IS NULL`,
    [input.tenantId, input.primaryBranchId]
  );
  if (!branchResult.rowCount) {
    throw controlled(422, 'BRANCH_NOT_ACTIVE', 'La sucursal destino no está activa.');
  }
  const currency = branchResult.rows[0].currency as string;
  const vault = await vaultRepository.ensureVault(client, {
    tenantId: input.tenantId,
    branchId: input.primaryBranchId,
    currency,
    actorId: input.actorId
  });
  const operationalDate = await cashRepository.operationalDate(client, input.tenantId);
  const occupied = await repository.activeOfficerForVault(
    client, input.tenantId, vault.id, operationalDate
  );
  if (occupied.some((userId: string) => userId !== input.userId)) {
    throw controlled(
      409,
      'CASH_VAULT_ALREADY_HAS_OFFICER',
      'La bóveda de la sucursal destino ya tiene un oficial activo.'
    );
  }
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
    officerUserId: input.userId,
    reason: input.reason,
    actorId: input.actorId,
    effectiveFrom: operationalDate,
    effectiveUntil: active.effectiveUntil ?? null,
    dualProfileException: false
  });
  await cashRepository.setMembershipOperationalType(client, {
    tenantId: input.tenantId, userId: input.userId, operationalType: 'CASH_OFFICER'
  });
  await audit(
    client, input.tenantId, input.actorId, 'CASH_OFFICER_TRANSFERRED',
    'cash-officer-assignment', current.id,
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
