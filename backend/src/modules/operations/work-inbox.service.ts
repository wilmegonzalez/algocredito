import type { Request } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { operationalDate as tenantOperationalDate } from '../cash/cash.repository.js';
import * as repository from './operations.repository.js';
import * as inbox from './work-inbox.repository.js';
import { workInboxQuerySchema } from './operations.schemas.js';

/**
 * «Mis tareas»: el trabajo pendiente con nombre y apellido.
 *
 * El centro de tareas ya decía cuánto había; esto dice **qué**. La
 * diferencia importa: con un contador hay que ir a buscar los expedientes
 * uno por uno; con la lista se actúa desde aquí.
 *
 * Tres filtros se aplican siempre, y los tres en SQL:
 *
 *   * **Permiso** — un grupo que la persona no puede atender no se
 *     consulta siquiera. No se traen filas para después esconderlas.
 *   * **Sucursal** — quien no ve todas queda acotado a las suyas.
 *   * **Cartera** — con `mine=true`, solo lo que tiene asignado como
 *     Oficial de negocios. Es lo asignado hoy, no lo que creó alguna vez.
 */

/** Cada grupo con el permiso que lo gobierna y su severidad. */
const GROUPS: {
  code: string;
  title: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  permission: string;
  load: typeof inbox.overdueInstallments;
}[] = [
  {
    code: 'OVERDUE_INSTALLMENTS',
    title: 'Cuotas vencidas',
    severity: 'CRITICAL',
    permission: 'collections.view',
    load: inbox.overdueInstallments
  },
  {
    code: 'UPCOMING_INSTALLMENTS',
    title: 'Cuotas que vencen esta semana',
    severity: 'INFO',
    permission: 'collections.view',
    load: inbox.upcomingInstallments
  },
  {
    code: 'BROKEN_PROMISES',
    title: 'Promesas incumplidas',
    severity: 'CRITICAL',
    permission: 'collections.view',
    load: inbox.brokenPromises
  },
  {
    code: 'LOANS_PENDING_DISBURSEMENT',
    title: 'Listos para desembolsar',
    severity: 'WARNING',
    permission: 'loans.disburse',
    load: inbox.loansPendingDisbursement
  },
  {
    code: 'LOANS_PENDING_APPROVAL',
    title: 'Solicitudes por aprobar',
    severity: 'WARNING',
    permission: 'loans.approve',
    load: inbox.loansPendingApproval
  },
  {
    code: 'LOANS_PENDING_DOCUMENTS',
    title: 'Documentos incompletos',
    severity: 'WARNING',
    permission: 'loans.view',
    load: inbox.loansPendingDocuments
  },
  {
    code: 'CLIENTS_PENDING_APPROVAL',
    title: 'Clientes por aprobar',
    severity: 'WARNING',
    permission: 'clients.approve',
    load: inbox.clientsPendingApproval
  }
];

function can(req: Request, permission: string): boolean {
  return authOf(req).isTenantOwner === true || hasPermission(authOf(req), permission);
}

export async function workInbox(req: Request) {
  const auth = authOf(req);
  const query = workInboxQuerySchema.parse(req.query);
  if (query.branchId) assertAuthorizedBranch(req, query.branchId);
  const context = branchContextOf(req);

  return repository.operationsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const operationalDate = await tenantOperationalDate(client, auth.tenantId);
      const scope: inbox.WorkInboxScope = {
        tenantId: auth.tenantId,
        branchId: query.branchId ?? context.branchId ?? null,
        // Quien no ve todas las sucursales queda acotado a las suyas: no
        // puede descubrir trabajo de una sucursal ajena.
        allowedBranchIds: context.canViewAll ? [] : context.allowedBranchIds,
        userId: auth.userId,
        operationalDate,
        mineOnly: query.mine,
        limitPerGroup: query.limit
      };

      const allowed = GROUPS.filter((group) => can(req, group.permission));
      const loaded = await Promise.all(
        allowed.map(async (group) => ({
          code: group.code,
          title: group.title,
          severity: group.severity,
          items: await group.load(client, scope)
        }))
      );
      const groups = loaded.filter((group) => group.items.length > 0);

      /**
       * Trabajo que existe en el alcance pero no en la cartera propia.
       *
       * Sin esto la pantalla decía «Nada pendiente» mientras el panel de
       * inicio anunciaba tres tareas: el panel cuenta todo el alcance y la
       * bandeja venía filtrada por cartera. Decir que no hay nada cuando sí
       * lo hay es peor que no decir nada, así que se cuenta —solo en el caso
       * vacío, para no pagar la consulta doble en el caso normal— y la
       * pantalla lo explica con la salida para ampliar el alcance.
       */
      let scopeTotal = groups.reduce(
        (sum, group) => sum + group.items.length, 0
      );
      if (query.mine && scopeTotal === 0) {
        const wider = await Promise.all(
          allowed.map((group) => group.load(client, { ...scope, mineOnly: false }))
        );
        scopeTotal = wider.reduce((sum, items) => sum + items.length, 0);
      }

      return {
        operationalDate,
        mine: query.mine,
        branchId: scope.branchId,
        /**
         * Cuánto trabajo hay en todo el alcance del usuario. Igual al total
         * cuando ya se está mirando todo el alcance.
         */
        scopeTotal,
        groups,
        total: groups.reduce((sum, group) => sum + group.items.length, 0),
        critical: groups
          .filter((group) => group.severity === 'CRITICAL')
          .reduce((sum, group) => sum + group.items.length, 0),
        /**
         * Cada grupo trae como mucho `limit` elementos. Se avisa cuando hay
         * más para que la pantalla no dé a entender que eso es todo.
         */
        truncatedGroups: groups
          .filter((group) => group.items.length >= query.limit)
          .map((group) => group.code)
      };
    }
  );
}
