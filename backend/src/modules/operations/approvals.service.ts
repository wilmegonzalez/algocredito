import type { Request } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assertAuthorizedBranch, branchContextOf } from '../branches/branch-access.service.js';
import { assignedPortfolioOnly, authOf, uuid } from '../../shared/http/request-helpers.js';
import { approvalCenterQuerySchema } from './operations.schemas.js';
import { operationsRepository } from './operations.repository.js';
import * as repository from './approvals.repository.js';
import type { ApprovalKind, ApprovalItem } from './approvals.repository.js';

const loaders: Record<ApprovalKind, {
  permission: string;
  load: (client: import('pg').PoolClient, scope: repository.ApprovalScope) => Promise<ApprovalItem[]>;
}> = {
  CLIENT: { permission: 'clients.approve', load: repository.pendingClients },
  LOAN: { permission: 'loans.approve', load: repository.pendingLoans },
  WORKOUT: { permission: 'workouts.approve', load: repository.pendingWorkouts },
  CASH_EXCEPTION: {
    permission: 'cash.limits.approve-exception',
    load: repository.pendingCashExceptions
  },
  PAYROLL: { permission: 'payroll.approve', load: repository.pendingPayroll }
};

/**
 * Lo que ve quien consulta. Una solicitud propia sigue visible —es trabajo en
 * curso—, pero sin acciones de revisión que el backend rechazaría y con el
 * motivo para mostrarlo.
 */
function presentApproval(item: ApprovalItem, isOwner: boolean) {
  const { total: _total, ownRequest: _own, reviewRestriction, ...publicItem } = item;
  if (repository.selfReviewBlocked(item, isOwner)) {
    return { ...publicItem, allowedActions: [], reviewBlockedReason: 'SELF_REVIEW' };
  }
  /*
   * Préstamo con condiciones que quien consulta modificó, o sin constancia de
   * quién lo hizo: no lo aprueba, pero puede rechazarlo. Es la misma regla
   * que aplica la revisión (`loanReviewRestrictionSql`).
   */
  if (!isOwner && (reviewRestriction === 'MATERIAL_EDITOR' || reviewRestriction === 'EVIDENCE_INCOMPLETE')) {
    return { ...publicItem, allowedActions: ['REJECT'], reviewBlockedReason: reviewRestriction };
  }
  return publicItem;
}

function can(req: Request, permission: string) {
  const auth = authOf(req);
  return auth.isTenantOwner === true || hasPermission(auth, permission);
}

export async function listApprovals(req: Request) {
  const auth = authOf(req);
  const query = approvalCenterQuerySchema.parse(req.query);
  if (query.branchId) assertAuthorizedBranch(req, query.branchId);
  const branch = branchContextOf(req);
  const kinds = query.kind ? [query.kind] : Object.keys(loaders) as ApprovalKind[];
  const allowed = kinds.filter((kind) => can(req, loaders[kind].permission));
  const fetchLimit = Math.min(query.page * query.limit, 500);
  return operationsRepository.withTenant(auth.tenantId, async (client) => {
    const groups: Array<{ kind: ApprovalKind; items: ApprovalItem[] }> = [];
    for (const kind of allowed) {
      groups.push({
        kind,
        items: await loaders[kind].load(client, {
        tenantId: auth.tenantId,
        branchId: query.branchId ?? branch.branchId ?? null,
        allowedBranchIds: branch.canViewAll ? [] : branch.allowedBranchIds,
        userId: auth.userId,
        assignedOnly: assignedPortfolioOnly(req),
        fetchLimit
        })
      });
    }
    const total = groups.reduce((sum, group) => sum + Number(group.items[0]?.total ?? 0), 0);
    const all = groups.flatMap((group) => group.items)
      .sort((a, b) => new Date(a.requestedAt).getTime() - new Date(b.requestedAt).getTime());
    const start = (query.page - 1) * query.limit;
    return {
      items: all.slice(start, start + query.limit)
        .map((item) => presentApproval(item, auth.isTenantOwner === true)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.limit))
      },
      counts: Object.fromEntries(groups.map((group) => [
        group.kind, Number(group.items[0]?.total ?? 0)
      ]))
    };
  });
}

export async function getApproval(req: Request) {
  const auth = authOf(req);
  const kind = String(req.params.kind).toUpperCase() as ApprovalKind;
  if (!(kind in loaders)) throw { status: 404, message: 'Tipo de aprobación no soportado.' };
  if (!can(req, loaders[kind].permission)) throw { status: 403, message: 'No tienes permiso para revisar esta operación.' };
  const id = uuid.parse(req.params.id);
  const branch = branchContextOf(req);
  return operationsRepository.withTenant(auth.tenantId, async (client) => {
    const items = await loaders[kind].load(client, {
      tenantId: auth.tenantId,
      branchId: branch.branchId,
      allowedBranchIds: branch.canViewAll ? [] : branch.allowedBranchIds,
      userId: auth.userId,
      assignedOnly: assignedPortfolioOnly(req),
      fetchLimit: 500
    });
    const item = items.find((candidate) => candidate.id === id);
    if (!item) throw { status: 404, message: 'Operación pendiente no encontrada o fuera de tu alcance.' };
    const evidence = await repository.approvalEvidence(client, auth.tenantId, kind, id);
    return { ...presentApproval(item, auth.isTenantOwner === true), ...evidence };
  });
}
