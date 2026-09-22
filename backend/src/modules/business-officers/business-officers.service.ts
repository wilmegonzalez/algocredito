import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import * as repository from './business-officers.repository.js';
import { businessOfficersRepository as gateway } from './business-officers.repository.js';
import * as operationalFunctions from '../users/operational-functions.repository.js';
import {
  assignOfficerSchema,
  backfillReviewSchema,
  historyQuerySchema,
  officerQuerySchema,
  portfolioTransferSchema,
  transferPreviewSchema,
  withdrawOfficerSchema
} from './business-officers.schemas.js';
import {
  unauthorizedBranches,
  withdrawalBlockers,
  withdrawalMessage
} from './business-officers.rules.js';

/**
 * Casos de uso de la función operativa "Oficial de negocios".
 *
 * La regla central: **el perfil operativo decide quién puede recibir
 * cartera; los roles y permisos deciden qué puede hacer con ella**. Antes
 * ambas cosas salían del mismo sitio (el código del rol o el permiso
 * `portfolio.assigned`), y por eso cambiar un rol borraba a alguien de los
 * selectores aunque siguiera atendiendo a sus clientes.
 *
 * Quien administra la asignación no necesita ser Oficial de negocios: eso es
 * un permiso (`portfolio.officers.manage`), no una función operativa.
 */

function controlled(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>
) {
  return { status, code, message, ...(details ? { details } : {}) };
}

async function operationalDateFor(
  client: PoolClient,
  tenantId: string
): Promise<string> {
  const timeZone = await repository.tenantTimeZone(client, tenantId);
  return dateInTimeZone(new Date(), timeZone);
}

async function requireMember(
  client: PoolClient,
  tenantId: string,
  userId: string
) {
  const member = await repository.memberSummary(client, tenantId, userId);
  if (!member) {
    throw controlled(
      404,
      'MEMBER_NOT_FOUND',
      'El usuario indicado no pertenece a esta empresa.'
    );
  }
  return member;
}

/**
 * Mantiene la proyección histórica de cartera alineada con la función
 * operativa canónica. `operational_function_assignments` decide qué función
 * desempeña la persona; `business_officer_assignments` conserva el historial
 * y las relaciones de cartera ya existentes.
 *
 * Corre dentro de la transacción del cambio canónico. Nunca queda un Oficial
 * de negocios elegible sin función, ni función sin proyección de cartera.
 */
export async function synchronizeForOperationalFunctionChange(
  client: PoolClient,
  input: {
    tenantId: string;
    userId: string;
    previousFunction: operationalFunctions.OperationalFunctionCode | null;
    nextFunction: operationalFunctions.OperationalFunctionCode;
    effectiveFrom: string;
    effectiveUntil: string | null;
    reason: string;
    actorId: string;
  }
): Promise<void> {
  const wasBusinessOfficer = input.previousFunction === 'BUSINESS_OFFICER';
  const willBeBusinessOfficer = input.nextFunction === 'BUSINESS_OFFICER';
  if (!wasBusinessOfficer && !willBeBusinessOfficer) return;

  const current = await repository.activeAssignment(
    client, input.tenantId, input.userId, true
  );

  if (willBeBusinessOfficer) {
    const branches = await repository.authorizedBranches(
      client, input.tenantId, input.userId
    );
    if (!branches.length) {
      throw new operationalFunctions.OperationalFunctionError(
        'BUSINESS_OFFICER_WITHOUT_BRANCH',
        'Asigna al menos una sucursal al usuario antes de nombrarlo Oficial de negocios.',
        422
      );
    }
    // Proyección existente: procede del flujo histórico. No se duplica ni se
    // cambia su vigencia silenciosamente.
    if (!current) {
      await repository.insertAssignment(client, {
        tenantId: input.tenantId,
        officerUserId: input.userId,
        reason: input.reason,
        effectiveFrom: input.effectiveFrom,
        effectiveUntil: input.effectiveUntil,
        assignedBy: input.actorId
      });
    }
    return;
  }

  // La pantalla de Usuarios tampoco puede retirar un oficial que conserva
  // cartera viva: misma regla que el flujo especializado.
  const workload = await repository.workload(client, input.tenantId, input.userId);
  const blockers = withdrawalBlockers(workload);
  if (blockers.length) {
    throw new operationalFunctions.OperationalFunctionError(
      'BUSINESS_OFFICER_HAS_ACTIVE_PORTFOLIO',
      withdrawalMessage('Este Oficial de negocios', blockers),
      409
    );
  }
  if (current) {
    await repository.disableAssignment(client, {
      tenantId: input.tenantId,
      assignmentId: current.id,
      disabledBy: input.actorId,
      reason: input.reason
    });
  }
}

export async function listEligible(req: Request) {
  const auth = authOf(req);
  const query = officerQuerySchema.parse(req.query);
  return gateway.withTenant(auth.tenantId, (client) =>
    repository.eligibleOfficers(client, auth.tenantId, query.branchId ?? null));
}

export async function officerProfile(req: Request) {
  const auth = authOf(req);
  const userId = uuid.parse(req.params.userId);
  return gateway.withTenant(auth.tenantId, async (client) => {
    const member = await requireMember(client, auth.tenantId, userId);
    const [assignment, workload, branches, portfolio, history] = await Promise.all([
      repository.activeAssignment(client, auth.tenantId, userId),
      repository.workload(client, auth.tenantId, userId),
      repository.authorizedBranches(client, auth.tenantId, userId),
      repository.portfolioBranches(client, auth.tenantId, userId),
      repository.assignmentHistory(client, auth.tenantId, userId)
    ]);
    return {
      userId,
      membershipId: member.membershipId,
      name: member.name,
      isAccountActive: member.isActive,
      operationalType: member.operationalType,
      isBusinessOfficer: Boolean(assignment),
      assignment,
      // Sucursales autorizadas: donde **puede** recibir cartera.
      branches,
      // Sucursales donde hoy **tiene** cartera. Pueden no coincidir si le
      // cambiaron las sucursales sin mover los expedientes.
      portfolioBranches: portfolio,
      workload,
      history
    };
  });
}

export async function assignOfficer(req: Request) {
  const auth = authOf(req);
  const data = assignOfficerSchema.parse(req.body);
  return gateway.withTenant(auth.tenantId, async (client) => {
    const member = await requireMember(client, auth.tenantId, data.userId);
    if (!member.isActive) {
      throw controlled(
        409,
        'BUSINESS_OFFICER_ACCOUNT_INACTIVE',
        'No puedes nombrar Oficial de negocios a una cuenta desactivada.'
      );
    }
    const existing = await repository.activeAssignment(
      client, auth.tenantId, data.userId, true
    );
    if (existing) {
      throw controlled(
        409,
        'BUSINESS_OFFICER_ALREADY_ASSIGNED',
        `${member.name} ya tiene la función de Oficial de negocios activa.`
      );
    }
    const branches = await repository.authorizedBranches(
      client, auth.tenantId, data.userId
    );
    if (!branches.length) {
      throw controlled(
        409,
        'BUSINESS_OFFICER_WITHOUT_BRANCH',
        `${member.name} no tiene ninguna sucursal autorizada. Asígnale al menos `
        + 'una antes de nombrarlo Oficial de negocios.'
      );
    }
    const assignment = await repository.insertAssignment(client, {
      tenantId: auth.tenantId,
      officerUserId: data.userId,
      reason: data.reason,
      effectiveFrom: data.effectiveFrom ?? null,
      effectiveUntil: data.effectiveUntil ?? null,
      assignedBy: auth.userId
    });
    await operationalFunctions.transition(client, {
      tenantId: auth.tenantId,
      userId: data.userId,
      functionCode: 'BUSINESS_OFFICER',
      branchId: null,
      effectiveFrom: assignment.effectiveFrom,
      effectiveUntil: assignment.effectiveUntil,
      reason: data.reason,
      actorId: auth.userId
    });
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'BUSINESS_OFFICER_ASSIGNED',
      'membership',
      member.membershipId,
      {
        officerUserId: data.userId,
        reason: data.reason,
        effectiveFrom: assignment.effectiveFrom,
        effectiveUntil: assignment.effectiveUntil,
        // Se deja constancia de que nombrar oficial no toca los permisos.
        grantsPermissions: false
      }
    );
    return { ...assignment, userId: data.userId, name: member.name };
  });
}

export async function withdrawOfficer(req: Request) {
  const auth = authOf(req);
  const userId = uuid.parse(req.params.userId);
  const data = withdrawOfficerSchema.parse(req.body);
  return gateway.withTenant(auth.tenantId, async (client) => {
    const member = await requireMember(client, auth.tenantId, userId);
    const assignment = await repository.activeAssignment(
      client, auth.tenantId, userId, true
    );
    if (!assignment) {
      throw controlled(
        404,
        'BUSINESS_OFFICER_NOT_ASSIGNED',
        `${member.name} no tiene la función de Oficial de negocios activa.`
      );
    }
    const workload = await repository.workload(client, auth.tenantId, userId);
    const blockers = withdrawalBlockers(workload);
    if (blockers.length) {
      // Error de negocio con las cifras exactas, no un "no se puede".
      throw controlled(
        409,
        'BUSINESS_OFFICER_HAS_ACTIVE_PORTFOLIO',
        withdrawalMessage(member.name, blockers),
        {
          officerUserId: userId,
          officerName: member.name,
          clients: workload.clients,
          activeLoans: workload.activeLoans,
          openPromises: workload.openPromises,
          pendingFollowUps: workload.pendingFollowUps,
          blockers,
          resolution: 'Transfiere la cartera a otro Oficial de negocios activo '
            + 'y vuelve a intentarlo.'
        }
      );
    }
    const disabled = await repository.disableAssignment(client, {
      tenantId: auth.tenantId,
      assignmentId: assignment.id,
      disabledBy: auth.userId,
      reason: data.reason
    });
    await operationalFunctions.finish(client, {
      tenantId: auth.tenantId,
      userId,
      functionCode: 'BUSINESS_OFFICER',
      actorId: auth.userId,
      reason: data.reason
    });
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'BUSINESS_OFFICER_WITHDRAWN',
      'membership',
      member.membershipId,
      { officerUserId: userId, reason: data.reason }
    );
    return { ...disabled, userId, name: member.name };
  });
}

async function resolveTransferScope(
  client: PoolClient,
  tenantId: string,
  input: {
    sourceUserId: string;
    scope: 'ALL' | 'BRANCH' | 'SELECTION';
    branchIds?: string[];
    clientIds?: string[];
    loanIds?: string[];
  },
  lock: boolean
) {
  const branchIds = input.scope === 'BRANCH' ? input.branchIds ?? [] : null;
  const clientIds = input.scope === 'SELECTION'
    ? input.clientIds ?? []
    : null;
  const loanIds = input.scope === 'SELECTION' ? input.loanIds ?? null : null;

  const clients = lock || input.scope !== 'SELECTION' || clientIds?.length
    ? await repository.lockClientsToTransfer(client, {
      tenantId,
      sourceUserId: input.sourceUserId,
      branchIds,
      clientIds
    })
    : [];
  // Los préstamos de los clientes seleccionados viajan con ellos: dejar al
  // cliente con un oficial y a su préstamo con otro parte el expediente.
  const loans = await repository.lockLoansToTransfer(client, {
    tenantId,
    sourceUserId: input.sourceUserId,
    branchIds,
    clientIds: input.scope === 'SELECTION' && clientIds?.length ? clientIds : null,
    loanIds: input.scope === 'SELECTION' && !clientIds?.length ? loanIds : null
  });
  return { clients, loans };
}

export async function previewTransfer(req: Request) {
  const auth = authOf(req);
  const data = transferPreviewSchema.parse(req.body);
  return gateway.withTenant(auth.tenantId, async (client) => {
    const source = await requireMember(client, auth.tenantId, data.sourceUserId);
    const { clients, loans } = await resolveTransferScope(
      client, auth.tenantId, data, false
    );
    const open = await repository.openWorkForLoans(
      client, auth.tenantId, loans.map((loan) => loan.id)
    );
    const branchIds = [...new Set([
      ...clients.map((item) => item.branchId),
      ...loans.map((item) => item.branchId)
    ])];
    const branches = await repository.portfolioBranches(
      client, auth.tenantId, data.sourceUserId
    );
    let targetAuthorization: {
      targetUserId: string;
      isEligible: boolean;
      missingBranchIds: string[];
    } | null = null;
    if (data.targetUserId) {
      const target = await requireMember(client, auth.tenantId, data.targetUserId);
      const eligible = await repository.isEligible(
        client, auth.tenantId, data.targetUserId, null
      );
      const authorized = await repository.authorizedBranches(
        client, auth.tenantId, data.targetUserId
      );
      targetAuthorization = {
        targetUserId: target.userId,
        isEligible: eligible,
        missingBranchIds: unauthorizedBranches(
          branchIds, authorized.map((item) => item.branchId)
        )
      };
    }
    return {
      sourceUserId: data.sourceUserId,
      sourceName: source.name,
      scope: data.scope,
      clients: clients.length,
      loans: loans.length,
      openPromises: open.promises,
      pendingFollowUps: open.actions,
      branchIds,
      branches,
      target: targetAuthorization
    };
  });
}

export async function transferPortfolio(req: Request) {
  const auth = authOf(req);
  const data = portfolioTransferSchema.parse(req.body);
  return gateway.withTenant(auth.tenantId, async (client) => {
    // Idempotencia: la misma clave devuelve el resultado de la primera vez y
    // no vuelve a mover nada.
    const previous = await repository.transferByIdempotencyKey(
      client, auth.tenantId, data.idempotencyKey
    );
    if (previous) return { ...previous, alreadyApplied: true };

    const source = await requireMember(client, auth.tenantId, data.sourceUserId);
    const target = await requireMember(client, auth.tenantId, data.targetUserId);
    if (!target.isActive) {
      throw controlled(
        409,
        'BUSINESS_OFFICER_TARGET_INACTIVE',
        `${target.name} tiene la cuenta desactivada y no puede recibir cartera.`
      );
    }
    const targetEligible = await repository.isEligible(
      client, auth.tenantId, data.targetUserId, null
    );
    if (!targetEligible) {
      throw controlled(
        409,
        'BUSINESS_OFFICER_TARGET_NOT_ELIGIBLE',
        `${target.name} no tiene la función de Oficial de negocios activa y `
        + 'vigente. Nómbralo primero.'
      );
    }

    const { clients, loans } = await resolveTransferScope(
      client, auth.tenantId, data, true
    );
    if (!clients.length && !loans.length) {
      throw controlled(
        409,
        'PORTFOLIO_TRANSFER_EMPTY',
        `${source.name} no tiene cartera viva que coincida con lo seleccionado.`
      );
    }

    const involvedBranchIds = [...new Set([
      ...clients.map((item) => item.branchId),
      ...loans.map((item) => item.branchId)
    ])];
    const targetBranches = await repository.authorizedBranches(
      client, auth.tenantId, data.targetUserId
    );
    const missing = unauthorizedBranches(
      involvedBranchIds, targetBranches.map((item) => item.branchId)
    );
    if (missing.length) {
      throw controlled(
        409,
        'BUSINESS_OFFICER_TARGET_BRANCH_DENIED',
        `${target.name} no está autorizado para todas las sucursales de esta `
        + 'cartera. Autorízalo en esas sucursales o transfiere por sucursal.',
        { missingBranchIds: missing, involvedBranchIds }
      );
    }

    const operationalDate = await operationalDateFor(client, auth.tenantId);
    const transferId = await repository.insertTransfer(client, {
      tenantId: auth.tenantId,
      idempotencyKey: data.idempotencyKey,
      sourceOfficerUserId: data.sourceUserId,
      targetOfficerUserId: data.targetUserId,
      scope: data.scope,
      branchIds: involvedBranchIds,
      reason: data.reason,
      authorizedBy: auth.userId,
      operationalDate
    });

    // Solo cambia la responsabilidad actual. `created_by` de clientes y
    // préstamos, los pagos, las promesas y las gestiones ya registradas no
    // se tocan: son historia y su autor es un hecho.
    const clientIds = clients.map((item) => item.id);
    const loanIds = loans.map((item) => item.id);
    await repository.reassignClients(
      client, auth.tenantId, clientIds, data.targetUserId
    );
    await repository.reassignLoans(
      client, auth.tenantId, loanIds, data.targetUserId
    );

    // Historial en bloque: dos sentencias por tipo, no dos por fila.
    await repository.recordOfficerChanges(client, {
      tenantId: auth.tenantId,
      entityKind: 'CLIENT',
      entities: clients.map((customer) => ({ clientId: customer.id, loanId: null, branchId: customer.branchId })),
      previousOfficerUserId: data.sourceUserId,
      officerUserId: data.targetUserId,
      transferId,
      reason: data.reason,
      changedBy: auth.userId,
      operationalDate
    });
    await repository.recordOfficerChanges(client, {
      tenantId: auth.tenantId,
      entityKind: 'LOAN',
      entities: loans.map((loan) => ({ clientId: loan.clientId, loanId: loan.id, branchId: loan.branchId })),
      previousOfficerUserId: data.sourceUserId,
      officerUserId: data.targetUserId,
      transferId,
      reason: data.reason,
      changedBy: auth.userId,
      operationalDate
    });

    // Promesas y gestiones siguen a su préstamo. Se cuentan para el acta;
    // reescribir quién las registró falsificaría el historial.
    const open = await repository.openWorkForLoans(
      client, auth.tenantId, loanIds
    );
    const completed = await repository.completeTransfer(client, {
      tenantId: auth.tenantId,
      transferId,
      clients: clientIds.length,
      loans: loanIds.length,
      promises: open.promises,
      actions: open.actions,
      result: {
        clientIds: clientIds.slice(0, 200),
        loanIds: loanIds.slice(0, 200),
        truncated: clientIds.length > 200 || loanIds.length > 200
      }
    });

    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'PORTFOLIO_TRANSFERRED',
      'portfolio-transfer',
      transferId,
      {
        sourceOfficerUserId: data.sourceUserId,
        sourceOfficerName: source.name,
        targetOfficerUserId: data.targetUserId,
        targetOfficerName: target.name,
        scope: data.scope,
        branchIds: involvedBranchIds,
        clients: clientIds.length,
        loans: loanIds.length,
        openPromises: open.promises,
        pendingFollowUps: open.actions,
        reason: data.reason,
        operationalDate
      }
    );

    return {
      ...completed,
      sourceOfficerUserId: data.sourceUserId,
      targetOfficerUserId: data.targetUserId,
      alreadyApplied: false
    };
  });
}

export async function listTransfers(req: Request) {
  const auth = authOf(req);
  const officerUserId = req.query.officerUserId
    ? uuid.parse(req.query.officerUserId)
    : null;
  return gateway.withTenant(auth.tenantId, (client) =>
    repository.transfersFor(client, auth.tenantId, officerUserId));
}

export async function entityHistory(req: Request) {
  const auth = authOf(req);
  const { entityKind } = historyQuerySchema.parse({
    entityKind: String(req.params.entityKind ?? '').toUpperCase()
  });
  const entityId = uuid.parse(req.params.entityId);
  return gateway.withTenant(auth.tenantId, (client) =>
    repository.historyFor(client, auth.tenantId, entityKind, entityId));
}

export async function listBackfillReview(req: Request) {
  const auth = authOf(req);
  return gateway.withTenant(auth.tenantId, (client) =>
    repository.pendingBackfillReview(client, auth.tenantId));
}

/**
 * Resolución del informe de migración.
 *
 * `APPROVED` no nombra al usuario por sí solo: solo cierra la revisión. El
 * nombramiento sigue siendo una acción explícita con su motivo, porque
 * inventar la función operativa de alguien es justo lo que esta corrección
 * evita.
 */
export async function resolveBackfillReview(req: Request) {
  const auth = authOf(req);
  const data = backfillReviewSchema.parse(req.body);
  return gateway.withTenant(auth.tenantId, async (client) => {
    const member = await requireMember(client, auth.tenantId, data.userId);
    await repository.resolveBackfillReview(client, {
      tenantId: auth.tenantId,
      userId: data.userId,
      resolution: data.resolution,
      resolvedBy: auth.userId,
      notes: data.notes ?? null
    });
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'BUSINESS_OFFICER_BACKFILL_REVIEWED',
      'membership',
      member.membershipId,
      { officerUserId: data.userId, resolution: data.resolution }
    );
    return { userId: data.userId, resolution: data.resolution };
  });
}
