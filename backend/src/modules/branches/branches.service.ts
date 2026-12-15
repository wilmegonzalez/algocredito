import type { Request } from 'express';
import { assertClientInScope, assertLoanInScope } from '../customers/client-scope.js';
import type { PoolClient } from 'pg';
import {
  hasPermission
} from '../../core/security/auth.middleware.js';
import {
  authOf,
  uuid
} from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { recordAllocatedAccountingEvent } from '../accounting/accounting-ledger.service.js';
import { isChargedOff } from '../accounting/loan-accounting.service.js';
import { relocateCashierToPrimaryBranch } from '../cash/cash-cashiers.service.js';
import { relocateOfficerToPrimaryBranch } from '../cash/cash-officers.service.js';
import {
  assertAuthorizedBranch,
  branchContextOf,
  canViewAllBranches
} from './branch-access.service.js';
import * as repository from './branches.repository.js';
import {
  branchAssignmentsSchema,
  branchListSchema,
  branchMainSchema,
  branchStatusSchema,
  branchTransferSchema,
  createBranchSchema,
  updateBranchSchema
} from './branches.schemas.js';
import { evaluatePlanResource } from '../subscriptions/plan-limits.repository.js';
import { resourceLimitError } from '../subscriptions/plan-limits.service.js';

function error(status: number, code: string, message: string) {
  return { status, code, message };
}

export function currentContext(req: Request) {
  return branchContextOf(req);
}

export async function list(req: Request) {
  const auth = authOf(req);
  const query = branchListSchema.parse(req.query);
  const viewAll = canViewAllBranches(auth);
  if (query.includeArchived && !hasPermission(auth, 'branches.manage')) {
    throw error(
      403,
      'BRANCH_ARCHIVE_ACCESS_DENIED',
      'No tienes permiso para consultar sucursales archivadas.'
    );
  }
  return repository.branchesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const rows = await repository.authorizedBranches(client, {
        tenantId: auth.tenantId,
        userId: auth.userId,
        viewAll,
        includeArchived: query.includeArchived,
        page: query.page,
        limit: query.limit
      });
      const total = Number(rows[0]?.total ?? 0);
      return {
        items: rows.map(({ total: _total, ...row }) => ({
          ...row,
          latitude: row.latitude === null ? null : Number(row.latitude),
          longitude: row.longitude === null ? null : Number(row.longitude)
        })),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit))
        }
      };
    }
  );
}

export async function create(req: Request) {
  const auth = authOf(req);
  const data = createBranchSchema.parse(req.body);
  return repository.branchesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      /*
       * La prueba incluye una sola sucursal. Se comprueba dentro de la
       * transacción, con la suscripción bloqueada, para que dos altas a la
       * vez no acaben creando dos.
       */
      const cupo = await evaluatePlanResource(client, auth.tenantId, 'BRANCHES');
      if (!cupo.allowed) throw resourceLimitError('BRANCHES', cupo, cupo.upgradeTo);
      const created = await repository.createBranch(client, {
        ...data,
        tenantId: auth.tenantId,
        createdBy: auth.userId
      });
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'BRANCH_CREATED',
        'branch',
        created.id,
        { current: created }
      );
      return created;
    }
  );
}

export async function update(req: Request) {
  const auth = authOf(req);
  const branchId = uuid.parse(req.params.branchId);
  const data = updateBranchSchema.parse(req.body);
  return repository.branchesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.branchById(
        client,
        auth.tenantId,
        branchId,
        true
      );
      if (!previous) {
        throw error(404, 'BRANCH_NOT_FOUND', 'Sucursal no encontrada.');
      }
      if (previous.status === 'ARCHIVED') {
        throw error(
          409,
          'BRANCH_ARCHIVED',
          'Una sucursal archivada no puede modificarse.'
        );
      }
      const current = await repository.updateBranch(
        client,
        auth.tenantId,
        branchId,
        data
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'BRANCH_UPDATED',
        'branch',
        branchId,
        { previous, current }
      );
      return current;
    }
  );
}

export async function changeStatus(req: Request) {
  const auth = authOf(req);
  const branchId = uuid.parse(req.params.branchId);
  const data = branchStatusSchema.parse(req.body);
  return repository.branchesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.branchById(
        client,
        auth.tenantId,
        branchId,
        true
      );
      if (!previous) {
        throw error(404, 'BRANCH_NOT_FOUND', 'Sucursal no encontrada.');
      }
      if (
        previous.is_main
        && data.action !== 'ACTIVATE'
      ) {
        throw error(
          409,
          'MAIN_BRANCH_PROTECTED',
          'Establece otra sucursal principal antes de desactivar o archivar esta.'
        );
      }
      if (data.action !== 'ACTIVATE') {
        const dependentUsers =
          await repository.usersDependingExclusivelyOnBranch(
            client,
            auth.tenantId,
            branchId
          );
        if (dependentUsers > 0) {
          throw error(
            409,
            'BRANCH_HAS_EXCLUSIVE_USERS',
            dependentUsers === 1
              ? 'Hay 1 usuario que quedaría sin una sucursal activa. Reasígnalo antes de continuar.'
              : `Hay ${dependentUsers} usuarios que quedarían sin una sucursal activa. Reasígnalos antes de continuar.`
          );
        }
      }
      const status = {
        ACTIVATE: 'ACTIVE',
        DEACTIVATE: 'INACTIVE',
        ARCHIVE: 'ARCHIVED'
      }[data.action] as 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
      const current = await repository.setBranchStatus(
        client,
        auth.tenantId,
        branchId,
        status
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        data.action === 'ARCHIVE'
          ? 'BRANCH_ARCHIVED'
          : status === 'ACTIVE'
            ? 'BRANCH_ACTIVATED'
            : 'BRANCH_DEACTIVATED',
        'branch',
        branchId,
        { previous, current, reason: data.reason }
      );
      return current;
    }
  );
}

export async function makeMain(req: Request) {
  const auth = authOf(req);
  const branchId = uuid.parse(req.params.branchId);
  const data = branchMainSchema.parse(req.body);
  return repository.branchesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previousMain = await repository.mainBranchForUpdate(
        client,
        auth.tenantId
      );
      const target = await repository.branchById(
        client,
        auth.tenantId,
        branchId,
        true
      );
      if (!target) {
        throw error(404, 'BRANCH_NOT_FOUND', 'Sucursal no encontrada.');
      }
      if (target.status !== 'ACTIVE' || target.archived_at) {
        throw error(
          422,
          'BRANCH_NOT_ACTIVE',
          'Solo una sucursal activa puede establecerse como principal.'
        );
      }
      const current = await repository.makeMainBranch(
        client,
        auth.tenantId,
        branchId
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'MAIN_BRANCH_CHANGED',
        'branch',
        branchId,
        {
          previous: previousMain,
          current,
          reason: data.reason
        }
      );
      return current;
    }
  );
}

export async function getUserAssignments(req: Request) {
  const auth = authOf(req);
  const membershipId = uuid.parse(req.params.membershipId);
  return repository.branchesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const membership = await repository.membershipById(
        client,
        auth.tenantId,
        membershipId
      );
      if (!membership) {
        throw error(404, 'MEMBERSHIP_NOT_FOUND', 'Usuario no encontrado.');
      }
      return {
        membershipId,
        userId: membership.user_id,
        userName: membership.name,
        assignments: await repository.userAssignments(
          client,
          auth.tenantId,
          membership.user_id,
          hasPermission(auth, 'branches.users.assign')
        )
      };
    }
  );
}

export async function replaceAssignments(req: Request) {
  const auth = authOf(req);
  const membershipId = uuid.parse(req.params.membershipId);
  const data = branchAssignmentsSchema.parse(req.body);
  return repository.branchesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const membership = await repository.membershipById(
        client,
        auth.tenantId,
        membershipId,
        true
      );
      if (!membership) {
        throw error(404, 'MEMBERSHIP_NOT_FOUND', 'Usuario no encontrado.');
      }
      if (auth.isTenantOwner !== true && membership.user_id === auth.userId) {
        throw error(
          403,
          'SELF_BRANCH_SCOPE_CHANGE_FORBIDDEN',
          'No puedes ampliar ni modificar tu propio alcance de sucursales.'
        );
      }
      const validBranches = await repository.activeBranchesByIds(
        client,
        auth.tenantId,
        data.branchIds
      );
      if (validBranches.length !== data.branchIds.length) {
        throw error(
          422,
          'INVALID_BRANCH_ASSIGNMENT',
          'Una o más sucursales no existen, están inactivas o pertenecen a otra empresa.'
        );
      }
      data.branchIds.forEach((branchId) => assertAuthorizedBranch(req, branchId));
      const previous = await repository.userAssignments(
        client,
        auth.tenantId,
        membership.user_id
      );
      const current = await repository.replaceUserAssignments(client, {
        tenantId: auth.tenantId,
        userId: membership.user_id,
        branchIds: data.branchIds,
        primaryBranchId: data.primaryBranchId,
        actorId: auth.userId,
        reason: data.reason
      });
      // La sucursal principal es el único lugar operativo. Si el usuario ya
      // era Cajero u Oficial, su asignación se mueve dentro de esta misma
      // transacción. Un error de caja/bóveda revierte también las sucursales.
      const relocatedCashier = await relocateCashierToPrimaryBranch(client, {
        tenantId: auth.tenantId,
        userId: membership.user_id,
        primaryBranchId: data.primaryBranchId,
        actorId: auth.userId,
        reason: data.reason
      });
      const relocatedOfficer = await relocateOfficerToPrimaryBranch(client, {
        tenantId: auth.tenantId,
        userId: membership.user_id,
        primaryBranchId: data.primaryBranchId,
        actorId: auth.userId,
        reason: data.reason
      });
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'USER_BRANCH_ASSIGNMENTS_CHANGED',
        'membership',
        membershipId,
        {
          affectedUserId: membership.user_id,
          previous,
          current,
          relocatedCashier,
          relocatedOfficer,
          reason: data.reason
        }
      );
      return { membershipId, assignments: current };
    }
  );
}

async function transfer(
  req: Request,
  entity: 'client' | 'loan'
) {
  const auth = authOf(req);
  const entityId = uuid.parse(
    entity === 'client' ? req.params.clientId : req.params.loanId
  );
  const data = branchTransferSchema.parse(req.body);
  assertAuthorizedBranch(req, data.newBranchId);
  return repository.branchesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      if (entity === 'client') await assertClientInScope(client, req, entityId);
      else await assertLoanInScope(client, req, entityId);
      const target = await repository.branchById(
        client,
        auth.tenantId,
        data.newBranchId,
        true
      );
      if (!target) {
        throw error(404, 'BRANCH_NOT_FOUND', 'Sucursal no encontrada.');
      }
      if (target.status !== 'ACTIVE' || target.archived_at) {
        throw error(
          422,
          'BRANCH_NOT_ACTIVE',
          'La sucursal de destino debe estar activa.'
        );
      }
      const effectiveDate = await repository.operationalDate(
        client,
        auth.tenantId
      );
      const result = entity === 'client'
        ? await repository.transferClient(client, {
          tenantId: auth.tenantId,
          clientId: entityId,
          newBranchId: data.newBranchId,
          actorId: auth.userId,
          reason: data.reason,
          effectiveDate
        })
        : await repository.transferLoan(client, {
          tenantId: auth.tenantId,
          loanId: entityId,
          newBranchId: data.newBranchId,
          actorId: auth.userId,
          reason: data.reason,
          effectiveDate
        });
      if (!result) {
        throw error(
          404,
          entity === 'client' ? 'CLIENT_NOT_FOUND' : 'LOAN_NOT_FOUND',
          entity === 'client' ? 'Cliente no encontrado.' : 'Préstamo no encontrado.'
        );
      }
      if ('unchanged' in result) {
        throw error(
          409,
          'BRANCH_TRANSFER_UNCHANGED',
          'El registro ya pertenece a la sucursal seleccionada.'
        );
      }
      if (entity === 'loan') {
        await recordLoanBranchTransfer(client, {
          tenantId: auth.tenantId,
          loanId: entityId,
          transferId: result.id,
          previousBranchId: result.previousBranchId,
          newBranchId: result.newBranchId,
          effectiveDate,
          actorId: auth.userId
        });
      }
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        entity === 'client'
          ? 'CLIENT_BRANCH_TRANSFERRED'
          : 'LOAN_BRANCH_TRANSFERRED',
        entity,
        entityId,
        {
          previousBranchId: result.previousBranchId,
          newBranchId: result.newBranchId,
          effectiveDate,
          reason: data.reason
        }
      );
      return result;
    }
  );
}

/**
 * El traslado de un préstamo es un hecho contable (124, H2): la cartera del
 * mayor vive en la sucursal de cada línea, así que el capital vivo sale de la
 * sucursal anterior y entra en la nueva (`PRINCIPAL_DECREASE` @ anterior,
 * `PRINCIPAL_INCREASE` @ nueva). Total de la empresa igual; sin P&L. Un
 * préstamo sin capital vivo (no desembolsado o saldado) deja el hecho sin
 * efecto en el mayor, pero documentado.
 */
async function recordLoanBranchTransfer(
  client: PoolClient,
  input: {
    tenantId: string; loanId: string; transferId: string; previousBranchId: string;
    newBranchId: string; effectiveDate: string; actorId: string;
  }
) {
  const loan = await client.query(
    `SELECT prestamo.loan_number AS "loanNumber", prestamo.currency,
            CASE WHEN prestamo.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')
                 THEN greatest(prestamo.principal - coalesce((
                        SELECT sum(reparto.principal_amount) FROM payment_allocations reparto
                          JOIN payments pago ON pago.tenant_id = reparto.tenant_id AND pago.id = reparto.payment_id
                         WHERE pago.tenant_id = prestamo.tenant_id AND pago.loan_id = prestamo.id AND pago.status = 'CONFIRMED'
                      ), 0), 0)
                 ELSE 0 END::text AS outstanding
       FROM loans prestamo
      WHERE prestamo.tenant_id = $1 AND prestamo.id = $2`,
    [input.tenantId, input.loanId]
  );
  const row = loan.rows[0] as { loanNumber: string; currency: string; outstanding: string } | undefined;
  if (!row) return;
  // 140: la cartera de un préstamo castigado ya salió del mayor: no hay nada que trasladar.
  const chargedOff = await isChargedOff(client, input.tenantId, input.loanId);
  const outstanding = chargedOff ? '0.00' : row.outstanding;
  await recordAllocatedAccountingEvent(client, {
    tenantId: input.tenantId,
    operationType: 'LOAN_BRANCH_TRANSFER',
    controlRole: null,
    sourceType: 'loan_branch_transfer',
    sourceId: input.transferId,
    branchId: input.newBranchId,
    currency: row.currency,
    amount: outstanding,
    components: [
      { component: 'PRINCIPAL_DECREASE', amount: outstanding, branchId: input.previousBranchId, loanId: input.loanId },
      { component: 'PRINCIPAL_INCREASE', amount: outstanding, branchId: input.newBranchId, loanId: input.loanId }
    ],
    operationalDate: input.effectiveDate,
    description: `Traslado del préstamo ${row.loanNumber} entre sucursales.`,
    actorId: input.actorId
  });
}

export const transferClient = (req: Request) => transfer(req, 'client');
export const transferLoan = (req: Request) => transfer(req, 'loan');

export async function history(req: Request, entity: 'client' | 'loan') {
  const auth = authOf(req);
  const entityId = uuid.parse(
    entity === 'client' ? req.params.clientId : req.params.loanId
  );
  return repository.branchesRepository.withTenant(
    auth.tenantId,
    async (client) => {
      if (entity === 'client') await assertClientInScope(client, req, entityId);
      else await assertLoanInScope(client, req, entityId);
      return repository.transferHistory(client, auth.tenantId, entity, entityId);
    }
  );
}

export async function metrics(req: Request) {
  const auth = authOf(req);
  const context = branchContextOf(req);
  return repository.branchesRepository.withTenant(
    auth.tenantId,
    (client) => repository.branchMetrics(
      client,
      auth.tenantId,
      context.branchId
    )
  );
}
