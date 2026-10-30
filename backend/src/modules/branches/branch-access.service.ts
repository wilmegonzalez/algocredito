import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  hasPermission
} from '../../core/security/auth.middleware.js';
import type {
  AuthenticatedRequest,
  BranchContext,
  SessionUser
} from '../../shared/types.js';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import * as repository from './branches.repository.js';

const branchIdSchema = z.string().guid('Invalid uuid');

export function canViewAllBranches(auth: SessionUser): boolean {
  return auth.role === 'OWNER' || hasPermission(auth, 'branches.view-all');
}

type AuthorizedBranchRow = Awaited<ReturnType<typeof repository.activeAuthorizedBranchContext>>[number];

export async function branchContextFor(
  auth: SessionUser,
  requestedBranch: string | undefined,
  prefetched?: AuthorizedBranchRow[]
): Promise<BranchContext> {
  const canViewAll = canViewAllBranches(auth);
  // `requireAuth` ya leyó las sucursales autorizadas en la misma transacción
  // de la sesión; volver a la base aquí costaba una transacción por petición.
  const rows = prefetched ?? await repository.branchesRepository.withTenant(
    auth.tenantId,
    (client) => repository.activeAuthorizedBranchContext(client, {
      tenantId: auth.tenantId,
      userId: auth.userId,
      viewAll: canViewAll
    })
  );

  if (!rows.length) {
    throw {
      status: 403,
      code: 'NO_AUTHORIZED_BRANCH',
      message: 'No tienes una sucursal activa asignada.'
    };
  }

  const normalizedRequest = requestedBranch?.trim();
  const selected = normalizedRequest
    ? normalizedRequest.toUpperCase() === 'ALL'
      ? 'ALL'
      : branchIdSchema.parse(normalizedRequest)
    : canViewAll
      ? 'ALL'
      : rows.find((branch) => branch.isPrimary)?.id ?? rows[0]!.id;

  if (selected === 'ALL') {
    if (!canViewAll) {
      throw {
        status: 403,
        code: 'BRANCH_ALL_FORBIDDEN',
        message: 'No tienes permiso para consultar todas las sucursales.'
      };
    }
    return {
      mode: 'ALL',
      branchId: null,
      canViewAll,
      allowedBranchIds: rows.map((branch) => branch.id),
      branches: rows
    };
  }

  if (!rows.some((branch) => branch.id === selected)) {
    throw {
      status: 403,
      code: 'BRANCH_ACCESS_DENIED',
      message: 'No tienes acceso a la sucursal seleccionada.'
    };
  }

  return {
    mode: 'BRANCH',
    branchId: selected,
    canViewAll,
    allowedBranchIds: rows.map((branch) => branch.id),
    branches: rows
  };
}

export async function resolveBranchContext(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authenticated = req as AuthenticatedRequest;
    authenticated.branchContext = await branchContextFor(
      authenticated.auth,
      req.get('X-Branch-Id') ?? undefined,
      Array.isArray(res.locals.authorizedBranches) ? res.locals.authorizedBranches as AuthorizedBranchRow[] : undefined
    );
    runWithBranchContext(authenticated.branchContext, () => next());
  } catch (error) {
    if (
      error instanceof z.ZodError
    ) {
      res.status(400).json({
        code: 'INVALID_BRANCH_CONTEXT',
        message: 'La sucursal seleccionada no es válida.'
      });
      return;
    }
    const controlled = error as {
      status?: number;
      code?: string;
      message?: string;
    };
    if (controlled.status) {
      res.status(controlled.status).json({
        code: controlled.code,
        message: controlled.message
      });
      return;
    }
    next(error);
  }
}

export function branchContextOf(req: Request): BranchContext {
  return (req as AuthenticatedRequest).branchContext;
}

export function selectedBranchId(req: Request): string | null {
  return branchContextOf(req).branchId;
}

/**
 * Resolves the branch that owns a newly-created operational record.
 * Consolidated views use ALL for reads, but writes still require one concrete,
 * backend-authorized branch. In that case we use the user's primary branch,
 * then the tenant main branch, then the first active authorized branch.
 */
export function operationalBranchId(req: Request): string {
  const context = branchContextOf(req);
  const branchId = context.branchId
    ?? context.branches.find((branch) => branch.isPrimary)?.id
    ?? context.branches.find((branch) => branch.isMain)?.id
    ?? context.branches[0]?.id;
  if (!branchId) {
    throw {
      status: 403,
      code: 'NO_OPERATIONAL_BRANCH',
      message: 'No existe una sucursal activa para registrar la operación.'
    };
  }
  return branchId;
}

export function branchFilterSql(
  alias: string,
  column = 'servicing_branch_id'
): string {
  return `($1::uuid IS NULL OR ${alias}.${column} = $1::uuid)`;
}

export function assertAuthorizedBranch(
  req: Request,
  branchId: string
): void {
  const context = branchContextOf(req);
  if (
    !context.canViewAll
    && !context.allowedBranchIds.includes(branchId)
  ) {
    throw {
      status: 403,
      code: 'BRANCH_ACCESS_DENIED',
      message: 'No tienes acceso a la sucursal seleccionada.'
    };
  }
}
